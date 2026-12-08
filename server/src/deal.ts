import type { Card } from '../../src/engine/cards.ts';
import { VARIANTS } from '../../src/engine/variants.ts';
import type { Random } from './random.ts';

export function shuffle(random: Random, cards: readonly Card[] = VARIANTS.holdem.deck): Card[] {
  const deck = [...cards];
  for (let i = deck.length - 1; i > 0; i--) {
    const j = random.int(i + 1);
    [deck[i], deck[j]] = [deck[j]!, deck[i]!];
  }
  return deck;
}
