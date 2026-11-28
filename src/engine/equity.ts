import { DECK_SIZE, type Card } from './cards.ts';
import { CARD_HI, CARD_LO, rankPacked } from './evaluator.ts';
import { below, createRng } from './random.ts';

export interface Spot {
  hero: readonly Card[];
  board?: readonly Card[];
  villains?: readonly (readonly Card[])[];
  randomOpponents?: number;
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

function enumerate(ctx: Context): EquityResult {
  const { deck, villainLo, villainHi, heroLo, heroHi } = ctx;
  const n = deck.length;
  const used = new Uint8Array(n);
  const tally = new Tally();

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
  const rng = createRng(seed);
  const tally = new Tally();

  for (let it = 0; it < iterations; it++) {
    for (let k = 0; k < draw; k++) {
      const j = k + below(rng, n - k);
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
