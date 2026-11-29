import { DECK_SIZE, type Card } from './cards.ts';
import { RangeDealer, RangeExhaustedError, dealable, liveRanges, rangesOf, type Live } from './equity.ts';
import { CARD_HI, CARD_LO, rankPacked } from './evaluator.ts';
import { Sfc32 } from './random.ts';

export interface NextCardSpot {
  hero: readonly Card[];
  /** Flop (3 cards) or turn (4). */
  board: readonly Card[];
  opponents: number;
  /** Combos the opponents are dealt from; any two cards when absent. */
  opponentRange?: Live;
  /** One range per opponent; overrides `opponentRange`. */
  opponentRanges?: readonly Live[];
  dead?: readonly Card[];
}

export interface NextCardOptions {
  seed?: number;
  /** Monte Carlo keeps dealing until every card's standard error is at most this. */
  targetError?: number;
  minDeals?: number;
  /** Hard cap; by default the deals that fit `NEXT_CARD_EVAL_BUDGET` hand evaluations. */
  maxDeals?: number;
}

export interface NextCard {
  card: Card;
  /** Hero's equity once this card is on the board; null when no opponent hand avoids it. */
  equity: number | null;
  stdError: number;
  /**
   * Chance that this card comes next, opponents' cards unknown. Uniform (1 / unseen) against
   * any two cards; against a range, cards the range holds often come less often.
   */
  weight: number;
}

export interface NextCardResult {
  street: 'turn' | 'river';
  cards: NextCard[];
  exact: boolean;
  deals: number;
  /** Σ weight × equity: hero's equity now, recovered from the grid. */
  current: number;
  maxStdError: number;
}

export const NEXT_CARD_SEED = 0x6e78;
export const NEXT_CARD_TARGET_ERROR = 0.006;
/** Monte Carlo stops after about this many hand evaluations even if the target error is not reached. */
export const NEXT_CARD_EVAL_BUDGET = 11_000_000;
const MIN_DEALS = 2_000;
const BATCH = 500;

/** Cards closer than this to the current equity count as «about the same». */
export const NEXT_CARD_BAND = 0.03;

export type Shift = 'up' | 'same' | 'down';
export const shiftOf = (equity: number, now: number): Shift =>
  equity - now >= NEXT_CARD_BAND ? 'up' : now - equity >= NEXT_CARD_BAND ? 'down' : 'same';

/**
 * Hero's equity for every unseen card that can come next on the flop or the turn.
 *
 * Heads-up it is exact: every opponent combo × every runout, each runout credited to the cards
 * it contains, so a card's value is the plain average over the deals where it is on the board.
 * Multiway it is Monte Carlo with common random numbers: each deal of opponent hands is shared
 * by all cards (on the turn every free card is tried as the river; on the flop the free cards are
 * paired into runouts at random), and the deal count grows until every card's error is under the target.
 */
export function nextCardEquities(spot: NextCardSpot, options: NextCardOptions = {}): NextCardResult {
  const { hero, board, opponents } = spot;
  const dead = spot.dead ?? [];
  if (hero.length !== 2) throw new Error('hero needs exactly 2 cards');
  if (board.length !== 3 && board.length !== 4) throw new Error('next card needs a flop or a turn');
  if (!Number.isInteger(opponents) || opponents < 1) throw new Error('need at least one opponent');

  const known = new Uint8Array(DECK_SIZE);
  for (const c of [...hero, ...board, ...dead]) {
    if (!(c >= 0 && c < DECK_SIZE) || known[c]) throw new Error(`invalid or duplicate card ${c}`);
    known[c] = 1;
  }
  const unseen: Card[] = [];
  for (let c = DECK_SIZE - 1; c >= 0; c--) if (!known[c]) unseen.push(c);
  const need = 5 - board.length;
  if (unseen.length < need + 2 * opponents) throw new Error('not enough cards left in the deck');

  const ranges = rangesOf(spot, opponents);
  let live: [Card, Card][][];
  if (ranges) {
    live = liveRanges(ranges, [...hero, ...board, ...dead]);
    if (!dealable(live)) throw new RangeExhaustedError(opponents);
  } else {
    const any: [Card, Card][] = [];
    for (let i = 0; i < unseen.length; i++) for (let j = i + 1; j < unseen.length; j++) any.push([unseen[i]!, unseen[j]!]);
    live = Array.from({ length: opponents }, () => any);
  }

  let boardLo = 0;
  let boardHi = 0;
  for (const c of board) {
    boardLo |= CARD_LO[c]!;
    boardHi |= CARD_HI[c]!;
  }
  const setup: Setup = {
    unseen,
    live,
    need,
    boardLo,
    boardHi,
    heroLo: CARD_LO[hero[0]!]! | CARD_LO[hero[1]!]!,
    heroHi: CARD_HI[hero[0]!]! | CARD_HI[hero[1]!]!,
  };
  const result = opponents === 1 ? exact(setup) : simulate(setup, opponents, options, !ranges);
  return { street: need === 2 ? 'turn' : 'river', ...result };
}

