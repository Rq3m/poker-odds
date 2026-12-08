import { rankOf, type Card } from './cards.ts';
import {
  CATEGORY_NAMES,
  HIGH_CARD,
  STRAIGHT_FLUSH,
  TRIPS,
  TWO_PAIR,
  categoryOf,
  coreOf,
  evaluate,
  evaluateShortDeck,
  tierOf,
} from './evaluator.ts';
import { RANKS_PLURAL } from './names.ts';
import { VARIANTS } from './variants.ts';

export interface OutGroup {
  label: string;
  cards: Card[];
}

export interface Chances {
  count: number;
  nextCard: number;
  byRiver: number;
}

export interface PairOuts extends Chances {
  cards: Card[];
  groups: OutGroup[];
}

export interface OutsResult extends Chances {
  street: 'flop' | 'turn';
  cards: Card[];
  groups: OutGroup[];
  unseen: number;
  pair: PairOuts | null;
}

/**
 * Unseen cards that lift the hero to two pair or better (straights and flushes included)
 * in a way that depends on a hole card, so the board alone does not give the same hand.
 * Top-pair cards are reported apart in `pair`, only while the hero has no pair yet.
 * Cards in `removed` are out of the deck: never outs, and not counted as unseen.
 * In short deck the hand order is the short-deck one and only the 36 cards from six up are dealt.
 */
export function findOuts(
  hero: readonly Card[],
  board: readonly Card[],
  removed: readonly Card[] = [],
  variant: 'holdem' | 'shortdeck' = 'holdem',
): OutsResult | null {
  if (board.length !== 3 && board.length !== 4) return null;

  const rank = variant === 'shortdeck' ? evaluateShortDeck : evaluate;
  const deck = VARIANTS[variant].deck;
  const dead = new Set([...hero, ...board, ...removed]);
  const boardRanks = new Set(board.map(rankOf));
  const pocketPair = rankOf(hero[0]!) === rankOf(hero[1]!);
  const current = rank([...hero, ...board]);

  const byLabel = new Map<string, { category: number; cards: Card[] }>();
  const cards: Card[] = [];

  for (let i = deck.length - 1; i >= 0; i--) {
    const x = deck[i]!;
    if (dead.has(x)) continue;
    const next = rank([...hero, ...board, x]);
    const category = categoryOf(next);
    if (tierOf(next) <= tierOf(current) || category < TWO_PAIR) continue;
    if (category === TWO_PAIR && boardRanks.has(rankOf(x))) continue;

    const shared = rank([...board, x]);
    if (categoryOf(shared) === category && coreOf(shared) >= coreOf(next)) continue;

    const label = labelFor(category, pocketPair && rankOf(x) === rankOf(hero[0]!));
    const group = byLabel.get(label) ?? { category, cards: [] };
    group.cards.push(x);
    byLabel.set(label, group);
    cards.push(x);
  }

  const unseen = deck.length - dead.size;
  const groups = [...byLabel.entries()]
    .sort(([, a], [, b]) => b.cards.length - a.cards.length || b.category - a.category)
    .map(([label, g]) => ({ label, cards: g.cards }));
  const pair = categoryOf(current) === HIGH_CARD ? pairOuts(hero, board, dead, new Set(cards), unseen, board.length) : null;

  return {
    street: board.length === 3 ? 'flop' : 'turn',
    ...chances(cards.length, unseen, board.length),
    cards,
    groups,
    unseen,
    pair,
  };
}

/** Cards that pair a hole card ranked above the whole board, i.e. give top pair. */
function pairOuts(
  hero: readonly Card[],
  board: readonly Card[],
  dead: Set<Card>,
  strong: Set<Card>,
  unseen: number,
  boardSize: number,
): PairOuts | null {
  const boardTop = Math.max(...board.map(rankOf));
  const ranks = [...new Set(hero.map(rankOf))].filter((r) => r > boardTop).sort((a, b) => b - a);
  const groups = ranks
    .map((r) => ({
      label: RANKS_PLURAL[r]!,
      cards: [3, 2, 1, 0].map((s) => (r << 2) | s).filter((c) => !dead.has(c) && !strong.has(c)),
    }))
    .filter((g) => g.cards.length > 0);
  if (groups.length === 0) return null;
  const cards = groups.flatMap((g) => g.cards);
  return { ...chances(cards.length, unseen, boardSize), cards, groups };
}

function chances(count: number, unseen: number, boardSize: number): Chances {
  const nextCard = count / unseen;
  const byRiver =
    boardSize === 3 ? 1 - ((unseen - count) * (unseen - 1 - count)) / (unseen * (unseen - 1)) : nextCard;
  return { count, nextCard, byRiver };
}

function labelFor(category: number, set: boolean): string {
  if (category === TRIPS) return set ? 'сет' : 'трипс';
  if (category === STRAIGHT_FLUSH) return 'стрит-флеш';
  return CATEGORY_NAMES[category]!;
}
