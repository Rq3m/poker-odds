import { GameError } from './errors.ts';
import type { ActionKind } from './hand.ts';
import type { Random } from './random.ts';
import { Table, type TableState } from './table.ts';
import { viewFor } from './view.ts';

export const MAX_MESSAGE = 4096;

export interface Peer {
  readonly userId: string;
  send(text: string): void;
}

const ACTIONS: readonly string[] = ['fold', 'check', 'call', 'bet', 'raise', 'allin'];

type Message = Record<string, unknown> & { t: string };

export function parseMessage(raw: unknown): Message {
  if (typeof raw !== 'string' || raw.length > MAX_MESSAGE) throw new GameError('bad_message');
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    throw new GameError('bad_message');
  }
  if (typeof msg !== 'object' || msg === null || typeof (msg as Message).t !== 'string') {
    throw new GameError('bad_message');
  }
  return msg as Message;
}

export const errorMessage = (code: string): string => JSON.stringify({ t: 'error', code });

export class Room {
  readonly table: Table;

  constructor(state: TableState, ownerId: string | null, random: Random) {
    this.table = new Table(state, { ownerId, random });
  }

  get state(): TableState {
    return this.table.state;
  }

  command(userId: string, raw: unknown, now: number): string | null {
    try {
      this.run(userId, parseMessage(raw), now);
      return null;
    } catch (e) {
      if (e instanceof GameError) return e.code;
      throw e;
    }
  }

  private run(userId: string, m: Message, now: number): void {
    const t = this.table;
    switch (m.t) {
      case 'sit':
        return t.sit(userId, m.seat, now);
      case 'leave':
        return t.leave(userId, now);
      case 'sitOut':
        return t.sitOut(userId);
      case 'sitIn':
        return t.sitIn(userId, now);
      case 'act':
        if (typeof m.action !== 'string' || !ACTIONS.includes(m.action)) throw new GameError('bad_action');
        if (m.amount !== undefined && typeof m.amount !== 'number') throw new GameError('bad_amount');
        return t.act(userId, m.action as ActionKind, m.amount as number | undefined, now);
      case 'issue':
        if (typeof m.userId !== 'string') throw new GameError('bad_message');
        return t.issue(userId, m.userId, m.amount, now);
      case 'blinds':
        return t.setBlinds(userId, m.small, m.big);
      case 'helper':
        return t.setHelper(userId, m.on);
      case 'start':
        return t.start(userId, now);
      case 'pause':
        return t.pause(userId);
      case 'chance':
        return t.setOwnerChance(userId, m.value);
      default:
        throw new GameError('unknown_message');
    }
  }

  tick(now: number): void {
    this.table.tick(now);
  }

  stateMessage(userId: string, online: ReadonlySet<string>): string {
    return JSON.stringify({ t: 'state', table: viewFor(this.state, userId, { ownerId: this.table.ownerId, online }) });
  }

  broadcast(peers: readonly Peer[]): void {
    const online = new Set(peers.map((p) => p.userId));
    for (const peer of peers) peer.send(this.stateMessage(peer.userId, online));
  }
}
