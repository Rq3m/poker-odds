import { describe, expect, it } from 'vitest';
import { fromCodes } from '../src/engine/cards.ts';
import {
  FLUSH,
  FULL_HOUSE,
  HIGH_CARD,
  PAIR,
  STRAIGHT,
  STRAIGHT_FLUSH,
  TRIPS,
  TWO_PAIR,
  categoryOf,
  evaluate,
} from '../src/engine/evaluator.ts';
import { evaluateOmaha } from '../src/engine/omaha.ts';
import { createRng } from '../src/engine/random.ts';
import { naiveOmaha } from './naive.ts';

const omaha = (hole: string, board: string) => evaluateOmaha(fromCodes(hole), fromCodes(board));
const category = (hole: string, board: string) => categoryOf(omaha(hole, board));

describe('exactly two hole cards and three board cards', () => {
  it.each([
    ['four-flush board, one suited hole card: no flush', 'Ah Kd 7c 2s', 'Qh Jh 9h 3h 4c', HIGH_CARD],
    ['two suited hole cards make the flush', 'Ah Kh 7c 2s', 'Qh Jh 9c 3h 4c', FLUSH],
    ['four to a straight on board, one connector in hand: no straight', 'Ad 3c 4h 5s', 'Tc Jd Qh Ks 2c', HIGH_CARD],
    ['royal cards split between hand and board are only ace high', 'Ah Kh Qh Jh', 'Th 2c 3d 4s 9c', HIGH_CARD],
    ['four aces in hand are one pair', 'Ac Ad Ah As', 'Kc 7d 2h 9s 3c', PAIR],
    ['quads on board play as trips', 'Qc Jd 7h 8s', 'Kc Kd Kh Ks 2c', TRIPS],
    ['quads on board and a pair in hand: full house', 'Ac Ad 7h 8s', 'Kc Kd Kh Ks 2c', FULL_HOUSE],
    ['set over the board pair', '7c 7d Ah Qs', 'Kc Kd 7h 2s 3c', FULL_HOUSE],
    ['two pair from a hand pair and a board pair', 'Ac Ad 5h 6s', 'Kc Kd 7h 2s 3c', TWO_PAIR],
    ['straight with two connectors', '9c 8d 2h 2s', 'Tc Jd Qh 4s 3c', STRAIGHT],
    ['straight flush', '9h 8h 2c 2s', 'Th Jh Qh 4s 3c', STRAIGHT_FLUSH],
  ])('%s', (_, hole, board, expected) => {
    expect(category(hole, board)).toBe(expected);
  });

  it('Hold\'em reads the same cards differently', () => {
    expect(categoryOf(evaluate(fromCodes('Ah Kd Qh Jh 9h 3h 4c')))).toBe(FLUSH);
    expect(categoryOf(evaluate(fromCodes('Ad 3c Tc Jd Qh Ks 2c')))).toBe(STRAIGHT);
  });

  it('the kicker comes from the hand, not the board', () => {
    expect(omaha('Ac Kd Th Ts', 'Ah Jc 8d 5s 2c')).toBeGreaterThan(omaha('Ad Qd Tc 9c', 'Ah Jc 8d 5s 2c'));
  });

  it('flop and turn boards work too', () => {
    expect(category('Ah Kh 7c 2s', 'Qh Jh 9h')).toBe(FLUSH);
    expect(category('Ah Kh 7c 2s', 'Qh Jh 9c 3h')).toBe(FLUSH);
  });

  it('rejects a short hand or board', () => {
    expect(() => omaha('Ah', 'Qh Jh 9h')).toThrow();
    expect(() => omaha('Ah Kh 7c 2s', 'Qh Jh')).toThrow();
  });
});

describe('agrees with a textbook evaluator', () => {
  it('20 000 random pairs of hands on random boards of 3 to 5 cards', () => {
    const rng = createRng(11);
    const deck = Array.from({ length: 52 }, (_, i) => i);
    for (let n = 0; n < 20_000; n++) {
      for (let k = 0; k < 13; k++) {
        const j = k + (rng() % (52 - k));
        [deck[k], deck[j]] = [deck[j]!, deck[k]!];
      }
      const board = deck.slice(8, 8 + 3 + (n % 3));
      const a = deck.slice(0, 4);
      const b = deck.slice(4, 8);
      const ours = Math.sign(evaluateOmaha(a, board) - evaluateOmaha(b, board));
      const theirs = Math.sign(naiveOmaha(a, board) - naiveOmaha(b, board));
      if (ours !== theirs || categoryOf(evaluateOmaha(a, board)) !== Math.floor(naiveOmaha(a, board) / 16 ** 5)) {
        throw new Error(`mismatch on ${a} vs ${b} | ${board}`);
      }
    }
  }, 30_000);
});
