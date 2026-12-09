import type { Variant } from '../../src/engine/variants.ts';

/** Wire types of the game server, as in server/PROTOCOL.md. Cards are codes like `Ah`, `Tc`. */

export type Street = 'preflop' | 'flop' | 'turn' | 'river';
export type ActionKind = 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'allin';

export interface SeatView {
  userId: string;
  name: string;
  /** Telegram profile photo, null when there is none. */
  photo: string | null;
  chips: number;
  online: boolean;
  sittingOut: boolean;
  inHand: boolean;
  folded: boolean;
  allIn: boolean;
  bet: number;
}

export interface MemberView {
  userId: string;
  name: string;
  chips: number;
  seat: number | null;
  online: boolean;
}

export interface LoggedAction {
  seat: number;
  street: Street;
  action: ActionKind | 'sb' | 'bb' | 'bomb';
  to: number;
  auto?: true;
}

export interface HandView {
  id: number;
  street: Street;
  button: number;
  sbSeat: number;
  bbSeat: number;
  /** Bomb pot: what each player put in before the flop. */
  bomb?: number | null;
  board: string[];
  pot: number;
  currentBet: number;
  toActSeat: number | null;
  deadline: number | null;
  actions: LoggedAction[];
}

export interface PotView {
  amount: number;
  eligible: string[];
  winners: string[];
}

export interface LastHandView {
  id: number;
  board: string[];
  byFold: boolean;
  pots: PotView[];
  delta: Record<string, number>;
  shown: Record<string, { cards: string[]; category: number }>;
}

export interface Legal {
  canCheck: boolean;
  toCall: number;
  canRaise: boolean;
  minRaiseTo: number;
  maxRaiseTo: number;
}

export interface YouView {
  userId: string;
  isCreator: boolean;
  seat: number | null;
  chips: number;
  hole: string[] | null;
  legal: Legal | null;
  /** Set by the client for a player who went out: the seat their view stays turned to. */
  lookout?: number;
}

export interface Issued {
  to: string;
  amount: number;
  at: number;
}

export interface Level {
  small: number;
  big: number;
  ante: number;
}

export interface StandingView {
  place: number;
  userId: string;
  name: string;
  photo: string | null;
  hands: number;
  /** Null for the winner. */
  bustedAt: number | null;
  handId: number | null;
}

export interface TournamentView {
  status: 'registering' | 'running' | 'paused' | 'finished';
  startingStack: number;
  levels: Level[];
  levelMinutes: number | null;
  levelHands: number | null;
  lateRegLevels: number;
  registrationOpen: boolean;
  /** Index in `levels` of the blinds for the next hand. */
  level: number;
  levelEndsAt: number | null;
  levelLeftMs: number | null;
  levelHandsLeft: number | null;
  entrants: number;
  playersLeft: number;
  startedAt: number | null;
  finishedAt: number | null;
  /** By place, from the top: busted players as they go out, the winner first at the end. */
  standings: StandingView[];
  next: { table: string; by: string } | null;
}

export interface BombView {
  every: number | null;
  blinds: number;
  marked: boolean;
  /** Hands before the next bomb pot, 0 = the next one; null when none is coming. */
  handsLeft: number | null;
}

export interface TableView {
  id: string;
  mode: 'cash' | 'tournament';
  variant?: Variant;
  limit?: 'no-limit' | 'pot-limit';
  bomb?: BombView;
  creatorId: string;
  smallBlind: number;
  bigBlind: number;
  helper: boolean;
  running: boolean;
  seats: (SeatView | null)[];
  members: MemberView[];
  hand: HandView | null;
  lastHand: LastHandView | null;
  nextHandAt: number | null;
  issued: Issued[];
  tournament: TournamentView | null;
  you: YouView;
}

export interface TableInfo {
  id: string;
  mode: 'cash' | 'tournament';
  variant?: Variant;
  smallBlind: number;
  bigBlind: number;
  seated: number;
  maxSeats: number;
}

export type ServerFrame =
  | { t: 'welcome'; userId: string; name: string }
  | { t: 'state'; table: TableView }
  | { t: 'error'; code: string }
  | { t: 'pong' };

export type ClientFrame =
  | { t: 'hello'; initData: string }
  | { t: 'ping' }
  | { t: 'sit'; seat: number }
  | { t: 'leave' }
  | { t: 'sitOut' }
  | { t: 'sitIn' }
  | { t: 'act'; action: ActionKind; amount?: number }
  | { t: 'start' }
  | { t: 'pause' }
  | { t: 'issue'; userId: string; amount: number }
  | { t: 'blinds'; small: number; big: number }
  | { t: 'helper'; on: boolean }
  | { t: 'rematch'; table: string }
  | { t: 'bomb'; next?: boolean; every?: number | null; blinds?: number };

export const MAX_SEATS = 9;
export const TURN_MS = 30_000;
export const UNAUTHORIZED_CLOSE = 4001;

const ID_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
const ID_RE = new RegExp(`^[${ID_ALPHABET}]{10}$`);
export const isTableId = (s: string): boolean => ID_RE.test(s);

export function parseFrame(raw: unknown): ServerFrame | null {
  if (typeof raw !== 'string') return null;
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!msg || typeof msg !== 'object') return null;
  const m = msg as Record<string, unknown>;
  switch (m.t) {
    case 'welcome':
      return typeof m.userId === 'string' ? { t: 'welcome', userId: m.userId, name: String(m.name ?? '') } : null;
    case 'state':
      return m.table && typeof m.table === 'object' ? { t: 'state', table: m.table as TableView } : null;
    case 'error':
      return typeof m.code === 'string' ? { t: 'error', code: m.code } : null;
    case 'pong':
      return { t: 'pong' };
    default:
      return null;
  }
}
