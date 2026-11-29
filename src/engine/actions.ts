import { DECK_SIZE, type Card } from './cards.ts';
import { CARD_HI, CARD_LO, rankPacked } from './evaluator.ts';
import { dealable, liveRanges } from './equity.ts';
import type { Style } from './ranges.ts';
import { FLUSH_DRAW, GUTSHOT, OPEN_ENDED, drawsOf } from './villain.ts';

export type Street = 'flop' | 'turn' | 'river';
export const STREETS: readonly Street[] = ['flop', 'turn', 'river'];
/** «чек»: everyone checked; «ставка»: one villain bet, the rest called; «рейз»: one villain raised, the rest called. */
export type Action = 'check' | 'bet' | 'raise';
export type Actions = Partial<Record<Street, Action>>;

/** Board cards seen on the street: 3 on the flop, 4 on the turn, 5 on the river. */
export const STREET_CARDS: Record<Street, number> = { flop: 3, turn: 4, river: 5 };

export interface Narrowing {
  /** Share of his current range the aggressor keeps after a bet. */
  bet: number;
  /** Share kept after a raise. */
  raise: number;
  /** Share a caller keeps: he folds the weakest 1 − call. */
  call: number;
}

/**
 * How much of the range survives an action, by style: the main knobs of the model.
 * `any` (any two cards) acts like loose: no preflop filter, so no reason to be choosy later.
 */
export const NARROWING: Record<Style, Narrowing> = {
  tight: { bet: 0.35, raise: 0.15, call: 0.6 },
  normal: { bet: 0.45, raise: 0.2, call: 0.7 },
  loose: { bet: 0.55, raise: 0.3, call: 0.8 },
  any: { bet: 0.55, raise: 0.3, call: 0.8 },
};

/** Outs a strong draw counts as. A lone gutshot is not a strong draw. */
export const DRAW_OUTS = { flush: 9, straight: 8, flushAndGutshot: 12, flushAndStraight: 15 };
/**
 * A strong draw is credited with this many times its chance to hit by the river: a bet with a draw
 * wins when it hits and also when the others fold, so bettors treat it like a good made hand.
 */
export const DRAW_WEIGHT = 2;

export type Combo = readonly [Card, Card];

/** Outs of the strong draw `hole` has on a flop or turn, 0 when none. */
export function drawOuts(hole: readonly Card[], board: readonly Card[]): number {
  const bits = drawsOf(hole, board);
  const flush = bits & (1 << FLUSH_DRAW);
  if (bits & (1 << OPEN_ENDED)) return flush ? DRAW_OUTS.flushAndStraight : DRAW_OUTS.straight;
  if (flush) return bits & (1 << GUTSHOT) ? DRAW_OUTS.flushAndGutshot : DRAW_OUTS.flush;
  return 0;
}

/** Chance to hit `outs` by the river among the cards the holder cannot see. */
export function hitChance(outs: number, boardSize: number): number {
  if (boardSize >= 5 || outs <= 0) return 0;
  const left = 52 - boardSize - 2;
  return boardSize === 3 ? 1 - ((left - outs) * (left - outs - 1)) / (left * (left - 1)) : outs / left;
}

/**
 * Strength of each combo of a range on a board: `made`, the share of the range's other combos its
 * hand beats right now (ties count half), plus credit for a strong draw,
 * made + (1 − made) × min(1, DRAW_WEIGHT × P(hit by the river)). In [0, 1]; on the river it is `made`.
 * Only the board and the range matter, never hero's or dead cards: the villain cannot see them.
 */
export function strengths(range: readonly Combo[], board: readonly Card[]): Float64Array {
  if (board.length < 3 || board.length > 5) throw new Error('strength needs a flop, turn or river');
  let lo = 0;
  let hi = 0;
  const onBoard = new Uint8Array(DECK_SIZE);
  for (const c of board) {
    onBoard[c] = 1;
    lo |= CARD_LO[c]!;
    hi |= CARD_HI[c]!;
  }
  const n = range.length;
  const values = new Float64Array(n);
  range.forEach(([a, b], k) => {
    if (onBoard[a] || onBoard[b]) throw new Error('combo shares a card with the board');
    values[k] = rankPacked(lo | CARD_LO[a]! | CARD_LO[b]!, hi | CARD_HI[a]! | CARD_HI[b]!);
  });
  const sorted = Float64Array.from(values).sort();
  const firstAtLeast = (v: number): number => {
    let l = 0;
    let r = n;
    while (l < r) {
      const m = (l + r) >> 1;
      if (sorted[m]! < v) l = m + 1;
      else r = m;
    }
    return l;
  };

  const out = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const v = values[k]!;
    const less = firstAtLeast(v);
    const equal = firstAtLeast(v + 1) - less - 1;
    const made = n > 1 ? (less + equal / 2) / (n - 1) : 1;
    const outs = board.length < 5 ? drawOuts(range[k]!, board) : 0;
    const credit = outs ? Math.min(1, DRAW_WEIGHT * hitChance(outs, board.length)) : 0;
    out[k] = made + (1 - made) * credit;
  }
  return out;
}

