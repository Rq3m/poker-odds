import type { Card } from '../../src/engine/cards.ts';
import { evaluate } from '../../src/engine/evaluator.ts';
import { GameError } from './errors.ts';

export const TURN_MS = 30_000;

export type Street = 'preflop' | 'flop' | 'turn' | 'river';
export type ActionKind = 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'allin';

export interface Seated {
  userId: string;
  seat: number;
  stack: number;
}

export interface HandPlayer {
  userId: string;
  seat: number;
  start: number;
  stack: number;
  bet: number;
  committed: number;
  folded: boolean;
  allIn: boolean;
  acted: boolean;
  actedAt: number;
  hole: Card[];
}

export interface LoggedAction {
  seat: number;
  street: Street;
  action: ActionKind | 'sb' | 'bb';
  to: number;
  auto?: true;
}

export interface Pot {
  amount: number;
  eligible: string[];
  winners: string[];
}

export interface HandResult {
  byFold: boolean;
  pots: Pot[];
  won: Record<string, number>;
  shown: Record<string, Card[]>;
  values: Record<string, number>;
}

export interface HandState {
  id: number;
  button: number;
  sbSeat: number;
  bbSeat: number;
  bigBlind: number;
  ante: number;
  players: HandPlayer[];
  board: Card[];
  rest: Card[];
  street: Street;
  currentBet: number;
  lastRaise: number;
  toAct: number | null;
  deadline: number | null;
  log: LoggedAction[];
  result: HandResult | null;
}

export interface Legal {
  canCheck: boolean;
  toCall: number;
  canRaise: boolean;
  minRaiseTo: number;
  maxRaiseTo: number;
}

const NEXT_STREET: Record<Street, Street> = { preflop: 'flop', flop: 'turn', turn: 'river', river: 'river' };

export function startHand(
  id: number,
  seated: readonly Seated[],
  buttonSeat: number,
  smallBlind: number,
  bigBlind: number,
  deck: readonly Card[],
  now: number,
  ante = 0,
): HandState {
  const n = seated.length;
  if (n < 2) throw new GameError('not_enough_players');
  const players: HandPlayer[] = seated.map((s, i) => ({
    userId: s.userId,
    seat: s.seat,
    start: s.stack,
    stack: s.stack,
    bet: 0,
    committed: 0,
    folded: false,
    allIn: false,
    acted: false,
    actedAt: 0,
    hole: [deck[i]!, deck[i + n]!],
  }));
  const buttonIdx = players.findIndex((p) => p.seat === buttonSeat);
  if (buttonIdx < 0) throw new GameError('bad_button');
  const sbIdx = n === 2 ? buttonIdx : (buttonIdx + 1) % n;
  const bbIdx = (sbIdx + 1) % n;
  const h: HandState = {
    id,
    button: buttonSeat,
    sbSeat: players[sbIdx]!.seat,
    bbSeat: players[bbIdx]!.seat,
    bigBlind,
    ante,
    players,
    board: [],
    rest: deck.slice(2 * n, 2 * n + 5),
    street: 'preflop',
    currentBet: bigBlind,
    lastRaise: bigBlind,
    toAct: null,
    deadline: null,
    log: [],
    result: null,
  };
  if (ante > 0) {
    for (const p of players) {
      const x = Math.min(ante, p.stack);
      p.stack -= x;
      p.committed += x;
      if (p.stack === 0) p.allIn = true;
    }
  }
  put(players[sbIdx]!, smallBlind);
  h.log.push({ seat: players[sbIdx]!.seat, street: 'preflop', action: 'sb', to: players[sbIdx]!.bet });
  put(players[bbIdx]!, bigBlind);
  h.log.push({ seat: players[bbIdx]!.seat, street: 'preflop', action: 'bb', to: players[bbIdx]!.bet });
  moveOn(h, bbIdx, now);
  return h;
}

function put(p: HandPlayer, amount: number): void {
  const x = Math.min(amount, p.stack);
  p.stack -= x;
  p.bet += x;
  p.committed += x;
  if (p.stack === 0) p.allIn = true;
}

