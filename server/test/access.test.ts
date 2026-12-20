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

it('shares one 128-bit capability, independent of the six-hour clock and of other tables', () => {
  vi.useFakeTimers();
  const a = fresh();
  const id = 'k3m9x2pq7a';
  const { link } = change(a, id, '1', 'invite');
  expect(link).toMatch(/^k3m9x2pq7a_[a-f0-9]{32}$/);
  expect(change(a, id, '1', 'invite').link).toBe(link);
  expect(change(fresh(), id, '2', 'join', link).error).toBe('denied');
  expect(change(a, 'abcdefghjk', '2', 'join', link).error).toBe('denied');
  for (const start of [undefined, id, link + '0']) expect(change(a, id, '2', 'join', start).error).toBe('denied');
  expect(change(a, id, '2', 'join', link).ok).toBe(true);
  vi.advanceTimersByTime(48 * 3600000);
  expect(change(a, id, '3', 'join', link).ok).toBe(true);
  for (const action of ['invite', 'replace', 'disable', 'finish', 'issue', 'redeem'])
    expect(change(a, id, '3', action).error).toBe('denied');
  const next = change(a, id, '1', 'replace').link;
  expect(next).not.toBe(link);
  expect(change(a, id, '4', 'join', link).error).toBe('denied');
  expect(change(a, id, '4', 'join', next).ok).toBe(true);
  change(a, id, '1', 'disable');
  expect(change(a, id, '5', 'join', next).error).toBe('denied');
  for (const user of ['1', '2', '3', '4']) expect(grant(structuredClone(a), user, Date.now())).toBeTruthy();
});

it.each(['expiry', 'upgrade', 'legacy'])('checks hibernated #27 sockets on %s', async mode => {
  // The actual worker smoke exercises HTTP + sockets. Here inject the alarm clock and persisted attachments.
  const path = '../src/table-room.ts';
  const { TableRoom } = await import(path);
  vi.useFakeTimers();
  vi.stubGlobal('WebSocketRequestResponsePair', class {});
  const network = vi.fn(async () => new Response(null));
  vi.stubGlobal('fetch', network);
  const access = fresh();
  const ref = '17';
  access.passes.push({ user: '2', ref, digest: 'synthetic', expires: Date.now() + 6 * 3600000 });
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
    const { link } = await room.manage('1', { action: 'invite' });
    expect(storage.setAlarm).toHaveBeenCalledWith(Date.now() + 6 * 3600000);
    if (mode === 'upgrade') await room.manage('2', { action: 'join' }, link);
    await room.manage('1', { action: 'disable' });
    expect(ws.close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(7 * 3600000);
    await room.alarm();
    if (mode === 'upgrade') {
      expect(await room.allowed('2')).toBe(true);
      expect(ws.close).not.toHaveBeenCalled();
      return;
    }
  }
  expect(ws.close).toHaveBeenCalledWith(4004, 'access_required');
  await room.webSocketMessage(ws, JSON.stringify({ t: 'chat', text: 'blocked' }));
  await room.webSocketMessage(ws, JSON.stringify({ t:'voice',format:'audio/pcm;rate=16000;channels=1;format=u8',data:btoa('x'.repeat(4000)) }));
  expect(ws.send).not.toHaveBeenCalled();
  expect(await room.allowed('2')).toBe(false);
  await room.notify('2');
  expect(network.mock.calls.length).toBe(0);
});

it('keeps a confirmed finish terminal across hibernation, stale alarms and pending sockets', async () => {
  const path = '../src/table-room.ts';
  const { TableRoom } = await import(path);
  vi.stubGlobal('WebSocketRequestResponsePair', class {});
  const table = createTable({ id: 'k3m9x2pq7a', creatorId: '1', creatorName: 'Owner', smallBlind: 1, bigBlind: 2, now: Date.now() });
  table.running = true;
  table.nextHandAt = Date.now() + 1000;
  const db = new Map<string, unknown>([['table', table], ['access', fresh()]]);
  const storage = {
    get: async (key: string) => structuredClone(db.get(key)),
    put: async (key: string, value: unknown) => db.set(key, structuredClone(value)),
    transaction: (fn: (tx: unknown) => Promise<void>) => fn(storage),
    setAlarm: vi.fn(), deleteAlarm: vi.fn(),
  };
  const ws = { deserializeAttachment: () => ({ pending: true }), serializeAttachment: vi.fn(), close: vi.fn() };
  let loaded: Promise<unknown> | undefined;
  const ctx = {
    storage, getWebSockets: () => [ws], setWebSocketAutoResponse() {}, waitUntil() {},
    blockConcurrencyWhile: (fn: () => Promise<unknown>) => (loaded = fn()),
  };
  const room = new TableRoom(ctx, env);
  await loaded;
  const { link } = await room.manage('1', { action: 'invite' });
  expect(link).toBeTruthy();
  expect((await room.manage('1', { action: 'finish', confirm: true })).ok).toBe(true);
  expect(ws.close).toHaveBeenCalledWith(4004, 'access_required');
  expect(storage.deleteAlarm).toHaveBeenCalled();
  expect(db.get('access')).not.toHaveProperty('link');
  expect(db.get('table')).toMatchObject({ running: false, nextHandAt: null, handNo: 0 });
  const restored = new TableRoom(ctx, env);
  await loaded;
  storage.setAlarm.mockClear();
  await restored.alarm();
  expect(storage.setAlarm).not.toHaveBeenCalled();
  expect(await restored.info('1')).toBeNull();
  expect((await restored.manage('2', { action: 'join' }, link)).error).toBe('denied');
  expect((await restored.manage('1', { action: 'invite' })).error).toBe('denied');
});
