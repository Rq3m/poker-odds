import { fromCodes, type Card } from '../src/engine/cards.ts';
import { calculateEquity, equityVsHands } from '../src/engine/equity.ts';
import { evaluate } from '../src/engine/evaluator.ts';
import { classCombos, handClass, liveCombos } from '../src/engine/hands.ts';
import { Sfc32 } from '../src/engine/random.ts';
import { styleRange, type Style } from '../src/engine/ranges.ts';

export const pp = (x: number) => x * 100;
export const range = (names: string) => names.split(' ').flatMap((n) => classCombos(handClass(n)));
export const vsRange = (hero: string, combos: readonly (readonly Card[])[], board = '', opponents = 1, dead = '', exactLimit?: number) =>
  calculateEquity(
    { hero: fromCodes(hero), board: fromCodes(board), dead: fromCodes(dead), randomOpponents: opponents, opponentRange: combos },
    exactLimit === undefined ? {} : { exactLimit },
  );
export const vsStyle = (hero: string, style: Style, board = '', opponents = 1, dead = '', exactLimit?: number) =>
  vsRange(hero, styleRange(style).combos, board, opponents, dead, exactLimit);

/** Heads-up vs a range by brute force: the plain average of the exact equity against every live combo. */
export function bruteForce(hero: string, combos: readonly (readonly Card[])[], board = '', dead = ''): number {
  const h = fromCodes(hero);
  const b = fromCodes(board);
  const d = fromCodes(dead);
  const live = liveCombos(combos, [...h, ...b, ...d]);
  return live.reduce((sum, v) => sum + equityVsHands(h, [v], b, {}, d).equity, 0) / live.length;
}

/** Plain rejection sampling: every opponent uniform from the live combos, redeal on any shared card. */
export function rejectionEquity(hero: string, combos: readonly (readonly Card[])[], board: string, opponents: number, deals: number, seed: number) {
  const h = fromCodes(hero);
  const b = fromCodes(board);
  const live = liveCombos(combos, [...h, ...b]);
  const rng = new Sfc32(seed);
  let sum = 0;
  let sumSq = 0;
  for (let d = 0; d < deals; d++) {
    let villains: (readonly Card[])[];
    do {
      villains = Array.from({ length: opponents }, () => live[rng.below(live.length)]!);
    } while (new Set(villains.flat()).size !== 2 * opponents);
    const taken = new Set([...h, ...b, ...villains.flat()]);
    const deck = Array.from({ length: 52 }, (_, i) => i).filter((c) => !taken.has(c));
    const runout = [...b];
    while (runout.length < 5) runout.push(deck.splice(rng.below(deck.length), 1)[0]!);
    const mine = evaluate([...h, ...runout]);
    const theirs = villains.map((v) => evaluate([...v, ...runout]));
    const best = Math.max(...theirs);
    const x = mine > best ? 1 : mine === best ? 1 / (1 + theirs.filter((t) => t === best).length) : 0;
    sum += x;
    sumSq += x * x;
  }
  const equity = sum / deals;
  return { equity, stdError: Math.sqrt((sumSq / deals - equity * equity) / deals) };
}
