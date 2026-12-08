import { rankOf, suitOf, type Card } from '../../src/engine/cards.ts';
import { categoryOf } from '../../src/engine/evaluator.ts';
import { legal, potTotal, type Legal, type LoggedAction, type Street } from './hand.ts';
import type { Issued, TableState } from './table.ts';

export const cardCode = (c: Card): string => '23456789TJQKA'[rankOf(c)]! + 'cdhs'[suitOf(c)]!;
const codes = (cards: readonly Card[]): string[] => cards.map(cardCode);

export interface SeatView {
  userId: string;
  name: string;
  chips: number;
  online: boolean;
  sittingOut: boolean;
  inHand: boolean;
  folded: boolean;
  allIn: boolean;
  bet: number;
}

export interface MemberView {
  userId: string;
  name: string;
  chips: number;
  seat: number | null;
  online: boolean;
}

export interface HandView {
  id: number;
  street: Street;
  button: number;
  sbSeat: number;
  bbSeat: number;
  board: string[];
  pot: number;
  currentBet: number;
  toActSeat: number | null;
  deadline: number | null;
  actions: LoggedAction[];
}

export interface LastHandView {
  id: number;
  board: string[];
  byFold: boolean;
  pots: { amount: number; winners: string[]; eligible: string[] }[];
  delta: Record<string, number>;
  shown: Record<string, { cards: string[]; category: number }>;
}

export interface YouView {
  userId: string;
  isCreator: boolean;
  isOwner: boolean;
  seat: number | null;
  chips: number;
  hole: string[] | null;
  legal: Legal | null;
}

export interface TableView {
  id: string;
  creatorId: string;
  smallBlind: number;
  bigBlind: number;
  helper: boolean;
  running: boolean;
  ownerChanceEnabled: boolean;
  ownerChance?: number | null;
  seats: (SeatView | null)[];
  members: MemberView[];
  hand: HandView | null;
  lastHand: LastHandView | null;
  nextHandAt: number | null;
  issued: Issued[];
  you: YouView;
}

export interface ViewContext {
  ownerId: string | null;
  online: ReadonlySet<string>;
}

export function viewFor(s: TableState, userId: string, ctx: ViewContext): TableView {
  const h = s.hand;
  const handPlayer = (id: string) => h?.players.find((p) => p.userId === id);
  const chipsOf = (id: string): number => handPlayer(id)?.stack ?? s.members[id]?.chips ?? 0;
  const isOwner = ctx.ownerId !== null && userId === ctx.ownerId;
  const me = s.members[userId];
  const myIdx = h ? h.players.findIndex((p) => p.userId === userId) : -1;

  const view: TableView = {
    id: s.id,
    creatorId: s.creatorId,
    smallBlind: s.smallBlind,
    bigBlind: s.bigBlind,
    helper: s.helper,
    running: s.running,
    ownerChanceEnabled: ctx.ownerId !== null,
    seats: s.seats.map((id) => {
      if (!id) return null;
      const m = s.members[id]!;
      const p = handPlayer(id);
      return {
        userId: id,
        name: m.name,
        chips: chipsOf(id),
        online: ctx.online.has(id),
        sittingOut: m.sittingOut,
        inHand: !!p,
        folded: p?.folded ?? false,
        allIn: p?.allIn ?? false,
        bet: p?.bet ?? 0,
      };
    }),
    members: Object.values(s.members).map((m) => ({
      userId: m.id,
      name: m.name,
      chips: chipsOf(m.id),
      seat: m.seat,
      online: ctx.online.has(m.id),
    })),
    hand: h && {
      id: h.id,
      street: h.street,
      button: h.button,
      sbSeat: h.sbSeat,
      bbSeat: h.bbSeat,
      board: codes(h.board),
      pot: potTotal(h),
      currentBet: h.currentBet,
      toActSeat: h.toAct === null ? null : h.players[h.toAct]!.seat,
      deadline: h.deadline,
      actions: h.log,
    },
    lastHand: s.lastHand && {
      id: s.lastHand.id,
      board: codes(s.lastHand.board),
      byFold: s.lastHand.byFold,
      pots: s.lastHand.pots,
      delta: s.lastHand.delta,
      shown: Object.fromEntries(
        Object.entries(s.lastHand.shown).map(([id, cards]) => [
          id,
          { cards: codes(cards), category: categoryOf(s.lastHand!.values[id]!) },
        ]),
      ),
    },
    nextHandAt: s.running ? s.nextHandAt : null,
    issued: s.issued,
    you: {
      userId,
      isCreator: userId === s.creatorId,
      isOwner,
      seat: me?.seat ?? null,
      chips: chipsOf(userId),
      hole: myIdx >= 0 ? codes(h!.players[myIdx]!.hole) : null,
      legal: h && myIdx >= 0 && h.toAct === myIdx ? legal(h, myIdx) : null,
    },
  };
  if (isOwner) view.ownerChance = s.ownerChance;
  return view;
}
