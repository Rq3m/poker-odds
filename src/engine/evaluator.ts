import { DECK_SIZE, rankOf, suitOf, type Card } from './cards.ts';

export const HIGH_CARD = 0;
export const PAIR = 1;
export const TWO_PAIR = 2;
export const TRIPS = 3;
export const STRAIGHT = 4;
export const FLUSH = 5;
export const FULL_HOUSE = 6;
export const QUADS = 7;
export const STRAIGHT_FLUSH = 8;

export const CATEGORY_NAMES = [
  'старшая карта',
  'пара',
  'две пары',
  'тройка',
  'стрит',
  'флеш',
  'фулл-хаус',
  'каре',
  'стрит-флеш',
];

const POP = new Uint8Array(8192);
const TOP = new Uint8Array(8192);
const TOP5 = new Int32Array(8192);
const STRAIGHT_TOP = new Int8Array(8192);

for (let m = 1; m < 8192; m++) {
  POP[m] = POP[m >> 1]! + (m & 1);
  TOP[m] = 31 - Math.clz32(m);

  let packed = 0;
  let rest = m;
  for (let k = 0; k < 5 && rest; k++) {
    const t = 31 - Math.clz32(rest);
    packed |= t << (16 - 4 * k);
    rest ^= 1 << t;
  }
  TOP5[m] = packed;

  let top = -1;
  for (let hi = 12; hi >= 4; hi--) {
    const run = 0x1f << (hi - 4);
    if ((m & run) === run) {
      top = hi;
      break;
    }
  }
  if (top < 0 && (m & 0x100f) === 0x100f) top = 3;
  STRAIGHT_TOP[m] = top;
}
STRAIGHT_TOP[0] = -1;

export const CARD_LO = new Int32Array(DECK_SIZE);
export const CARD_HI = new Int32Array(DECK_SIZE);
for (let c = 0; c < DECK_SIZE; c++) {
  const bit = 1 << rankOf(c);
  const s = suitOf(c);
  if (s === 0) CARD_LO[c] = bit;
  else if (s === 1) CARD_LO[c] = bit << 16;
  else if (s === 2) CARD_HI[c] = bit;
  else CARD_HI[c] = bit << 16;
}

/**
 * Ranks 5–7 cards packed as two words: clubs | diamonds << 16, hearts | spades << 16.
 * Higher value wins; equal values split.
 */
export function rankPacked(lo: number, hi: number): number {
  const c = lo & 0x1fff;
  const d = lo >>> 16;
  const h = hi & 0x1fff;
  const s = hi >>> 16;

  const flush = POP[c]! >= 5 ? c : POP[d]! >= 5 ? d : POP[h]! >= 5 ? h : POP[s]! >= 5 ? s : 0;
  if (flush) {
    const top = STRAIGHT_TOP[flush]!;
    return top >= 0 ? (STRAIGHT_FLUSH << 20) | (top << 16) : (FLUSH << 20) | TOP5[flush]!;
  }

  const ranks = c | d | h | s;
  const quads = c & d & h & s;
  if (quads) return (QUADS << 20) | (TOP[quads]! << 16) | (TOP[ranks ^ quads]! << 12);

  const twoPlus = (c & (d | h | s)) | (d & (h | s)) | (h & s);
  const trips = (c & d & (h | s)) | (h & s & (c | d));
  const pairs = twoPlus ^ trips;

  if (trips) {
    const t = TOP[trips]!;
    const filler = (trips ^ (1 << t)) | pairs;
    if (filler) return (FULL_HOUSE << 20) | (t << 16) | (TOP[filler]! << 12);
  }

  const straight = STRAIGHT_TOP[ranks]!;
  if (straight >= 0) return (STRAIGHT << 20) | (straight << 16);

  if (trips) {
    const t = TOP[trips]!;
    return (TRIPS << 20) | (t << 16) | ((TOP5[ranks ^ (1 << t)]! >> 4) & 0xff00);
  }

  if (pairs) {
    const p1 = TOP[pairs]!;
    const lower = pairs ^ (1 << p1);
    if (lower) {
      const p2 = TOP[lower]!;
      return (TWO_PAIR << 20) | (p1 << 16) | (p2 << 12) | (TOP[ranks ^ (1 << p1) ^ (1 << p2)]! << 8);
    }
    return (PAIR << 20) | (p1 << 16) | ((TOP5[ranks ^ (1 << p1)]! >> 4) & 0xfff0);
  }

  return TOP5[ranks]!;
}

