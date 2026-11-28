import { rankOf, suitOf, type Card } from '../src/engine/cards.ts';

/** Textbook evaluator: best of all 5-card subsets, scored by sorting rank groups. */
export function naive(cards: readonly Card[]): number {
  let best = -1;
  const pick = (start: number, chosen: Card[]): void => {
    if (chosen.length === 5) {
      best = Math.max(best, score5(chosen));
      return;
    }
    for (let i = start; i < cards.length; i++) pick(i + 1, [...chosen, cards[i]!]);
  };
  pick(0, []);
  return best;
}

function score5(hand: Card[]): number {
  const counts = new Map<number, number>();
  for (const c of hand) counts.set(rankOf(c), (counts.get(rankOf(c)) ?? 0) + 1);
  const groups = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const flush = hand.every((c) => suitOf(c) === suitOf(hand[0]!));
  const distinct = groups.map(([r]) => r);
  let top = -1;
  if (distinct.length === 5) {
    if (distinct[0]! - distinct[4]! === 4) top = distinct[0]!;
    else if (distinct.join() === '12,3,2,1,0') top = 3;
  }
  const shape = groups.map(([, n]) => n).join('');
  const cat =
    top >= 0 && flush ? 8
    : shape === '41' ? 7
    : shape === '32' ? 6
    : flush ? 5
    : top >= 0 ? 4
    : shape === '311' ? 3
    : shape === '221' ? 2
    : shape === '2111' ? 1
    : 0;
  const ranks = top >= 0 ? [top] : distinct;
  return ranks.reduce((acc, r) => acc * 16 + r, cat) * 16 ** (5 - ranks.length);
}
