import { describe, expect, it } from 'vitest';
import { DECK_SIZE, fromCodes } from '../src/engine/cards.ts';
import { DEFAULT_ITERATIONS, RangeDealer, RangeExhaustedError, equityVsHands, equityVsRandom } from '../src/engine/equity.ts';
import { disjointCombos, liveCombos } from '../src/engine/hands.ts';
import { Sfc32 } from '../src/engine/random.ts';
import { styleRange } from '../src/engine/ranges.ts';
import { bruteForce, pp, range, rejectionEquity, vsRange, vsStyle } from './range-helpers.ts';

describe('heads-up vs a range: exact enumeration equals brute force', () => {
  it.each([
    ['flop, tight', 'Ah Kh', 'tight', 'Qh 7h 2c', ''],
    ['flop, loose, dead cards', '9s 8s', 'loose', '7d 6c 2h', 'Ks Qd'],
    ['turn, normal', 'Jc Jd', 'normal', 'As 9h 4c 2d', ''],
  ] as const)('%s', (_, hero, style, board, dead) => {
    const r = vsStyle(hero, style, board, 1, dead);
    expect(r.exact).toBe(true);
    expect(r.equity).toBeCloseTo(bruteForce(hero, styleRange(style).combos, board, dead), 12);
  });

  it('the full range is the same as any two cards', () => {
    const r = vsStyle('Ah Kh', 'any', 'Qh 7h 2c');
    expect(r.exact).toBe(true);
    expect(r.equity).toBeCloseTo(equityVsRandom(fromCodes('Ah Kh'), fromCodes('Qh 7h 2c'), 1).equity, 12);
  });

  it('Monte Carlo agrees with the enumeration', () => {
    const exact = vsStyle('Ah Kh', 'normal', 'Qh 7h 2c');
    const mc = vsStyle('Ah Kh', 'normal', 'Qh 7h 2c', 1, '', 0);
    expect(mc.exact).toBe(false);
    expect(mc.samples).toBe(DEFAULT_ITERATIONS);
    expect(Math.abs(mc.equity - exact.equity)).toBeLessThan(4 * mc.stdError);
  });
});

describe('sanity', () => {
  it('72o vs 1 tight < vs 1 any', () => {
    const tight = vsStyle('7s 2h', 'tight');
    const any = equityVsRandom(fromCodes('7s 2h'), [], 1);
    expect(any.equity - tight.equity).toBeGreaterThan(4 * Math.hypot(any.stdError, tight.stdError));
  });

  it.each(['tight', 'normal', 'loose'] as const)('AA vs more %s opponents: equity falls', (style) => {
    const equities = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => vsStyle('Ah Ad', style, '', n));
    for (let i = 1; i < equities.length; i++) {
      const [a, b] = [equities[i - 1]!, equities[i]!];
      expect(a.equity - b.equity).toBeGreaterThan(4 * Math.hypot(a.stdError, b.stdError));
    }
  });

  it('weak hands lose more against tighter ranges', () => {
    const t = vsStyle('9c 4d', 'tight', '', 2);
    const n = vsStyle('9c 4d', 'normal', '', 2);
    const l = vsStyle('9c 4d', 'loose', '', 2);
    expect(t.equity).toBeLessThan(n.equity);
    expect(n.equity).toBeLessThan(l.equity);
  });
});

