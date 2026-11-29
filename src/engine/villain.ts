import { DECK_SIZE, rankOf, suitOf, type Card } from './cards.ts';
import { RangeDealer, RangeExhaustedError, dealable, liveRanges, rangesOf, type Live } from './equity.ts';
import { FLUSH, STRAIGHT, categoryOf, evaluate } from './evaluator.ts';
import { Sfc32 } from './random.ts';

/** Features 0–8 are the made-hand categories (high card … straight flush), then the draws. */
export const FLUSH_DRAW = 9;
export const OPEN_ENDED = 10;
export const GUTSHOT = 11;
export const FEATURES = 12;

export const FEATURE_LABELS = [
  'Старшая карта',
  'Пара',
  'Две пары',
  'Тройка',
  'Стрит',
  'Флеш',
  'Фулл-хаус',
  'Каре',
  'Стрит-флеш',
  'Флеш-дро',
  'Двусторонний стрит-дро',
  'Гатшот',
];

export interface VillainSpot {
  hero: readonly Card[];
  /** Flop, turn or river. */
  board: readonly Card[];
  opponents: number;
  /** Combos an opponent is dealt from; any two cards when absent. */
  opponentRange?: Live;
  /** One range per opponent, overriding `opponentRange`; `chance` describes the first one. */
  opponentRanges?: readonly Live[];
  dead?: readonly Card[];
}

export interface VillainOptions {
  seed?: number;
  deals?: number;
}

export interface AtLeastOne {
  /** P(at least one of the opponents has the feature), by feature. */
  chance: number[];
  stdError: number[];
  deals: number;
}

export interface VillainHands {
  /** Live combos the first opponent can hold. */
  combos: number;
  /** P(the first opponent has the feature), exact over his live combos, by feature. */
  chance: number[];
  /** True when draws are counted: flop and turn only. */
  draws: boolean;
  opponents: number;
  /** Monte Carlo over deals of every opponent; null heads-up, where it equals `chance`. */
  atLeastOne: AtLeastOne | null;
}

export const VILLAIN_SEED = 0x7a11;
export const VILLAIN_DEALS = 40_000;

function straightTop(mask: number): number {
  for (let hi = 12; hi >= 4; hi--) {
    const run = 0x1f << (hi - 4);
    if ((mask & run) === run) return hi;
  }
  return (mask & 0x100f) === 0x100f ? 3 : -1;
}

/**
 * Draws held by `hole` on a flop or turn, as feature bits.
 * Flush draw: exactly four cards of a suit with at least one in the hole, and no flush yet.
 * Straight draws count the ranks that would give a straight higher than the board alone
 * makes with that rank, while the hand has no straight or better: two or more such ranks is
 * a two-way draw (open-ended, or a double gutshot with the same 8 outs), one rank is a gutshot.
 * Whether the completing cards are still live does not matter.
 */
export function drawsOf(hole: readonly Card[], board: readonly Card[], category?: number): number {
  if (board.length < 3 || board.length > 4) return 0;
  const made = category ?? categoryOf(evaluate([...hole, ...board]));
  let bits = 0;

  if (made < FLUSH) {
    const inHole = [0, 0, 0, 0];
    const total = [0, 0, 0, 0];
    for (const c of hole) {
      inHole[suitOf(c)]++;
      total[suitOf(c)]++;
    }
    for (const c of board) total[suitOf(c)]++;
    if ([0, 1, 2, 3].some((s) => inHole[s]! > 0 && total[s] === 4)) bits |= 1 << FLUSH_DRAW;
  }

  if (made < STRAIGHT) {
    let shared = 0;
    for (const c of board) shared |= 1 << rankOf(c);
    let mine = shared;
    for (const c of hole) mine |= 1 << rankOf(c);
    let completing = 0;
    for (let r = 0; r < 13; r++) {
      if (straightTop(mine | (1 << r)) > straightTop(shared | (1 << r))) completing++;
    }
    if (completing >= 2) bits |= 1 << OPEN_ENDED;
    else if (completing === 1) bits |= 1 << GUTSHOT;
  }
  return bits;
}

