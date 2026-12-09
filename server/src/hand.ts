import type { Card } from '../../src/engine/cards.ts';
import { evaluateHand, VARIANTS, type Variant } from '../../src/engine/variants.ts';
import { GameError } from './errors.ts';

export const TURN_MS = 30_000;
export const VOTE_MS = 10_000;

export type Street = 'preflop' | 'flop' | 'turn' | 'river';
export type ActionKind = 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'allin';
export type Blind = 'sb' | 'bb' | 'straddle' | 'post' | 'bomb';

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
  action: ActionKind | Blind;
  to: number;
  auto?: true;
}

export interface Pot {
  amount: number;
  eligible: string[];
  winners: string[];
}

export interface Run {
  board: Card[];
  values: Record<string, number>;
  pots: { amount: number; winners: string[] }[];
}

export interface HandResult {
  byFold: boolean;
  pots: Pot[];
  won: Record<string, number>;
  shown: Record<string, Card[]>;
  values: Record<string, number>;
  runs: Run[] | null;
}

export interface HandOptions {
  variant?: Variant;
  ante?: number;
  bomb?: number;
  straddle?: readonly string[];
  posting?: readonly string[];
  offerTwice?: boolean;
}

export interface HandState {
  id: number;
  variant: Variant;
  potLimit: boolean;
  bomb: number | null;
  button: number;
  sbSeat: number;
  bbSeat: number;
  straddleSeat: number | null;
  bigBlind: number;
  ante: number;
  players: HandPlayer[];
  board: Card[];
  rest: Card[];
  spare: Card[];
  street: Street;
  currentBet: number;
  lastRaise: number;
  aggressor: number | null;
  toAct: number | null;
  deadline: number | null;
  bankFrom: number | null;
  pausedAt: number | null;
  offerTwice: boolean;
  votes: Record<string, boolean | null> | null;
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
  o: HandOptions = {},
): HandState {
  const variant = o.variant ?? 'holdem';
  const ante = o.ante ?? 0;
  const bomb = o.bomb ?? 0;
  const n = seated.length;
  const k = VARIANTS[variant].holeCards;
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
    hole: Array.from({ length: k }, (_, j) => deck[i + j * n]!),
  }));
  const buttonIdx = players.findIndex((p) => p.seat === buttonSeat);
  if (buttonIdx < 0) throw new GameError('bad_button');
  const sbIdx = n === 2 ? buttonIdx : (buttonIdx + 1) % n;
  const bbIdx = (sbIdx + 1) % n;
  const h: HandState = {
    id,
    variant,
    potLimit: variant === 'omaha',
    bomb: bomb || null,
    button: buttonSeat,
    sbSeat: players[sbIdx]!.seat,
    bbSeat: players[bbIdx]!.seat,
    straddleSeat: null,
    bigBlind,
    ante,
    players,
    board: [],
    rest: deck.slice(k * n, k * n + 5),
    spare: deck.slice(k * n + 5, k * n + 10),
    street: 'preflop',
    currentBet: bigBlind,
    lastRaise: bigBlind,
    aggressor: null,
    toAct: null,
    deadline: null,
    bankFrom: null,
    pausedAt: null,
    offerTwice: o.offerTwice ?? false,
    votes: null,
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
  if (bomb > 0) {
    for (let i = 0; i < n; i++) blind(h, i, bomb, 'bomb');
    for (const p of players) p.bet = 0;
    h.currentBet = 0;
    h.street = 'flop';
    h.board.push(...h.rest.splice(0, 3));
    moveOn(h, buttonIdx, now);
    return h;
  }
  blind(h, sbIdx, smallBlind, 'sb');
  blind(h, bbIdx, bigBlind, 'bb');
  let last = bbIdx;
  const utg = players[(bbIdx + 1) % n]!;
  if (n > 2 && o.straddle?.includes(utg.userId) && utg.stack >= 2 * bigBlind) {
    last = (bbIdx + 1) % n;
    blind(h, last, 2 * bigBlind, 'straddle');
    h.currentBet = h.lastRaise = 2 * bigBlind;
    h.straddleSeat = utg.seat;
  }
  players.forEach((p, i) => {
    if (o.posting?.includes(p.userId) && p.bet === 0 && !p.allIn) blind(h, i, bigBlind, 'post');
  });
  moveOn(h, last, now);
  return h;
}

function blind(h: HandState, i: number, amount: number, action: Blind): void {
  const p = h.players[i]!;
  put(p, amount);
  h.log.push({ seat: p.seat, street: 'preflop', action, to: p.bet });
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
  const allIn = p.bet + p.stack;
  const maxRaiseTo = h.potLimit ? Math.min(allIn, h.currentBet + potTotal(h) + owed) : allIn;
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
    h.aggressor = i;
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
      if (p.bet + p.stack <= h.currentBet) put(p, p.stack);
      else raiseTo(p.bet + p.stack);
      break;
  }
  p.acted = true;
  p.actedAt = h.currentBet;
  h.log.push({ seat: p.seat, street: h.street, action: logged, to: p.bet });
  moveOn(h, i, now);
}

