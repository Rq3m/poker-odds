import { STREET_CARDS, STREETS, type Action, type Actions } from './actions.ts';
import { BORDERLINE, analyze, rangesFor } from './analyze.ts';
import { DECK_SIZE, type Card } from './cards.ts';
import { RangeExhaustedError, calculateEquity, type EquityResult } from './equity.ts';
import type { Query } from './parser.ts';
import { Sfc32 } from './random.ts';
import { styleRange, type Style } from './ranges.ts';

/** «Угадай эквити» or «колл или фолд» against the pot odds. */
export type TrainerKind = 'equity' | 'call';

export interface TrainerSpot {
  kind: TrainerKind;
  /** A call question always has `pot` (with the villain's bet) and `bet` (the sum to call). */
  query: Query;
}

export interface TrainerQuestion extends TrainerSpot {
  seed: number;
  /** The exact answer, as the main screen would show it for the same spot. */
  equity: EquityResult;
  /** Equity needed to call; null for an equity question. */
  required: number | null;
  /** Spots dealt to get this one (rejected ones included). */
  deals: number;
}

type Weights<T> = readonly (readonly [T, number])[];

const OPPONENTS: Weights<number> = [[1, 35], [2, 30], [3, 20], [4, 15]];
const STYLES: Weights<Exclude<Style, 'any'>> = [['tight', 30], ['normal', 45], ['loose', 25]];
const BOARD_SIZES: Weights<number> = [[0, 15], [3, 40], [4, 30], [5, 15]];
const MOVES: Weights<Action> = [['check', 45], ['bet', 40], ['raise', 15]];
/** Pot before the villain's bet, by board size, in chips (multiples of 5). */
const POT: Record<number, readonly [number, number]> = { 0: [15, 60], 3: [40, 160], 4: [80, 300], 5: [120, 450] };
/** Villain's bet as a share of that pot. */
const BET_SIZES: Weights<number> = [[1 / 3, 20], [1 / 2, 30], [2 / 3, 25], [3 / 4, 10], [1, 10], [3 / 2, 5]];

/** Percent chances of the optional parts of a spot. */
export const TRAINER_ODDS = { dead: 15, actions: 40, call: 45, betWhenCalling: 60 };
/** A spot whose equity is at least TRIVIAL_HIGH or at most TRIVIAL_LOW, or a call this far from the line, is kept only this often (%). */
export const TRIVIAL_KEEP = 10;
export const TRIVIAL_HIGH = 0.95;
export const TRIVIAL_LOW = 0.05;
export const TRIVIAL_MARGIN = 0.25;
export const TRAINER_ATTEMPTS = 60;
const QUICK = { iterations: 20_000, exactLimit: 300_000, seed: 0x7a1e };

function pick<T>(rng: Sfc32, weights: Weights<T>): T {
  let roll = rng.below(weights.reduce((s, [, w]) => s + w, 0));
  for (const [value, w] of weights) {
    if (roll < w) return value;
    roll -= w;
  }
  return weights[weights.length - 1]![0];
}

const chance = (rng: Sfc32, percent: number): boolean => rng.below(100) < percent;

/**
 * One random spot: hero's hand from a loose range (hands people actually play), 1–4 opponents of a
 * style, a street, sometimes known dead cards, sometimes villain actions on the streets already dealt,
 * and for a call question a pot and a bet. No equity is computed here.
 */
export function dealSpot(rng: Sfc32): TrainerSpot {
  const opponents = pick(rng, OPPONENTS);
  const style = pick(rng, STYLES);
  const boardSize = pick(rng, BOARD_SIZES);
  const combos = styleRange('loose').combos;
  const [a, b] = combos[rng.below(combos.length)]!;
  const taken = new Uint8Array(DECK_SIZE);
  taken[a] = taken[b] = 1;
  const draw = (): Card => {
    let c: Card;
    do c = rng.below(DECK_SIZE);
    while (taken[c]);
    taken[c] = 1;
    return c;
  };
  const dead = chance(rng, TRAINER_ODDS.dead) ? Array.from({ length: 1 + rng.below(2) }, draw) : [];
  const board = Array.from({ length: boardSize }, draw);
  const query: Query = { hero: [a, b], board, dead, opponents, style };

  const streets = STREETS.filter((st) => boardSize >= STREET_CARDS[st]);
  const latest = streets[streets.length - 1];
  let actions: Actions | undefined;
  if (latest && chance(rng, TRAINER_ODDS.actions)) {
    actions = {};
    for (const st of streets) actions[st] = pick(rng, MOVES);
    if (!streets.some((st) => actions![st] !== 'check')) actions[latest] = 'bet';
  }

  const kind: TrainerKind = chance(rng, TRAINER_ODDS.call) ? 'call' : 'equity';
  if (kind === 'call') {
    const [lo, hi] = POT[boardSize]!;
    const before = 5 * (lo / 5 + rng.below((hi - lo) / 5 + 1));
    const bet = Math.max(5, 5 * Math.round((before * pick(rng, BET_SIZES)) / 5));
    query.pot = before + bet;
    query.bet = bet;
    if (latest && (actions || chance(rng, TRAINER_ODDS.betWhenCalling)) && actions?.[latest] !== 'raise') {
      actions = { ...actions, [latest]: 'bet' };
    }
  }
  if (actions) query.actions = actions;
  return { kind, query };
}

