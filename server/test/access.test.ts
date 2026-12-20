import { afterEach, expect, it, vi } from 'vitest';
import { change, grant, owner, type Access } from '../src/access.ts';
import { createTable } from '../src/table.ts';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(public ctx: unknown, public env: unknown) {}
  },
}));

const env = { OWNER_TELEGRAM_ID: '1', APP_ORIGIN: 'https://app.invalid', BOT_TOKEN: 'synthetic-only' };
const fresh = (): Access => ({ owner: '1', serial: 0, passes: [], attempts: {}, minute: 0 });
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('fails closed without verified identity, configured owner and exact HTTPS origin', () => {
  expect(owner(env)).toBe('1');
  for (const invalid of [{ OWNER_TELEGRAM_ID: '' }, { OWNER_TELEGRAM_ID: '01' }, { BOT_TOKEN: '' },
    { DEV_AUTH: '1' }, { APP_ORIGIN: '*' }, { APP_ORIGIN: 'http://app.invalid' }]) {
    expect(owner({ ...env, ...invalid })).toBeNull();
  }
});

it('stores a digest, scopes to a table, and rejects reuse, unused expired and revoked codes', async () => {
  vi.useFakeTimers();
  const a = fresh();
  const { code, ref } = await change(a, '1', { action: 'issue' });
  expect(typeof code === 'string' && !JSON.stringify(a).includes(code)).toBe(true);
  const redeem = { action: 'redeem', code };
  expect((await change(fresh(), '2', redeem)).error).toBe('denied');
  expect((await change(a, '2', redeem)).ok).toBe(true);
  expect((await change(a, '2', redeem)).error).toBe('denied');
  expect((await change(a, '3', redeem)).error).toBe('denied');
  expect(grant(a, '2', Date.now())).toBe(ref);
  const pending = await change(a, '1', { action: 'issue' });
  await change(a, '1', { action: 'revoke', ref: pending.ref });
  expect((await change(a, '3', { action: 'redeem', code: pending.code })).error).toBe('denied');
  const late = await change(a, '1', { action: 'issue' });
  vi.advanceTimersByTime(6 * 3600000);
  expect(grant(a, '2', Date.now())).toBeUndefined();
  expect((await change(a, '3', { action: 'redeem', code: late.code })).error).toBe('denied');
});

it.each(['expiry', 'revoke', 'legacy'])('checks hibernated sockets and suppresses notices on %s', async mode => {
  // The actual worker smoke exercises HTTP + sockets. Here inject the alarm clock and persisted attachments.
  const path = '../src/table-room.ts';
  const { TableRoom } = await import(path);
  vi.useFakeTimers();
  vi.stubGlobal('WebSocketRequestResponsePair', class {});
  const network = vi.fn(async () => new Response(null));
  vi.stubGlobal('fetch', network);
  const access = fresh();
  const { code, ref } = await change(access, '1', { action: 'issue' });
  await change(access, '2', { action: 'redeem', code });
  const table = createTable({ id: 'testing', creatorId: '1', creatorName: 'Profile1', smallBlind: 1, bigBlind: 2, now: Date.now() });
  let attachment: unknown = { userId: '2', grant: ref };
  const ws = {
    deserializeAttachment: () => attachment,
    serializeAttachment: (value: unknown) => { attachment = value; },
    close: vi.fn(), send: vi.fn(),
  };
  let loaded: Promise<unknown> | undefined;
  const storage = {
    get: async (key: string) => key === 'table' ? table : mode === 'legacy' ? undefined : access,
    transaction: (fn: (tx: unknown) => Promise<void>) => fn(storage),
    put: vi.fn(), setAlarm: vi.fn(), deleteAlarm: vi.fn(),
  };
  const ctx = {
    storage, getWebSockets: () => [ws], setWebSocketAutoResponse() {}, waitUntil() {},
    blockConcurrencyWhile: (fn: () => Promise<unknown>) => (loaded = fn()),
  };
  const room = new TableRoom(ctx, { ...env, BOT_NAME: 'synthetic' });
  await loaded;
  if (mode === 'legacy') {
    expect(await room.info('1')).toBeNull();
  } else {
    expect(await room.allowed('2')).toBe(true);
    await room.manage('1', { action: 'list' });
    expect(storage.setAlarm).toHaveBeenCalledWith(Date.now() + 6 * 3600000);
    if (mode === 'expiry') {
      vi.advanceTimersByTime(6 * 3600000);
      await room.alarm();
    } else await room.manage('1', { action: 'revoke', ref });
  }
  expect(ws.close).toHaveBeenCalledWith(4004, 'access_required');
  await room.webSocketMessage(ws, JSON.stringify({ t: 'chat', text: 'blocked' }));
  await room.webSocketMessage(ws, JSON.stringify({ t:'voice',format:'audio/pcm;rate=16000;channels=1;format=u8',data:btoa('x'.repeat(4000)) }));
  expect(ws.send).not.toHaveBeenCalled();
  expect(await room.allowed('2')).toBe(false);
  await room.notify('2');
  expect(network.mock.calls.length).toBe(0);
});
