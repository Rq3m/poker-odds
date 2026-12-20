import { KICKED_CLOSE, KICKED_HAND_CLOSE, UNAUTHORIZED_CLOSE, parseFrame, type ClientFrame } from './protocol.ts';

const FINAL = new Set([4004, UNAUTHORIZED_CLOSE, KICKED_CLOSE, KICKED_HAND_CLOSE]);
import type { OnlineEvent } from './state.ts';

/** The part of a browser WebSocket the connection uses, so tests can hand in a fake one. */
export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number }) => void) | null;
  onerror: (() => void) | null;
}

export interface ConnectionOptions {
  url: string;
  initData: string;
  open: (url: string) => SocketLike;
  onEvent: (event: OnlineEvent) => void;
  now?: () => number;
}

const OPEN = 1;
export const RETRY_MS = [500, 1000, 2000, 4000, 8000];
export const PING_MS = 20_000;
export const SILENT_MS = 45_000;
export const WAKE_MS = 4_000;

/**
 * One table socket that keeps itself alive: hello on every open, retries with backoff after a drop,
 * a ping every 20 s, and a fresh socket when the old one went quiet (after the phone slept). Stops
 * for good only on `stop()`, when the server refuses the login or when the player was kicked.
 */
export class Connection {
  private socket: SocketLike | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private beat: ReturnType<typeof setInterval> | null = null;
  private wakeCheck: ReturnType<typeof setTimeout> | null = null;
  private attempts = 0;
  private heardAt = 0;
  private stopped = true;
  private readonly now: () => number;

  constructor(private readonly o: ConnectionOptions) {
    this.now = o.now ?? Date.now;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
    this.beat = setInterval(() => this.tick(), PING_MS);
  }

  stop(): void {
    this.stopped = true;
    this.clearRetry();
    if (this.beat) clearInterval(this.beat);
    if (this.wakeCheck) clearTimeout(this.wakeCheck);
    this.beat = this.wakeCheck = null;
    this.drop();
  }

  get open(): boolean {
    return this.socket?.readyState === OPEN;
  }

  send(frame: ClientFrame): boolean {
    if (!this.open) return false;
    this.socket!.send(JSON.stringify(frame));
    return true;
  }

  /** The app came back to the screen or the network returned: reconnect now, or check the socket still answers. */
  wake(): void {
    if (this.stopped) return;
    if (!this.socket) {
      this.clearRetry();
      this.connect();
      return;
    }
    if (!this.open) return;
    const asked = this.now();
    this.send({ t: 'ping' });
    if (this.wakeCheck) clearTimeout(this.wakeCheck);
    this.wakeCheck = setTimeout(() => {
      this.wakeCheck = null;
      if (this.heardAt < asked) this.restart();
    }, WAKE_MS);
  }

  private connect(): void {
    this.o.onEvent({ type: 'connecting' });
    let ws: SocketLike;
    try {
      ws = this.o.open(this.o.url);
    } catch {
      this.scheduleRetry();
      return;
    }
    this.socket = ws;
    ws.onopen = () => {
      this.heardAt = this.now();
      ws.send(JSON.stringify({ t: 'hello', initData: this.o.initData } satisfies ClientFrame));
    };
    ws.onmessage = (event) => {
      this.heardAt = this.now();
      const frame = parseFrame(event.data);
      if (!frame) return;
      if (frame.t === 'welcome') this.attempts = 0;
      this.o.onEvent({ type: 'frame', frame, now: this.now() });
    };
    ws.onerror = () => {};
    ws.onclose = (event) => {
      if (this.socket !== ws) return;
      this.socket = null;
      this.o.onEvent({ type: 'closed', code: event.code });
      if (FINAL.has(event.code)) this.stop();
      else this.scheduleRetry();
    };
  }

  private tick(): void {
    if (!this.open) return;
    if (this.now() - this.heardAt > SILENT_MS) this.restart();
    else this.send({ t: 'ping' });
  }

  /** Drop a socket that stopped answering and dial again at once. */
  private restart(): void {
    if (this.stopped) return;
    const ws = this.socket;
    this.drop();
    if (ws) this.o.onEvent({ type: 'closed', code: 4000 });
    this.clearRetry();
    this.connect();
  }

  private drop(): void {
    const ws = this.socket;
    this.socket = null;
    if (!ws) return;
    ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
    try {
      ws.close();
    } catch {}
  }

  private scheduleRetry(): void {
    if (this.stopped || this.retry) return;
    const delay = RETRY_MS[Math.min(this.attempts, RETRY_MS.length - 1)]!;
    this.attempts++;
    this.retry = setTimeout(() => {
      this.retry = null;
      if (!this.stopped) this.connect();
    }, delay);
  }

  private clearRetry(): void {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
  }
}