export function evaluate(cards: readonly Card[]): number {
  let lo = 0;
  let hi = 0;
  for (const c of cards) {
    lo |= CARD_LO[c]!;
    hi |= CARD_HI[c]!;
  }
  return rankPacked(lo, hi);
}

export const categoryOf = (value: number): number => (value >> 20) & 15;

/** Strength of the made-hand category within the value's own variant, kickers stripped. */
export const tierOf = (value: number): number => value >> 20;

const CORE_SHIFT = [20, 16, 12, 16, 16, 0, 12, 16, 16];

/** The part of a hand value that defines the made hand, kickers stripped. */
export const coreOf = (value: number): number => value >> CORE_SHIFT[(value >> 20) & 15]!;

/**
 * Short-deck strength of each category (Triton rules): trips beat a straight, a flush beats a full house.
 * A short-deck value is the Hold'em-shaped value with this order on top, from bit 24.
 */
const SHORT_ORDER = [0, 1, 2, 4, 3, 6, 5, 7, 8];
const short = (category: number): number => (SHORT_ORDER[category]! << 24) | (category << 20);

const SD_STRAIGHT_FLUSH = short(STRAIGHT_FLUSH);
const SD_QUADS = short(QUADS);
const SD_FLUSH = short(FLUSH);
const SD_FULL_HOUSE = short(FULL_HOUSE);
const SD_TRIPS = short(TRIPS);
const SD_STRAIGHT = short(STRAIGHT);
const SD_TWO_PAIR = short(TWO_PAIR);
const SD_PAIR = short(PAIR);

/** The ace also fills the five slot, so A-6-7-8-9 reads as a nine-high run. */
const shortStraightTop = (ranks: number): number => STRAIGHT_TOP[ranks | ((ranks >> 9) & 8)]!;

/** Short-deck counterpart of `rankPacked` for 5–7 cards ranked six to ace. */
export function rankShortDeck(lo: number, hi: number): number {
  const c = lo & 0x1fff;
  const d = lo >>> 16;
  const h = hi & 0x1fff;
  const s = hi >>> 16;

  const flush = POP[c]! >= 5 ? c : POP[d]! >= 5 ? d : POP[h]! >= 5 ? h : POP[s]! >= 5 ? s : 0;
  if (flush) {
    const top = shortStraightTop(flush);
    return top >= 0 ? SD_STRAIGHT_FLUSH | (top << 16) : SD_FLUSH | TOP5[flush]!;
  }

  const ranks = c | d | h | s;
  const quads = c & d & h & s;
  if (quads) return SD_QUADS | (TOP[quads]! << 16) | (TOP[ranks ^ quads]! << 12);

  const twoPlus = (c & (d | h | s)) | (d & (h | s)) | (h & s);
  const trips = (c & d & (h | s)) | (h & s & (c | d));
  const pairs = twoPlus ^ trips;

  if (trips) {
    const t = TOP[trips]!;
    const filler = (trips ^ (1 << t)) | pairs;
    if (filler) return SD_FULL_HOUSE | (t << 16) | (TOP[filler]! << 12);
    return SD_TRIPS | (t << 16) | ((TOP5[ranks ^ (1 << t)]! >> 4) & 0xff00);
  }

  const straight = shortStraightTop(ranks);
  if (straight >= 0) return SD_STRAIGHT | (straight << 16);

  if (pairs) {
    const p1 = TOP[pairs]!;
    const lower = pairs ^ (1 << p1);
    if (lower) {
      const p2 = TOP[lower]!;
      return SD_TWO_PAIR | (p1 << 16) | (p2 << 12) | (TOP[ranks ^ (1 << p1) ^ (1 << p2)]! << 8);
    }
    return SD_PAIR | (p1 << 16) | ((TOP5[ranks ^ (1 << p1)]! >> 4) & 0xfff0);
  }

  return TOP5[ranks]!;
}

export function evaluateShortDeck(cards: readonly Card[]): number {
  let lo = 0;
  let hi = 0;
  for (const c of cards) {
    lo |= CARD_LO[c]!;
    hi |= CARD_HI[c]!;
  }
  return rankShortDeck(lo, hi);
}
