export type Card = number;

export const CLUBS = 0;
export const DIAMONDS = 1;
export const HEARTS = 2;
export const SPADES = 3;

export const DECK_SIZE = 52;

export const card = (rank: number, suit: number): Card => (rank << 2) | suit;
export const rankOf = (c: Card): number => c >> 2;
export const suitOf = (c: Card): number => c & 3;

const RANK_LABELS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'В', 'Д', 'К', 'Т'];
const RANK_EN = '23456789TJQKA';
const SUIT_SYMBOLS = ['♣', '♦', '♥', '♠'];
const SUIT_EN = 'cdhs';

export const rankLabel = (rank: number): string => RANK_LABELS[rank]!;
export const cardLabel = (c: Card): string => RANK_LABELS[rankOf(c)]! + SUIT_SYMBOLS[suitOf(c)]!;
export const cardsLabel = (cards: readonly Card[]): string => cards.map(cardLabel).join(' ');

export function fromCode(code: string): Card {
  const rank = RANK_EN.indexOf(code[0]!.toUpperCase());
  const suit = SUIT_EN.indexOf(code[1]!.toLowerCase());
  if (rank < 0 || suit < 0 || code.length !== 2) throw new Error(`bad card code: ${code}`);
  return card(rank, suit);
}

export const fromCodes = (codes: string): Card[] =>
  codes.trim() === '' ? [] : codes.trim().split(/\s+/).map(fromCode);
