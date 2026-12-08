import { shuffle } from './deal.ts';
import { GameError } from './errors.ts';
import { act, foldOut, startHand, timeout, type ActionKind, type HandResult, type HandState } from './hand.ts';
import type { Random } from './random.ts';
import {
  levelMs,
  MAX_BLIND,
  newTournament,
  placesFor,
  registrationOpen,
  type Tournament,
  type TournamentConfig,
} from './tournament.ts';
import type { Card } from '../../src/engine/cards.ts';

export { MAX_BLIND };

export const MAX_SEATS = 9;
export const MAX_MEMBERS = 40;
export const HAND_PAUSE_MS = 6000;
export const MAX_MISSED = 2;
export const MAX_ISSUE = 1_000_000_000;
const ISSUED_KEPT = 30;

export interface Member {
  id: string;
  name: string;
  photo?: string;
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
  tournament?: Tournament;
}

export interface CreateOptions {
  id: string;
  creatorId: string;
  creatorName: string;
  smallBlind: number;
  bigBlind: number;
  now: number;
  tournament?: TournamentConfig;
}

const blind = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 1 && (x as number) <= MAX_BLIND;

export const validBlinds = (small: unknown, big: unknown): boolean => blind(small) && blind(big) && small <= big;

function checkBlinds(small: unknown, big: unknown): void {
  if (!validBlinds(small, big)) throw new GameError('bad_blinds');
}

export function createTable(o: CreateOptions): TableState {
  const first = o.tournament?.levels[0];
  const smallBlind = first ? first.small : o.smallBlind;
  const bigBlind = first ? first.big : o.bigBlind;
  checkBlinds(smallBlind, bigBlind);
  return {
    id: o.id,
    creatorId: o.creatorId,
    createdAt: o.now,
    smallBlind,
    bigBlind,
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
    ...(o.tournament && { tournament: newTournament(o.tournament) }),
  };
}

const newMember = (id: string, name: string, photo?: string): Member => ({
  id,
  name,
  ...(photo && { photo }),
  chips: 0,
  seat: null,
  sittingOut: false,
  leaving: false,
  missed: 0,
});

export class Table {
  constructor(
    readonly state: TableState,
    private readonly random: Random,
  ) {}

  get tournament(): Tournament | null {
    return this.state.tournament ?? null;
  }

  private member(userId: string): Member {
    const m = this.state.members[userId];
    if (!m) throw new GameError('not_a_member');
    return m;
  }

  private creator(userId: string): void {
    if (userId !== this.state.creatorId) throw new GameError('forbidden');
  }

  private open(): Tournament | null {
    const t = this.tournament;
    if (t?.status === 'finished') throw new GameError('tournament_over');
    return t;
  }

  private cashOnly(): void {
    if (this.open()) throw new GameError('cash_only');
  }

  private started(): Tournament | null {
    const t = this.open();
    return t && t.status !== 'registering' ? t : null;
  }

  inHand(userId: string): boolean {
    const h = this.state.hand;
    return !!h && h.players.some((p) => p.userId === userId);
  }

  join(userId: string, name: string, photo?: string): void {
    const m = this.state.members[userId];
    if (m) {
      m.name = name;
      if (photo) m.photo = photo;
      else delete m.photo;
      return;
    }
    if (Object.keys(this.state.members).length >= MAX_MEMBERS) throw new GameError('table_full');
    this.state.members[userId] = newMember(userId, name, photo);
  }

  sit(userId: string, seat: unknown, now: number): void {
    const t = this.open();
    const m = this.member(userId);
    if (!Number.isInteger(seat) || (seat as number) < 0 || (seat as number) >= MAX_SEATS) {
      throw new GameError('bad_seat');
    }
    if (m.seat !== null) throw new GameError('already_seated');
    if (this.state.seats[seat as number] !== null) throw new GameError('seat_taken');
    if (t) {
      if (t.entrants.includes(userId)) throw new GameError('busted');
      if (!registrationOpen(t)) throw new GameError('registration_closed');
      if (t.status === 'running') {
        t.entrants.push(userId);
        m.chips = t.config.startingStack;
      }
    }
    this.state.seats[seat as number] = userId;
    m.seat = seat as number;
    m.sittingOut = false;
    m.missed = 0;
    this.maybeStart(now);
  }

