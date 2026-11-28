import { DECK_SIZE, rankOf, type Card } from './cards.ts';
import {
  CATEGORY_NAMES,
  STRAIGHT_FLUSH,
  TRIPS,
  TWO_PAIR,
  categoryOf,
  coreOf,
  evaluate,
} from './evaluator.ts';

export interface OutGroup {
  label: string;
  cards: Card[];
}

export interface OutsResult {
  street: 'flop' | 'turn';
  count: number;
  cards: Card[];
  groups: OutGroup[];
  unseen: number;
  nextCard: number;
  byRiver: number;
}

/**
 * Unseen cards that lift the hero to two pair or better (straights and flushes included)
 * in a way that depends on a hole card, so the board alone does not give the same hand.
 */
export function findOuts(hero: readonly Card[], board: readonly Card[]): OutsResult | null {
  if (board.length !== 3 && board.length !== 4) return null;

  const dead = new Set([...hero, ...board]);
  const boardRanks = new Set(board.map(rankOf));
  const pocketPair = rankOf(hero[0]!) === rankOf(hero[1]!);
  const current = categoryOf(evaluate([...hero, ...board]));

  const byLabel = new Map<string, { category: number; cards: Card[] }>();
  const cards: Card[] = [];

  for (let x = DECK_SIZE - 1; x >= 0; x--) {
    if (dead.has(x)) continue;
    const next = evaluate([...hero, ...board, x]);
    const category = categoryOf(next);
    if (category <= current || category < TWO_PAIR) continue;
    if (category === TWO_PAIR && boardRanks.has(rankOf(x))) continue;

    const shared = evaluate([...board, x]);
    if (categoryOf(shared) === category && coreOf(shared) >= coreOf(next)) continue;

    const label = labelFor(category, pocketPair && rankOf(x) === rankOf(hero[0]!));
    const group = byLabel.get(label) ?? { category, cards: [] };
    group.cards.push(x);
    byLabel.set(label, group);
    cards.push(x);
  }

  const unseen = DECK_SIZE - dead.size;
  const count = cards.length;
  const nextCard = count / unseen;
  const byRiver =
    board.length === 3 ? 1 - ((unseen - count) * (unseen - 1 - count)) / (unseen * (unseen - 1)) : nextCard;

  const groups = [...byLabel.entries()]
    .sort(([, a], [, b]) => b.cards.length - a.cards.length || b.category - a.category)
    .map(([label, g]) => ({ label, cards: g.cards }));

  return { street: board.length === 3 ? 'flop' : 'turn', count, cards, groups, unseen, nextCard, byRiver };
}

function labelFor(category: number, set: boolean): string {
  if (category === TRIPS) return set ? 'сет' : 'трипс';
  if (category === STRAIGHT_FLUSH) return 'стрит-флеш';
  return CATEGORY_NAMES[category]!;
}
