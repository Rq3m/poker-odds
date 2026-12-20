import { MAX_WIRE } from './voice.ts';
import { GameError } from './errors.ts';
import type { ActionKind } from './hand.ts';
import type { Random } from './random.ts';
import { Table, type TableState } from './table.ts';
import { Talk } from './talk.ts';
import { viewFor } from './view.ts';

export const MAX_MESSAGE = 4096;

export interface Peer {
  readonly userId: string;
  send(text: string): void;
}

const ACTIONS: readonly string[] = ['fold', 'check', 'call', 'bet', 'raise', 'allin'];

export type Message = Record<string, unknown> & { t: string };

export function parseMessage(raw: unknown): Message {
  if (typeof raw !== 'string' || raw.length > MAX_WIRE) throw new GameError('bad_message');
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    throw new GameError('bad_message');
  }
  if (typeof msg !== 'object' || msg === null || typeof (msg as Message).t !== 'string') {
    throw new GameError('bad_message');
  }
  if (raw.length > MAX_MESSAGE && (msg as Message).t !== 'voice') throw new GameError('bad_message');
  return msg as Message;
}

export const errorMessage = (code: string): string => JSON.stringify({ t: 'error', code });

interface Outgoing {
  text: string;
  to?: string;
}

export class Room {
  readonly table: Table;
  readonly kicked: string[] = [];
  private readonly talk: Talk;
  private outbox: Outgoing[] = [];
  private changed = false;

  constructor(state: TableState, random: Random) {
    this.table = new Table(state, random);
    this.talk = new Talk(state);
  }

  get state(): TableState {
    return this.table.state;
  }

  command(userId: string, raw: unknown, now: number): string | null {
    let msg: Message;
    try {
      msg = parseMessage(raw);
    } catch (e) {
      if (e instanceof GameError) return e.code;
      throw e;
    }
    return this.exec(userId, msg, now);
  }

  exec(userId: string, m: Message, now: number, online?: ReadonlySet<string>): string | null {
    try {
      this.run(userId, m, now, online);
      return null;
    } catch (e) {
      if (e instanceof GameError) return e.code;
      throw e;
    }
  }

  private run(userId: string, m: Message, now: number, online?: ReadonlySet<string>): void {
    const talk = this.talk;
    switch (m.t) {
      case 'voice': return this.emit(talk.voice(userId, m.format, m.data, now));
      case 'chat':
        return this.emit(talk.chat(userId, m.text, now));
      case 'phrase':
        return this.emit(talk.phrase(userId, m.id, now));
      case 'react':
        return this.emit(talk.react(userId, m.emoji, now));
      case 'throw':
        return this.emit(talk.toss(userId, m.item, m.to, now));
    }
    this.play(userId, m, now, online);
    this.changed = true;
  }

  private play(userId: string, m: Message, now: number, online?: ReadonlySet<string>): void {
    const t = this.table;
    switch (m.t) {
      case 'portrait': {
        const member = t.state.members[userId];
        if (!member || member.kicked) throw new GameError('not_a_member');
        if (typeof m.index !== 'number' || !Number.isInteger(m.index) || m.index < 0 || m.index >= 30)
          throw new GameError('bad_value');
        member.portrait = m.index;
        return;
      }
      case 'sit':
        return t.sit(userId, m.seat, now);
      case 'leave':
        return t.leave(userId, now);
      case 'sitOut':
        return t.sitOut(userId, now);
      case 'sitIn':
        return t.sitIn(userId, now);
      case 'act':
        if (typeof m.action !== 'string' || !ACTIONS.includes(m.action)) throw new GameError('bad_action');
        if (m.amount !== undefined && typeof m.amount !== 'number') throw new GameError('bad_amount');
        return t.act(userId, m.action as ActionKind, m.amount as number | undefined, now);
      case 'runTwice':
        return t.vote(userId, m.agree, now);
      case 'show':
        return t.show(userId, m.cards, now, online);
      case 'muck':
        return t.muck(userId, now, online);
      case 'rabbit':
        return t.rabbit(userId);
      case 'straddle':
        return t.setStraddle(userId, m.on);
      case 'issue':
        if (typeof m.userId !== 'string') throw new GameError('bad_message');
        return t.issue(userId, m.userId, m.amount, now);
      case 'take':
        if (typeof m.userId !== 'string') throw new GameError('bad_message');
        return t.take(userId, m.userId, m.amount, now);
      case 'kick':
        if (typeof m.userId !== 'string') throw new GameError('bad_message');
        t.kick(userId, m.userId, now);
        this.kicked.push(m.userId);
        return this.emit({ t: 'kicked' }, m.userId);
      case 'blinds':
        return t.setBlinds(userId, m.small, m.big);
      case 'helper':
        return t.setHelper(userId, m.on);
      case 'rules':
        return t.setRules(userId, { straddle: m.straddle, runItTwice: m.runItTwice });
      case 'bomb':
        return t.setBomb(userId, { next: m.next, every: m.every, blinds: m.blinds });
      case 'group':
        return t.setGroup(userId, m.link);
      case 'start':
        return t.start(userId, now);
      case 'pause':
        return t.pause(userId, now);
      case 'rematch':
        return t.rematch(userId, m.table);
      default:
        throw new GameError('unknown_message');
    }
  }

  private emit(frame: object, to?: string): void {
    this.outbox.push({ text: JSON.stringify(frame), to });
  }

  tick(now: number, online?: ReadonlySet<string>): void {
    this.table.tick(now, online);
    this.changed = true;
  }

  touch(): void {
    this.changed = true;
  }

  chatLog(): string {
    return JSON.stringify({ t: 'chat', lines: this.state.chat });
  }

  stateMessage(userId: string, online: ReadonlySet<string>): string {
    return JSON.stringify({ t: 'state', table: viewFor(this.state, userId, online) });
  }

  broadcast(peers: readonly Peer[]): void {
    const online = new Set(peers.map((p) => p.userId));
    for (const peer of peers) peer.send(this.stateMessage(peer.userId, online));
  }

  /** Sends the new state if it changed, then the frames queued since the last flush. */
  flush(peers: readonly Peer[]): void {
    if (this.changed) this.broadcast(peers);
    this.changed = false;
    for (const out of this.outbox.splice(0)) {
      for (const peer of peers) if (!out.to || out.to === peer.userId) peer.send(out.text);
    }
  }
}
