import { fromCode } from '../../src/engine/cards.ts';
import { categoryOf, evaluate, evaluateShortDeck, QUADS, STRAIGHT_FLUSH } from '../../src/engine/evaluator.ts';
import { evaluateHand, VARIANTS, type Variant } from '../../src/engine/variants.ts';
import type { LastHandView } from './protocol.ts';

export interface WinningFive {
  userId: string;
  run: number;
  category: number;
  cards: string[];
  effect: 'quads' | 'straight-flush' | 'royal' | '';
}

/** Board first: when the board plays, don't substitute an equivalent pocket card. */
function bestFive(variant: Variant, board: string[], hole: string[]) {
  const codes = [...board, ...hole];
  const cards = codes.map(fromCode);
  const target = evaluateHand(variant, cards.slice(5), cards.slice(0, 5));
  const score = variant === 'shortdeck' ? evaluateShortDeck : evaluate;
  for (let mask = 31; mask < 1 << cards.length; mask++) {
    const five = cards.filter((_, i) => mask & (1 << i));
    if (five.length !== 5) continue;
    if (variant === 'omaha' && five.filter(c => cards.indexOf(c) >= 5).length !== 2) continue;
    if (score(five) === target) return { cards: codes.filter((_, i) => mask & (1 << i)), category: categoryOf(target) };
  }
  return null;
}

export function winningFives(last: LastHandView, variant: Variant): WinningFive[] {
  if (last.byFold) return [];
  const out: WinningFive[] = [];
  for (const [run, { board, pots }] of (last.runs ?? [last]).entries()) {
    if (board.length !== 5) continue;
    const visible = [...board, ...Object.values(last.shown).flatMap(s => s.cards)];
    if (new Set(visible).size !== visible.length || visible.some(c => !/^[2-9TJQKA][cdhs]$/.test(c) || !VARIANTS[variant].deck.includes(fromCode(c)))) continue;
    const ids = new Set(pots.filter(p => p.amount > 0).flatMap(p => p.winners));
    for (const userId of ids) {
      const shown = last.shown[userId];
      if (!shown || shown.category === null || shown.cards.length !== VARIANTS[variant].holeCards) continue;
      const best = bestFive(variant, board, shown.cards);
      if (!best || (run === 0 && best.category !== shown.category)) continue;
      const royal = best.cards.every(c => 'TJQKA'.includes(c[0]!));
      const effect = best.category === QUADS ? 'quads' : best.category === STRAIGHT_FLUSH ? (royal ? 'royal' : 'straight-flush') : '';
      out.push({ userId, run, category: best.category, cards: best.cards, effect });
    }
  }
  return out;
}
