import type { Variant } from '../../src/engine/variants.ts';

/** Wire types of the game server, as in server/PROTOCOL.md. Cards are codes like `Ah`, `Tc`. */

export type Street = 'preflop' | 'flop' | 'turn' | 'river';
export type ActionKind = 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'allin';

export interface SeatView {
  portrait?: number;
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
  /** Milliseconds left in the time bank; while the bank runs, what it was when it started. */
  timeBank: number;
  straddle: boolean;
  /** Missed a big blind while sitting out: posts it on the first hand back. */
  owesBlind: boolean;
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
  action: ActionKind | 'sb' | 'bb' | 'straddle' | 'post' | 'bomb';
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
  /** The turn or the run-it-twice vote ends at this time; null while paused. */
  deadline: number | null;
  /** The player to act is on the time bank, and the deadline includes it. */
  timeBank: boolean;
  pausedLeft: number | null;
  straddleSeat: number | null;
  /** During the run-it-twice vote: every live player's answer, null until given. */
  runItTwice: Record<string, boolean | null> | null;
  actions: LoggedAction[];
}

export interface PotView {
  amount: number;
  eligible: string[];
  winners: string[];
}

export interface LastHandView {
  replay?: {
    players: { seat: number; userId: string; ante: number }[];
    actions: LoggedAction[];
  };
  id: number;
  board: string[];
  byFold: boolean;
  pots: PotView[];
  delta: Record<string, number>;
  /** Category only when both cards and a full board are known. */
  shown: Record<string, { cards: string[]; category: number | null }>;
  /** The board run twice: each run with its half of every pot. */
  runs: RunView[] | null;
  /** Online players the next hand still waits for to show or muck. */
  deciding?: string[];
}

export interface RunView {
  board: string[];
  pots: { amount: number; winners: string[] }[];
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
  /** I folded in the last hand and it ended before the river. */
  canRabbit: boolean;
  /** The board cards that would have come, sent to me alone after I asked. */
  rabbit: string[] | null;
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
  /** Past nextHandAt the table waits for `lastHand.deciding`, but not beyond this. */
  waitUntil?: number | null;
  issued: Issued[];
  rules: { straddle: boolean; runItTwice: boolean };
  groupLink: string | null;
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

export interface ChatLine {
  id: number;
  userId: string;
  name: string;
  text: string;
  /** Quick phrase id, null for free text. */
  phrase: string | null;
  at: number;
}

export type TalkFrame =
  | { t: 'chat'; lines: ChatLine[] }
  | { t: 'reaction'; from: string; emoji: string; at: number }
  | { t: 'throw'; from: string; to: string; item: string; at: number };

export type ServerFrame =
  | { t: 'voice'; from: string; data: string }
  | { t: 'welcome'; userId: string; name: string }
  | { t: 'state'; table: TableView }
  | { t: 'error'; code: string }
  | { t: 'pong' }
  | { t: 'kicked' }
  | TalkFrame;

export type ClientFrame =
  | { t: 'hello'; initData: string }
  | { t: 'ping' }
  | { t: 'portrait'; index: number }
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
  | { t: 'runTwice'; agree: boolean }
  | { t: 'show'; cards: number[] }
  | { t: 'muck' }
  | { t: 'rabbit' }
  | { t: 'straddle'; on: boolean }
  | { t: 'rules'; straddle?: boolean; runItTwice?: boolean }
  | { t: 'group'; link: string | null }
  | { t: 'kick'; userId: string }
  | { t: 'take'; userId: string; amount: number }
  | { t: 'visible'; on: boolean }
  | { t: 'voice'; format: string; data: string }
  | { t: 'chat'; text: string }
  | { t: 'phrase'; id: string }
  | { t: 'react'; emoji: string }
  | { t: 'throw'; item: string; to: string }
  | { t: 'rematch'; table: string }
  | { t: 'bomb'; next?: boolean; every?: number | null; blinds?: number };

export const MAX_SEATS = 9;
export const TURN_MS = 30_000;
export const UNAUTHORIZED_CLOSE = 4001;
export const KICKED_CLOSE = 4002;
/** Kicked from a hand still in progress, then tried to come back before it ended. */
export const KICKED_HAND_CLOSE = 4003;
export const VOTE_MS = 10_000;

const ID_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
const ID_RE = new RegExp(`^[${ID_ALPHABET}]{10}$`);
export const isTableId = (s: string): boolean => ID_RE.test(s);

function isLine(x: unknown): x is ChatLine {
  if (!x || typeof x !== 'object') return false;
  const l = x as Record<string, unknown>;
  return typeof l.id === 'number' && typeof l.userId === 'string' && typeof l.name === 'string' && typeof l.text === 'string';
}

import { validVoice } from '../../server/src/voice.ts';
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
    case 'kicked':
      return { t: 'kicked' };
    case 'voice':
      return typeof m.from === 'string' && validVoice(m.format, m.data) ? { t: 'voice', from: m.from, data: m.data } : null;
    case 'chat':
      return Array.isArray(m.lines) ? { t: 'chat', lines: m.lines.filter(isLine).map((l) => ({ ...l, phrase: typeof l.phrase === 'string' ? l.phrase : null })) } : null;
    case 'reaction':
      return typeof m.from === 'string' && typeof m.emoji === 'string' ? { t: 'reaction', from: m.from, emoji: m.emoji, at: Number(m.at) || 0 } : null;
    case 'throw':
      return typeof m.from === 'string' && typeof m.to === 'string' && typeof m.item === 'string'
        ? { t: 'throw', from: m.from, to: m.to, item: m.item, at: Number(m.at) || 0 }
        : null;
    default:
      return null;
  }
}
