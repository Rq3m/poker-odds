import { DECK_SIZE, type Card } from './cards.ts';
import { CARD_HI, CARD_LO, rankPacked } from './evaluator.ts';
import { disjointCombos, liveCombos } from './hands.ts';
import { Sfc32 } from './random.ts';

export interface Spot {
  hero: readonly Card[];
  board?: readonly Card[];
  villains?: readonly (readonly Card[])[];
  randomOpponents?: number;
  /** Combos the random opponents are dealt from, uniformly; any two cards when absent. */
  opponentRange?: readonly (readonly Card[])[];
  dead?: readonly Card[];
}

export interface EquityOptions {
  iterations?: number;
  seed?: number;
  exactLimit?: number;
}

export interface EquityResult {
  equity: number;
  win: number;
  tie: number;
  samples: number;
  exact: boolean;
  stdError: number;
}

export const DEFAULT_ITERATIONS = 200_000;
export const DEFAULT_SEED = 0x5eed;
export const DEFAULT_EXACT_LIMIT = 8_000_000;

/** No deal gives every opponent a hand from the range: the cards it needs are taken. */
export class RangeExhaustedError extends Error {
  constructor(readonly opponents: number) {
    super(
      opponents === 1
        ? 'Сопернику не осталось ни одной руки из его диапазона: все нужные карты уже на столе, у тебя или вышли'
        : `На ${opponents} соперников не хватает рук из их диапазона: нужные карты уже на столе, у тебя или вышли`,
    );
    this.name = 'RangeExhaustedError';
  }
}

const binom = (n: number, k: number): number => {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return Math.round(r);
};

class Tally {
  sum = 0;
  sumSq = 0;
  wins = 0;
  ties = 0;
  count = 0;

  add(hero: number, best: number, tied: number): void {
    this.count++;
    if (hero > best) {
      this.sum += 1;
      this.sumSq += 1;
      this.wins++;
    } else if (hero === best) {
      const share = 1 / (tied + 1);
      this.sum += share;
      this.sumSq += share * share;
      this.ties++;
    }
  }

  result(exact: boolean): EquityResult {
    const n = this.count;
    const equity = this.sum / n;
    const variance = Math.max(0, this.sumSq / n - equity * equity);
    return {
      equity,
      win: this.wins / n,
      tie: this.ties / n,
      samples: n,
      exact,
      stdError: exact ? 0 : Math.sqrt(variance / n),
    };
  }
}

/** Self-normalised weighted mean; the error is the delta-method standard error of the ratio. */
class WeightedTally {
  total = 0;
  count = 0;
  private sw = 0;
  private swx = 0;
  private sw2 = 0;
  private sw2x = 0;
  private sw2x2 = 0;
  private wins = 0;
  private ties = 0;

  skip(): void {
    this.count++;
  }

  add(hero: number, best: number, tied: number, w: number): void {
    this.count++;
    this.total++;
    const x = hero > best ? 1 : hero === best ? 1 / (tied + 1) : 0;
    if (hero > best) this.wins += w;
    else if (hero === best) this.ties += w;
    this.sw += w;
    this.swx += w * x;
    this.sw2 += w * w;
    this.sw2x += w * w * x;
    this.sw2x2 += w * w * x * x;
  }

  result(): EquityResult {
    const equity = this.swx / this.sw;
    const spread = this.sw2x2 - 2 * equity * this.sw2x + equity * equity * this.sw2;
    return {
      equity,
      win: this.wins / this.sw,
      tie: this.ties / this.sw,
      samples: this.count,
      exact: false,
      stdError: Math.sqrt(Math.max(0, spread)) / this.sw,
    };
  }
}

