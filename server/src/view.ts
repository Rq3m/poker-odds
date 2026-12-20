import { rankOf, suitOf, type Card } from '../../src/engine/cards.ts';
import { categoryOf } from '../../src/engine/evaluator.ts';
import type { Variant } from '../../src/engine/variants.ts';
import { legal, potTotal, type Legal, type LoggedAction, type Street } from './hand.ts';
import { bombIn, waitingFor, type Issued, type Rules, type TableState } from './table.ts';
import { registrationOpen, type Level, type Rematch } from './tournament.ts';

export const cardCode = (c: Card): string => '23456789TJQKA'[rankOf(c)]! + 'cdhs'[suitOf(c)]!;
const codes = (cards: readonly Card[]): string[] => cards.map(cardCode);

export interface SeatView {
  portrait?: number;
  userId: string;
  name: string;
  photo: string | null;
  chips: number;
  online: boolean;
  sittingOut: boolean;
  inHand: boolean;
  folded: boolean;
  allIn: boolean;
  bet: number;
  timeBank: number;
  straddle: boolean;
  owesBlind: boolean;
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
  ante: number;
  bomb: number | null;
  board: string[];
  pot: number;
  currentBet: number;
  toActSeat: number | null;
  deadline: number | null;
  timeBank: boolean;
  pausedLeft: number | null;
  straddleSeat: number | null;
  runItTwice: Record<string, boolean | null> | null;
  actions: LoggedAction[];
}

export interface RunView {
  board: string[];
  pots: { amount: number; winners: string[] }[];
}

export interface LastHandView {
  replay?: {
    players: { seat: number; userId: string; ante: number }[];
    actions: LoggedAction[];
  };
  id: number;
  board: string[];
  byFold: boolean;
  pots: { amount: number; winners: string[]; eligible: string[] }[];
  delta: Record<string, number>;
  shown: Record<string, { cards: string[]; category: number | null }>;
  runs: RunView[] | null;
  deciding: string[];
}

export interface YouView {
  userId: string;
  isCreator: boolean;
  seat: number | null;
  chips: number;
  hole: string[] | null;
  legal: Legal | null;
  canRabbit: boolean;
  rabbit: string[] | null;
}

export interface StandingView {
  place: number;
  userId: string;
  name: string;
  photo: string | null;
  hands: number;
  bustedAt: number | null;
  handId: number | null;
}

export interface TournamentView {
  status: 'registering' | 'running' | 'paused' | 'finished';
  startingStack: number;
  levels: Level[];
  levelMinutes: number | null;
  levelHands: number | null;
  lateRegLevels: number;
  registrationOpen: boolean;
  level: number;
  levelEndsAt: number | null;
  levelLeftMs: number | null;
  levelHandsLeft: number | null;
  entrants: number;
  playersLeft: number;
  startedAt: number | null;
  finishedAt: number | null;
  standings: StandingView[];
  next: Rematch | null;
}

export interface BombView {
  every: number | null;
  blinds: number;
  marked: boolean;
  handsLeft: number | null;
}

export interface TableView {
  id: string;
  mode: 'cash' | 'tournament';
  variant: Variant;
  limit: 'no-limit' | 'pot-limit';
  creatorId: string;
  smallBlind: number;
  bigBlind: number;
  helper: boolean;
  running: boolean;
  seats: (SeatView | null)[];
  members: MemberView[];
  hand: HandView | null;
  lastHand: LastHandView | null;
  nextHandAt: number | null;
  waitUntil: number | null;
  issued: Issued[];
  tournament: TournamentView | null;
  rules: Rules;
  bomb: BombView;
  groupLink: string | null;
  you: YouView;
}