const isLive = (p: HandPlayer): boolean => !p.folded;
const canStillAct = (p: HandPlayer): boolean => !p.folded && !p.allIn;

function othersCanAct(h: HandState, i: number): boolean {
  return h.players.some((q, j) => j !== i && canStillAct(q));
}

export function needsAction(h: HandState, i: number): boolean {
  const p = h.players[i]!;
  if (!canStillAct(p)) return false;
  if (p.bet < h.currentBet) return true;
  return !p.acted && othersCanAct(h, i);
}

export function legal(h: HandState, i: number): Legal {
  const p = h.players[i]!;
  const owed = h.currentBet - p.bet;
  const maxRaiseTo = p.bet + p.stack;
  const reopened = !p.acted || h.currentBet - p.actedAt >= h.lastRaise;
  return {
    canCheck: owed <= 0,
    toCall: Math.max(0, Math.min(owed, p.stack)),
    canRaise: reopened && p.stack > owed && othersCanAct(h, i),
    minRaiseTo: Math.min(h.currentBet + h.lastRaise, maxRaiseTo),
    maxRaiseTo,
  };
}

export function act(h: HandState, userId: string, kind: ActionKind, amount: number | undefined, now: number): void {
  if (h.result || h.toAct === null) throw new GameError('no_action_pending');
  const i = h.toAct;
  const p = h.players[i]!;
  if (p.userId !== userId) throw new GameError('not_your_turn');
  const l = legal(h, i);
  const before = h.currentBet;
  let logged: ActionKind = kind;

  const raiseTo = (to: number): void => {
    if (!l.canRaise) throw new GameError('cannot_raise');
    if (!Number.isSafeInteger(to)) throw new GameError('bad_amount');
    if (to > l.maxRaiseTo) throw new GameError('amount_too_big');
    if (to < l.minRaiseTo) throw new GameError('amount_too_small');
    const increment = to - h.currentBet;
    if (increment >= h.lastRaise) {
      h.lastRaise = increment;
      for (const q of h.players) if (q !== p) q.acted = false;
    }
    h.currentBet = to;
    put(p, to - p.bet);
  };

  switch (kind) {
    case 'fold':
      p.folded = true;
      break;
    case 'check':
      if (!l.canCheck) throw new GameError('cannot_check');
      break;
    case 'call':
      if (l.canCheck) throw new GameError('nothing_to_call');
      put(p, l.toCall);
      break;
    case 'bet':
    case 'raise':
      raiseTo(amount ?? Number.NaN);
      logged = before === 0 ? 'bet' : 'raise';
      break;
    case 'allin':
      if (l.maxRaiseTo <= h.currentBet) put(p, p.stack);
      else raiseTo(l.maxRaiseTo);
      break;
  }
  p.acted = true;
  p.actedAt = h.currentBet;
  h.log.push({ seat: p.seat, street: h.street, action: logged, to: p.bet });
  moveOn(h, i, now);
}

export function timeout(h: HandState, now: number): void {
  if (h.result || h.toAct === null) return;
  const i = h.toAct;
  const p = h.players[i]!;
  const kind = legal(h, i).canCheck ? 'check' : 'fold';
  act(h, p.userId, kind, undefined, now);
  h.log[h.log.length - 1]!.auto = true;
}

export function foldOut(h: HandState, userId: string, now: number): void {
  if (h.result) return;
  const i = h.players.findIndex((p) => p.userId === userId);
  const p = h.players[i];
  if (!p || !canStillAct(p)) return;
  if (h.toAct === i) {
    act(h, userId, 'fold', undefined, now);
    return;
  }
  p.folded = true;
  h.log.push({ seat: p.seat, street: h.street, action: 'fold', to: p.bet });
  if (h.players.filter(isLive).length === 1) finishByFold(h);
  else if (h.toAct !== null && !needsAction(h, h.toAct)) moveOn(h, h.toAct, now);
}

function moveOn(h: HandState, from: number, now: number): void {
  if (h.players.filter(isLive).length === 1) {
    finishByFold(h);
    return;
  }
  const n = h.players.length;
  for (let k = 1; k <= n; k++) {
    const i = (from + k) % n;
    if (needsAction(h, i)) {
      h.toAct = i;
      h.deadline = now + TURN_MS;
      return;
    }
  }
  closeRound(h, now);
}

