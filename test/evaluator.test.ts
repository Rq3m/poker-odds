import { describe, expect, it } from 'vitest';
import { fromCodes } from '../src/engine/cards.ts';
import {
  CARD_HI,
  CARD_LO,
  FLUSH,
  FULL_HOUSE,
  HIGH_CARD,
  PAIR,
  QUADS,
  STRAIGHT,
  STRAIGHT_FLUSH,
  TRIPS,
  TWO_PAIR,
  categoryOf,
  evaluate,
  rankPacked,
} from '../src/engine/evaluator.ts';
import { createRng } from '../src/engine/random.ts';
import { naive } from './naive.ts';

const rank = (codes: string) => evaluate(fromCodes(codes));
const category = (codes: string) => categoryOf(rank(codes));

describe('hand categories', () => {
  it.each([
    ['As Ks Qs Js Ts 2d 3c', STRAIGHT_FLUSH],
    ['5h 4h 3h 2h Ah Kd Kc', STRAIGHT_FLUSH],
    ['9c 9d 9h 9s Ad 2c 3c', QUADS],
    ['Kc Kd Kh 7s 7d 2c 3c', FULL_HOUSE],
    ['Kc Kd Kh 7s 7d 7c 3c', FULL_HOUSE],
    ['Ah 9h 6h 4h 2h Kd Kc', FLUSH],
    ['Ts 9d 8c 7h 6s Ad Ac', STRAIGHT],
    ['Ad 2c 3h 4s 5d Kd Kc', STRAIGHT],
    ['Qc Qd Qh 9s 7d 4c 2c', TRIPS],
    ['Jc Jd 4h 4s 9d 2c 3h', TWO_PAIR],
    ['Ac Ad 9h 7s 5d 3c 2h', PAIR],
    ['Ac Qd 9h 7s 5d 3c 2h', HIGH_CARD],
  ])('%s → %i', (codes, expected) => {
    expect(category(codes)).toBe(expected);
  });
});

describe('ordering and kickers', () => {
  it('wheel is the lowest straight', () => {
    expect(rank('Ad 2c 3h 4s 5d')).toBeLessThan(rank('2c 3h 4s 5d 6c'));
    expect(rank('Ad 2c 3h 4s 5d Kh Qc')).toBeLessThan(rank('6d 2c 3h 4s 5d Kh Qc'));
  });

  it('broadway beats king-high straight; A-K-Q-J-T is not wrapped', () => {
    expect(rank('As Kd Qh Jc Tc')).toBeGreaterThan(rank('Kd Qh Jc Tc 9c'));
    expect(category('Kd Qh Jc Ad 2c')).toBe(HIGH_CARD);
  });

  it('straight flush beats a bigger flush and quads', () => {
    expect(rank('9h 8h 7h 6h 5h 2c 3d')).toBeGreaterThan(rank('Ah Kh 7h 6h 5h 2c 3d'));
    expect(rank('6h 5h 4h 3h 2h')).toBeGreaterThan(rank('Ac Ad Ah As Kc'));
  });

  it('flush with six suited cards uses the top five', () => {
    expect(rank('Ah Kh 9h 7h 4h 2h Qs')).toBe(rank('Ah Kh 9h 7h 4h Qs'));
  });

  it('pair kickers decide, fourth kicker does not exist', () => {
    expect(rank('Ac Ad Kh 9s 5d 3c 2h')).toBeGreaterThan(rank('Ac Ad Qh 9s 5d 3c 2h'));
    expect(rank('Ac Ad Kh 9s 6d 3c 2h')).toBeGreaterThan(rank('Ac Ad Kh 9s 5d 3c 2h'));
    expect(rank('Ac Ad Kh 9s 5d 4c 2h')).toBe(rank('Ac Ad Kh 9s 5d 3c 2h'));
  });

  it('third pair can play as the two-pair kicker', () => {
    expect(rank('Kc Kd 9h 9s 5d 5c 2h')).toBe(rank('Kc Kd 9h 9s 5d 3c 2h'));
    expect(rank('Kc Kd 9h 9s 5d 5c 7h')).toBeGreaterThan(rank('Kc Kd 9h 9s 5d 5c 2h'));
  });

  it('two trips make the best full house', () => {
    expect(rank('Kc Kd Kh 7s 7d 7c 3c')).toBe(rank('Kc Kd Kh 7s 7d 2c 3c'));
    expect(rank('7c 7d 7h Ks Kd 2c 3c')).toBeLessThan(rank('Kc Kd Kh 7s 7d 2c 3c'));
  });

  it('quads take the best kicker, including from a board pair', () => {
    expect(rank('9c 9d 9h 9s Ad Ac 3c')).toBe(rank('9c 9d 9h 9s Ad 2c 3c'));
  });

  it('board plays: both players split', () => {
    const board = 'As Ks Qd Jc Th';
    expect(rank(`${board} 2c 3d`)).toBe(rank(`${board} 4h 5h`));
  });
});

