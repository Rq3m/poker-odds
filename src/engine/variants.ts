import { DECK_SIZE, type Card } from './cards.ts';
import { Tally, binom } from './counting.ts';
import {
  DEFAULT_EXACT_LIMIT,
  DEFAULT_ITERATIONS,
  DEFAULT_SEED,
  calculateEquity,
  type EquityOptions,
  type EquityResult,
} from './equity.ts';
import { CARD_HI, CARD_LO, evaluate, evaluateShortDeck, rankShortDeck } from './evaluator.ts';
import { bestOfMasks, evaluateOmaha, pairMasks, tripleMasks } from './omaha.ts';
import { Sfc32 } from './random.ts';

export type Variant = 'holdem' | 'omaha' | 'shortdeck';

export interface VariantRules {
  holeCards: number;
  /** Every card in play, lowest first. */
  deck: readonly Card[];
}

const cardsFrom = (first: Card): Card[] => Array.from({ length: DECK_SIZE - first }, (_, i) => first + i);

export const VARIANTS: Readonly<Record<Variant, VariantRules>> = {
  holdem: { holeCards: 2, deck: cardsFrom(0) },
  omaha: { holeCards: 4, deck: cardsFrom(0) },
  shortdeck: { holeCards: 2, deck: cardsFrom(16) },
};

const inDeck = (variant: Variant, c: Card): boolean =>
  Number.isInteger(c) && c >= VARIANTS[variant].deck[0]! && c < DECK_SIZE;

function checkHole(variant: Variant, hole: readonly Card[]): void {
  const need = VARIANTS[variant].holeCards;
  if (hole.length !== need) throw new Error(`${variant} needs exactly ${need} hole cards`);
}

/** Value of a player's best hand under the variant's rules; higher wins, equal splits. */
export function evaluateHand(variant: Variant, hole: readonly Card[], board: readonly Card[]): number {
  checkHole(variant, hole);
  const cards = [...hole, ...board];
  if (cards.some((c) => !inDeck(variant, c))) throw new Error(`card outside the ${variant} deck`);
  if (variant === 'omaha') return evaluateOmaha(hole, board);
  return variant === 'shortdeck' ? evaluateShortDeck(cards) : evaluate(cards);
}

export interface Showdown {
  values: number[];
  /** Indices of the hands that share the pot. */
  winners: number[];
}

export function showdown(variant: Variant, board: readonly Card[], hands: readonly (readonly Card[])[]): Showdown {
  if (board.length !== 5) throw new Error('showdown needs a full board');
  const values = hands.map((h) => evaluateHand(variant, h, board));
  const best = Math.max(...values);
  return { values, winners: values.flatMap((v, i) => (v === best ? [i] : [])) };
}

export interface VariantSpot {
  hero: readonly Card[];
  board?: readonly Card[];
  villains?: readonly (readonly Card[])[];
  randomOpponents?: number;
  dead?: readonly Card[];
}

/**
 * Equity of the hero for any variant. Hold'em goes to `calculateEquity` unchanged; the others enumerate
 * every runout when that costs at most `exactLimit` five-card evaluations, and run Monte Carlo otherwise.
 */
export function variantEquity(variant: Variant, spot: VariantSpot, options: EquityOptions = {}): EquityResult {
  if (variant === 'holdem') return calculateEquity(spot, options);

  const { holeCards } = VARIANTS[variant];
  const board = spot.board ?? [];
  const villains = spot.villains ?? [];
  const randoms = spot.randomOpponents ?? 0;

  checkHole(variant, spot.hero);
  villains.forEach((v) => checkHole(variant, v));
  if (board.length > 5) throw new Error('board has more than 5 cards');
  if (!Number.isInteger(randoms) || randoms < 0) throw new Error('randomOpponents must be a non-negative integer');
  if (villains.length + randoms < 1) throw new Error('need at least one opponent');

  const dead = new Uint8Array(DECK_SIZE);
  for (const c of [...spot.hero, ...board, ...villains.flat(), ...(spot.dead ?? [])]) {
    if (!inDeck(variant, c) || dead[c]) throw new Error(`invalid or duplicate card ${c}`);
    dead[c] = 1;
  }
  const deck = VARIANTS[variant].deck.filter((c) => !dead[c]);
  const need = 5 - board.length;
  if (deck.length < need + holeCards * randoms) throw new Error('not enough cards left in the deck');

  const runout = new Int32Array(5);
  runout.set(board);
  const game: Game = {
    scorer: variant === 'omaha' ? new OmahaScorer(holeCards) : new ShortDeckScorer(),
    hole: holeCards,
    deck,
    need,
    randoms,
    board: runout,
    known: Int32Array.from([...spot.hero, ...villains.flat()]),
    players: 1 + villains.length,
  };

  if (randoms <= 1) {
    const perRunout = game.players + (randoms ? binom(deck.length - need, holeCards) : 0);
    const cost = binom(deck.length, need) * perRunout * game.scorer.cost;
    if (cost <= (options.exactLimit ?? DEFAULT_EXACT_LIMIT)) return enumerate(game);
  }
  return simulate(game, options.iterations ?? DEFAULT_ITERATIONS, options.seed ?? DEFAULT_SEED);
}

