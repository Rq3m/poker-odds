import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RANKING_FILE, classEquity, renderRanking } from '../scripts/rank-hands.ts';
import { equityVsRandom } from '../src/engine/equity.ts';
import { COMBOS_TOTAL, HAND_CLASSES, classCombos, classOf, handClass } from '../src/engine/hands.ts';
import { RANKING } from '../src/engine/ranking.ts';
import { STYLE_SHARE, styleRange } from '../src/engine/ranges.ts';
import { pp } from './range-helpers.ts';

describe('hand classes', () => {
  it('169 classes, 1 326 combos, every combo in exactly one class', () => {
    expect(HAND_CLASSES).toHaveLength(169);
    const seen = new Set<string>();
    for (const h of HAND_CLASSES) {
      const combos = classCombos(h);
      expect(combos).toHaveLength(h.combos);
      for (const [a, b] of combos) {
        expect(classOf(a, b)).toBe(h);
        seen.add(`${Math.min(a, b)}-${Math.max(a, b)}`);
      }
    }
    expect(seen.size).toBe(COMBOS_TOTAL);
  });
});

// The ranking is all-in equity vs one random hand, the ordering PokerStove-style "vs random" tables use.
describe('ranking table', () => {
  it('lists every class once, best first', () => {
    expect(new Set(RANKING.map(([name]) => name)).size).toBe(169);
    for (const [name] of RANKING) handClass(name);
    for (let i = 1; i < RANKING.length; i++) expect(RANKING[i - 1]![1]).toBeGreaterThanOrEqual(RANKING[i]![1]);
    expect(RANKING[0]![0]).toBe('AA');
    expect(RANKING[168]![0]).toBe('32o');
  });

  it('is the file the script writes for these numbers', () => {
    expect(renderRanking(RANKING.map(([n, e]) => [n, e]))).toBe(readFileSync(RANKING_FILE, 'utf8'));
  });

  it.each(['AA', 'K9s', '72o'])('%s: the script reproduces the stored equity exactly', (name) => {
    expect(classEquity(handClass(name))).toBe(RANKING.find(([n]) => n === name)![1]);
  });

  it('sorting is the script\'s own', () => {
    const rows = RANKING.map(([n, e]): [string, number] => [n, e]).reverse();
    const sorted = rows.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    expect(sorted.map(([n]) => n)).toEqual(RANKING.map(([n]) => n));
  });

  // Stored values: 10 M deals, SE ≤ 0.016 pp. Exact references from slice 1 (average of exact heads-up
  // equity over every villain hand): AA 85.2037, 72o 34.5836; published 85.2 and 34.58.
  it.each([
    ['AA', 85.2037],
    ['72o', 34.5836],
  ])('%s matches the exact equity vs random', (name, exact) => {
    expect(Math.abs(RANKING.find(([n]) => n === name)![1] - exact)).toBeLessThan(4 * 0.016);
  });

  it('every stored value agrees with an independent engine run (another seed)', () => {
    for (const [name, stored] of RANKING) {
      const r = equityVsRandom(classCombos(handClass(name))[0]!, [], 1, { iterations: 100_000, seed: 7 });
      expect(Math.abs(pp(r.equity) - stored)).toBeLessThan(4 * Math.hypot(pp(r.stdError), 0.016));
    }
  });
});

describe('style ranges', () => {
  it.each([
    ['tight', 31, 200, 'A6s'],
    ['normal', 56, 398, 'Q9o'],
    ['loose', 99, 734, '98o'],
    ['any', 169, 1326, '32o'],
  ] as const)('%s: %i classes, %i combos, ends at %s', (style, classes, combos, last) => {
    const r = styleRange(style);
    expect(r.classes).toHaveLength(classes);
    expect(r.combos).toHaveLength(combos);
    expect(r.classes.at(-1)).toBe(last);
    expect(new Set(r.combos.map(([a, b]) => a * 64 + b)).size).toBe(combos);
  });

  it('percentages: 15.08%, 30.02%, 55.35% of 1 326', () => {
    expect(pp(styleRange('tight').combos.length / COMBOS_TOTAL)).toBeCloseTo(15.08, 2);
    expect(pp(styleRange('normal').combos.length / COMBOS_TOTAL)).toBeCloseTo(30.02, 2);
    expect(pp(styleRange('loose').combos.length / COMBOS_TOTAL)).toBeCloseTo(55.35, 2);
  });

  it('each cut is the whole-class prefix closest to the target share', () => {
    for (const style of ['tight', 'normal', 'loose'] as const) {
      const target = STYLE_SHARE[style] * COMBOS_TOTAL;
      const k = styleRange(style).classes.length;
      const size = (n: number) => RANKING.slice(0, n).reduce((s, [name]) => s + handClass(name).combos, 0);
      expect(Math.abs(size(k) - target)).toBeLessThanOrEqual(Math.abs(size(k - 1) - target));
      expect(Math.abs(size(k) - target)).toBeLessThanOrEqual(Math.abs(size(k + 1) - target));
    }
  });

  it('are nested: tight ⊂ normal ⊂ loose', () => {
    const t = styleRange('tight').classes;
    const n = styleRange('normal').classes;
    const l = styleRange('loose').classes;
    expect(n.slice(0, t.length)).toEqual(t);
    expect(l.slice(0, n.length)).toEqual(n);
  });
});