const quickEquity = (q: Query): number => {
  const { opponentRange, opponentRanges } = rangesFor(q);
  return calculateEquity(
    { hero: q.hero, board: q.board, randomOpponents: q.opponents, opponentRange, opponentRanges, dead: q.dead },
    QUICK,
  ).equity;
};

export const requiredEquity = (q: Query): number | null =>
  q.pot !== undefined && q.bet !== undefined ? q.bet / (q.pot + q.bet) : null;

function trivial(spot: TrainerSpot, equity: number): boolean {
  if (equity >= TRIVIAL_HIGH || equity <= TRIVIAL_LOW) return true;
  const required = requiredEquity(spot.query);
  return required !== null && Math.abs(equity - required) > TRIVIAL_MARGIN;
}

/**
 * A question for the trainer, the same for the same seed. Spots whose villain actions cannot be applied
 * (hero's and dead cards leave the narrowed range no hands) are dealt again; obvious ones (equity ≥ 95%
 * or ≤ 5%, or a call more than 25 pp from the line) only get through TRIVIAL_KEEP% of the time.
 */
export function makeQuestion(seed: number): TrainerQuestion {
  const rng = new Sfc32(seed);
  let fallback: TrainerSpot | null = null;
  for (let deals = 1; deals <= TRAINER_ATTEMPTS; deals++) {
    const spot = dealSpot(rng);
    if (rangesFor(spot.query).note) continue;
    let equity: number;
    try {
      equity = quickEquity(spot.query);
    } catch (e) {
      if (e instanceof RangeExhaustedError) continue;
      throw e;
    }
    fallback ??= spot;
    if (trivial(spot, equity) && !chance(rng, TRIVIAL_KEEP)) continue;
    return answer(seed, spot, deals);
  }
  if (!fallback) throw new Error(`no playable spot for seed ${seed}`);
  return answer(seed, fallback, TRAINER_ATTEMPTS);
}

function answer(seed: number, spot: TrainerSpot, deals: number): TrainerQuestion {
  const a = analyze(spot.query);
  return { ...spot, seed, equity: a.equity, required: a.potOdds?.required ?? null, deals };
}

/* ---------- scoring ---------- */

export type Grade = 'exact' | 'close' | 'near' | 'miss';
/** Error at most `within` pp earns `points`; a miss earns nothing. */
export const GRADES: readonly { grade: Exclude<Grade, 'miss'>; within: number; points: number }[] = [
  { grade: 'exact', within: 2, points: 3 },
  { grade: 'close', within: 5, points: 2 },
  { grade: 'near', within: 10, points: 1 },
];
/** A guess this close keeps the streak going. */
export const STREAK_WITHIN = 5;
export const CALL_POINTS = 2;

export interface GuessScore {
  /** |guess − equity| in pp, rounded to 0.1 as shown. */
  error: number;
  grade: Grade;
  points: number;
  hit: boolean;
}

const round1 = (x: number): number => Math.round(x * 10) / 10;

/** `guess` in percent (0–100), `equity` as a share. */
export function scoreGuess(guess: number, equity: number): GuessScore {
  const error = round1(Math.abs(guess - equity * 100));
  const g = GRADES.find((x) => error <= x.within);
  return { error, grade: g?.grade ?? 'miss', points: g?.points ?? 0, hit: error <= STREAK_WITHIN };
}

export interface CallScore {
  /** What the pot odds say: «either» within BORDERLINE of the line, where both answers count. */
  right: 'call' | 'fold' | 'either';
  correct: boolean;
  /** equity − required. */
  margin: number;
  /** How far on the wrong side of the line the answer was, in pp (0 when correct). */
  error: number;
  points: number;
}

export function scoreCall(call: boolean, equity: number, required: number): CallScore {
  const margin = equity - required;
  const right = Math.abs(margin) < BORDERLINE ? 'either' : margin > 0 ? 'call' : 'fold';
  const correct = right === 'either' || (right === 'call') === call;
  return { right, correct, margin, error: correct ? 0 : round1(Math.abs(margin) * 100), points: correct ? CALL_POINTS : 0 };
}