interface Scorer {
  /** Five-card evaluations behind one hand's value. */
  readonly cost: number;
  setBoard(board: Int32Array): void;
  /** Value of the hand held in `cards[at, at + hole)` on the current board. */
  score(cards: Int32Array, at: number): number;
}

class ShortDeckScorer implements Scorer {
  readonly cost = 1;
  private lo = 0;
  private hi = 0;

  setBoard(board: Int32Array): void {
    let lo = 0;
    let hi = 0;
    for (let k = 0; k < 5; k++) {
      lo |= CARD_LO[board[k]!]!;
      hi |= CARD_HI[board[k]!]!;
    }
    this.lo = lo;
    this.hi = hi;
  }

  score(cards: Int32Array, at: number): number {
    const a = cards[at]!;
    const b = cards[at + 1]!;
    return rankShortDeck(this.lo | CARD_LO[a]! | CARD_LO[b]!, this.hi | CARD_HI[a]! | CARD_HI[b]!);
  }
}

class OmahaScorer implements Scorer {
  readonly cost: number;
  private readonly triples = new Int32Array(20);
  private readonly pairs: Int32Array;

  constructor(private readonly hole: number) {
    this.pairs = new Int32Array(hole * (hole - 1));
    this.cost = binom(hole, 2) * 10;
  }

  setBoard(board: Int32Array): void {
    tripleMasks(board, 5, this.triples);
  }

  score(cards: Int32Array, at: number): number {
    return bestOfMasks(this.pairs, pairMasks(cards, at, this.hole, this.pairs), this.triples, 10);
  }
}

interface Game {
  scorer: Scorer;
  hole: number;
  deck: Card[];
  need: number;
  randoms: number;
  /** The fixed board first, the runout after it. */
  board: Int32Array;
  /** Hero, then the known villains, `hole` cards each. */
  known: Int32Array;
  players: number;
}

function enumerate(g: Game): EquityResult {
  const { scorer, hole, deck, board, known, players } = g;
  const n = deck.length;
  const used = new Uint8Array(n);
  const hand = new Int32Array(hole);
  const tally = new Tally();
  let hero = 0;
  let best = -1;
  let tied = 0;

  const opponent = (start: number, k: number): void => {
    if (k === hole) {
      const r = scorer.score(hand, 0);
      if (r > best) tally.add(hero, r, 1);
      else if (r === best) tally.add(hero, best, tied + 1);
      else tally.add(hero, best, tied);
      return;
    }
    for (let i = start; i <= n - hole + k; i++) {
      if (used[i]) continue;
      hand[k] = deck[i]!;
      opponent(i + 1, k + 1);
    }
  };

  const deal = (start: number, left: number): void => {
    if (left > 0) {
      for (let i = start; i <= n - left; i++) {
        used[i] = 1;
        board[5 - left] = deck[i]!;
        deal(i + 1, left - 1);
        used[i] = 0;
      }
      return;
    }
    scorer.setBoard(board);
    hero = scorer.score(known, 0);
    best = -1;
    tied = 0;
    for (let p = 1; p < players; p++) {
      const r = scorer.score(known, p * hole);
      if (r > best) {
        best = r;
        tied = 1;
      } else if (r === best) tied++;
    }
    if (g.randoms) opponent(0, 0);
    else tally.add(hero, best, tied);
  };

  deal(0, g.need);
  return tally.result(true);
}

function simulate(g: Game, iterations: number, seed: number): EquityResult {
  const { scorer, hole, need, board, known, players } = g;
  const pool = Int32Array.from(g.deck);
  const n = pool.length;
  const fixed = 5 - need;
  const draw = need + hole * g.randoms;
  const rng = new Sfc32(seed);
  const tally = new Tally();

  for (let it = 0; it < iterations; it++) {
    for (let k = 0; k < draw; k++) {
      const j = k + rng.below(n - k);
      const t = pool[k]!;
      pool[k] = pool[j]!;
      pool[j] = t;
    }
    for (let k = 0; k < need; k++) board[fixed + k] = pool[k]!;
    scorer.setBoard(board);

    const hero = scorer.score(known, 0);
    let best = -1;
    let tied = 0;
    for (let p = 1; p < players; p++) {
      const r = scorer.score(known, p * hole);
      if (r > best) {
        best = r;
        tied = 1;
      } else if (r === best) tied++;
    }
    for (let k = need; k < draw; k += hole) {
      const r = scorer.score(pool, k);
      if (r > best) {
        best = r;
        tied = 1;
      } else if (r === best) tied++;
    }
    tally.add(hero, best, tied);
  }
  return tally.result(false);
}