  leave(userId: string, now: number): void {
    const t = this.started();
    const m = this.member(userId);
    if (m.seat === null) throw new GameError('not_seated');
    if (t) {
      m.sittingOut = true;
      if (this.inHand(userId)) foldOut(this.state.hand!, userId, now);
      this.progress(now);
      return;
    }
    if (this.inHand(userId)) {
      m.leaving = true;
      foldOut(this.state.hand!, userId, now);
      this.settle(now);
      return;
    }
    this.state.seats[m.seat] = null;
    m.seat = null;
  }

  sitOut(userId: string, now: number): void {
    this.open();
    const m = this.member(userId);
    if (m.seat === null) throw new GameError('not_seated');
    m.sittingOut = true;
    this.progress(now);
  }

  sitIn(userId: string, now: number): void {
    this.open();
    const m = this.member(userId);
    if (m.seat === null) throw new GameError('not_seated');
    m.sittingOut = false;
    m.missed = 0;
    this.maybeStart(now);
  }

  act(userId: string, kind: ActionKind, amount: number | undefined, now: number): void {
    this.open();
    const h = this.state.hand;
    if (!h) throw new GameError('no_hand');
    act(h, userId, kind, amount, now);
    this.member(userId).missed = 0;
    this.progress(now);
  }

  issue(by: string, to: string, amount: unknown, now: number): void {
    this.cashOnly();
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
    this.cashOnly();
    this.creator(by);
    checkBlinds(small, big);
    this.state.smallBlind = small as number;
    this.state.bigBlind = big as number;
  }

  setHelper(by: string, on: unknown): void {
    this.open();
    this.creator(by);
    if (typeof on !== 'boolean') throw new GameError('bad_value');
    this.state.helper = on;
  }

  start(by: string, now: number): void {
    const t = this.open();
    this.creator(by);
    if (t?.status === 'registering') this.startTournament(t, now);
    else if (t && !this.state.running && t.levelLeftMs !== null) {
      t.levelEndsAt = now + t.levelLeftMs;
      t.levelLeftMs = null;
    }
    this.state.running = true;
    if (!this.state.hand) this.state.nextHandAt = null;
    this.maybeStart(now);
  }

  pause(by: string, now: number): void {
    const t = this.open();
    this.creator(by);
    if (t && this.state.running && t.levelEndsAt !== null) {
      t.levelLeftMs = Math.max(0, t.levelEndsAt - now);
      t.levelEndsAt = null;
    }
    this.state.running = false;
  }

  tick(now: number): void {
    if (this.tournament?.status === 'finished') return;
    if (this.state.running) this.levelUp(now);
    const h = this.state.hand;
    if (h && h.deadline !== null && now >= h.deadline) {
      const m = this.state.members[h.players[h.toAct!]!.userId]!;
      timeout(h, now);
      m.missed++;
      if (m.missed >= MAX_MISSED) m.sittingOut = true;
      this.progress(now);
      return;
    }
    this.maybeStart(now);
  }

  nextWake(): number | null {
    const s = this.state;
    const wakes = [s.hand ? s.hand.deadline : s.running ? s.nextHandAt : null];
    if (s.running) wakes.push(this.tournament?.levelEndsAt ?? null);
    const due = wakes.filter((w): w is number => w !== null);
    return due.length ? Math.min(...due) : null;
  }

  private startTournament(t: Tournament, now: number): void {
    const seated = this.state.seats.filter((id): id is string => id !== null);
    if (seated.length < 2) throw new GameError('not_enough_players');
    for (const id of seated) this.state.members[id]!.chips = t.config.startingStack;
    t.entrants = seated;
    t.status = 'running';
    t.startedAt = now;
    this.setLevel(t, 0, now);
  }

