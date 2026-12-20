import { shuffle } from './deal.ts';
import { GameError } from './errors.ts';
import { act, foldOut, startHand, timeout, vote, type ActionKind, type HandResult, type HandState } from './hand.ts';
import { isTableId, type Random } from './random.ts';
import type { ChatLine } from './talk.ts';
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
import { evaluateHand, VARIANTS, type Variant } from '../../src/engine/variants.ts';

export { MAX_BLIND };

export const MAX_SEATS = 9;
export const MAX_MEMBERS = 40;
export const HAND_PAUSE_MS = 10_000;
export const HAND_WAIT_MS = 15_000;
export const MAX_MISSED = 2;
export const MAX_ISSUE = 1_000_000_000;
export const TIME_BANK_MS = 60_000;
export const BANK_REFILL_MS = 5_000;
export const NOTIFY_GAP_MS = 3 * 60_000;
export const MAX_BOMB_EVERY = 100;
export const MAX_BOMB_BLINDS = 20;
const ISSUED_KEPT = 30;
const GROUP_LINK = /^https:\/\/t\.me\/[A-Za-z0-9_+\/-]{1,128}$/;

export interface Member {
  portrait?: number;
  id: string;
  name: string;
  photo?: string;
  chips: number;
  seat: number | null;
  sittingOut: boolean;
  leaving: boolean;
  missed: number;
  bank: number;
  owes: boolean;
  straddle: boolean;
  kicked: boolean;
}

export interface Rules {
  straddle: boolean;
  runItTwice: boolean;
}

export interface BombPot {
  every: number | null;
  blinds: number;
  marked: boolean;
  dealt: number;
}

export interface Issued {
  to: string;
  amount: number;
  at: number;
}

export interface LastHand extends HandResult {
  replay?: {
    players: { seat: number; userId: string; ante: number }[];
    actions: HandState['log'];
  };
  id: number;
  board: Card[];
  delta: Record<string, number>;
  holes: Record<string, Card[]>;
  folded: string[];
  rabbit: Card[];
  rabbitFor: string[];
  /** Players who reached the end with cards nobody saw and have not chosen yet to show or muck. */
  deciding: string[];
}

export interface TableState {
  id: string;
  creatorId: string;
  createdAt: number;
  variant: Variant;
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
  /** Past nextHandAt the next hand still waits for `lastHand.deciding`, but not beyond this. */
  waitUntil: number | null;
  lastHand: LastHand | null;
  issued: Issued[];
  tournament?: Tournament;
  rules: Rules;
  bomb: BombPot;
  groupLink: string | null;
  chat: ChatLine[];
  notified: Record<string, number>;
}

export interface CreateOptions {
  id: string;
  creatorId: string;
  creatorName: string;
  variant?: Variant;
  smallBlind: number;
  bigBlind: number;
  now: number;
  tournament?: TournamentConfig;
}

const inRange = (x: unknown, min: number, max: number): x is number =>
  Number.isSafeInteger(x) && (x as number) >= min && (x as number) <= max;

const blind = (x: unknown): x is number => inRange(x, 1, MAX_BLIND);

export const isVariant = (x: unknown): x is Variant => typeof x === 'string' && Object.hasOwn(VARIANTS, x);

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
    variant: o.variant ?? 'holdem',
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
    waitUntil: null,
    lastHand: null,
    issued: [],
    ...(o.tournament && { tournament: newTournament(o.tournament) }),
    rules: { straddle: false, runItTwice: !o.tournament },
    bomb: newBomb(),
    groupLink: null,
    chat: [],
    notified: {},
  };
}

const newBomb = (): BombPot => ({ every: null, blinds: 2, marked: false, dealt: 0 });

/** Hands to go before the next bomb pot, 0 = the next hand; null when none is due. */
export function bombIn(b: BombPot): number | null {
  if (b.marked) return 0;
  return b.every === null ? null : Math.max(0, b.every - b.dealt - 1);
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
  bank: TIME_BANK_MS,
  owes: false,
  straddle: false,
  kicked: false,
});

/** Fills in what tables saved by an older version of the server lack. */
export function restore(s: TableState): TableState {
  s.variant ??= 'holdem';
  s.rules ??= { straddle: false, runItTwice: !s.tournament };
  s.bomb ??= newBomb();
  s.groupLink ??= null;
  s.chat ??= [];
  s.notified ??= {};
  s.waitUntil ??= null;
  for (const m of Object.values(s.members)) {
    m.bank ??= TIME_BANK_MS;
    m.owes ??= false;
    m.straddle ??= false;
    m.kicked ??= false;
  }
  const h = s.hand;
  if (h) {
    h.variant ??= 'holdem';
    h.potLimit ??= false;
    h.bomb ??= null;
    h.straddleSeat ??= null;
    h.spare ??= [];
    h.aggressor ??= null;
    h.bankFrom ??= null;
    h.pausedAt ??= null;
    h.offerTwice ??= false;
    h.votes ??= null;
  }
  const l = s.lastHand;
  if (l) {
    l.runs ??= null;
    l.holes ??= {};
    l.folded ??= [];
    l.rabbit ??= [];
    l.rabbitFor ??= [];
    l.deciding ??= [];
  }
  return s;
}