/** Feature bits of one opponent hand: its made-hand category plus its draws. */
export function featuresOf(hole: readonly Card[], board: readonly Card[]): number {
  const category = categoryOf(evaluate([...hole, ...board]));
  return (1 << category) | drawsOf(hole, board, category);
}

/**
 * What an opponent holds right now. For one opponent: exact over every live combo of the range
 * (or every two unseen cards), each equally likely. For «at least one of N»: Monte Carlo over
 * deals of N disjoint combos, dealt by `RangeDealer` and weighted so that every valid deal counts
 * the same; the standard error is the delta-method error of the weighted mean.
 */
export function villainHands(spot: VillainSpot, options: VillainOptions = {}): VillainHands {
  const { hero, board, opponents } = spot;
  const dead = spot.dead ?? [];
  if (hero.length !== 2) throw new Error('hero needs exactly 2 cards');
  if (board.length < 3 || board.length > 5) throw new Error('villain hands need a flop, turn or river');
  if (!Number.isInteger(opponents) || opponents < 1) throw new Error('need at least one opponent');

  const known = new Uint8Array(DECK_SIZE);
  for (const c of [...hero, ...board, ...dead]) {
    if (!(c >= 0 && c < DECK_SIZE) || known[c]) throw new Error(`invalid or duplicate card ${c}`);
    known[c] = 1;
  }
  const ranges = rangesOf(spot, opponents);
  let live: [Card, Card][][];
  if (ranges) live = liveRanges(ranges, [...hero, ...board, ...dead]);
  else {
    const unseen: Card[] = [];
    for (let c = 0; c < DECK_SIZE; c++) if (!known[c]) unseen.push(c);
    const any: [Card, Card][] = [];
    for (let i = 0; i < unseen.length; i++) for (let j = i + 1; j < unseen.length; j++) any.push([unseen[i]!, unseen[j]!]);
    live = Array.from({ length: opponents }, () => any);
  }
  if (!dealable(live)) throw new RangeExhaustedError(opponents);

  const bitsOf = new Uint16Array(DECK_SIZE * DECK_SIZE);
  const done = new Set<Live>();
  for (const list of live) {
    if (done.has(list)) continue;
    done.add(list);
    for (const [a, b] of list) bitsOf[a * DECK_SIZE + b] = bitsOf[b * DECK_SIZE + a] = featuresOf([a, b], board);
  }
  const first = live[0]!;
  const counts = new Array<number>(FEATURES).fill(0);
  for (const [a, b] of first) {
    const bits = bitsOf[a * DECK_SIZE + b]!;
    for (let f = 0; f < FEATURES; f++) if (bits & (1 << f)) counts[f]++;
  }
  const chance = counts.map((n) => n / first.length);

  return {
    combos: first.length,
    chance,
    draws: board.length < 5,
    opponents,
    atLeastOne: opponents === 1 ? null : atLeastOne(live, bitsOf, opponents, options),
  };
}

function atLeastOne(live: readonly Live[], bitsOf: Uint16Array, opponents: number, options: VillainOptions): AtLeastOne {
  const rng = new Sfc32(options.seed ?? VILLAIN_SEED);
  const deals = options.deals ?? VILLAIN_DEALS;
  const dealer = new RangeDealer(live);
  const held = dealer.held;
  const swx = new Float64Array(FEATURES);
  const sw2x = new Float64Array(FEATURES);
  let sw = 0;
  let sw2 = 0;

  for (let d = 0; d < deals; d++) {
    const w = dealer.deal(rng);
    if (w === 0) continue;
    let any = 0;
    for (let v = 0; v < opponents; v++) any |= bitsOf[held[2 * v]! * DECK_SIZE + held[2 * v + 1]!]!;
    sw += w;
    sw2 += w * w;
    for (let f = 0; f < FEATURES; f++) {
      if (any & (1 << f)) {
        swx[f] += w;
        sw2x[f] += w * w;
      }
    }
  }
  if (sw === 0) throw new RangeExhaustedError(opponents);

  const chance = Array.from(swx, (x) => x / sw);
  const stdError = chance.map((p, f) => {
    const spread = sw2x[f]! * (1 - 2 * p) + p * p * sw2;
    return Math.sqrt(Math.max(0, spread)) / sw;
  });
  return { chance, stdError, deals };
}