  private setLevel(t: Tournament, level: number, now: number): void {
    const l = t.config.levels[level]!;
    t.level = level;
    t.handsInLevel = 0;
    this.state.smallBlind = l.small;
    this.state.bigBlind = l.big;
    const ms = levelMs(t.config);
    const last = level === t.config.levels.length - 1;
    t.levelEndsAt = ms === null || last ? null : (t.levelEndsAt ?? now) + ms;
  }

  private levelUp(now: number): void {
    const t = this.started();
    if (!t) return;
    while (t.levelEndsAt !== null && now >= t.levelEndsAt) this.setLevel(t, t.level + 1, now);
  }

  private eligible(): { userId: string; seat: number; stack: number }[] {
    const blindedOut = !!this.started();
    const out = [];
    for (let seat = 0; seat < MAX_SEATS; seat++) {
      const id = this.state.seats[seat];
      const m = id ? this.state.members[id] : undefined;
      if (m && m.chips > 0 && (blindedOut || !m.sittingOut) && !m.leaving) {
        out.push({ userId: m.id, seat, stack: m.chips });
      }
    }
    return out;
  }

  private maybeStart(now: number): void {
    const s = this.state;
    if (!s.running || s.hand) return;
    if (s.nextHandAt !== null && now < s.nextHandAt) return;
    const t = this.started();
    if (t) {
      this.levelUp(now);
      const perLevel = t.config.levelHands;
      if (perLevel !== null && t.handsInLevel >= perLevel && t.level < t.config.levels.length - 1) {
        this.setLevel(t, t.level + 1, now);
      }
    }
    const seated = this.eligible();
    if (seated.length < 2) {
      s.nextHandAt = null;
      return;
    }
    const after = seated.find((p) => p.seat > s.button) ?? seated[0]!;
    s.button = after.seat;
    const deck = shuffle(this.random);
    s.handNo++;
    s.nextHandAt = null;
    const ante = t ? t.config.levels[t.level]!.ante : 0;
    s.hand = startHand(s.handNo, seated, s.button, s.smallBlind, s.bigBlind, deck, now, ante);
    if (t) {
      t.handsInLevel++;
      for (const p of seated) t.hands[p.userId] = (t.hands[p.userId] ?? 0) + 1;
    }
    this.progress(now);
  }

  /** In a started tournament nobody waits for a player who sat out: their turns are played at once. */
  private progress(now: number): void {
    const h = this.state.hand;
    if (h && this.started()) {
      while (!h.result && h.toAct !== null && this.state.members[h.players[h.toAct]!.userId]!.sittingOut) {
        timeout(h, now);
      }
    }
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
    const t = this.started();
    if (t) this.eliminate(t, h, now);
  }

  private eliminate(t: Tournament, h: HandState, now: number): void {
    const s = this.state;
    const busted = h.players.filter((p) => p.stack === 0).map((p) => ({ userId: p.userId, start: p.start }));
    const alive = t.entrants.filter((id) => s.members[id]!.chips > 0);
    const places = placesFor(busted, alive.length);
    for (const b of busted) {
      const m = s.members[b.userId]!;
      if (m.seat !== null) s.seats[m.seat] = null;
      m.seat = null;
      m.sittingOut = false;
      m.missed = 0;
      t.standings.push({
        place: places.get(b.userId)!,
        userId: b.userId,
        hands: t.hands[b.userId] ?? 0,
        bustedAt: now,
        handId: h.id,
      });
    }
    t.standings.sort((a, b) => a.place - b.place);
    if (alive.length > 1) return;
    const winner = alive[0]!;
    t.standings.unshift({ place: 1, userId: winner, hands: t.hands[winner] ?? 0, bustedAt: null, handId: null });
    t.status = 'finished';
    t.finishedAt = now;
    t.levelEndsAt = null;
    t.levelLeftMs = null;
    s.running = false;
    s.nextHandAt = null;
  }
}