export function viewFor(s: TableState, userId: string, online: ReadonlySet<string>): TableView {
  const h = s.hand;
  const handPlayer = (id: string) => h?.players.find((p) => p.userId === id);
  const chipsOf = (id: string): number => handPlayer(id)?.stack ?? s.members[id]?.chips ?? 0;
  const me = s.members[userId];
  const myIdx = h ? h.players.findIndex((p) => p.userId === userId) : -1;
  const t = s.tournament ?? null;
  const last = s.lastHand;
  const deciding = waitingFor(s, online);

  return {
    id: s.id,
    mode: t ? 'tournament' : 'cash',
    variant: s.variant,
    limit: s.variant === 'omaha' ? 'pot-limit' : 'no-limit',
    creatorId: s.creatorId,
    smallBlind: s.smallBlind,
    bigBlind: s.bigBlind,
    helper: s.helper,
    running: s.running,
    seats: s.seats.map((id) => {
      if (!id) return null;
      const m = s.members[id]!;
      const p = handPlayer(id);
      return {
        userId: id,
        name: m.name,
        photo: m.photo ?? null,
        portrait: m.portrait,
        chips: chipsOf(id),
        online: online.has(id),
        sittingOut: m.sittingOut,
        inHand: !!p,
        folded: p?.folded ?? false,
        allIn: p?.allIn ?? false,
        bet: p?.bet ?? 0,
        timeBank: m.bank,
        straddle: m.straddle,
        owesBlind: m.owes,
      };
    }),
    members: Object.values(s.members).map((m) => ({
      userId: m.id,
      name: m.name,
      chips: chipsOf(m.id),
      seat: m.seat,
      online: online.has(m.id),
    })),
    hand: h && {
      id: h.id,
      street: h.street,
      button: h.button,
      sbSeat: h.sbSeat,
      bbSeat: h.bbSeat,
      ante: h.ante ?? 0,
      bomb: h.bomb,
      board: codes(h.board),
      pot: potTotal(h),
      currentBet: h.currentBet,
      toActSeat: h.toAct === null ? null : h.players[h.toAct]!.seat,
      deadline: h.pausedAt === null ? h.deadline : null,
      timeBank: h.bankFrom !== null,
      pausedLeft: h.pausedAt !== null && h.deadline !== null ? Math.max(0, h.deadline - h.pausedAt) : null,
      straddleSeat: h.straddleSeat,
      runItTwice: h.votes,
      actions: h.log,
    },
    lastHand: last && {
      replay: last.replay,
      id: last.id,
      board: codes(last.board),
      byFold: last.byFold,
      pots: last.pots,
      delta: last.delta,
      shown: Object.fromEntries(
        Object.entries(last.shown).map(([id, cards]) => [
          id,
          {
            cards: codes(cards),
            category: cards.length === last.holes[id]?.length && id in last.values ? categoryOf(last.values[id]!) : null,
          },
        ]),
      ),
      runs: last.runs && last.runs.map((r) => ({ board: codes(r.board), pots: r.pots })),
      deciding,
    },
    nextHandAt: s.running ? s.nextHandAt : null,
    waitUntil: deciding.length ? s.waitUntil : null,
    issued: s.issued,
    tournament: t && {
      status: t.status === 'running' && !s.running ? 'paused' : t.status,
      startingStack: t.config.startingStack,
      levels: t.config.levels,
      levelMinutes: t.config.levelMinutes,
      levelHands: t.config.levelHands,
      lateRegLevels: t.config.lateRegLevels,
      registrationOpen: registrationOpen(t),
      level: t.level,
      levelEndsAt: t.levelEndsAt,
      levelLeftMs: t.levelLeftMs,
      levelHandsLeft:
        t.config.levelHands === null || t.level === t.config.levels.length - 1
          ? null
          : Math.max(0, t.config.levelHands - t.handsInLevel),
      entrants: t.entrants.length,
      playersLeft: t.entrants.length - t.standings.filter((x) => x.bustedAt !== null).length,
      startedAt: t.startedAt,
      finishedAt: t.finishedAt,
      standings: t.standings.map((x) => ({ ...x, name: s.members[x.userId]?.name ?? '', photo: s.members[x.userId]?.photo ?? null })),
      next: t.next ?? null,
    },
    rules: s.rules,
    bomb: { every: s.bomb.every, blinds: s.bomb.blinds, marked: s.bomb.marked, handsLeft: t ? null : bombIn(s.bomb) },
    groupLink: s.groupLink,
    you: {
      userId,
      isCreator: userId === s.creatorId,
      seat: me?.seat ?? null,
      chips: chipsOf(userId),
      hole: myIdx >= 0 ? codes(h!.players[myIdx]!.hole) : null,
      legal: h && myIdx >= 0 && h.toAct === myIdx && h.pausedAt === null ? legal(h, myIdx) : null,
      canRabbit: !!last && last.rabbit.length > 0 && last.folded.includes(userId),
      rabbit: last?.rabbitFor.includes(userId) ? codes(last.rabbit) : null,
    },
  };
}
