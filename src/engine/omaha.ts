import type { Card } from './cards.ts';
import { CARD_HI, CARD_LO, rankPacked } from './evaluator.ts';

/** Masks of every two-card subset of `cards[at, at + count)`, as lo/hi pairs; returns how many. */
export function pairMasks(cards: ArrayLike<Card>, at: number, count: number, out: Int32Array): number {
  let n = 0;
  for (let i = at; i < at + count; i++) {
    for (let j = i + 1; j < at + count; j++) {
      out[n++] = CARD_LO[cards[i]!]! | CARD_LO[cards[j]!]!;
      out[n++] = CARD_HI[cards[i]!]! | CARD_HI[cards[j]!]!;
    }
  }
  return n >> 1;
}

/** Masks of every three-card subset of the board, as lo/hi pairs; returns how many. */
export function tripleMasks(board: ArrayLike<Card>, count: number, out: Int32Array): number {
  let n = 0;
  for (let i = 0; i < count; i++) {
    for (let j = i + 1; j < count; j++) {
      const lo = CARD_LO[board[i]!]! | CARD_LO[board[j]!]!;
      const hi = CARD_HI[board[i]!]! | CARD_HI[board[j]!]!;
      for (let k = j + 1; k < count; k++) {
        out[n++] = lo | CARD_LO[board[k]!]!;
        out[n++] = hi | CARD_HI[board[k]!]!;
      }
    }
  }
  return n >> 1;
}

export function bestOfMasks(pairs: Int32Array, pairCount: number, triples: Int32Array, tripleCount: number): number {
  let best = -1;
  for (let t = 0; t < 2 * tripleCount; t += 2) {
    const lo = triples[t]!;
    const hi = triples[t + 1]!;
    for (let p = 0; p < 2 * pairCount; p += 2) {
      const r = rankPacked(lo | pairs[p]!, hi | pairs[p + 1]!);
      if (r > best) best = r;
    }
  }
  return best;
}

/** Best Omaha hand: exactly two hole cards and exactly three board cards. */
export function evaluateOmaha(hole: readonly Card[], board: readonly Card[]): number {
  if (hole.length < 2) throw new Error('omaha needs at least 2 hole cards');
  if (board.length < 3 || board.length > 5) throw new Error('omaha needs a board of 3 to 5 cards');
  const pairs = new Int32Array(hole.length * (hole.length - 1));
  const triples = new Int32Array(20);
  return bestOfMasks(pairs, pairMasks(hole, 0, hole.length, pairs), triples, tripleMasks(board, board.length, triples));
}