export function calculateEquity(spot: Spot, options: EquityOptions = {}): EquityResult {
  const board = spot.board ?? [];
  const villains = spot.villains ?? [];
  const randoms = spot.randomOpponents ?? 0;

  if (spot.hero.length !== 2) throw new Error('hero needs exactly 2 cards');
  if (villains.some((v) => v.length !== 2)) throw new Error('each villain needs exactly 2 cards');
  if (board.length > 5) throw new Error('board has more than 5 cards');
  if (!Number.isInteger(randoms) || randoms < 0) throw new Error('randomOpponents must be a non-negative integer');
  if (villains.length + randoms < 1) throw new Error('need at least one opponent');

  const dead = new Uint8Array(DECK_SIZE);
  for (const c of [...spot.hero, ...board, ...villains.flat(), ...(spot.dead ?? [])]) {
    if (!(c >= 0 && c < DECK_SIZE) || dead[c]) throw new Error(`invalid or duplicate card ${c}`);
    dead[c] = 1;
  }
  const deck: Card[] = [];
  for (let c = 0; c < DECK_SIZE; c++) if (!dead[c]) deck.push(c);

  const need = 5 - board.length;
  if (deck.length < need + 2 * randoms) throw new Error('not enough cards left in the deck');

  let boardLo = 0;
  let boardHi = 0;
  for (const c of board) {
    boardLo |= CARD_LO[c]!;
    boardHi |= CARD_HI[c]!;
  }
  const ctx: Context = {
    deck,
    need,
    randoms,
    boardLo,
    boardHi,
    heroLo: CARD_LO[spot.hero[0]!]! | CARD_LO[spot.hero[1]!]!,
    heroHi: CARD_HI[spot.hero[0]!]! | CARD_HI[spot.hero[1]!]!,
    villainLo: Int32Array.from(villains, (v) => CARD_LO[v[0]!]! | CARD_LO[v[1]!]!),
    villainHi: Int32Array.from(villains, (v) => CARD_HI[v[0]!]! | CARD_HI[v[1]!]!),
  };

  if (spot.opponentRange && randoms > 0) {
    const live = liveCombos(spot.opponentRange, [...spot.hero, ...board, ...villains.flat(), ...(spot.dead ?? [])]);
    if (!disjointCombos(live, randoms)) throw new RangeExhaustedError(randoms);
    const evaluations = live.length * binom(deck.length - 2, need) * (2 + villains.length);
    if (randoms === 1 && evaluations <= (options.exactLimit ?? DEFAULT_EXACT_LIMIT)) {
      return enumerateRange(ctx, live);
    }
    return simulateRange(ctx, live, options.iterations ?? DEFAULT_ITERATIONS, options.seed ?? DEFAULT_SEED);
  }

  if (randoms <= 1) {
    const perRunout = 1 + villains.length + (randoms ? binom(deck.length - need, 2) : 0);
    if (binom(deck.length, need) * perRunout <= (options.exactLimit ?? DEFAULT_EXACT_LIMIT)) {
      return enumerate(ctx);
    }
  }
  return simulate(ctx, options.iterations ?? DEFAULT_ITERATIONS, options.seed ?? DEFAULT_SEED);
}

export const equityVsRandom = (
  hero: readonly Card[],
  board: readonly Card[],
  opponents: number,
  options?: EquityOptions,
  dead: readonly Card[] = [],
): EquityResult => calculateEquity({ hero, board, randomOpponents: opponents, dead }, options);

export const equityVsHands = (
  hero: readonly Card[],
  villains: readonly (readonly Card[])[],
  board: readonly Card[] = [],
  options?: EquityOptions,
  dead: readonly Card[] = [],
): EquityResult => calculateEquity({ hero, board, villains, dead }, options);

interface Context {
  deck: Card[];
  need: number;
  randoms: number;
  boardLo: number;
  boardHi: number;
  heroLo: number;
  heroHi: number;
  villainLo: Int32Array;
  villainHi: Int32Array;
}

