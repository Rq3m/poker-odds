import { describe, expect, it } from 'vitest';
import { pp, range, vsRange } from './range-helpers.ts';

// Published hand-vs-range figures, computed exactly here. PokerStrategy "Equity: Final Calls" (QdQh facing
// an all-in, integer percentages): 47% vs JJ+, AK; "exactly 40%" vs JJ+; 29% vs QQ+, AKs.
// PokerNews "Call or Fold? Ace-King vs. a Four-Bet All-In": A♣K♦ has "about 39 percent" vs QQ+, AK and
// "just over 40 percent" once JJ and TT are added.
describe('hand vs range, published figures', () => {
  it.each([
    ['QdQh vs JJ+, AK', 47, 'Qd Qh', 'AA KK QQ JJ AKs AKo'],
    ['QdQh vs JJ+', 40, 'Qd Qh', 'AA KK QQ JJ'],
    ['QdQh vs QQ+, AKs', 29, 'Qd Qh', 'AA KK QQ AKs'],
    ['AcKd vs QQ+, AK', 39, 'Ac Kd', 'AA KK QQ AKs AKo'],
  ] as const)('%s ≈ %i%', (_, published, hero, names) => {
    const r = vsRange(hero, range(names), '', 1, '', Infinity);
    expect(r.exact).toBe(true);
    expect(Math.abs(pp(r.equity) - published)).toBeLessThanOrEqual(0.5);
  });

  it('AcKd vs TT+, AK: just over 40%', () => {
    const e = pp(vsRange('Ac Kd', range('AA KK QQ JJ TT AKs AKo'), '', 1, '', Infinity).equity);
    expect(e).toBeGreaterThan(40);
    expect(e).toBeLessThan(41);
  });
});
