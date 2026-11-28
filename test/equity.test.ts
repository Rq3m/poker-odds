import { describe, expect, it } from 'vitest';
import { fromCodes, type Card } from '../src/engine/cards.ts';
import { DEFAULT_ITERATIONS, calculateEquity, equityVsHands, equityVsRandom } from '../src/engine/equity.ts';
import { naive } from './naive.ts';

const pp = (x: number) => x * 100;

/** Heads-up equity by brute force over every runout with the textbook evaluator. */
function naiveHeadsUp(hero: Card[], villain: Card[], board: Card[], removed: Card[] = []): number {
  const dead = new Set([...hero, ...villain, ...board, ...removed]);
  const deck = Array.from({ length: 52 }, (_, i) => i).filter((c) => !dead.has(c));
  let share = 0;
  let n = 0;
  const run = (start: number, runout: Card[]): void => {
    if (board.length + runout.length === 5) {
      const h = naive([...hero, ...board, ...runout]);
      const v = naive([...villain, ...board, ...runout]);
      share += h > v ? 1 : h === v ? 0.5 : 0;
      n++;
      return;
    }
    for (let i = start; i < deck.length; i++) run(i + 1, [...runout, deck[i]!]);
  };
  run(0, []);
  return share / n;
}

// Published figures: deucescracked.com "Preflop poker equity matchups — exact data" (full enumeration
// of 1 712 304 boards, win / lose / tie columns). Equity = win + tie / 2.
describe('heads-up preflop, exact enumeration vs published tables', () => {
  it.each([
    ['AA vs KK, no shared suits', 'Ah As', 'Kd Kc', 81.06, 0.38],
    ['AA vs KK, shared suits', 'Ah As', 'Kh Ks', 82.36, 0.54],
    ['AKo vs QQ', 'Ad Kc', 'Qh Qs', 42.66, 0.34],
    ['KK vs AKo', 'Kh Ks', 'Ad Kc', 69.61, 0.79],
    ['QQ vs AKs', 'Qh Qs', 'Ad Kd', 53.59, 0.39],
    ['22 vs AKo', '2h 2s', 'Ad Kc', 52.75, 0.58],
  ])('%s', (_, hero, villain, win, tie) => {
    const r = equityVsHands(fromCodes(hero), [fromCodes(villain)]);
    expect(r.exact).toBe(true);
    expect(r.samples).toBe(1_712_304);
    expect(Math.abs(pp(r.win) - win)).toBeLessThan(0.01);
    expect(Math.abs(pp(r.tie) - tie)).toBeLessThan(0.01);
    expect(Math.abs(pp(r.equity) - (win + tie / 2))).toBeLessThan(0.1);
  });

  it('KK vs AKs (kings keep one suit of the ace-king): 65.89%', () => {
    const r = equityVsHands(fromCodes('Kh Kd'), [fromCodes('As Ks')]);
    expect(Math.abs(pp(r.equity) - 65.89)).toBeLessThan(0.1);
  });

  it('hero and villain equities sum to 1', () => {
    const a = equityVsHands(fromCodes('Ah As'), [fromCodes('Kd Kc')]);
    const b = equityVsHands(fromCodes('Kd Kc'), [fromCodes('Ah As')]);
    expect(a.equity + b.equity).toBeCloseTo(1, 12);
  });
});

