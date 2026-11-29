import { describe, expect, it } from 'vitest';
import { fromCodes, type Card } from '../src/engine/cards.ts';
import { RangeExhaustedError } from '../src/engine/equity.ts';
import { classOf } from '../src/engine/hands.ts';
import { styleRange, type Style } from '../src/engine/ranges.ts';
import { FEATURES, FLUSH_DRAW, GUTSHOT, OPEN_ENDED, drawsOf, featuresOf, villainHands } from '../src/engine/villain.ts';
import { naive } from './naive.ts';

const PAIR = 1;
const FLUSH = 5;
const STRAIGHT = 4;

const spot = (hero: string, board: string, opponents: number, style: Style, dead = '') => ({
  hero: fromCodes(hero),
  board: fromCodes(board),
  opponents,
  opponentRange: style === 'any' ? undefined : styleRange(style).combos,
  dead: fromCodes(dead),
});

/** Every unseen two-card hand, filtered by class name, categorised by the textbook evaluator. */
function bruteForce(hero: string, board: string, style: Style, dead = '') {
  const known = new Set([...fromCodes(hero), ...fromCodes(board), ...fromCodes(dead)]);
  const classes = style === 'any' ? null : new Set(styleRange(style).classes);
  const counts = new Array<number>(9).fill(0);
  let total = 0;
  for (let a = 0; a < 52; a++) {
    for (let b = a + 1; b < 52; b++) {
      if (known.has(a) || known.has(b)) continue;
      if (classes && !classes.has(classOf(a, b).name)) continue;
      total++;
      counts[Math.floor(naive([a, b, ...fromCodes(board)]) / 16 ** 5)]++;
    }
  }
  return { total, chance: counts.map((n) => n / total) };
}

const draws = (hole: string, board: string) => drawsOf(fromCodes(hole), fromCodes(board));
const has = (bits: number, f: number) => (bits & (1 << f)) !== 0;

describe('villain hands: one opponent, exact', () => {
  const boards: [string, string, Style, string][] = [
    ['Ah Qh', 'Kh 7h 2c', 'any', ''],
    ['As Kd', 'Kh 8c 8s', 'normal', 'Td'],
    ['9s 8s', '7h 6c 2s Js', 'tight', ''],
    ['Ah Qh', 'Kh 7h 2c 9s', 'loose', '5h 5d'],
    ['Ks 8d', 'Kh 8c 3s 5h 5c', 'any', 'Ac'],
    ['7d 7c', 'Th 9h 8h 2c 2d', 'normal', ''],
  ];

  for (const [hero, board, style, dead] of boards) {
    it(`${hero} | ${board} · ${style}${dead ? ` · without ${dead}` : ''}: matches brute force`, () => {
      const v = villainHands(spot(hero, board, 1, style, dead));
      const reference = bruteForce(hero, board, style, dead);
      expect(v.combos).toBe(reference.total);
      for (let k = 0; k < 9; k++) expect(v.chance[k]).toBeCloseTo(reference.chance[k]!, 14);
      expect(v.chance.slice(0, 9).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 14);
      expect(v.draws).toBe(fromCodes(board).length < 5);
      if (!v.draws) for (const f of [FLUSH_DRAW, OPEN_ENDED, GUTSHOT]) expect(v.chance[f]).toBe(0);
      expect(v.atLeastOne).toBeNull();
    });
  }

  it('counts any two cards out of the unseen deck', () => {
    const v = villainHands(spot('Ah Qh', 'Kh 7h 2c', 1, 'any', 'Ts 4d'));
    expect(v.combos).toBe((45 * 44) / 2);
  });

  it('respects dead cards: no hearts left means no flush draw and no flush', () => {
    const hearts = '2h 3h 4h 5h 6h 8h 9h Th Jh';
    const v = villainHands(spot('Ah Qh', 'Kh 7h 2c', 1, 'any', hearts));
    expect(v.combos).toBe((38 * 37) / 2);
    expect(v.chance[FLUSH_DRAW]).toBe(0);
    expect(v.chance[FLUSH]).toBe(0);
    const open = villainHands(spot('Ah Qh', 'Kh 7h 2c', 1, 'any'));
    expect(open.chance[FLUSH_DRAW]).toBeGreaterThan(0);
  });

  it('flush draws by hand count: two hearts in the hole on a two-heart flop', () => {
    const v = villainHands(spot('Ac Ad', 'Kh 7h 2c', 1, 'any'));
    expect(v.chance[FLUSH_DRAW]).toBeCloseTo((11 * 10) / 2 / ((47 * 46) / 2), 14);
  });
});