describe('agrees with a textbook evaluator', () => {
  it('50 000 random pairs of 7-card hands', () => {
    const rng = createRng(7);
    const deck = Array.from({ length: 52 }, (_, i) => i);
    for (let n = 0; n < 50_000; n++) {
      for (let k = 0; k < 7; k++) {
        const j = k + (rng() % (52 - k));
        [deck[k], deck[j]] = [deck[j]!, deck[k]!];
      }
      const hand = deck.slice(0, 7);
      const other = deck.slice(7, 14);
      const ours = Math.sign(evaluate(hand) - evaluate(other));
      const theirs = Math.sign(naive(hand) - naive(other));
      if (ours !== theirs || categoryOf(evaluate(hand)) !== Math.floor(naive(hand) / 16 ** 5)) {
        throw new Error(`mismatch on ${hand} vs ${other}`);
      }
    }
  }, 30_000);
});

describe('exhaustive counts', () => {
  it('all 2 598 960 five-card hands: category counts and 7 462 distinct values', () => {
    const counts = new Array(9).fill(0);
    const values = new Set<number>();
    for (let a = 0; a < 52; a++)
      for (let b = a + 1; b < 52; b++)
        for (let c = b + 1; c < 52; c++)
          for (let d = c + 1; d < 52; d++)
            for (let e = d + 1; e < 52; e++) {
              const v = rankPacked(
                CARD_LO[a]! | CARD_LO[b]! | CARD_LO[c]! | CARD_LO[d]! | CARD_LO[e]!,
                CARD_HI[a]! | CARD_HI[b]! | CARD_HI[c]! | CARD_HI[d]! | CARD_HI[e]!,
              );
              counts[categoryOf(v)]++;
              values.add(v);
            }
    expect(counts).toEqual([1302540, 1098240, 123552, 54912, 10200, 5108, 3744, 624, 40]);
    expect(values.size).toBe(7462);
  });

  it('all 133 784 560 seven-card hands: category counts', () => {
    const counts = new Array(9).fill(0);
    for (let a = 0; a < 52; a++) {
      const l1 = CARD_LO[a]!, h1 = CARD_HI[a]!;
      for (let b = a + 1; b < 52; b++) {
        const l2 = l1 | CARD_LO[b]!, h2 = h1 | CARD_HI[b]!;
        for (let c = b + 1; c < 52; c++) {
          const l3 = l2 | CARD_LO[c]!, h3 = h2 | CARD_HI[c]!;
          for (let d = c + 1; d < 52; d++) {
            const l4 = l3 | CARD_LO[d]!, h4 = h3 | CARD_HI[d]!;
            for (let e = d + 1; e < 52; e++) {
              const l5 = l4 | CARD_LO[e]!, h5 = h4 | CARD_HI[e]!;
              for (let f = e + 1; f < 52; f++) {
                const l6 = l5 | CARD_LO[f]!, h6 = h5 | CARD_HI[f]!;
                for (let g = f + 1; g < 52; g++) {
                  counts[rankPacked(l6 | CARD_LO[g]!, h6 | CARD_HI[g]!) >> 20]++;
                }
              }
            }
          }
        }
      }
    }
    expect(counts).toEqual([
      23294460, 58627800, 31433400, 6461620, 6180020, 4047644, 3473184, 224848, 41584,
    ]);
  }, 60_000);
});
