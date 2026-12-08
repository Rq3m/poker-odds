import { DECK_SIZE, type Card } from '../../src/engine/cards.ts';
import { evaluate } from '../../src/engine/evaluator.ts';
import type { Random } from './random.ts';

export const MAX_DEAL_TRIES = 5000;

export function shuffle(random: Random): Card[] {
  const deck = Array.from({ length: DECK_SIZE }, (_, i) => i);
  for (let i = DECK_SIZE - 1; i > 0; i--) {
    const j = random.int(i + 1);
    [deck[i], deck[j]] = [deck[j]!, deck[i]!];
  }
  return deck;
}

export function winsOutright(deck: readonly Card[], players: number, who: number): boolean {
  const board = deck.slice(2 * players, 2 * players + 5);
  const value = (i: number): number => evaluate([deck[i]!, deck[i + players]!, ...board]);
  const mine = value(who);
  for (let i = 0; i < players; i++) if (i !== who && value(i) >= mine) return false;
  return true;
}

export function dealDeck(
  random: Random,
  players: number,
  owner: number | null,
  chance: number | null,
  tries = MAX_DEAL_TRIES,
): Card[] {
  if (owner === null || chance === null) return shuffle(random);
  const want = random.int(100) < chance;
  for (let t = 0; t < tries; t++) {
    const deck = shuffle(random);
    if (winsOutright(deck, players, owner) === want) return deck;
  }
  return shuffle(random);
}
