import type { Card } from './cards.ts';
import { COMBOS_TOTAL, classCombos, handClass } from './hands.ts';
import { RANKING } from './ranking.ts';

export type Style = 'tight' | 'normal' | 'loose' | 'any';
export const STYLES: readonly Style[] = ['tight', 'normal', 'loose', 'any'];
export const DEFAULT_STYLE: Style = 'normal';

/** Target share of all 1 326 combos; the range is the best hands by `RANKING` up to the closest whole hand. */
export const STYLE_SHARE: Record<Exclude<Style, 'any'>, number> = { tight: 0.15, normal: 0.3, loose: 0.55 };

export interface Range {
  style: Style;
  classes: readonly string[];
  combos: readonly (readonly [Card, Card])[];
}

const cache = new Map<Style, Range>();

export function styleRange(style: Style): Range {
  let range = cache.get(style);
  if (!range) {
    range = buildRange(style);
    cache.set(style, range);
  }
  return range;
}

function buildRange(style: Style): Range {
  let count = RANKING.length;
  if (style !== 'any') {
    const target = STYLE_SHARE[style] * COMBOS_TOTAL;
    let total = 0;
    let bestGap = Infinity;
    for (let k = 1; k <= RANKING.length; k++) {
      total += handClass(RANKING[k - 1]![0]).combos;
      const gap = Math.abs(total - target);
      if (gap < bestGap) {
        bestGap = gap;
        count = k;
      }
    }
  }
  const classes = RANKING.slice(0, count).map(([name]) => name);
  return { style, classes, combos: classes.flatMap((name) => classCombos(handClass(name))) };
}

const STYLE_WORDS: Record<Style, [string, string]> = {
  tight: ['тайтовый', 'тайтовые'],
  normal: ['обычный', 'обычные'],
  loose: ['лузовый', 'лузовые'],
  any: ['любой', 'любые'],
};

/** «обычный» for one opponent, «обычные» for several. */
export const styleLabel = (style: Style, opponents = 2): string => STYLE_WORDS[style][opponents === 1 ? 0 : 1];
