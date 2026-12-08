import type { ClientFrame, Street, TableView } from './protocol.ts';

export type PreAction = 'checkFold' | 'callAny';

/** A move picked ahead of the turn, with what the table looked like when it was picked. */
export interface Armed {
  kind: PreAction;
  handId: number;
  street: Street;
  bet: number;
}

export const PRE_LABEL: Record<PreAction, string> = { checkFold: 'Чек/Фолд', callAny: 'Колл любой' };

/** Moves can be picked ahead while I hold cards and wait for my turn. */
export function canPreAct(t: TableView): boolean {
  const h = t.hand;
  const me = t.you.seat !== null ? t.seats[t.you.seat] : null;
  if (!h || !me || !me.inHand || me.folded || me.allIn || !t.you.hole) return false;
  return h.toActSeat !== null && h.toActSeat !== t.you.seat;
}

export function arm(kind: PreAction, t: TableView): Armed | null {
  if (!canPreAct(t)) return null;
  return { kind, handId: t.hand!.id, street: t.hand!.street, bet: t.hand!.currentBet };
}

/**
 * Whether a picked move still stands. Both last one street of one hand; «Чек/Фолд» also goes the
 * moment someone bets, so a raise behind it is my own decision again.
 */
export function stillArmed(a: Armed | null, t: TableView): Armed | null {
  const h = t.hand;
  if (!a || !h || h.id !== a.handId || h.street !== a.street) return null;
  const me = t.you.seat !== null ? t.seats[t.you.seat] : null;
  if (!me || !me.inHand || me.folded || me.allIn) return null;
  if (a.kind === 'checkFold' && h.currentBet !== a.bet) return null;
  return a;
}

/** The frame to send when my turn comes with a move picked. */
export function armedFrame(a: Armed, t: TableView): ClientFrame | null {
  const l = t.you.legal;
  if (!l || stillArmed(a, t) === null) return null;
  if (l.canCheck) return { t: 'act', action: 'check' };
  return a.kind === 'checkFold' ? { t: 'act', action: 'fold' } : { t: 'act', action: 'call' };
}