interface Setup {
  unseen: Card[];
  /** Live combos per opponent. */
  live: [Card, Card][][];
  need: number;
  boardLo: number;
  boardHi: number;
  heroLo: number;
  heroHi: number;
}

type Body = Omit<NextCardResult, 'street'>;

function exact(s: Setup): Body {
  const { unseen, need, boardLo, boardHi, heroLo, heroHi } = s;
  const live = s.live[0]!;
  const sum = new Float64Array(DECK_SIZE);
  const count = new Float64Array(DECK_SIZE);
  const holding = new Float64Array(DECK_SIZE);
  const rest = new Int32Array(unseen.length);

  for (const [a, b] of live) {
    holding[a]++;
    holding[b]++;
    const vLo = CARD_LO[a]! | CARD_LO[b]!;
    const vHi = CARD_HI[a]! | CARD_HI[b]!;
    let m = 0;
    for (const c of unseen) if (c !== a && c !== b) rest[m++] = c;

    const score = (lo: number, hi: number): number => {
      const mine = rankPacked(lo | heroLo, hi | heroHi);
      const theirs = rankPacked(lo | vLo, hi | vHi);
      return mine > theirs ? 1 : mine === theirs ? 0.5 : 0;
    };

    if (need === 1) {
      for (let i = 0; i < m; i++) {
        const x = rest[i]!;
        sum[x] += score(boardLo | CARD_LO[x]!, boardHi | CARD_HI[x]!);
        count[x]++;
      }
    } else {
      for (let i = 0; i < m; i++) {
        const x = rest[i]!;
        const lo = boardLo | CARD_LO[x]!;
        const hi = boardHi | CARD_HI[x]!;
        for (let j = i + 1; j < m; j++) {
          const y = rest[j]!;
          const v = score(lo | CARD_LO[y]!, hi | CARD_HI[y]!);
          sum[x] += v;
          sum[y] += v;
          count[x]++;
          count[y]++;
        }
      }
    }
  }

  const u = unseen.length;
  const cards = unseen.map((c) => ({
    card: c,
    equity: count[c] ? sum[c]! / count[c]! : null,
    stdError: 0,
    weight: (live.length - holding[c]!) / (live.length * (u - 2)),
  }));
  return { cards, exact: true, deals: 0, current: current(cards), maxStdError: 0 };
}