/**
 * The strongest `share` of the combos by `strengths` on this board. Every combo tied with the
 * last one kept is kept too, so the cut is deterministic and smaller shares give subsets.
 */
export function strongest(combos: readonly Combo[], board: readonly Card[], share: number): Combo[] {
  if (!(share > 0 && share <= 1)) throw new Error('share must be in (0, 1]');
  const onBoard = new Set(board);
  const here = combos.filter(([a, b]) => !onBoard.has(a) && !onBoard.has(b));
  if (share === 1 || here.length === 0) return here;
  const s = strengths(here, board);
  const order = Float64Array.from(s).sort().reverse();
  const keep = Math.max(1, Math.ceil(share * here.length - 1e-9));
  const cut = order[keep - 1]!;
  return here.filter((_, k) => s[k]! >= cut);
}

export type Role = 'aggressor' | 'caller';

/** One villain's range after the actions, street by street, each on the board as it was then. */
export function narrowRange(
  range: readonly Combo[],
  board: readonly Card[],
  actions: Actions,
  style: Style,
  role: Role,
  streets: readonly Street[] = STREETS,
): Combo[] {
  let current: Combo[] = [...range];
  for (const street of streets) {
    const action = actions[street];
    const size = STREET_CARDS[street];
    if (!action || action === 'check' || board.length < size) continue;
    const table = NARROWING[style];
    const share = role === 'caller' ? table.call : action === 'raise' ? table.raise : table.bet;
    current = strongest(current, board.slice(0, size), share);
  }
  return current;
}

export const STREET_IN: Record<Street, string> = { flop: 'на флопе', turn: 'на тёрне', river: 'на ривере' };
const ACTION_WORD: Record<Action, string> = { check: 'чек', bet: 'ставка', raise: 'рейз' };

export const actionLabel = (street: Street, action: Action): string => `${STREET_IN[street]} ${ACTION_WORD[action]}`;

export interface ActionRanges {
  /** Live combos per opponent, hero's and dead cards removed; with a bet or raise the first is the aggressor. */
  ranges: Combo[][];
  /** Streets whose actions narrowed the ranges. */
  applied: Street[];
  /** Russian note when some actions had to be left out. */
  note: string | null;
}

/**
 * Ranges of the opponents after the actions. The same villain is the aggressor on every street
 * with a bet or a raise; the others are callers. When the narrowed ranges can no longer give every
 * opponent a hand (hero's and dead cards block them), the latest street is dropped, then the next one.
 */
export function actionRanges(
  range: readonly Combo[],
  board: readonly Card[],
  actions: Actions | undefined,
  style: Style,
  opponents: number,
  blocked: readonly Card[],
): ActionRanges {
  const used = STREETS.filter(
    (s) => board.length >= STREET_CARDS[s] && (actions?.[s] === 'bet' || actions?.[s] === 'raise'),
  );
  const plain = (): Combo[][] => liveRanges(Array.from({ length: opponents }, () => range), blocked);
  if (!actions || used.length === 0) return { ranges: plain(), applied: [], note: null };

  for (let k = used.length; k > 0; k--) {
    const streets = used.slice(0, k);
    const aggressor = narrowRange(range, board, actions, style, 'aggressor', streets);
    const caller = narrowRange(range, board, actions, style, 'caller', streets);
    const ranges = liveRanges([aggressor, ...Array.from({ length: opponents - 1 }, () => caller)], blocked);
    if (dealable(ranges)) {
      const dropped = used.slice(k);
      return { ranges, applied: streets, note: dropped.length ? droppedNote(dropped, actions) : null };
    }
  }
  return { ranges: plain(), applied: [], note: droppedNote(used, actions) };
}

function droppedNote(dropped: readonly Street[], actions: Actions): string {
  const what = dropped.map((s) => actionLabel(s, actions[s]!)).join(', ');
  return `Не учитываю ${what}: после этого у соперников не остаётся рук, твои и вышедшие карты их блокируют`;
}