describe('multiway vs ranges', () => {
  // River, no runout: the exact answer is the plain average over every ordered pair of disjoint combos.
  it('two tight opponents on the river: Monte Carlo agrees with the full enumeration', () => {
    const hero = fromCodes('Ah Kh');
    const board = fromCodes('Qh 7h 2c 3d 9s');
    const live = liveCombos(styleRange('tight').combos, [...hero, ...board]);
    let sum = 0;
    let n = 0;
    for (const a of live)
      for (const b of live) {
        if (a.some((c) => b.includes(c))) continue;
        sum += equityVsHands(hero, [a, b], board).equity;
        n++;
      }
    const mc = vsStyle('Ah Kh', 'tight', 'Qh 7h 2c 3d 9s', 2);
    expect(Math.abs(mc.equity - sum / n)).toBeLessThan(4 * mc.stdError);
  });

  // Independent estimator: plain rejection sampling with the textbook dealing (100 000 deals, own seed).
  it.each([
    ['J♣10♦ vs 4 normal, preflop', 'Jc Td', 'normal', '', 4],
    ['9♠9♥ vs 3 loose, flop', '9s 9h', 'loose', 'Kd 7c 2s', 3],
  ] as const)('%s: agrees with rejection sampling', (_, hero, style, board, n) => {
    const rej = rejectionEquity(hero, styleRange(style).combos, board, n, 100_000, 99);
    const sis = vsStyle(hero, style, board, n);
    expect(Math.abs(sis.equity - rej.equity)).toBeLessThan(4 * Math.hypot(sis.stdError, rej.stdError));
  });

  it('three opponents from a small range: weighted deals are uniform over valid deals', () => {
    const combos = range('AA KK QQ');
    const live = liveCombos(combos, fromCodes('As Kd'));
    const key = (h: Int32Array, v: number) => `${h[2 * v]}-${h[2 * v + 1]}`;
    const exact = new Map<string, number>();
    let total = 0;
    for (const a of live)
      for (const b of live)
        for (const c of live) {
          const cards = [...a, ...b, ...c];
          if (new Set(cards).size !== 6) continue;
          const k = `${a[0]}-${a[1]}`;
          exact.set(k, (exact.get(k) ?? 0) + 1);
          total++;
        }
    const dealer = RangeDealer.uniform(live, 3);
    const rng = new Sfc32(11);
    const seen = new Map<string, number>();
    let weights = 0;
    for (let i = 0; i < 400_000; i++) {
      const w = dealer.deal(rng);
      if (!w) continue;
      seen.set(key(dealer.held, 0), (seen.get(key(dealer.held, 0)) ?? 0) + w);
      weights += w;
    }
    for (const [k, count] of exact) {
      const p = count / total;
      expect(Math.abs((seen.get(k) ?? 0) / weights - p)).toBeLessThan(0.006);
    }
  });

  it('eight tight opponents: same seed, same answer, error reported', () => {
    const a = vsStyle('Ah Kh', 'tight', 'Qh 7h 2c', 8);
    expect(vsStyle('Ah Kh', 'tight', 'Qh 7h 2c', 8)).toEqual(a);
    expect(a.exact).toBe(false);
    expect(pp(a.stdError)).toBeGreaterThan(0);
    expect(pp(a.stdError)).toBeLessThan(0.5);
  });
});

describe('card removal', () => {
  it('villains never get hero, board or dead cards, nor each other\'s (seeded property test)', () => {
    const rng = new Sfc32(2026);
    for (let trial = 0; trial < 300; trial++) {
      const deck = Array.from({ length: DECK_SIZE }, (_, i) => i);
      for (let i = deck.length - 1; i > 0; i--) {
        const j = rng.below(i + 1);
        [deck[i], deck[j]] = [deck[j]!, deck[i]!];
      }
      const boardSize = [0, 3, 4, 5][rng.below(4)]!;
      const deadSize = rng.below(9);
      const fixed = deck.slice(0, 2 + boardSize + deadSize);
      const style = (['tight', 'normal', 'loose', 'any'] as const)[rng.below(4)]!;
      const opponents = 1 + rng.below(8);
      const live = liveCombos(styleRange(style).combos, fixed);
      if (!disjointCombos(live, opponents)) continue;
      const inRange = new Set(styleRange(style).combos.map(([a, b]) => a * 64 + b));
      const dealer = RangeDealer.uniform(live, opponents);
      for (let deal = 0; deal < 50; deal++) {
        if (!dealer.deal(rng)) continue;
        const held = [...dealer.held];
        expect(new Set(held).size).toBe(held.length);
        for (const c of held) expect(fixed).not.toContain(c);
        for (let v = 0; v < opponents; v++) expect(inRange.has(held[2 * v]! * 64 + held[2 * v + 1]!)).toBe(true);
      }
    }
  });
});

describe('no hands left in the range', () => {
  const combos = range('AA');

  it('throws a clear error', () => {
    expect(() => vsRange('Ah Ks', combos, '', 2)).toThrow(RangeExhaustedError);
    expect(() => vsRange('Ah Ks', combos, '', 2)).toThrow(/не хватает рук/);
    expect(() => vsRange('Ah Ks', combos, '', 1, 'Ad Ac')).toThrow(/не осталось ни одной руки/);
  });

  it('one opponent with the last combo left holds exactly A♠A♣', () => {
    const r = vsRange('Ah Ks', combos, '', 1, 'Ad', Infinity);
    expect(r.equity).toBeCloseTo(equityVsHands(fromCodes('Ah Ks'), [fromCodes('As Ac')], [], {}, fromCodes('Ad')).equity, 12);
  });

  it('two opponents fit exactly when no ace is out', () => {
    expect(vsRange('Kh Ks', combos, '', 2).equity).toBeGreaterThan(0);
  });
});

describe('disjointCombos', () => {
  it('finds disjoint combos or proves there are none', () => {
    const aces = range('AA');
    const two = disjointCombos(aces, 2)!;
    expect(new Set(two.flatMap((i) => aces[i]!)).size).toBe(4);
    expect(disjointCombos(aces, 3)).toBeNull();
    expect(disjointCombos(liveCombos(range('AA KK'), fromCodes('As')), 3)).not.toBeNull();
    expect(disjointCombos(liveCombos(range('AA KK'), fromCodes('As Ks')), 3)).toBeNull();
    expect(disjointCombos([], 1)).toBeNull();
  });
});
