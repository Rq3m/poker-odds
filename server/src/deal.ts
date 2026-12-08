import { DECK_SIZE, type Card } from '../../src/engine/cards.ts';
import type { Random } from './random.ts';

export function shuffle(random: Random): Card[] {
  const deck = Array.from({ length: DECK_SIZE }, (_, i) => i);
  for (let i = DECK_SIZE - 1; i > 0; i--) {
    const j = random.int(i + 1);
    [deck[i], deck[j]] = [deck[j]!, deck[i]!];
  }
  return deck;
}