/** Who the next hand still waits for to show or muck; without `online`, everyone who has not chosen. */
export function waitingFor(s: TableState, online?: ReadonlySet<string>): string[] {
  if (!s.running || s.hand || s.waitUntil === null || !s.lastHand) return [];
  return s.lastHand.deciding.filter((id) => s.members[id] && (!online || online.has(id)));
}

export class Table {
  readonly finished: HandState[] = [];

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
    if (m?.kicked) throw new GameError('kicked');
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
    m.owes = false;
    this.maybeStart(now);
  }

  leave(userId: string, now: number): void {
    const t = this.started();
    const m = this.member(userId);
    if (m.seat === null) throw new GameError('not_seated');
    if (t) {
      m.sittingOut = true;
      this.fold(userId, now);
      this.progress(now);
      return;
    }
    if (this.inHand(userId)) {
      m.leaving = true;
      this.fold(userId, now);
      this.progress(now);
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
    if (h.pausedAt !== null) throw new GameError('paused');
    const bankFrom = h.bankFrom;
    act(h, userId, kind, amount, now);
    const m = this.member(userId);
    m.missed = 0;
    if (bankFrom !== null) m.bank = Math.max(0, m.bank - (now - bankFrom));
    this.progress(now);
  }

  vote(userId: string, agree: unknown, now: number): void {
    this.open();
    const h = this.state.hand;
    if (!h) throw new GameError('no_hand');
    if (typeof agree !== 'boolean') throw new GameError('bad_value');
    vote(h, userId, agree);
    this.progress(now);
  }

  show(userId: string, which: unknown, now: number, online?: ReadonlySet<string>): void {
    const last = this.state.lastHand;
    if (!last) throw new GameError('no_hand');
    const hole = last.holes[userId];
    if (!hole) throw new GameError('not_in_hand');
    if (
      !Array.isArray(which) ||
      which.length < 1 ||
      which.length > hole.length ||
      new Set(which).size !== which.length ||
      !which.every((i) => Number.isInteger(i) && i >= 0 && i < hole.length)
    ) {
      throw new GameError('bad_value');
    }
    const shown = new Set([...(last.shown[userId] ?? []), ...which.map((i: number) => hole[i]!)]);
    last.shown[userId] = hole.filter((c) => shown.has(c));
    if (shown.size === hole.length && last.board.length === 5) {
      last.values[userId] ??= evaluateHand(this.state.variant, hole, last.board);
    }
    this.decided(userId, now, online);
  }

  muck(userId: string, now: number, online?: ReadonlySet<string>): void {
    const last = this.state.lastHand;
    if (!last) throw new GameError('no_hand');
    if (!last.holes[userId]) throw new GameError('not_in_hand');
    this.decided(userId, now, online);
  }

  private decided(userId: string, now: number, online?: ReadonlySet<string>): void {
    const last = this.state.lastHand!;
    if (!last.deciding.includes(userId)) return;
    last.deciding = last.deciding.filter((id) => id !== userId);
    this.maybeStart(now, online);
  }


  rabbit(userId: string): void {
    const last = this.state.lastHand;
    if (!last) throw new GameError('no_hand');
    if (!last.folded.includes(userId)) throw new GameError('not_folded');
    if (last.rabbit.length === 0) throw new GameError('no_rabbit');
    if (!last.rabbitFor.includes(userId)) last.rabbitFor.push(userId);
  }

  setStraddle(userId: string, on: unknown): void {
    this.open();
    const m = this.member(userId);
    if (typeof on !== 'boolean') throw new GameError('bad_value');
    if (m.seat === null) throw new GameError('not_seated');
    if (on && !this.state.rules.straddle) throw new GameError('straddle_off');
    m.straddle = on;
  }

  setRules(by: string, rules: { straddle?: unknown; runItTwice?: unknown }): void {
    this.open();
    this.creator(by);
    const values = [rules.straddle, rules.runItTwice].filter((x) => x !== undefined);
    if (!values.length || !values.every((x) => typeof x === 'boolean')) throw new GameError('bad_value');
    const r = this.state.rules;
    if (typeof rules.straddle === 'boolean') r.straddle = rules.straddle;
    if (typeof rules.runItTwice === 'boolean') r.runItTwice = rules.runItTwice;
    if (!r.straddle) for (const m of Object.values(this.state.members)) m.straddle = false;
  }

  setBomb(by: string, o: { next?: unknown; every?: unknown; blinds?: unknown }): void {
    this.cashOnly();
    this.creator(by);
    const { next, every, blinds } = o;
    if (next === undefined && every === undefined && blinds === undefined) throw new GameError('bad_value');
    if (next !== undefined && typeof next !== 'boolean') throw new GameError('bad_value');
    if (every !== undefined && every !== null && !inRange(every, 1, MAX_BOMB_EVERY)) throw new GameError('bad_value');
    if (blinds !== undefined && !inRange(blinds, 1, MAX_BOMB_BLINDS)) throw new GameError('bad_value');
    const b = this.state.bomb;
    if (next !== undefined) b.marked = next;
    if (every !== undefined && every !== b.every) {
      b.every = every as number | null;
      b.dealt = 0;
    }
    if (blinds !== undefined) b.blinds = blinds as number;
  }

  setGroup(by: string, link: unknown): void {
    this.creator(by);
    if (link !== null && (typeof link !== 'string' || !GROUP_LINK.test(link))) throw new GameError('bad_link');
    this.state.groupLink = link;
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
    this.record(to, amount as number, now);
    this.maybeStart(now);
  }

  take(by: string, from: string, amount: unknown, now: number): void {
    this.cashOnly();
    this.creator(by);
    const m = this.member(from);
    if (!Number.isSafeInteger(amount) || (amount as number) < 1) throw new GameError('bad_amount');
    if (this.inHand(from)) throw new GameError('in_hand');
    if ((amount as number) > m.chips) throw new GameError('amount_too_big');
    m.chips -= amount as number;
    this.record(from, -(amount as number), now);
  }

  kick(by: string, userId: string, now: number): void {
    this.open();
    this.creator(by);
    if (userId === by) throw new GameError('bad_value');
    const m = this.member(userId);
    if (m.seat !== null && this.started()) throw new GameError('cash_only');
    if (!this.inHand(userId)) {
      this.remove(m, now);
      return;
    }
    m.leaving = true;
    m.kicked = true;
    this.fold(userId, now);
    this.progress(now);
  }

  turnNotice(visible: ReadonlySet<string>, now: number): string | null {
    const h = this.state.hand;
    if (!h || h.toAct === null || h.pausedAt !== null) return null;
    const id = h.players[h.toAct]!.userId;
    if (visible.has(id) || now - (this.state.notified[id] ?? -Infinity) < NOTIFY_GAP_MS) return null;
    this.state.notified[id] = now;
    return id;
  }

  private record(to: string, amount: number, at: number): void {
    this.state.issued.push({ to, amount, at });
    if (this.state.issued.length > ISSUED_KEPT) this.state.issued.splice(0, this.state.issued.length - ISSUED_KEPT);
  }

  private remove(m: Member, now: number): void {
    if (m.seat !== null) this.state.seats[m.seat] = null;
    if (m.chips > 0 && !this.tournament) this.record(m.id, -m.chips, now);
    delete this.state.members[m.id];
  }

  private fold(userId: string, now: number): void {
    const h = this.state.hand;
    if (!h || !this.inHand(userId)) return;
    if (h.bankFrom !== null && h.players[h.toAct!]!.userId === userId) {
      const m = this.member(userId);
      m.bank = Math.max(0, m.bank - (now - h.bankFrom));
    }
    foldOut(h, userId, now);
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
    const h = this.state.hand;
    if (h && h.pausedAt !== null) {
      const shift = now - h.pausedAt;
      if (h.deadline !== null) h.deadline += shift;
      if (h.bankFrom !== null) h.bankFrom += shift;
      h.pausedAt = null;
    }
    this.state.running = true;
    if (!this.state.hand) {
      this.state.nextHandAt = null;
      this.state.waitUntil = null;
    }
    this.maybeStart(now);
  }

  /** After the end: any entrant points everyone at a new tournament table; the first one stays. */
  rematch(by: string, table: unknown): void {
    const t = this.tournament;
    if (!t) throw new GameError('tournament_only');
    if (t.status !== 'finished') throw new GameError('not_finished');
    if (!t.entrants.includes(by)) throw new GameError('forbidden');
    if (typeof table !== 'string' || !isTableId(table) || table === this.state.id) throw new GameError('bad_value');
    t.next ??= { table, by };
  }

  pause(by: string, now: number): void {
    const t = this.open();
    this.creator(by);
    if (t && this.state.running && t.levelEndsAt !== null) {
      t.levelLeftMs = Math.max(0, t.levelEndsAt - now);
      t.levelEndsAt = null;
    }
    this.state.running = false;
    const h = this.state.hand;
    if (h && h.pausedAt === null) h.pausedAt = now;
  }

  tick(now: number, online: ReadonlySet<string> = new Set()): void {
    if (this.tournament?.status === 'finished') return;
    if (this.state.running) this.levelUp(now);
    const h = this.state.hand;
    if (h && h.pausedAt === null && h.deadline !== null && now >= h.deadline) {
      if (h.votes) {
        timeout(h, now);
        this.progress(now);
        return;
      }
      const m = this.state.members[h.players[h.toAct!]!.userId]!;
      if (h.bankFrom === null && m.bank > 0 && online.has(m.id)) {
        h.bankFrom = h.deadline;
        h.deadline += m.bank;
        return;
      }
      if (h.bankFrom !== null) m.bank = Math.max(0, m.bank - (now - h.bankFrom));
      timeout(h, now);
      m.missed++;
      if (m.missed >= MAX_MISSED) m.sittingOut = true;
      this.progress(now);
      return;
    }
    this.maybeStart(now, online);
  }

  /** `now` tells whether nextHandAt has passed: then the table only waits for a show-or-muck choice. */
  nextWake(now = -Infinity): number | null {
    const s = this.state;
    const between = s.nextHandAt !== null && now >= s.nextHandAt && s.waitUntil !== null ? s.waitUntil : s.nextHandAt;
    const wakes = [s.hand ? (s.hand.pausedAt === null ? s.hand.deadline : null) : s.running ? between : null];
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

  private maybeStart(now: number, online?: ReadonlySet<string>): void {
    const s = this.state;
    if (!s.running || s.hand) return;
    if (s.nextHandAt !== null && now < s.nextHandAt) return;
    if (s.waitUntil !== null && now < s.waitUntil && waitingFor(this.state, online).length) return;
    s.waitUntil = null;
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
    const deck = shuffle(this.random, VARIANTS[s.variant].deck);
    s.handNo++;
    s.nextHandAt = null;
    const bomb = !t && bombIn(s.bomb) === 0;
    if (bomb) {
      s.bomb.marked = false;
      s.bomb.dealt = 0;
    } else s.bomb.dealt++;
    const willing = (key: 'straddle' | 'owes') => seated.filter((p) => s.members[p.userId]![key]).map((p) => p.userId);
    s.hand = startHand(s.handNo, seated, s.button, s.smallBlind, s.bigBlind, deck, now, {
      variant: s.variant,
      ante: t ? t.config.levels[t.level]!.ante : 0,
      ...(bomb && { bomb: s.bomb.blinds * s.bigBlind }),
      straddle: s.rules.straddle ? willing('straddle') : [],
      posting: willing('owes'),
      offerTwice: s.rules.runItTwice,
    });
    for (const p of seated) {
      const m = s.members[p.userId]!;
      m.owes = false;
      m.bank = Math.min(TIME_BANK_MS, m.bank + BANK_REFILL_MS);
    }
    if (t) {
      t.handsInLevel++;
      for (const p of seated) t.hands[p.userId] = (t.hands[p.userId] ?? 0) + 1;
    } else {
      for (const m of Object.values(s.members)) if (m.seat !== null && m.sittingOut && m.chips > 0) m.owes = true;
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
    s.lastHand = {
      replay: {
        players: h.players.map(({ seat, userId, start }) => ({ seat, userId, ante: Math.min(start, h.ante) })),
        actions: h.log.map(({ seat, street, action, to, auto }) => ({ seat, street, action, to, ...(auto && { auto }) })),
      },
      id: h.id,
      board: h.board,
      delta,
      ...h.result,
      holes: Object.fromEntries(h.players.map((p) => [p.userId, p.hole])),
      folded: h.players.filter((p) => p.folded).map((p) => p.userId),
      rabbit: h.rest,
      rabbitFor: [],
      deciding: [],
    };
    s.hand = null;
    s.nextHandAt = now + HAND_PAUSE_MS;
    s.waitUntil = now + HAND_WAIT_MS;
    this.finished.push(h);
    for (const m of Object.values(s.members)) {
      if (m.kicked) {
        this.remove(m, now);
        continue;
      }
      if (m.leaving && m.seat !== null) {
        s.seats[m.seat] = null;
        m.seat = null;
      }
      m.leaving = false;
    }
    const t = this.started();
    if (t) this.eliminate(t, h, now);
    s.lastHand.deciding = h.players
      .filter((p) => !p.folded && s.members[p.userId]?.seat != null)
      .filter((p) => (h.result!.shown[p.userId]?.length ?? 0) < p.hole.length)
      .map((p) => p.userId);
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
    s.waitUntil = null;
  }
}
