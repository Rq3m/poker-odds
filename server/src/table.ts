import { dealDeck } from './deal.ts';
import { GameError } from './errors.ts';
import { act, foldOut, startHand, timeout, type ActionKind, type HandResult, type HandState } from './hand.ts';
import type { Random } from './random.ts';
import type { Card } from '../../src/engine/cards.ts';

export const MAX_SEATS = 9;
export const MAX_MEMBERS = 40;
export const HAND_PAUSE_MS = 6000;
export const MAX_MISSED = 2;
export const MAX_BLIND = 1_000_000;
export const MAX_ISSUE = 1_000_000_000;
const ISSUED_KEPT = 30;

export interface Member {
  id: string;
  name: string;
  chips: number;
  seat: number | null;
  sittingOut: boolean;
  leaving: boolean;
  missed: number;
}

export interface Issued {
  to: string;
  amount: number;
  at: number;
}

export interface LastHand extends HandResult {
  id: number;
  board: Card[];
  delta: Record<string, number>;
}

export interface TableState {
  id: string;
  creatorId: string;
  createdAt: number;
  smallBlind: number;
  bigBlind: number;
  helper: boolean;
  running: boolean;
  members: Record<string, Member>;
  seats: (string | null)[];
  button: number;
  handNo: number;
  hand: HandState | null;
  nextHandAt: number | null;
  lastHand: LastHand | null;
  issued: Issued[];
  ownerChance: number | null;
}

export interface TableConfig {
  ownerId: string | null;
  random: Random;
}

export interface CreateOptions {
  id: string;
  creatorId: string;
  creatorName: string;
  smallBlind: number;
  bigBlind: number;
  now: number;
}

const blind = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 1 && (x as number) <= MAX_BLIND;

export const validBlinds = (small: unknown, big: unknown): boolean => blind(small) && blind(big) && small <= big;

function checkBlinds(small: unknown, big: unknown): void {
  if (!validBlinds(small, big)) throw new GameError('bad_blinds');
}

export function createTable(o: CreateOptions): TableState {
  checkBlinds(o.smallBlind, o.bigBlind);
  return {
    id: o.id,
    creatorId: o.creatorId,
    createdAt: o.now,
    smallBlind: o.smallBlind,
    bigBlind: o.bigBlind,
    helper: false,
    running: false,
    members: { [o.creatorId]: newMember(o.creatorId, o.creatorName) },
    seats: Array<string | null>(MAX_SEATS).fill(null),
    button: -1,
    handNo: 0,
    hand: null,
    nextHandAt: null,
    lastHand: null,
    issued: [],
    ownerChance: null,
  };
}

const newMember = (id: string, name: string): Member => ({
  id,
  name,
  chips: 0,
  seat: null,
  sittingOut: false,
  leaving: false,
  missed: 0,
});

export class Table {
  constructor(
    readonly state: TableState,
    private readonly config: TableConfig,
  ) {}

  get ownerId(): string | null {
    return this.config.ownerId;
  }

  private member(userId: string): Member {
    const m = this.state.members[userId];
    if (!m) throw new GameError('not_a_member');
    return m;
  }

  private creator(userId: string): void {
    if (userId !== this.state.creatorId) throw new GameError('forbidden');
  }

  inHand(userId: string): boolean {
    const h = this.state.hand;
    return !!h && h.players.some((p) => p.userId === userId);
  }

  join(userId: string, name: string): void {
    const m = this.state.members[userId];
    if (m) {
      m.name = name;
      return;
    }
    if (Object.keys(this.state.members).length >= MAX_MEMBERS) throw new GameError('table_full');
    this.state.members[userId] = newMember(userId, name);
  }

  sit(userId: string, seat: unknown, now: number): void {
    const m = this.member(userId);
    if (!Number.isInteger(seat) || (seat as number) < 0 || (seat as number) >= MAX_SEATS) {
      throw new GameError('bad_seat');
    }
    if (m.seat !== null) throw new GameError('already_seated');
    if (this.state.seats[seat as number] !== null) throw new GameError('seat_taken');
    this.state.seats[seat as number] = userId;
    m.seat = seat as number;
    m.sittingOut = false;
    m.missed = 0;
    this.maybeStart(now);
  }

  leave(userId: string, now: number): void {
    const m = this.member(userId);
    if (m.seat === null) throw new GameError('not_seated');
    if (this.inHand(userId)) {
      m.leaving = true;
      foldOut(this.state.hand!, userId, now);
      this.settle(now);
      return;
    }
    this.state.seats[m.seat] = null;
    m.seat = null;
  }

  sitOut(userId: string): void {
    const m = this.member(userId);
    if (m.seat === null) throw new GameError('not_seated');
    m.sittingOut = true;
  }

