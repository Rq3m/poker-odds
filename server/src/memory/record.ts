import type { Card } from '../../../src/engine/cards.ts';
import { VARIANTS, type Variant } from '../../../src/engine/variants.ts';
import { potTotal, type HandState, type Street } from '../hand.ts';
import type { Rules, TableState } from '../table.ts';
import type { TournamentConfig } from '../tournament.ts';

export interface Person {
  id: string;
  name: string;
  photo: string | null;
}

export interface TableSettings {
  variant: Variant;
  smallBlind: number;
  bigBlind: number;
  helper: boolean;
  rules: Rules;
  groupLink: string | null;
  tournament: TournamentConfig | null;
}

export interface TableMeta {
  id: string;
  creator: Person;
  createdAt: number;
  settings: TableSettings;
}

export interface PlayerLine {
  userId: string;
  name: string;
  photo: string | null;
  seat: number;
  net: number;
  won: number;
  hole: Card[];
  shown: Card[];
  folded: boolean;
  vpip: boolean;
  pfr: boolean;
  aggr: number;
  calls: number;
  sawFlop: boolean;
  showdown: boolean;
  riverBet: boolean;
}

export interface HandRecord {
  table: TableMeta;
  handId: number;
  at: number;
  variant: Variant;
  smallBlind: number;
  bigBlind: number;
  board: Card[];
  runs: Card[][] | null;
  pot: number;
  byFold: boolean;
  /** Board size when the betting closed with someone all-in and cards still to come. */
  allInBoard: number | null;
  pots: { amount: number; winners: string[] }[];
  players: PlayerLine[];
}

export interface Reveal {
  tableId: string;
  handId: number;
  shown: Record<string, Card[]>;
}

export type LedgerEntry =
  { t: 'open'; table: TableMeta } | { t: 'hand'; hand: HandRecord } | { t: 'reveal'; reveal: Reveal };

const isVariant = (x: unknown): x is Variant => typeof x === 'string' && Object.hasOwn(VARIANTS, x);

export const variantOf = (x: object): Variant => ('variant' in x && isVariant(x.variant) ? x.variant : 'holdem');

const photoOf = (x: object | undefined): string | null =>
  x && 'photo' in x && typeof x.photo === 'string' ? x.photo : null;

function person(s: TableState, id: string): Person {
  const m = s.members[id];
  return { id, name: m?.name ?? '', photo: photoOf(m) };
}

export function tableMeta(s: TableState): TableMeta {
  return {
    id: s.id,
    creator: person(s, s.creatorId),
    createdAt: s.createdAt,
    settings: {
      variant: variantOf(s),
      smallBlind: s.smallBlind,
      bigBlind: s.bigBlind,
      helper: s.helper,
      rules: { ...s.rules },
      groupLink: s.groupLink,
      tournament: s.tournament?.config ?? null,
    },
  };
}

export interface Actions {
  vpip: boolean;
  pfr: boolean;
  aggr: number;
  calls: number;
  riverBet: boolean;
  foldedOn: Street | null;
}

const BLINDS: readonly string[] = ['sb', 'bb', 'straddle', 'post'];
const BOARD_AT: Record<Street, number> = { preflop: 0, flop: 3, turn: 4, river: 5 };

/** Replays the hand's log into what the stats need, per seat. */
export function actionsBySeat(h: HandState): Map<number, Actions> {
  const out = new Map<number, Actions>(
    h.players.map((p) => [p.seat, { vpip: false, pfr: false, aggr: 0, calls: 0, riverBet: false, foldedOn: null }]),
  );
  let street: Street = 'preflop';
  let top = 0;
  for (const e of h.log) {
    if (e.street !== street) {
      street = e.street;
      top = 0;
    }
    const a = out.get(e.seat);
    if (a && !BLINDS.includes(e.action)) {
      const raise = e.action === 'bet' || e.action === 'raise' || (e.action === 'allin' && e.to > top);
      const call = e.action === 'call' || (e.action === 'allin' && !raise);
      if (street === 'preflop') {
        a.vpip ||= raise || call;
        a.pfr ||= raise;
      } else {
        a.aggr += +raise;
        a.calls += +call;
      }
      if (street === 'river' && raise) a.riverBet = true;
      if (e.action === 'fold') a.foldedOn ??= street;
    }
    top = Math.max(top, e.to);
  }
  return out;
}

export function handRecord(s: TableState, h: HandState, at: number): HandRecord {
  const r = h.result!;
  const actions = actionsBySeat(h);
  const lastStreet = h.log.at(-1)?.street ?? 'preflop';
  return {
    table: tableMeta(s),
    handId: h.id,
    at,
    variant: variantOf(h),
    smallBlind: s.smallBlind,
    bigBlind: h.bigBlind,
    board: [...h.board],
    runs: r.runs && r.runs.map((x) => [...x.board]),
    pot: potTotal(h),
    byFold: r.byFold,
    allInBoard: !r.byFold && BOARD_AT[lastStreet] < h.board.length ? BOARD_AT[lastStreet] : null,
    pots: r.pots.map((p) => ({ amount: p.amount, winners: [...p.winners] })),
    players: h.players.map((p) => {
      const a = actions.get(p.seat)!;
      const { name, photo } = person(s, p.userId);
      return {
        userId: p.userId,
        name,
        photo,
        seat: p.seat,
        net: p.stack - p.start,
        won: r.won[p.userId] ?? 0,
        hole: [...p.hole],
        shown: [...(r.shown[p.userId] ?? [])],
        folded: p.folded,
        vpip: a.vpip,
        pfr: a.pfr,
        aggr: a.aggr,
        calls: a.calls,
        sawFlop: h.board.length >= 3 && a.foldedOn !== 'preflop',
        showdown: !r.byFold && !p.folded,
        riverBet: a.riverBet,
      };
    }),
  };
}
