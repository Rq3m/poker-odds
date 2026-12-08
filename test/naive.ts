import { rankOf, suitOf, type Card } from '../src/engine/cards.ts';

/** Textbook evaluator: best of all 5-card subsets, scored by sorting rank groups. */
export const naive = (cards: readonly Card[]): number => Math.max(-1, ...subsets(cards, 5).map((h) => score5(h, false)));

/** The same for short deck: A-6-7-8-9 is a straight, trips beat a straight, a flush beats a full house. */
export const naiveShortDeck = (cards: readonly Card[]): number =>
  Math.max(-1, ...subsets(cards, 5).map((h) => score5(h, true)));

/** Best Omaha hand: every pair of hole cards with every three board cards. */
export const naiveOmaha = (hole: readonly Card[], board: readonly Card[]): number =>
  Math.max(-1, ...subsets(hole, 2).flatMap((p) => subsets(board, 3).map((t) => score5([...p, ...t], false))));

function subsets(cards: readonly Card[], k: number): Card[][] {
  const out: Card[][] = [];
  const pick = (start: number, chosen: Card[]): void => {
    if (chosen.length === k) {
      out.push(chosen);
      return;
    }
    for (let i = start; i < cards.length; i++) pick(i + 1, [...chosen, cards[i]!]);
  };
  pick(0, []);
  return out;
}

const SHORT_ORDER = [0, 1, 2, 4, 3, 6, 5, 7, 8];

function score5(hand: Card[], short: boolean): number {
  const counts = new Map<number, number>();
  for (const c of hand) counts.set(rankOf(c), (counts.get(rankOf(c)) ?? 0) + 1);
  const groups = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const flush = hand.every((c) => suitOf(c) === suitOf(hand[0]!));
  const distinct = groups.map(([r]) => r);
  let top = -1;
  if (distinct.length === 5) {
    if (distinct[0]! - distinct[4]! === 4) top = distinct[0]!;
    else if (distinct.join() === (short ? '12,7,6,5,4' : '12,3,2,1,0')) top = short ? 7 : 3;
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
  return ranks.reduce((acc, r) => acc * 16 + r, short ? SHORT_ORDER[cat]! : cat) * 16 ** (5 - ranks.length);
}