export function timeout(h: HandState, now: number): void {
  if (h.result) return;
  if (h.votes) {
    runOut(h, false);
    return;
  }
  if (h.toAct === null) return;
  const i = h.toAct;
  const p = h.players[i]!;
  const kind = legal(h, i).canCheck ? 'check' : 'fold';
  act(h, p.userId, kind, undefined, now);
  h.log[h.log.length - 1]!.auto = true;
}

export function vote(h: HandState, userId: string, agree: boolean): void {
  if (!h.votes) throw new GameError('no_vote');
  if (!Object.hasOwn(h.votes, userId)) throw new GameError('not_in_hand');
  h.votes[userId] = agree;
  if (!agree) runOut(h, false);
  else if (Object.values(h.votes).every((v) => v)) runOut(h, true);
}

export function foldOut(h: HandState, userId: string, now: number): void {
  if (h.result) return;
  if (h.votes) {
    if (Object.hasOwn(h.votes, userId)) vote(h, userId, false);
    return;
  }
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
      h.bankFrom = null;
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
  h.bankFrom = null;
  returnUncalled(h);
  for (const p of h.players) p.bet = 0;
  const active = h.players.filter(canStillAct).length;
  if (h.street === 'river' || active <= 1) {
    if (h.offerTwice && h.rest.length > 0) {
      h.votes = Object.fromEntries(h.players.filter(isLive).map((p) => [p.userId, null]));
      h.deadline = now + VOTE_MS;
      return;
    }
    runOut(h, false);
    return;
  }
  h.street = NEXT_STREET[h.street];
  h.board.push(...h.rest.splice(0, h.street === 'flop' ? 3 : 1));
  h.currentBet = 0;
  h.lastRaise = h.bigBlind;
  h.aggressor = null;
  for (const p of h.players) {
    p.acted = false;
    p.actedAt = 0;
  }
  moveOn(h, h.players.findIndex((p) => p.seat === h.button), now);
}

function runOut(h: HandState, twice: boolean): void {
  h.votes = null;
  h.deadline = null;
  const missing = h.rest.length;
  h.board.push(...h.rest.splice(0));
  const boards = [h.board];
  if (twice) boards.push([...h.board.slice(0, h.board.length - missing), ...h.spare.slice(0, missing)]);
  showdown(h, boards);
}

function finishByFold(h: HandState): void {
  returnUncalled(h);
  h.toAct = null;
  h.deadline = null;
  h.bankFrom = null;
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
    runs: null,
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

function showdown(h: HandState, boards: Card[][]): void {
  const n = h.players.length;
  const buttonIdx = h.players.findIndex((p) => p.seat === h.button);
  const order = Array.from({ length: n }, (_, k) => h.players[(buttonIdx + 1 + k) % n]!);
  const live = order.filter(isLive);
  const runs: Run[] = boards.map((board) => ({
    board,
    values: Object.fromEntries(live.map((p) => [p.userId, evaluateHand(h.variant, p.hole, board)])),
    pots: [],
  }));
  const won: Record<string, number> = {};
  const pots: Pot[] = buildPots(h.players).map((pot) => {
    const winners = new Set<string>();
    runs.forEach((run, r) => {
      const amount = r === 0 ? Math.ceil(pot.amount / runs.length) : Math.floor(pot.amount / runs.length);
      const best = Math.max(...pot.eligible.map((u) => run.values[u]!));
      const ws = order.filter((p) => pot.eligible.includes(p.userId) && run.values[p.userId] === best);
      const share = Math.floor(amount / ws.length);
      let odd = amount - share * ws.length;
      for (const w of ws) {
        const x = share + (odd > 0 ? 1 : 0);
        if (odd > 0) odd--;
        w.stack += x;
        won[w.userId] = (won[w.userId] ?? 0) + x;
        winners.add(w.userId);
      }
      run.pots.push({ amount, winners: ws.map((w) => w.userId) });
    });
    return { ...pot, winners: order.filter((p) => winners.has(p.userId)).map((p) => p.userId) };
  });
  const values = runs[0]!.values;
  h.result = { byFold: false, pots, won, shown: tabled(h, live, values), values, runs: runs.length > 1 ? runs : null };
}

/**
 * With an all-in every live hand is turned up. Otherwise the river's last aggressor (or the first
 * live player left of the button) shows first, and each next player shows only to beat or tie the best hand so far.
 */
function tabled(h: HandState, live: readonly HandPlayer[], values: Record<string, number>): Record<string, Card[]> {
  if (live.some((p) => p.allIn)) return Object.fromEntries(live.map((p) => [p.userId, p.hole]));
  const first = h.aggressor === null ? 0 : Math.max(0, live.indexOf(h.players[h.aggressor]!));
  const shown: Record<string, Card[]> = {};
  let best = -Infinity;
  for (let k = 0; k < live.length; k++) {
    const p = live[(first + k) % live.length]!;
    const v = values[p.userId]!;
    if (k > 0 && v < best) continue;
    shown[p.userId] = p.hole;
    best = Math.max(best, v);
  }
  return shown;
}

export const potTotal = (h: HandState): number => h.players.reduce((s, p) => s + p.committed, 0);
