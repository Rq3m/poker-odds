import { STREETS, type Actions } from '../src/engine/actions.ts';
import { BORDERLINE, pct, type Analysis } from '../src/engine/analyze.ts';
import { DECK_SIZE, type Card } from '../src/engine/cards.ts';
import { MAX_OPPONENTS } from '../src/engine/parser.ts';
import type { Style } from '../src/engine/ranges.ts';

export type Tone = 'go' | 'edge' | 'no' | 'nb';

export interface Verdict {
  tone: Tone;
  word: string;
  lines: string[];
  strong: boolean;
}

/** A call this far above the needed equity counts as a strong spot for the celebration effect. */
export const STRONG_MARGIN = 0.2;
/** Equity at least this many times the fair share is the engine's «Сильная рука». */
export const STRONG_RATIO = 1.6;

const pp = (x: number) => `${(Math.abs(x) * 100).toFixed(1)} п.п.`;

export function verdictOf(a: Analysis): Verdict {
  const odds = a.potOdds;
  if (odds) {
    const need = `нужно ${pct(odds.required)}`;
    if (Math.abs(odds.margin) < BORDERLINE) {
      return { tone: 'edge', word: 'На грани', lines: [need, `${odds.margin >= 0 ? 'выше' : 'ниже'} на ${pp(odds.margin)}`], strong: false };
    }
    return odds.profitable
      ? { tone: 'go', word: 'Колл', lines: [need, `запас ${pp(odds.margin)}`], strong: odds.margin >= STRONG_MARGIN }
      : { tone: 'no', word: 'Фолд', lines: [need, `не хватает ${pp(odds.margin)}`], strong: false };
  }
  const cut = a.hint.indexOf(': ');
  const word = cut === -1 ? a.hint : a.hint.slice(0, cut);
  const rest = cut === -1 ? '' : a.hint.slice(cut + 2).replace(' — ', ' ');
  const fair = 1 / (a.query.opponents + 1);
  return { tone: 'nb', word, lines: rest ? [rest] : [], strong: a.equity.equity / fair >= STRONG_RATIO };
}

/** Short verdict for a history row: «Средняя рука» → «Средняя». */
export const shortWord = (word: string): string => word.replace(/ рука$/, '');

export interface Entry {
  id: string;
  at: number;
  mode: 'random' | 'versus';
  hero: Card[];
  villain: Card[];
  board: Card[];
  dead: Card[];
  opponents: number;
  style: Style;
  pot: string;
  bet: string;
  /** Villain actions by street; absent in entries saved before slice 6. */
  actions?: Actions;
  equity: number;
  tone: Tone;
  word: string;
}

const MOVES = { check: 'чек', bet: 'ставка', raise: 'рейз' } as const;

/** «ставка → чек»: the marked actions in street order. */
export const movesLabel = (actions: Actions): string =>
  STREETS.flatMap((st) => (actions[st] ? [MOVES[actions[st]]] : [])).join(' → ');

const isActions = (x: unknown): x is Actions =>
  typeof x === 'object' &&
  x !== null &&
  !Array.isArray(x) &&
  Object.entries(x).every(([k, v]) => (STREETS as readonly string[]).includes(k) && typeof v === 'string' && Object.hasOwn(MOVES, v));

export const HISTORY_LIMIT = 20;

/** Puts the entry first (replacing an older copy of the same hand) and keeps the newest HISTORY_LIMIT. */
export function upsert(list: readonly Entry[], entry: Entry): Entry[] {
  return [entry, ...list.filter((e) => e.id !== entry.id)].slice(0, HISTORY_LIMIT);
}

export const isCards = (x: unknown, max: number): x is Card[] =>
  Array.isArray(x) && x.length <= max && x.every((c) => Number.isInteger(c) && c >= 0 && c < DECK_SIZE);

export function isEntry(x: unknown): x is Entry {
  if (typeof x !== 'object' || x === null) return false;
  const e = x as Record<string, unknown>;
  return (
    typeof e.id === 'string' &&
    typeof e.at === 'number' &&
    (e.mode === 'random' || e.mode === 'versus') &&
    isCards(e.hero, 2) &&
    e.hero.length === 2 &&
    isCards(e.villain, 2) &&
    isCards(e.board, 5) &&
    isCards(e.dead, DECK_SIZE) &&
    Number.isInteger(e.opponents) &&
    (e.opponents as number) >= 1 &&
    (e.opponents as number) <= MAX_OPPONENTS &&
    (e.style === 'tight' || e.style === 'normal' || e.style === 'loose' || e.style === 'any') &&
    typeof e.pot === 'string' &&
    typeof e.bet === 'string' &&
    (e.actions === undefined || isActions(e.actions)) &&
    typeof e.equity === 'number' &&
    (e.tone === 'go' || e.tone === 'edge' || e.tone === 'no' || e.tone === 'nb') &&
    typeof e.word === 'string'
  );
}

/** Reads stored history; anything malformed is dropped instead of breaking the app. */
export function parseHistory(raw: string | null): Entry[] {
  if (!raw) return [];
  try {
    const data: unknown = JSON.parse(raw);
    return Array.isArray(data) ? data.filter(isEntry).slice(0, HISTORY_LIMIT) : [];
  } catch {
    return [];
  }
}