describe('villain hands: draw definitions', () => {
  it('flush draw needs four of a suit with a hole card, and no flush yet', () => {
    expect(has(draws('Ah 2h', 'Kh 7h 3c'), FLUSH_DRAW)).toBe(true);
    expect(has(draws('Ah 2c', 'Kh 7h 3h'), FLUSH_DRAW)).toBe(true);
    expect(has(draws('Ac Ad', 'Kh 7h 3h 2h'), FLUSH_DRAW)).toBe(false);
    expect(has(draws('Ah Kc', 'Qh 7h 3h 2h'), FLUSH_DRAW)).toBe(false);
    expect(has(draws('Ah 2c', 'Kh 7c 3s'), FLUSH_DRAW)).toBe(false);
  });

  it('open-ended: two ranks complete a straight', () => {
    expect(has(draws('8c 9d', '7h 6s 2c'), OPEN_ENDED)).toBe(true);
    expect(has(draws('Jc 9d', 'Qh Td 2s'), OPEN_ENDED)).toBe(true);
    expect(has(draws('9c 5d', '7h 6s 3c'), OPEN_ENDED)).toBe(true);
    expect(has(draws('8c 9d', '7h 6s 2c'), GUTSHOT)).toBe(false);
  });

  it('gutshot: exactly one rank completes, wheel and broadway ends included', () => {
    expect(has(draws('9c 8d', 'Qh Jd 2s'), GUTSHOT)).toBe(true);
    expect(has(draws('Ah Kd', 'Qs Jc 3h'), GUTSHOT)).toBe(true);
    expect(has(draws('Ac 2d', '3h 4s 9c'), GUTSHOT)).toBe(true);
    expect(has(draws('Ah Kd', 'Qs Jc 3h'), OPEN_ENDED)).toBe(false);
  });

  it('the board alone does not give a hand a straight draw', () => {
    expect(draws('Ac Ad', '9h 8s 7c 6d')).toBe(0);
    expect(draws('2c 2d', 'Kh Qs Jc 3d')).toBe(0);
    expect(has(draws('Jc 2d', '9h 8s 7c 6d'), OPEN_ENDED) || has(draws('Jc 2d', '9h 8s 7c 6d'), GUTSHOT)).toBe(true);
  });

  it('a made straight is not a straight draw; a flush is not a flush draw', () => {
    const straight = featuresOf(fromCodes('9c Td'), fromCodes('8h 7s 6c'));
    expect(has(straight, STRAIGHT)).toBe(true);
    expect(has(straight, OPEN_ENDED) || has(straight, GUTSHOT)).toBe(false);
    const flush = featuresOf(fromCodes('Ah 2h'), fromCodes('Kh 7h 3h'));
    expect(has(flush, FLUSH)).toBe(true);
    expect(has(flush, FLUSH_DRAW)).toBe(false);
  });

  it('made hands carry their draws: pair plus flush draw', () => {
    const bits = featuresOf(fromCodes('Kd 9d'), fromCodes('Kh 7d 2d'));
    expect(has(bits, PAIR)).toBe(true);
    expect(has(bits, FLUSH_DRAW)).toBe(true);
  });

  it('no draws on the river', () => {
    expect(draws('Ah 2h', 'Kh 7h 3c 9s Td')).toBe(0);
  });
});

/** Exact P(at least one of two opponents has the feature) by counting ordered disjoint pairs of combos. */
function exactTwo(hero: string, board: string, style: Style): number[] {
  const known = new Set([...fromCodes(hero), ...fromCodes(board)]);
  const classes = style === 'any' ? null : new Set(styleRange(style).classes);
  const combos: { cards: [Card, Card]; bits: number }[] = [];
  for (let a = 0; a < 52; a++) {
    for (let b = a + 1; b < 52; b++) {
      if (known.has(a) || known.has(b)) continue;
      if (classes && !classes.has(classOf(a, b).name)) continue;
      combos.push({ cards: [a, b], bits: featuresOf([a, b], fromCodes(board)) });
    }
  }
  const hit = new Array<number>(FEATURES).fill(0);
  let total = 0;
  for (const p of combos) {
    for (const q of combos) {
      if (p.cards.some((c) => q.cards.includes(c))) continue;
      total++;
      const any = p.bits | q.bits;
      for (let f = 0; f < FEATURES; f++) if (any & (1 << f)) hit[f]++;
    }
  }
  return hit.map((n) => n / total);
}

describe('villain hands: at least one of N', () => {
  for (const [hero, board, style] of [
    ['Ah Qh', 'Kh 7h 2c', 'any'],
    ['9s 8s', '7h 6c 2s Js', 'normal'],
    ['Ks 8d', 'Kh 8c 3s 5h 5c', 'tight'],
  ] as [string, string, Style][]) {
    it(`two opponents, ${style}, ${board}: Monte Carlo within 4 SE of exact pair counting`, () => {
      const v = villainHands(spot(hero, board, 2, style));
      const exact = exactTwo(hero, board, style);
      const a = v.atLeastOne!;
      expect(a.deals).toBe(40_000);
      for (let f = 0; f < FEATURES; f++) {
        expect(a.stdError[f]).toBeLessThan(0.005);
        expect(Math.abs(a.chance[f]! - exact[f]!)).toBeLessThanOrEqual(4 * a.stdError[f]! + 1e-12);
      }
    });
  }

  it('grows with more opponents', () => {
    const two = villainHands(spot('Ah Qh', 'Kh 7h 2c', 2, 'normal')).atLeastOne!;
    const eight = villainHands(spot('Ah Qh', 'Kh 7h 2c', 8, 'normal')).atLeastOne!;
    expect(eight.chance[PAIR]).toBeGreaterThan(two.chance[PAIR]!);
    expect(eight.chance[FLUSH_DRAW]).toBeGreaterThan(two.chance[FLUSH_DRAW]!);
  });

  it('reports an exhausted range', () => {
    expect(() =>
      villainHands({ hero: fromCodes('As Ah'), board: fromCodes('Kh 7h 2c'), opponents: 2, opponentRange: [fromCodes('Ac Ad')] }),
    ).toThrow(RangeExhaustedError);
  });
});
