import type { Card } from '../src/engine/cards.ts';
import { HISTORY_LIMIT, isCards, isEntry, parseHistory, type Entry, type Tone } from './history.ts';

/** Since slice 7 everything kept on the phone lives under one versioned key. */
export const STORE_KEY = 'poker-odds:data';
/** Slice 4–6 kept a bare array of history entries here; it is read once to migrate and left as is. */
export const LEGACY_HISTORY_KEY = 'poker-odds:history';
export const STORE_VERSION = 2;

/** A hand this long after the evening's last one starts a new evening. */
export const EVENING_GAP = 6 * 60 * 60 * 1000;
export const EVENINGS_LIMIT = 30;
export const EVENING_HANDS_LIMIT = 500;

export type Move = 'fold' | 'call' | 'allin';
export type Outcome = 'win' | 'lose' | 'split';
export const SHARES = [1 / 2, 1 / 3, 1 / 4] as const;

/** Sergey's decision in a hand, with the verdict and equity on the screen when he marked it. */
export interface Mark {
  move: Move;
  at: number;
  tone: Tone;
  equity: number;
  /** All-in only: the pot he played for, in chips, and how it ended. */
  pot?: number;
  outcome?: Outcome;
  /** His part of a split pot; ½ when not given. */
  share?: number;
  hero?: Card[];
  board?: Card[];
}

export interface Hand {
  id: string;
  /** When the hand was first counted. */
  at: number;
  /** Latest verdict of the hand. */
  tone: Tone;
  mark?: Mark;
}

export interface Evening {
  id: string;
  start: number;
  /** Oldest first. */
  hands: Hand[];
}

export interface Store {
  v: typeof STORE_VERSION;
  history: Entry[];
  /** Newest first; the first one is the current evening. */
  evenings: Evening[];
}

export const emptyStore = (): Store => ({ v: STORE_VERSION, history: [], evenings: [] });

export const lastActivity = (e: Evening): number => e.hands.reduce((m, h) => Math.max(m, h.at), e.start);

export function findHand(evenings: readonly Evening[], id: string): Hand | null {
  for (const e of evenings) for (const h of e.hands) if (h.id === id) return h;
  return null;
}

const mapHand = (evenings: readonly Evening[], id: string, f: (h: Hand) => Hand): Evening[] =>
  evenings.map((e) => (e.hands.some((h) => h.id === id) ? { ...e, hands: e.hands.map((h) => (h.id === id ? f(h) : h)) } : e));

/**
 * Counts a hand once, into the current evening, or into a new one when the current evening has been
 * quiet for EVENING_GAP or more. A hand counted before stays in its evening and only takes the new verdict.
 */
export function countHand(evenings: readonly Evening[], hand: { id: string; at: number; tone: Tone }): Evening[] {
  if (findHand(evenings, hand.id)) return mapHand(evenings, hand.id, (h) => ({ ...h, tone: hand.tone }));
  const h: Hand = { id: hand.id, at: hand.at, tone: hand.tone };
  const [current, ...rest] = evenings;
  if (current && hand.at - lastActivity(current) < EVENING_GAP) {
    return [{ ...current, hands: [...current.hands, h].slice(-EVENING_HANDS_LIMIT) }, ...rest];
  }
  if (current && !current.hands.length) return [{ ...current, start: hand.at, hands: [h] }, ...rest];
  return [{ id: `e${hand.at.toString(36)}`, start: hand.at, hands: [h] }, ...evenings].slice(0, EVENINGS_LIMIT);
}

/** «Новый вечер»: an empty current evening is restarted instead of piling up empty ones. */
export function newEvening(evenings: readonly Evening[], at: number): Evening[] {
  const [current, ...rest] = evenings;
  if (current && !current.hands.length) return [{ ...current, start: at }, ...rest];
  return [{ id: `e${at.toString(36)}`, start: at, hands: [] }, ...evenings].slice(0, EVENINGS_LIMIT);
}

export function setMark(evenings: readonly Evening[], id: string, mark: Mark | null): Evening[] {
  return mapHand(evenings, id, (h) => {
    const { mark: _old, ...rest } = h;
    return mark ? { ...rest, mark } : rest;
  });
}

/** Chips the all-in brought back, or null when the pot or the result was not entered. */
export function chipsWon(m: Mark): number | null {
  if (m.move !== 'allin' || m.pot === undefined || m.outcome === undefined) return null;
  return m.outcome === 'win' ? m.pot : m.outcome === 'lose' ? 0 : m.pot * (m.share ?? 1 / 2);
}

/** Whether the decision matched the verdict: call on «Колл», fold on «Фолд». Null when there was no such verdict. */
export function followed(m: Mark): boolean | null {
  if (m.tone === 'go') return m.move !== 'fold';
  if (m.tone === 'no') return m.move === 'fold';
  return null;
}

export interface Luck {
  /** All-ins marked. */
  allins: number;
  /** Those with a pot and a result: the only ones that count. */
  counted: number;
  won: number;
  /** Σ equity × pot over the counted ones. */
  expected: number;
  /** won − expected: chips above (+) or below (−) what the equity promised. */
  diff: number;
}

