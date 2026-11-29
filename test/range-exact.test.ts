import { describe, expect, it } from 'vitest';
import { bruteForce, pp, range, vsRange, vsStyle } from './range-helpers.ts';

describe('preflop, exact over every board', () => {
  it('preflop: Q♦Q♥ vs JJ+ (19 live combos × 1 712 304 boards)', () => {
    const jj = range('AA KK QQ JJ');
    const r = vsRange('Qd Qh', jj, '', 1, '', Infinity);
    expect(r.exact).toBe(true);
    expect(r.samples).toBe(19 * 1_712_304);
    expect(r.equity).toBeCloseTo(bruteForce('Qd Qh', jj), 12);
  });

  // AA vs tight, exact over 1 712 304 boards per live combo: 85.1141%; AA vs random exact: 85.2037%.
  it('AA vs 1 tight < AA vs 1 any (exact)', () => {
    const tight = vsStyle('Ah Ad', 'tight', '', 1, '', Infinity);
    expect(tight.exact).toBe(true);
    expect(pp(tight.equity)).toBeCloseTo(85.1141, 3);
    expect(pp(tight.equity)).toBeLessThan(85.2037);
  });

});
