import { describe, expect, it } from 'vitest';
import { cardsLabel, fromCodes } from '../src/engine/cards.ts';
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
  evaluateShortDeck,
  rankShortDeck,
} from '../src/engine/evaluator.ts';
import { findOuts } from '../src/engine/outs.ts';
import { createRng } from '../src/engine/random.ts';
import { VARIANTS } from '../src/engine/variants.ts';
import { naiveShortDeck } from './naive.ts';

const rank = (codes: string) => evaluateShortDeck(fromCodes(codes));
const category = (codes: string) => categoryOf(rank(codes));
const DECK = VARIANTS.shortdeck.deck;

describe('short-deck hand categories', () => {
  it.each([
    ['As Ks Qs Js Ts 6d 7c', STRAIGHT_FLUSH],
    ['9h 8h 7h 6h Ah Kd Kc', STRAIGHT_FLUSH],
    ['9c 9d 9h 9s Ad 6c 7c', QUADS],
    ['Ah Jh 9h 7h 6h Kd Kc', FLUSH],
    ['Kc Kd Kh 7s 7d 6c 8c', FULL_HOUSE],
    ['Qc Qd Qh 9s 7d Tc 6c', TRIPS],
    ['6c 6d 6h 7s 8d 9c Tc', TRIPS],
    ['As 6d 7c 8h 9d Kd Kc', STRAIGHT],
    ['Ts 9d 8c 7h 6s Ad Kc', STRAIGHT],
    ['Jc Jd 7h 7s 9d 6c Ah', TWO_PAIR],
    ['Ac Ad 9h 7s Td Qc 6h', PAIR],
    ['Ac Qd 9h 7s Td 8c 6h', STRAIGHT],
    ['Ac Qd 9h 7s Td Kc 6h', HIGH_CARD],
  ])('%s → %i', (codes, expected) => {
    expect(category(codes)).toBe(expected);
  });
});

describe('short-deck order (Triton rules)', () => {
  it('A-6-7-8-9 is the lowest straight', () => {
    expect(rank('As 6d 7c 8h 9d')).toBeLessThan(rank('6d 7c 8h 9d Tc'));
    expect(rank('As 6d 7c 8h 9d')).toBeGreaterThan(rank('Ac Ad Kh Kc Qd'));
    expect(category('Ad Kc 6h 7c 8c')).toBe(HIGH_CARD);
  });

  it('A-6-7-8-9 suited is the lowest straight flush and still beats quads', () => {
    expect(rank('Ah 6h 7h 8h 9h')).toBeLessThan(rank('6h 7h 8h 9h Th'));
    expect(rank('Ah 6h 7h 8h 9h')).toBeGreaterThan(rank('Ac Ad Ah As Kc'));
  });

  it('a flush beats a full house', () => {
    expect(rank('Jh 8h 7h 6h Ah')).toBeGreaterThan(rank('Ac Ad Ah Kc Kd'));
    expect(category('Jh 8h 7h 6h Ah')).toBe(FLUSH);
  });

  it('three of a kind beats a straight', () => {
    expect(rank('6c 6d 6h Ts 8d')).toBeGreaterThan(rank('As Kd Qc Jh Ts'));
    expect(rank('Kc Kd Kh 7s 7d')).toBeGreaterThan(rank('Ac Ad Ah Kc Qd'));
  });

  it('the rest keeps the Hold\'em order', () => {
    expect(rank('Ac Ad Ah As 6c')).toBeGreaterThan(rank('Ah Kh Qh Jh 9h'));
    expect(rank('6c 6d 7h 7s 8c')).toBeGreaterThan(rank('Ac Ad Kh Qs Jc'));
    expect(rank('6c 6d 7h 9s 8c')).toBeGreaterThan(rank('Ac Kd Qh Js 9c'));
  });
});