export interface EveningStats {
  hands: number;
  marked: number;
  folds: number;
  calls: number;
  allins: number;
  /** Marks made on a «Колл» or «Фолд» verdict, and how many of them followed it. */
  followable: number;
  followed: number;
  luck: Luck;
}

export function eveningStats(e: Evening): EveningStats {
  const s: EveningStats = {
    hands: e.hands.length,
    marked: 0,
    folds: 0,
    calls: 0,
    allins: 0,
    followable: 0,
    followed: 0,
    luck: { allins: 0, counted: 0, won: 0, expected: 0, diff: 0 },
  };
  for (const { mark: m } of e.hands) {
    if (!m) continue;
    s.marked++;
    if (m.move === 'fold') s.folds++;
    else if (m.move === 'call') s.calls++;
    else s.allins++;
    const f = followed(m);
    if (f !== null) {
      s.followable++;
      if (f) s.followed++;
    }
    if (m.move !== 'allin') continue;
    s.luck.allins++;
    const won = chipsWon(m);
    if (won === null) continue;
    s.luck.counted++;
    s.luck.won += won;
    s.luck.expected += m.equity * m.pot!;
  }
  s.luck.diff = s.luck.won - s.luck.expected;
  return s;
}

const plural = (n: number, one: string, few: string, many: string): string => {
  const t = Math.abs(n) % 100;
  const u = t % 10;
  return t >= 11 && t <= 14 ? many : u === 1 ? one : u >= 2 && u <= 4 ? few : many;
};

export const chipsWord = (n: number): string => plural(n, 'фишка', 'фишки', 'фишек');
export const handsWord = (n: number): string => `${n} ${plural(n, 'раздача', 'раздачи', 'раздач')}`;
export const allinsWord = (n: number): string => `${n} ${plural(n, 'ва-банк', 'ва-банка', 'ва-банков')}`;

/** «+340 фишек выше ожидания», «−120 фишек ниже ожидания», «ровно по ожиданию». */
export function luckLine(diff: number): string {
  const n = Math.round(diff);
  if (n === 0) return 'ровно по ожиданию';
  return `${n > 0 ? '+' : '−'}${Math.abs(n)} ${chipsWord(n)} ${n > 0 ? 'выше' : 'ниже'} ожидания`;
}

/* ---------- storage ---------- */

const isTone = (x: unknown): x is Tone => x === 'go' || x === 'edge' || x === 'no' || x === 'nb';
const isTime = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;

function isMark(x: unknown): x is Mark {
  if (typeof x !== 'object' || x === null) return false;
  const m = x as Record<string, unknown>;
  return (
    (m.move === 'fold' || m.move === 'call' || m.move === 'allin') &&
    isTime(m.at) &&
    isTone(m.tone) &&
    typeof m.equity === 'number' &&
    m.equity >= 0 &&
    m.equity <= 1 &&
    (m.pot === undefined || (typeof m.pot === 'number' && Number.isFinite(m.pot) && m.pot >= 0)) &&
    (m.outcome === undefined || m.outcome === 'win' || m.outcome === 'lose' || m.outcome === 'split') &&
    (m.share === undefined || (typeof m.share === 'number' && m.share > 0 && m.share <= 1)) &&
    (m.hero === undefined || isCards(m.hero, 2)) &&
    (m.board === undefined || isCards(m.board, 5))
  );
}

function isHand(x: unknown): x is Hand {
  if (typeof x !== 'object' || x === null) return false;
  const h = x as Record<string, unknown>;
  return typeof h.id === 'string' && isTime(h.at) && isTone(h.tone) && (h.mark === undefined || isMark(h.mark));
}

function readEvening(x: unknown): Evening | null {
  if (typeof x !== 'object' || x === null) return null;
  const e = x as Record<string, unknown>;
  if (typeof e.id !== 'string' || !isTime(e.start) || !Array.isArray(e.hands)) return null;
  return { id: e.id, start: e.start, hands: e.hands.filter(isHand).slice(-EVENING_HANDS_LIMIT) };
}

/** A stored v2 document, malformed rows dropped; null when it is not one. */
export function parseStore(raw: string | null): Store | null {
  if (!raw) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null || (data as { v?: unknown }).v !== STORE_VERSION) return null;
  const { history, evenings } = data as Record<string, unknown>;
  return {
    v: STORE_VERSION,
    history: Array.isArray(history) ? history.filter(isEntry).slice(0, HISTORY_LIMIT) : [],
    evenings: Array.isArray(evenings)
      ? evenings
          .map(readEvening)
          .filter((e): e is Evening => e !== null)
          .slice(0, EVENINGS_LIMIT)
      : [],
  };
}

/** v1 → v2: the old history stays as it was, and its hands are counted into evenings by the same 6-hour rule. */
export function migrate(legacy: string | null): Store {
  const history = parseHistory(legacy);
  const evenings = [...history]
    .sort((a, b) => a.at - b.at)
    .reduce<Evening[]>((list, e) => countHand(list, { id: e.id, at: e.at, tone: e.tone }), []);
  return { v: STORE_VERSION, history, evenings };
}

export const loadStore = (read: (key: string) => string | null): Store =>
  parseStore(read(STORE_KEY)) ?? migrate(read(LEGACY_HISTORY_KEY));
