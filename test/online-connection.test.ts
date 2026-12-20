import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Connection, PING_MS, RETRY_MS, SILENT_MS, WAKE_MS, type SocketLike } from '../app/online/connection.ts';
import type { OnlineEvent } from '../app/online/state.ts';

class FakeSocket implements SocketLike {
  readyState = 0;
  sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;

  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.closed = true;
    this.readyState = 3;
  }
  accept(): void {
    this.readyState = 1;
    this.onopen?.();
  }
  say(frame: object): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
  drop(code = 1006): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

let sockets: FakeSocket[];
let events: OnlineEvent[];

function connection(): Connection {
  return new Connection({
    url: 'ws://x/tables/k3m9x2pq7a/ws',
    initData: 'dev:1:Сергей',
    open: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    onEvent: (e) => events.push(e),
    now: () => Date.now(),
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  sockets = [];
  events = [];
});
afterEach(() => vi.useRealTimers());

describe('Connection', () => {
  it('says hello with initData first and passes frames on', () => {
    const c = connection();
    c.start();
    sockets[0]!.accept();
    expect(JSON.parse(sockets[0]!.sent[0]!)).toEqual({ t: 'hello', initData: 'dev:1:Сергей' });
    sockets[0]!.say({ t: 'welcome', userId: '1', name: 'Сергей' });
    expect(events.map((e) => e.type)).toEqual(['connecting', 'frame']);
    expect(c.send({ t: 'sit', seat: 3 })).toBe(true);
    expect(JSON.parse(sockets[0]!.sent[1]!)).toEqual({ t: 'sit', seat: 3 });
  });

  it('refuses to send while not open', () => {
    const c = connection();
    c.start();
    expect(c.send({ t: 'start' })).toBe(false);
    expect(sockets[0]!.sent).toEqual([]);
  });

  it('retries with growing delays after drops, and resets after a welcome', () => {
    const c = connection();
    c.start();
    sockets[0]!.drop();
    expect(events.at(-1)).toEqual({ type: 'closed', code: 1006 });
    vi.advanceTimersByTime(RETRY_MS[0]! - 1);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);
    sockets[1]!.drop();
    vi.advanceTimersByTime(RETRY_MS[1]!);
    expect(sockets).toHaveLength(3);
    sockets[2]!.accept();
    sockets[2]!.say({ t: 'welcome', userId: '1', name: 'Сергей' });
    sockets[2]!.drop();
    vi.advanceTimersByTime(RETRY_MS[0]!);
    expect(sockets).toHaveLength(4);
    c.stop();
  });

  it.each([4001, 4004])('stops reconnecting after terminal close %i', code => {
    const c = connection();
    c.start();
    sockets[0]!.accept();
    sockets[0]!.drop(code);
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1);
    expect(events.at(-1)).toEqual({ type: 'closed', code });
    c.wake();
    expect(sockets).toHaveLength(1);
  });

  it('pings while open and dials again when the socket goes silent', () => {
    const c = connection();
    c.start();
    sockets[0]!.accept();
    vi.advanceTimersByTime(PING_MS);
    expect(sockets[0]!.sent.at(-1)).toBe('{"t":"ping"}');
    vi.advanceTimersByTime(SILENT_MS);
    expect(sockets[0]!.closed).toBe(true);
    expect(sockets).toHaveLength(2);
    c.stop();
  });

  it('on wake checks the socket answers, and replaces it when it does not', () => {
    const c = connection();
    c.start();
    sockets[0]!.accept();
    c.wake();
    sockets[0]!.say({ t: 'pong' });
    vi.advanceTimersByTime(WAKE_MS);
    expect(sockets).toHaveLength(1);
    c.wake();
    vi.advanceTimersByTime(WAKE_MS);
    expect(sockets[0]!.closed).toBe(true);
    expect(sockets).toHaveLength(2);
    c.stop();
  });

  it('on wake dials at once instead of waiting out the backoff', () => {
    const c = connection();
    c.start();
    sockets[0]!.drop();
    sockets.length = 1;
    c.wake();
    expect(sockets).toHaveLength(2);
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(2);
    c.stop();
  });

  it('stop closes the socket and nothing comes back', () => {
    const c = connection();
    c.start();
    sockets[0]!.accept();
    c.stop();
    expect(sockets[0]!.closed).toBe(true);
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1);
  });
});