describe('agrees with a textbook short-deck evaluator', () => {
  it('50 000 random pairs of 7-card hands', () => {
    const rng = createRng(13);
    const deck = [...DECK];
    for (let n = 0; n < 50_000; n++) {
      for (let k = 0; k < 14; k++) {
        const j = k + (rng() % (deck.length - k));
        [deck[k], deck[j]] = [deck[j]!, deck[k]!];
      }
      const hand = deck.slice(0, 7);
      const other = deck.slice(7, 14);
      if (Math.sign(evaluateShortDeck(hand) - evaluateShortDeck(other)) !== Math.sign(naiveShortDeck(hand) - naiveShortDeck(other))) {
        throw new Error(`mismatch on ${hand} vs ${other}`);
      }
    }
  }, 30_000);

  it('all 376 992 five-card hands: category counts from combinatorics, the same order of values', () => {
    const counts = new Array(9).fill(0);
    const textbook = new Map<number, number>();
    const n = DECK.length;
    for (let a = 0; a < n; a++)
      for (let b = a + 1; b < n; b++)
        for (let c = b + 1; c < n; c++)
          for (let d = c + 1; d < n; d++)
            for (let e = d + 1; e < n; e++) {
              const cards = [DECK[a]!, DECK[b]!, DECK[c]!, DECK[d]!, DECK[e]!];
              let lo = 0;
              let hi = 0;
              for (const x of cards) {
                lo |= CARD_LO[x]!;
                hi |= CARD_HI[x]!;
              }
              const v = rankShortDeck(lo, hi);
              counts[categoryOf(v)]++;
              const t = naiveShortDeck(cards);
              if ((textbook.get(v) ?? t) !== t) throw new Error(`${cards} ties a hand the textbook ranks apart`);
              textbook.set(v, t);
            }
    expect(counts).toEqual([122400, 193536, 36288, 16128, 6120, 480, 1728, 288, 24]);
    const order = [...textbook.entries()].sort(([a], [b]) => a - b).map(([, t]) => t);
    expect(order.every((t, i) => i === 0 || t > order[i - 1]!)).toBe(true);
  }, 60_000);
});

describe('short-deck outs', () => {
  const outs = (hero: string, board: string) => findOuts(fromCodes(hero), fromCodes(board), [], 'shortdeck')!;
  const labels = (r: ReturnType<typeof outs>) => Object.fromEntries(r.groups.map((g) => [g.label, g.cards.length]));

  it('flush and straight draw out of 31 unseen cards', () => {
    const r = outs('Ah Kh', 'Qh Jh 6c');
    expect(r.unseen).toBe(31);
    expect(labels(r)).toEqual({ флеш: 4, стрит: 3, 'стрит-флеш': 1 });
    expect(r.nextCard).toBeCloseTo(8 / 31, 12);
    expect(r.byRiver).toBeCloseTo(1 - (23 * 22) / (31 * 30), 12);
    expect(r.pair!.count).toBe(6);
  });

  it('A-6 on 7-8-K draws to the wheel with the four nines', () => {
    const r = outs('As 6d', '7c 8h Kd');
    expect(cardsLabel(r.cards)).toBe('9♠ 9♥ 9♦ 9♣');
    expect(labels(r)).toEqual({ стрит: 4 });
  });

  it('a set beats the straight already made, unlike in Hold\'em', () => {
    const r = outs('9s 9d', 'Tc Jh Qd Kc');
    expect(r.street).toBe('turn');
    expect(labels(r)).toEqual({ сет: 2 });
    expect(r.unseen).toBe(30);
    expect(findOuts(fromCodes('9s 9d'), fromCodes('Tc Jh Qd Kc'))!.count).toBe(0);
  });

  it('removed cards leave the short deck', () => {
    const r = findOuts(fromCodes('As 6d'), fromCodes('7c 8h Kd'), fromCodes('9s 9h'), 'shortdeck')!;
    expect(r.count).toBe(2);
    expect(r.unseen).toBe(29);
  });
});