function enumerate(ctx: Context, tally = new Tally()): EquityResult {
  const { deck, villainLo, villainHi, heroLo, heroHi } = ctx;
  const n = deck.length;
  const used = new Uint8Array(n);

  const showdown = (lo: number, hi: number): void => {
    const hero = rankPacked(lo | heroLo, hi | heroHi);
    let best = -1;
    let tied = 0;
    for (let v = 0; v < villainLo.length; v++) {
      const r = rankPacked(lo | villainLo[v]!, hi | villainHi[v]!);
      if (r > best) {
        best = r;
        tied = 1;
      } else if (r === best) tied++;
    }
    if (!ctx.randoms) {
      tally.add(hero, best, tied);
      return;
    }
    for (let i = 0; i < n; i++) {
      if (used[i]) continue;
      const aLo = lo | CARD_LO[deck[i]!]!;
      const aHi = hi | CARD_HI[deck[i]!]!;
      for (let j = i + 1; j < n; j++) {
        if (used[j]) continue;
        const r = rankPacked(aLo | CARD_LO[deck[j]!]!, aHi | CARD_HI[deck[j]!]!);
        if (r > best) tally.add(hero, r, 1);
        else if (r === best) tally.add(hero, best, tied + 1);
        else tally.add(hero, best, tied);
      }
    }
  };

  const deal = (start: number, left: number, lo: number, hi: number): void => {
    if (left === 0) {
      showdown(lo, hi);
      return;
    }
    for (let i = start; i <= n - left; i++) {
      used[i] = 1;
      deal(i + 1, left - 1, lo | CARD_LO[deck[i]!]!, hi | CARD_HI[deck[i]!]!);
      used[i] = 0;
    }
  };

  deal(0, ctx.need, ctx.boardLo, ctx.boardHi);
  return tally.result(true);
}

function simulate(ctx: Context, iterations: number, seed: number): EquityResult {
  const { need, randoms, villainLo, villainHi, heroLo, heroHi } = ctx;
  const pool = Int32Array.from(ctx.deck);
  const n = pool.length;
  const draw = need + 2 * randoms;
  const rng = new Sfc32(seed);
  const tally = new Tally();

  for (let it = 0; it < iterations; it++) {
    for (let k = 0; k < draw; k++) {
      const j = k + rng.below(n - k);
      const t = pool[k]!;
      pool[k] = pool[j]!;
      pool[j] = t;
    }

    let lo = ctx.boardLo;
    let hi = ctx.boardHi;
    for (let k = 0; k < need; k++) {
      lo |= CARD_LO[pool[k]!]!;
      hi |= CARD_HI[pool[k]!]!;
    }

    const hero = rankPacked(lo | heroLo, hi | heroHi);
    let best = -1;
    let tied = 0;
    for (let v = 0; v < villainLo.length; v++) {
      const r = rankPacked(lo | villainLo[v]!, hi | villainHi[v]!);
      if (r > best) {
        best = r;
        tied = 1;
      } else if (r === best) tied++;
    }
    for (let k = need; k < draw; k += 2) {
      const a = pool[k]!;
      const b = pool[k + 1]!;
      const r = rankPacked(lo | CARD_LO[a]! | CARD_LO[b]!, hi | CARD_HI[a]! | CARD_HI[b]!);
      if (r > best) {
        best = r;
        tied = 1;
      } else if (r === best) tied++;
    }
    tally.add(hero, best, tied);
  }
  return tally.result(false);
}

/** Heads-up against a range: every live combo × every runout, so each combo weighs the same. */
function enumerateRange(ctx: Context, live: readonly (readonly [Card, Card])[]): EquityResult {
  const tally = new Tally();
  for (const [a, b] of live) {
    enumerate(
      {
        ...ctx,
        deck: ctx.deck.filter((c) => c !== a && c !== b),
        randoms: 0,
        villainLo: Int32Array.from([...ctx.villainLo, CARD_LO[a]! | CARD_LO[b]!]),
        villainHi: Int32Array.from([...ctx.villainHi, CARD_HI[a]! | CARD_HI[b]!]),
      },
      tally,
    );
  }
  return tally.result(true);
}

/**
 * Deals range opponents by sequential importance sampling. Opponent i takes a uniform live combo that
 * shares no card with opponents 1…i−1, and the deal is weighted by the product of how many such combos
 * each opponent had, so weighted deals are uniform over all valid ones. The compatible combos are
 * counted by inclusion–exclusion on a card-pair table, O(opponents²) per deal.
 */
export class RangeDealer {
  /** Cards of the last deal, two per opponent. */
  readonly held: Int32Array;
  private readonly size: number;
  private readonly comboA: Int32Array;
  private readonly comboB: Int32Array;
  private readonly perCard = new Int32Array(DECK_SIZE);
  private readonly isLive = new Uint8Array(DECK_SIZE * DECK_SIZE);
  private readonly taken = new Uint8Array(DECK_SIZE);

