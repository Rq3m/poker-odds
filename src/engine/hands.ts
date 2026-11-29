import { CLUBS, DECK_SIZE, DIAMONDS, HEARTS, SPADES, card, type Card } from './cards.ts';

const RANKS = '23456789TJQKA';
const SUITS = [SPADES, HEARTS, DIAMONDS, CLUBS];

/** One of the 169 starting-hand classes: `AA`, `AKs`, `AKo`. */
export interface HandClass {
  name: string;
  high: number;
  low: number;
  suited: boolean;
  combos: number;
}

export const COMBOS_TOTAL = 1326;

export const HAND_CLASSES: readonly HandClass[] = (() => {
  const list: HandClass[] = [];
  for (let high = 12; high >= 0; high--) {
    for (let low = high; low >= 0; low--) {
      const name = RANKS[high]! + RANKS[low]!;
      if (high === low) list.push({ name, high, low, suited: false, combos: 6 });
      else {
        list.push({ name: name + 's', high, low, suited: true, combos: 4 });
        list.push({ name: name + 'o', high, low, suited: false, combos: 12 });
      }
    }
  }
  return list;
})();

const BY_NAME = new Map(HAND_CLASSES.map((h) => [h.name, h]));

export function handClass(name: string): HandClass {
  const h = BY_NAME.get(name);
  if (!h) throw new Error(`unknown hand class: ${name}`);
  return h;
}

/** Every concrete two-card combo of a class. */
export function classCombos({ high, low, suited }: HandClass): [Card, Card][] {
  const out: [Card, Card][] = [];
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      if (high === low ? j <= i : suited !== (i === j)) continue;
      out.push([card(high, SUITS[i]!), card(low, SUITS[j]!)]);
    }
  }
  return out;
}

/** The class a concrete hand belongs to. */
export function classOf(a: Card, b: Card): HandClass {
  const [hi, lo] = a >> 2 >= b >> 2 ? [a, b] : [b, a];
  const name = RANKS[hi >> 2]! + RANKS[lo >> 2]! + (hi >> 2 === lo >> 2 ? '' : (hi & 3) === (lo & 3) ? 's' : 'o');
  return handClass(name);
}

/** Combos of the list that use none of the given cards. */
export function liveCombos(combos: readonly (readonly Card[])[], blocked: readonly Card[]): [Card, Card][] {
  const taken = new Uint8Array(DECK_SIZE);
  for (const c of blocked) taken[c] = 1;
  return combos.filter((c) => !taken[c[0]!] && !taken[c[1]!]) as [Card, Card][];
}

/**
 * Finds `count` pairwise disjoint combos, or null when there are none.
 * Villains are interchangeable, so only increasing index sets are tried; a branch is cut when the
 * remaining combos do not even cover enough distinct free cards.
 */
export function disjointCombos(combos: readonly (readonly Card[])[], count: number): number[] | null {
  const taken = new Uint8Array(DECK_SIZE);
  const seen = new Uint8Array(DECK_SIZE);
  const chosen: number[] = [];
  const reachable = (start: number): number => {
    seen.fill(0);
    let cards = 0;
    for (let i = start; i < combos.length; i++) {
      const [a, b] = combos[i]! as [Card, Card];
      if (taken[a] || taken[b]) continue;
      cards += 1 - seen[a]! + 1 - seen[b]!;
      seen[a] = seen[b] = 1;
    }
    return cards;
  };
  const search = (start: number): boolean => {
    if (chosen.length === count) return true;
    if (reachable(start) < 2 * (count - chosen.length)) return false;
    for (let i = start; i <= combos.length - (count - chosen.length); i++) {
      const [a, b] = combos[i]! as [Card, Card];
      if (taken[a] || taken[b]) continue;
      taken[a] = taken[b] = 1;
      chosen.push(i);
      if (search(i + 1)) return true;
      chosen.pop();
      taken[a] = taken[b] = 0;
    }
    return false;
  };
  return search(0) ? chosen : null;
}
