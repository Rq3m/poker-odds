import { describe, expect, it } from 'vitest';
import { fromCodes, type Card } from '../src/engine/cards.ts';
import { RangeExhaustedError, calculateEquity } from '../src/engine/equity.ts';
import { liveCombos } from '../src/engine/hands.ts';
import { NEXT_CARD_BAND, nextCardEquities, shiftOf, type NextCardResult } from '../src/engine/nextcard.ts';
import { styleRange } from '../src/engine/ranges.ts';

const spot = (hero: string, board: string, opponents: number, style?: 'tight' | 'normal' | 'loose', dead = '') => ({
  hero: fromCodes(hero),
  board: fromCodes(board),
  opponents,
  opponentRange: style ? styleRange(style).combos : undefined,
  dead: fromCodes(dead),
});

type Spot = ReturnType<typeof spot>;

const direct = (s: Spot, x: Card, iterations?: number) =>
  calculateEquity(
    { hero: s.hero, board: [...s.board, x], randomOpponents: s.opponents, opponentRange: s.opponentRange, dead: s.dead },
    iterations ? { iterations, seed: 0xabc } : {},
  );

const now = (s: Spot, iterations?: number) =>
  calculateEquity(
    { hero: s.hero, board: s.board, randomOpponents: s.opponents, opponentRange: s.opponentRange, dead: s.dead },
    iterations ? { iterations, seed: 0xdef } : {},
  );

const uniformMean = (r: NextCardResult) => r.cards.reduce((sum, c) => sum + c.equity!, 0) / r.cards.length;
const weighted = (r: NextCardResult) => r.cards.reduce((sum, c) => sum + c.weight * c.equity!, 0);

describe('next card, heads-up: exact', () => {
  const cases: [string, Spot][] = [
    ['flush draw + overcard, any two', spot('Ah Qh', 'Kh 7h 2c', 1)],
    ['top pair, any two, dead cards', spot('As Kd', 'Kh 8c 3s', 1, undefined, 'Td 4h')],
    ['open-ender vs normal range', spot('9s 8s', '7h 6c 2s', 1, 'normal')],
    ['set vs tight range, dead card', spot('7d 7c', 'Kh 7h 2c', 1, 'tight', 'Ah')],
    ['turn: flush draw vs loose range', spot('Ah Qh', 'Kh 7h 2c 9s', 1, 'loose')],
    ['turn: two pair, any two', spot('Ks 8d', 'Kh 8c 3s 5h', 1)],
  ];

  for (const [name, s] of cases) {
    it(`${name}: every card equals the exact equity with that card on the board`, () => {
      const grid = nextCardEquities(s);
      expect(grid.exact).toBe(true);
      expect(grid.street).toBe(s.board.length === 3 ? 'turn' : 'river');
      expect(grid.cards).toHaveLength(52 - 2 - s.board.length - s.dead.length);
      for (const c of grid.cards) {
        const reference = direct(s, c.card);
        expect(reference.exact).toBe(true);
        expect(c.equity).toBeCloseTo(reference.equity, 12);
      }
    });
  }

  it('any two cards: the plain average over the unseen cards is the exact equity now', () => {
    for (const s of [cases[0]![1], cases[1]![1], cases[5]![1]]) {
      const grid = nextCardEquities(s);
      const exact = now(s);
      expect(exact.exact).toBe(true);
      for (const c of grid.cards) expect(c.weight).toBeCloseTo(1 / grid.cards.length, 15);
      expect(uniformMean(grid)).toBeCloseTo(exact.equity, 12);
      expect(grid.current).toBeCloseTo(exact.equity, 12);
    }
  });

  it('range: the average weighted by P(card comes next) is the exact equity now', () => {
    for (const s of [cases[2]![1], cases[3]![1], cases[4]![1]]) {
      const grid = nextCardEquities(s);
      const exact = now(s);
      expect(exact.exact).toBe(true);
      const live = liveCombos(s.opponentRange!, [...s.hero, ...s.board, ...s.dead]);
      const u = grid.cards.length;
      for (const c of grid.cards) {
        const avoiding = live.filter(([a, b]) => a !== c.card && b !== c.card).length;
        expect(c.weight).toBeCloseTo(avoiding / (live.length * (u - 2)), 15);
      }
      expect(grid.cards.reduce((sum, c) => sum + c.weight, 0)).toBeCloseTo(1, 12);
      expect(weighted(grid)).toBeCloseTo(exact.equity, 12);
      expect(grid.current).toBeCloseTo(exact.equity, 12);
    }
  });

  it('range: the plain average is only close, because the range blocks some cards', () => {
    const s = cases[3]![1];
    const grid = nextCardEquities(s);
    const gap = Math.abs(uniformMean(grid) - now(s).equity);
    expect(gap).toBeGreaterThan(1e-4);
    expect(gap).toBeLessThan(0.02);
  });

  it('a flush card lifts the flush draw to a lock, a blank drops it', () => {
    const grid = nextCardEquities(spot('Ah Qh', 'Kh 7h 2c', 1));
    const of = (code: string) => grid.cards.find((c) => c.card === fromCodes(code)[0])!.equity!;
    expect(of('5h')).toBeGreaterThan(0.95);
    expect(of('4s')).toBeLessThan(grid.current);
    expect(shiftOf(of('5h'), grid.current)).toBe('up');
  });
});