  constructor(
    live: readonly (readonly Card[])[],
    readonly opponents: number,
  ) {
    this.size = live.length;
    this.comboA = Int32Array.from(live, (c) => c[0]!);
    this.comboB = Int32Array.from(live, (c) => c[1]!);
    for (const [a, b] of live) {
      this.perCard[a!]++;
      this.perCard[b!]++;
      this.isLive[a! * DECK_SIZE + b!] = this.isLive[b! * DECK_SIZE + a!] = 1;
    }
    this.held = new Int32Array(2 * opponents);
  }

  /** Fills `held` and returns the deal's weight relative to size^opponents; 0 is a dead end. */
  deal(rng: Sfc32): number {
    const { size, comboA, comboB, perCard, isLive, taken, held, opponents } = this;
    let weight = 1;
    let touching = 0;
    let cards = 0;
    for (let v = 0; v < opponents; v++) {
      const open = size - touching;
      if (open === 0) {
        weight = 0;
        break;
      }
      weight *= open / size;
      let a = 0;
      let b = 0;
      do {
        const k = rng.below(size);
        a = comboA[k]!;
        b = comboB[k]!;
      } while (taken[a] || taken[b]);
      if (v < opponents - 1) {
        let fresh = perCard[a]! + perCard[b]! - 1;
        for (let u = 0; u < cards; u++) {
          fresh -= isLive[a * DECK_SIZE + held[u]!]! + isLive[b * DECK_SIZE + held[u]!]!;
        }
        touching += fresh;
      }
      taken[a] = taken[b] = 1;
      held[cards++] = a;
      held[cards++] = b;
    }
    for (let u = 0; u < cards; u++) taken[held[u]!] = 0;
    return weight;
  }
}

/** Monte Carlo against range opponents dealt by `RangeDealer`. */
function simulateRange(
  ctx: Context,
  live: readonly (readonly [Card, Card])[],
  iterations: number,
  seed: number,
): EquityResult {
  const { need, randoms, villainLo, villainHi, heroLo, heroHi } = ctx;
  const dealer = new RangeDealer(live, randoms);
  const held = dealer.held;
  const cards = 2 * randoms;
  const pool = Int32Array.from(ctx.deck);
  const n = pool.length;
  const pos = new Int32Array(DECK_SIZE);
  pool.forEach((c, i) => (pos[c] = i));
  const rng = new Sfc32(seed);
  const tally = new WeightedTally();

  for (let it = 0; it < iterations; it++) {
    const weight = dealer.deal(rng);
    if (weight === 0) {
      tally.skip();
      continue;
    }

    for (let u = 0; u < cards; u++) {
      const c = held[u]!;
      const tail = n - 1 - u;
      const i = pos[c]!;
      const other = pool[tail]!;
      pool[tail] = c;
      pool[i] = other;
      pos[c] = tail;
      pos[other] = i;
    }
    const free = n - cards;
    for (let k = 0; k < need; k++) {
      const j = k + rng.below(free - k);
      const t = pool[k]!;
      pool[k] = pool[j]!;
      pool[j] = t;
      pos[pool[k]!] = k;
      pos[t] = j;
    }

    let lo = ctx.boardLo;
    let hi = ctx.boardHi;
    for (let k = 0; k < need; k++) {
      lo |= CARD_LO[pool[k]!]!;
      hi |= CARD_HI[pool[k]!]!;
    }

    const hero = rankPacked(lo | heroLo, hi | heroHi);
    let best = -1;
    let tied = 0;
    for (let v = 0; v < villainLo.length; v++) {
      const r = rankPacked(lo | villainLo[v]!, hi | villainHi[v]!);
      if (r > best) {
        best = r;
        tied = 1;
      } else if (r === best) tied++;
    }
    for (let u = 0; u < cards; u += 2) {
      const a = held[u]!;
      const b = held[u + 1]!;
      const r = rankPacked(lo | CARD_LO[a]! | CARD_LO[b]!, hi | CARD_HI[a]! | CARD_HI[b]!);
      if (r > best) {
        best = r;
        tied = 1;
      } else if (r === best) tied++;
    }
    tally.add(hero, best, tied, weight);
  }
  if (tally.total === 0) throw new RangeExhaustedError(randoms);
  return tally.result();
}