  sitIn(userId: string, now: number): void {
    const m = this.member(userId);
    if (m.seat === null) throw new GameError('not_seated');
    m.sittingOut = false;
    m.missed = 0;
    this.maybeStart(now);
  }

  act(userId: string, kind: ActionKind, amount: number | undefined, now: number): void {
    const h = this.state.hand;
    if (!h) throw new GameError('no_hand');
    act(h, userId, kind, amount, now);
    this.member(userId).missed = 0;
    this.settle(now);
  }

  issue(by: string, to: string, amount: unknown, now: number): void {
    this.creator(by);
    const m = this.member(to);
    if (!Number.isSafeInteger(amount) || (amount as number) < 1 || (amount as number) > MAX_ISSUE) {
      throw new GameError('bad_amount');
    }
    if (this.inHand(to)) throw new GameError('in_hand');
    m.chips += amount as number;
    this.state.issued.push({ to, amount: amount as number, at: now });
    if (this.state.issued.length > ISSUED_KEPT) this.state.issued.splice(0, this.state.issued.length - ISSUED_KEPT);
    this.maybeStart(now);
  }

  setBlinds(by: string, small: unknown, big: unknown): void {
    this.creator(by);
    checkBlinds(small, big);
    this.state.smallBlind = small as number;
    this.state.bigBlind = big as number;
  }

  setHelper(by: string, on: unknown): void {
    this.creator(by);
    if (typeof on !== 'boolean') throw new GameError('bad_value');
    this.state.helper = on;
  }

  start(by: string, now: number): void {
    this.creator(by);
    this.state.running = true;
    if (!this.state.hand) this.state.nextHandAt = null;
    this.maybeStart(now);
  }

  pause(by: string): void {
    this.creator(by);
    this.state.running = false;
  }

  setOwnerChance(by: string, value: unknown): void {
    if (this.config.ownerId === null || by !== this.config.ownerId) throw new GameError('forbidden');
    if (value !== null && (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 100)) {
      throw new GameError('bad_value');
    }
    this.state.ownerChance = value as number | null;
  }

  tick(now: number): void {
    const h = this.state.hand;
    if (h && h.deadline !== null && now >= h.deadline) {
      const m = this.state.members[h.players[h.toAct!]!.userId]!;
      timeout(h, now);
      m.missed++;
      if (m.missed >= MAX_MISSED) m.sittingOut = true;
      this.settle(now);
      return;
    }
    this.maybeStart(now);
  }

  nextWake(): number | null {
    const s = this.state;
    if (s.hand) return s.hand.deadline;
    return s.running ? s.nextHandAt : null;
  }

  private eligible(): { userId: string; seat: number; stack: number }[] {
    const out = [];
    for (let seat = 0; seat < MAX_SEATS; seat++) {
      const id = this.state.seats[seat];
      const m = id ? this.state.members[id] : undefined;
      if (m && m.chips > 0 && !m.sittingOut && !m.leaving) out.push({ userId: m.id, seat, stack: m.chips });
    }
    return out;
  }

  private maybeStart(now: number): void {
    const s = this.state;
    if (!s.running || s.hand) return;
    if (s.nextHandAt !== null && now < s.nextHandAt) return;
    const seated = this.eligible();
    if (seated.length < 2) {
      s.nextHandAt = null;
      return;
    }
    const after = seated.find((p) => p.seat > s.button) ?? seated[0]!;
    s.button = after.seat;
    const ownerIdx = this.config.ownerId === null ? -1 : seated.findIndex((p) => p.userId === this.config.ownerId);
    const deck = dealDeck(
      this.config.random,
      seated.length,
      ownerIdx < 0 ? null : ownerIdx,
      ownerIdx < 0 ? null : s.ownerChance,
    );
    s.handNo++;
    s.nextHandAt = null;
    s.hand = startHand(s.handNo, seated, s.button, s.smallBlind, s.bigBlind, deck, now);
    this.settle(now);
  }

  private settle(now: number): void {
    const s = this.state;
    const h = s.hand;
    if (!h || !h.result) return;
    const delta: Record<string, number> = {};
    for (const p of h.players) {
      const m = s.members[p.userId]!;
      m.chips = p.stack;
      delta[p.userId] = p.stack - p.start;
    }
    s.lastHand = { id: h.id, board: h.board, delta, ...h.result };
    s.hand = null;
    s.nextHandAt = now + HAND_PAUSE_MS;
    for (const m of Object.values(s.members)) {
      if (m.leaving && m.seat !== null) {
        s.seats[m.seat] = null;
        m.seat = null;
      }
      m.leaving = false;
    }
  }
}
