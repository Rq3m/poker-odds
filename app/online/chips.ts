export const DENOMS = [1000, 500, 100, 25, 5, 1] as const;
export type Denom = (typeof DENOMS)[number];

export interface Column {
  denom: Denom;
  count: number;
}

/** Fewest chips that make the amount, largest first. */
export function chipSplit(amount: number): Column[] {
  let rest = Math.max(0, Math.floor(amount));
  const out: Column[] = [];
  for (const denom of DENOMS) {
    const count = Math.floor(rest / denom);
    if (count > 0) out.push({ denom, count });
    rest -= count * denom;
  }
  return out;
}

/**
 * What a stack on the felt shows: one column per denomination, the biggest ones first, each no taller
 * than `tall`. A big amount piles up its top chips; the small change of a huge stack is left out.
 */
export function stackOf(amount: number, columns = 3, tall = 8): Column[] {
  return chipSplit(amount)
    .slice(0, columns)
    .map((c) => ({ denom: c.denom, count: Math.min(tall, c.count) }));
}

/** Split a pot between winners the way the server does: equal shares, odd chips to the first ones. */
export function shares(amount: number, winners: number): number[] {
  if (winners <= 0) return [];
  const base = Math.floor(amount / winners);
  const odd = amount - base * winners;
  return Array.from({ length: winners }, (_, i) => base + (i < odd ? 1 : 0));
}