describe('heads-up flop, exact enumeration', () => {
  // A♣Q♣ vs K♠J♠ on J♦7♣4♣: PokerStrategy glossary ("Flush draw") — flush draw plus two overcards
  // has "over 53%" against top pair in this exact hand. The others are checked against brute force.
  it.each([
    ['flush draw + overcards vs top pair', 'Ac Qc', 'Ks Js', 'Jd 7c 4c', 53.535],
    ['nut flush draw vs top pair', 'Ah Kh', 'Qs Jc', 'Qh 7h 2c', 53.434],
    ['combo draw vs overpair', 'Jh Th', 'As Ad', '9h 8h 2c', 56.263],
    ['set vs overcards', '9s 9h', 'Ad Kd', '9c 6d 2h', 97.172],
  ])('%s', (_, hero, villain, board, expected) => {
    const h = fromCodes(hero);
    const v = fromCodes(villain);
    const b = fromCodes(board);
    const r = equityVsHands(h, [v], b);
    expect(r.exact).toBe(true);
    expect(r.samples).toBe(990);
    expect(Math.abs(pp(r.equity) - expected)).toBeLessThan(0.1);
    expect(r.equity).toBeCloseTo(naiveHeadsUp(h, v, b), 12);
  });

  it('turn and river are enumerated too', () => {
    const turn = equityVsHands(fromCodes('Ah Kh'), [fromCodes('Qs Jc')], fromCodes('Qh 7h 2c 3d'));
    expect(turn.samples).toBe(44);
    expect(turn.equity).toBeCloseTo((9 + 3 + 3) / 44, 12);
    const river = equityVsHands(fromCodes('Ah Kh'), [fromCodes('Qs Jc')], fromCodes('Qh 7h 2c 3d 9h'));
    expect(river.equity).toBe(1);
  });

  it('board plays: split pot is half', () => {
    const r = equityVsHands(fromCodes('2c 3d'), [fromCodes('4h 5h')], fromCodes('As Ks Qd Jc Th'));
    expect(r.equity).toBe(0.5);
    expect(r.tie).toBe(1);
  });

  it('three-way split divides the pot by three', () => {
    const r = equityVsHands(fromCodes('2c 3d'), [fromCodes('4h 5h'), fromCodes('6c 7c')], fromCodes('As Ks Qd Jc Th'));
    expect(r.equity).toBeCloseTo(1 / 3, 12);
  });
});

// Monte Carlo with the default 200 000 deals and a fixed seed. Per-deal equity lies in [0, 1], so its
// standard error is at most 0.5 / √200 000 ≈ 0.11 pp. Tolerances are four standard errors of the
// difference, plus the rounding of the published figure.
describe('vs random hands, Monte Carlo', () => {
  const tolerance = (ours: number, ref: number, rounding = 0) => 4 * Math.hypot(ours, ref) + rounding;

  it('reports a standard error under 0.5 pp', () => {
    const r = equityVsRandom(fromCodes('Ah As'), [], 8);
    expect(r.exact).toBe(false);
    expect(r.samples).toBe(DEFAULT_ITERATIONS);
    expect(pp(r.stdError)).toBeLessThan(0.5 / Math.sqrt(DEFAULT_ITERATIONS) * 100 + 1e-9);
  });

  // 85.2037% / 34.5836%: exact, averaging the exact heads-up equity over all 1 225 villain hands.
  // Published: 85.2% (pokernews, omnicalculator), 34.58% for 72o (Can I Win enumerated table).
  it.each([
    ['AA vs 1 random', 'Ah As', 85.2037],
    ['72o vs 1 random', '7s 2h', 34.5836],
  ])('%s', (_, hero, expected) => {
    const r = equityVsRandom(fromCodes(hero), [], 1);
    expect(Math.abs(pp(r.equity) - expected)).toBeLessThan(tolerance(pp(r.stdError), 0));
  });

  // deucescracked.com "Equity vs random opponents" (Monte Carlo, SE ≤ 0.12 pp, one decimal): AA vs 8
  // opponents 34.5%. Our own 4 000 000-deal run with another seed: 34.561% ± 0.024.
  it('AA vs 8 random', () => {
    const r = equityVsRandom(fromCodes('Ah As'), [], 8);
    const se = pp(r.stdError);
    expect(Math.abs(pp(r.equity) - 34.5)).toBeLessThan(tolerance(se, 0.12, 0.05));
    expect(Math.abs(pp(r.equity) - 34.561)).toBeLessThan(tolerance(se, 0.024));
  });

  it('same seed gives the same answer, another seed stays within the error', () => {
    const hero = fromCodes('Ah Kd');
    const a = equityVsRandom(hero, [], 3, { seed: 1 });
    const b = equityVsRandom(hero, [], 3, { seed: 1 });
    const c = equityVsRandom(hero, [], 3, { seed: 2 });
    expect(b).toEqual(a);
    expect(Math.abs(a.equity - c.equity)).toBeLessThan(4 * Math.hypot(a.stdError, c.stdError));
  });

  it('flop vs 1 random is enumerated and Monte Carlo agrees with it', () => {
    const hero = fromCodes('Ah Kh');
    const board = fromCodes('Qh 7h 2c');
    const exact = equityVsRandom(hero, board, 1);
    expect(exact.exact).toBe(true);
    expect(exact.samples).toBe(1081 * 990);
    const mc = equityVsRandom(hero, board, 1, { exactLimit: 0 });
    expect(mc.exact).toBe(false);
    expect(Math.abs(mc.equity - exact.equity)).toBeLessThan(4 * mc.stdError);
  });

  it('turn vs 1 random equals the average over every villain hand', () => {
    const hero = fromCodes('9s 8s');
    const board = fromCodes('7d 6c 2h Kd');
    const dead = new Set([...hero, ...board]);
    let sum = 0;
    let n = 0;
    for (let a = 0; a < 52; a++)
      for (let b = a + 1; b < 52; b++) {
        if (dead.has(a) || dead.has(b)) continue;
        sum += equityVsHands(hero, [[a, b]], board).equity;
        n++;
      }
    expect(equityVsRandom(hero, board, 1).equity).toBeCloseTo(sum / n, 12);
  });
});