describe('next card, multiway: Monte Carlo with shared deals', () => {
  const cases: [string, Spot][] = [
    ['flop vs 2 any', spot('Ah Qh', 'Kh 7h 2c', 2)],
    ['flop vs 3 normal', spot('9s 8s', '7h 6c 2s', 3, 'normal')],
    ['turn vs 4 loose, dead cards', spot('As Kd', 'Kh 8c 3s 5h', 4, 'loose', '2d Qc')],
    ['flop vs 8 tight', spot('Ah Qh', 'Kh 7h 2c', 8, 'tight')],
  ];

  for (const [name, s] of cases) {
    it(`${name}: SE ≤ 1 pp per card and values match direct simulations`, () => {
      const grid = nextCardEquities(s);
      expect(grid.exact).toBe(false);
      expect(grid.maxStdError).toBeLessThanOrEqual(0.01);
      expect(grid.cards).toHaveLength(52 - 2 - s.board.length - s.dead.length);
      const picks = [0, 7, 19, grid.cards.length - 1].map((i) => grid.cards[i]!);
      for (const c of picks) {
        const reference = direct(s, c.card, 300_000);
        const tolerance = 4 * Math.hypot(c.stdError, reference.stdError);
        expect(Math.abs(c.equity! - reference.equity)).toBeLessThan(tolerance);
      }
      const reference = now(s, 400_000);
      expect(grid.cards.reduce((sum, c) => sum + c.weight, 0)).toBeCloseTo(1, 12);
      expect(Math.abs(grid.current - reference.equity)).toBeLessThan(0.006);
    });
  }

  it('is deterministic for a seed', () => {
    const s = cases[1]![1];
    expect(nextCardEquities(s)).toEqual(nextCardEquities(s));
    expect(nextCardEquities(s, { seed: 7 })).not.toEqual(nextCardEquities(s));
  });

  it('stops at the deal cap with the error it reached', () => {
    const grid = nextCardEquities(cases[0]![1], { maxDeals: 2_000, minDeals: 500, targetError: 0 });
    expect(grid.deals).toBe(2_000);
    expect(grid.maxStdError).toBeGreaterThan(0.01);
  });
});

describe('next card: inputs', () => {
  it('leaves dead cards out of the grid', () => {
    const s = spot('Ah Qh', 'Kh 7h 2c', 2, 'normal', '5h 5d Ts');
    const grid = nextCardEquities(s);
    for (const d of s.dead) expect(grid.cards.some((c) => c.card === d)).toBe(false);
  });

  it('needs a flop or a turn', () => {
    expect(() => nextCardEquities(spot('Ah Qh', '', 1))).toThrow();
    expect(() => nextCardEquities(spot('Ah Qh', 'Kh 7h 2c 9s 3d', 1))).toThrow();
  });

  it('reports an exhausted range', () => {
    expect(() =>
      nextCardEquities({ hero: fromCodes('As Ah'), board: fromCodes('Kh 7h 2c'), opponents: 1, opponentRange: [fromCodes('Ac Ad')], dead: fromCodes('Ad') }),
    ).toThrow(RangeExhaustedError);
  });

  it('classifies a shift against the band', () => {
    expect(shiftOf(0.5 + NEXT_CARD_BAND, 0.5)).toBe('up');
    expect(shiftOf(0.5 - NEXT_CARD_BAND, 0.5)).toBe('down');
    expect(shiftOf(0.52, 0.5)).toBe('same');
  });
});
