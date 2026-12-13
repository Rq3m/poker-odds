import { DECK_SIZE, type Card } from '../../src/engine/cards.ts';
import { binom } from '../../src/engine/counting.ts';
import { CARD_HI, CARD_LO, rankPacked } from '../../src/engine/evaluator.ts';
import { Sfc32 } from '../../src/engine/random.ts';
import { evaluateHand, VARIANTS, type Variant } from '../../src/engine/variants.ts';

/**
 * Each player's share of the pot with every hand face up: all ways to finish the board, ties split.
 * Exact; nine hands before the flop are about 280 000 boards.
 */
export function showdownOdds(hands: readonly (readonly Card[])[], board: readonly Card[], dead: readonly Card[] = []): number[] {
  const n = hands.length;
  const used = new Set<Card>([...board, ...hands.flat(), ...dead]);
  const left: Card[] = [];
  for (let c = 0; c < DECK_SIZE; c++) if (!used.has(c)) left.push(c);
  const need = 5 - board.length;
  let lo0 = 0;
  let hi0 = 0;
  for (const c of board) {
    lo0 |= CARD_LO[c]!;
    hi0 |= CARD_HI[c]!;
  }
  const handLo = hands.map((h) => h.reduce((m, c) => m | CARD_LO[c]!, 0));
  const handHi = hands.map((h) => h.reduce((m, c) => m | CARD_HI[c]!, 0));
  const won = new Float64Array(n);
  const value = new Int32Array(n);
  let boards = 0;

  const settle = (lo: number, hi: number) => {
    let best = -1;
    let ties = 0;
    for (let i = 0; i < n; i++) {
      const v = rankPacked(lo | handLo[i]!, hi | handHi[i]!);
      value[i] = v;
      if (v > best) {
        best = v;
        ties = 1;
      } else if (v === best) ties++;
    }
    const share = 1 / ties;
    for (let i = 0; i < n; i++) if (value[i] === best) won[i]! += share;
    boards++;
  };

  const walk = (from: number, k: number, lo: number, hi: number) => {
    if (k === 0) return settle(lo, hi);
    for (let i = from; i <= left.length - k; i++) {
      const c = left[i]!;
      walk(i + 1, k - 1, lo | CARD_LO[c]!, hi | CARD_HI[c]!);
    }
  };

  if (need < 0 || n === 0) return hands.map(() => 0);
  walk(0, need, lo0, hi0);
  return Array.from(won, (w) => w / boards);
}

/**
 * The same for Omaha and short deck, by the variant's rules: every runout when there are at most
 * `limit` of them, else `limit` runouts drawn with a fixed seed, so the numbers do not jump.
 */
export function variantOdds(variant: Variant, hands: readonly (readonly Card[])[], board: readonly Card[], limit = 20_000, dead: readonly Card[] = []): number[] {
  const n = hands.length;
  const need = 5 - board.length;
  if (need < 0 || n === 0) return hands.map(() => 0);
  const used = new Set<Card>([...board, ...hands.flat(), ...dead]);
  const left = VARIANTS[variant].deck.filter((c) => !used.has(c));
  const full = [...board];
  const won = new Float64Array(n);
  let boards = 0;

  const settle = () => {
    const values = hands.map((h) => evaluateHand(variant, h, full));
    const best = Math.max(...values);
    const ties = values.filter((v) => v === best).length;
    values.forEach((v, i) => v === best && (won[i]! += 1 / ties));
    boards++;
  };

  const walk = (from: number, k: number) => {
    if (k === 0) return settle();
    for (let i = from; i <= left.length - k; i++) {
      full[5 - k] = left[i]!;
      walk(i + 1, k - 1);
    }
  };

  if (binom(left.length, need) <= limit) walk(0, need);
  else {
    const rng = new Sfc32(0x0dd5);
    const pool = [...left];
    for (let s = 0; s < limit; s++) {
      for (let k = 0; k < need; k++) {
        const j = k + rng.below(pool.length - k);
        [pool[k], pool[j]] = [pool[j]!, pool[k]!];
        full[board.length + k] = pool[k]!;
      }
      settle();
    }
  }
  return Array.from(won, (w) => w / boards);
}