describe('dead cards', () => {
  const hero = fromCodes('Ah Kh');
  const villain = fromCodes('Qs Jc');
  const board = fromCodes('Qh 7h 2c');
  const removed = fromCodes('9h 3h');

  it('change heads-up equity and match brute force', () => {
    const live = equityVsHands(hero, [villain], board);
    const r = equityVsHands(hero, [villain], board, {}, removed);
    expect(r.samples).toBe(43 * 42 / 2);
    expect(r.equity).toBeCloseTo(naiveHeadsUp(hero, villain, board, removed), 12);
    expect(live.equity - r.equity).toBeGreaterThan(0.02);
  });

  it('change preflop equity: dead kings help aces', () => {
    const aces = fromCodes('Ah As');
    const kings = fromCodes('Kd Kc');
    const r = equityVsHands(aces, [kings], [], {}, fromCodes('Kh Ks'));
    expect(r.samples).toBe(1_370_754);
    expect(r.equity).toBeGreaterThan(equityVsHands(aces, [kings]).equity);
  });

  it('are removed from random hands too: enumeration and Monte Carlo agree', () => {
    const exact = equityVsRandom(hero, board, 1, {}, removed);
    expect(exact.exact).toBe(true);
    expect(exact.samples).toBe(990 * 903);
    const mc = equityVsRandom(hero, board, 1, { exactLimit: 0 }, removed);
    expect(Math.abs(mc.equity - exact.equity)).toBeLessThan(4 * mc.stdError);
    expect(exact.equity).toBeLessThan(equityVsRandom(hero, board, 1).equity);
  });

  it('cannot overlap cards in play', () => {
    expect(() => equityVsRandom(hero, board, 1, {}, fromCodes('Ah'))).toThrow();
  });
});

describe('input checks', () => {
  it('rejects duplicate cards and impossible spots', () => {
    expect(() => equityVsHands(fromCodes('Ah As'), [fromCodes('Ah Kc')])).toThrow();
    expect(() => equityVsRandom(fromCodes('Ah As'), [], 0)).toThrow();
    expect(() => calculateEquity({ hero: fromCodes('Ah'), randomOpponents: 1 })).toThrow();
  });
});