function returnUncalled(h: HandState): void {
  let top: HandPlayer | null = null;
  let second = 0;
  for (const p of h.players) {
    if (!top || p.bet > top.bet) {
      second = top ? top.bet : 0;
      top = p;
    } else if (p.bet > second) {
      second = p.bet;
    }
  }
  if (!top || top.folded || top.bet <= second) return;
  const back = top.bet - second;
  top.bet -= back;
  top.committed -= back;
  top.stack += back;
  top.allIn = top.stack === 0;
}

function closeRound(h: HandState, now: number): void {
  h.toAct = null;
  h.deadline = null;
  returnUncalled(h);
  for (const p of h.players) p.bet = 0;
  const active = h.players.filter(canStillAct).length;
  if (h.street === 'river' || active <= 1) {
    h.board.push(...h.rest.splice(0));
    showdown(h);
    return;
  }
  h.street = NEXT_STREET[h.street];
  h.board.push(...h.rest.splice(0, h.street === 'flop' ? 3 : 1));
  h.currentBet = 0;
  h.lastRaise = h.bigBlind;
  for (const p of h.players) {
    p.acted = false;
    p.actedAt = 0;
  }
  moveOn(h, h.players.findIndex((p) => p.seat === h.button), now);
}

function finishByFold(h: HandState): void {
  returnUncalled(h);
  h.toAct = null;
  h.deadline = null;
  const winner = h.players.find(isLive)!;
  const amount = h.players.reduce((s, p) => s + p.committed, 0);
  for (const p of h.players) p.bet = 0;
  winner.stack += amount;
  h.result = {
    byFold: true,
    pots: [{ amount, eligible: [winner.userId], winners: [winner.userId] }],
    won: { [winner.userId]: amount },
    shown: {},
    values: {},
  };
}

export function buildPots(players: readonly HandPlayer[]): Omit<Pot, 'winners'>[] {
  const live = players.filter(isLive);
  const levels = [...new Set(live.map((p) => p.committed))].sort((a, b) => a - b);
  const pots: Omit<Pot, 'winners'>[] = [];
  let prev = 0;
  for (const level of levels) {
    const amount = players.reduce((s, p) => s + Math.min(p.committed, level) - Math.min(p.committed, prev), 0);
    if (amount > 0) {
      pots.push({ amount, eligible: live.filter((p) => p.committed >= level).map((p) => p.userId) });
    }
    prev = level;
  }
  const leftover = players.reduce((s, p) => s + Math.max(0, p.committed - prev), 0);
  if (leftover > 0 && pots.length > 0) pots[pots.length - 1]!.amount += leftover;
  return pots;
}

function showdown(h: HandState): void {
  const n = h.players.length;
  const buttonIdx = h.players.findIndex((p) => p.seat === h.button);
  const order = Array.from({ length: n }, (_, k) => h.players[(buttonIdx + 1 + k) % n]!);
  const values: Record<string, number> = {};
  const shown: Record<string, Card[]> = {};
  for (const p of h.players.filter(isLive)) {
    values[p.userId] = evaluate([...p.hole, ...h.board]);
    shown[p.userId] = p.hole;
  }
  const won: Record<string, number> = {};
  const pots: Pot[] = buildPots(h.players).map((pot) => {
    const best = Math.max(...pot.eligible.map((u) => values[u]!));
    const winners = order.filter((p) => pot.eligible.includes(p.userId) && values[p.userId] === best);
    const share = Math.floor(pot.amount / winners.length);
    let odd = pot.amount - share * winners.length;
    for (const w of winners) {
      const x = share + (odd > 0 ? 1 : 0);
      if (odd > 0) odd--;
      w.stack += x;
      won[w.userId] = (won[w.userId] ?? 0) + x;
    }
    return { ...pot, winners: winners.map((w) => w.userId) };
  });
  h.result = { byFold: false, pots, won, shown, values };
}

export const potTotal = (h: HandState): number => h.players.reduce((s, p) => s + p.committed, 0);