function simulate(s: Setup, opponents: number, options: NextCardOptions, anyTwo: boolean): Body {
  const { unseen, live, need, boardLo, boardHi, heroLo, heroHi } = s;
  const target = options.targetError ?? NEXT_CARD_TARGET_ERROR;
  const minDeals = options.minDeals ?? MIN_DEALS;
  const rng = new Sfc32(options.seed ?? NEXT_CARD_SEED);
  const dealer = new RangeDealer(live);
  const held = dealer.held;
  const cardsHeld = 2 * opponents;

  const n = unseen.length;
  const m = n - cardsHeld;
  const showdowns = need === 1 ? m : Math.ceil(m / 2);
  const maxDeals = options.maxDeals ?? Math.max(MIN_DEALS, Math.floor(NEXT_CARD_EVAL_BUDGET / (showdowns * (opponents + 1))));
  const pool = Int32Array.from(unseen);
  const pos = new Int32Array(DECK_SIZE);
  pool.forEach((c, i) => (pos[c] = i));
  const oppLo = new Int32Array(opponents);
  const oppHi = new Int32Array(opponents);

  const sw = new Float64Array(DECK_SIZE);
  const swx = new Float64Array(DECK_SIZE);
  const sw2 = new Float64Array(DECK_SIZE);
  const sw2x = new Float64Array(DECK_SIZE);
  const sw2x2 = new Float64Array(DECK_SIZE);
  let totalWeight = 0;

  const score = (lo: number, hi: number): number => {
    const mine = rankPacked(lo | heroLo, hi | heroHi);
    let best = -1;
    let tied = 0;
    for (let v = 0; v < opponents; v++) {
      const r = rankPacked(lo | oppLo[v]!, hi | oppHi[v]!);
      if (r > best) {
        best = r;
        tied = 1;
      } else if (r === best) tied++;
    }
    return mine > best ? 1 : mine === best ? 1 / (tied + 1) : 0;
  };
  const credit = (c: number, x: number, w: number): void => {
    sw[c] += w;
    swx[c] += w * x;
    sw2[c] += w * w;
    sw2x[c] += w * w * x;
    sw2x2[c] += w * w * x * x;
  };

  const errorOf = (c: number): number => {
    if (!sw[c]) return Infinity;
    const e = swx[c]! / sw[c]!;
    return Math.sqrt(Math.max(0, sw2x2[c]! - 2 * e * sw2x[c]! + e * e * sw2[c]!)) / sw[c]!;
  };

  let deals = 0;
  for (;;) {
    for (let k = 0; k < BATCH; k++, deals++) {
      const w = dealer.deal(rng);
      if (w === 0) continue;
      totalWeight += w;

      for (let u = 0; u < cardsHeld; u++) {
        const c = held[u]!;
        const tail = n - 1 - u;
        const i = pos[c]!;
        const other = pool[tail]!;
        pool[tail] = c;
        pool[i] = other;
        pos[c] = tail;
        pos[other] = i;
      }
      for (let v = 0; v < opponents; v++) {
        const a = held[2 * v]!;
        const b = held[2 * v + 1]!;
        oppLo[v] = CARD_LO[a]! | CARD_LO[b]!;
        oppHi[v] = CARD_HI[a]! | CARD_HI[b]!;
      }

      if (need === 1) {
        for (let i = 0; i < m; i++) {
          const x = pool[i]!;
          credit(x, score(boardLo | CARD_LO[x]!, boardHi | CARD_HI[x]!), w);
        }
        continue;
      }

      for (let i = m - 1; i > 0; i--) {
        const j = rng.below(i + 1);
        const t = pool[i]!;
        pool[i] = pool[j]!;
        pool[j] = t;
        pos[pool[i]!] = i;
        pos[t] = j;
      }
      for (let i = 0; i + 1 < m; i += 2) {
        const x = pool[i]!;
        const y = pool[i + 1]!;
        const v = score(boardLo | CARD_LO[x]! | CARD_LO[y]!, boardHi | CARD_HI[x]! | CARD_HI[y]!);
        credit(x, v, w);
        credit(y, v, w);
      }
      if (m & 1) {
        const x = pool[m - 1]!;
        const y = pool[rng.below(m - 1)]!;
        credit(x, score(boardLo | CARD_LO[x]! | CARD_LO[y]!, boardHi | CARD_HI[x]! | CARD_HI[y]!), w);
      }
    }
    if (deals >= maxDeals) break;
    if (deals >= minDeals && unseen.every((c) => errorOf(c) <= target)) break;
  }
  if (totalWeight === 0) throw new RangeExhaustedError(opponents);

  const cards = unseen.map((c) => ({
    card: c,
    equity: sw[c] ? swx[c]! / sw[c]! : null,
    stdError: sw[c] ? errorOf(c) : 0,
    weight: anyTwo ? 1 / n : sw[c]! / totalWeight / m,
  }));
  const maxStdError = Math.max(...cards.map((c) => c.stdError));
  return { cards, exact: false, deals, current: current(cards), maxStdError };
}

const current = (cards: readonly NextCard[]): number =>
  cards.reduce((sum, c) => sum + (c.equity === null ? 0 : c.weight * c.equity), 0);
