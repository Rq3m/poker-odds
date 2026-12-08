import { DECK_SIZE, fromCodes, type Card } from '../../src/engine/cards.ts';
import { Sfc32 } from '../../src/engine/random.ts';
import { act, startHand, type ActionKind, type HandOptions, type HandState, type Seated } from '../src/hand.ts';
import type { Random } from '../src/random.ts';

export function seeded(seed: number): Random {
  const g = new Sfc32(seed);
  return { int: (n) => g.below(n) };
}

export const cards = (s: string): Card[] => fromCodes(s.replace(/(..)(?=.)/g, '$1 '));

export function deckFor(holes: readonly string[], board = ''): Card[] {
  const n = holes.length;
  const deck: Card[] = new Array(2 * n);
  holes.forEach((h, i) => {
    const [a, b] = cards(h);
    deck[i] = a!;
    deck[i + n] = b!;
  });
  deck.push(...cards(board));
  const used = new Set(deck);
  if (used.size !== deck.length) throw new Error('duplicate card in test deck');
  for (let c = 0; c < DECK_SIZE; c++) if (!used.has(c)) deck.push(c);
  return deck;
}

export function seats(stacks: readonly number[], seatNumbers?: readonly number[]): Seated[] {
  return stacks.map((stack, i) => ({ userId: `p${seatNumbers?.[i] ?? i}`, seat: seatNumbers?.[i] ?? i, stack }));
}

export interface Deal {
  stacks: readonly number[];
  seats?: readonly number[];
  button?: number;
  blinds?: [number, number];
  holes?: readonly string[];
  board?: string;
  options?: HandOptions;
}

export function deal(d: Deal): HandState {
  const s = seats(d.stacks, d.seats);
  const holes = d.holes ?? s.map((_, i) => ['2c3d', '4h5s', '7c8d', '9hTs', 'JcQd', 'Kh2s', '3c4d', '5h6s', '8c9d'][i]!);
  const [sb, bb] = d.blinds ?? [5, 10];
  return startHand(1, s, d.button ?? s[0]!.seat, sb, bb, deckFor(holes, d.board ?? 'AcKdQh7s2h'), 0, d.options);
}

export const toActId = (h: HandState): string | null => (h.toAct === null ? null : h.players[h.toAct]!.userId);

export function play(h: HandState, moves: readonly (readonly [string, ActionKind, number?])[]): void {
  for (const [who, kind, amount] of moves) act(h, who, kind, amount, 0);
}

export const stacks = (h: HandState): Record<string, number> =>
  Object.fromEntries(h.players.map((p) => [p.userId, p.stack]));

export const total = (h: HandState): number => h.players.reduce((s, p) => s + p.stack + p.committed, 0);

/** A Random that makes `shuffle` deal exactly these decks, one per hand, then anything. */
export function stacked(...decks: readonly Card[][]): Random {
  const picks: number[] = [];
  for (const target of decks) {
    const deck = Array.from({ length: DECK_SIZE }, (_, i) => i);
    for (let i = DECK_SIZE - 1; i > 0; i--) {
      const j = deck.indexOf(target[i]!);
      picks.push(j);
      [deck[i], deck[j]] = [deck[j]!, deck[i]!];
    }
  }
  let k = 0;
  return { int: (n) => (k < picks.length ? picks[k++]! : n - 1) };
}
