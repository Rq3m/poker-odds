import { CATEGORY_NAMES } from '../../src/engine/evaluator.ts';
import { RULE_ERRORS } from './rules.ts';
import {
  KICKED_CLOSE,
  KICKED_HAND_CLOSE,
  MAX_SEATS,
  isTableId,
  TURN_MS,
  UNAUTHORIZED_CLOSE,
  type HandView,
  type Legal,
  type SeatView,
  type ServerFrame,
  type TableView,
} from './protocol.ts';

export type Phase = 'connecting' | 'open' | 'retrying' | 'unauthorized' | 'kicked';

export interface OnlineState {
  tableId: string;
  phase: Phase;
  me: { userId: string; name: string } | null;
  table: TableView | null;
  /** Latest error from the server, `seq` tells a repeat of the same code from the old one. */
  error: { code: string; seq: number } | null;
  /** Local clock minus server clock, learned from the deadline of each fresh turn. */
  skew: number;
  attempts: number;
}

export type OnlineEvent =
  | { type: 'connecting' }
  | { type: 'frame'; frame: ServerFrame; now: number }
  | { type: 'closed'; code: number };

export const initial = (tableId: string): OnlineState => ({
  tableId,
  phase: 'connecting',
  me: null,
  table: null,
  error: null,
  skew: 0,
  attempts: 0,
});

const turnOf = (h: HandView | null | undefined) => (h && h.toActSeat !== null ? `${h.id}:${h.toActSeat}:${h.actions.length}` : null);

/** Only a turn that has just begun has its deadline 30 s from the server's now: not one resumed after a pause, the time bank or the vote. */
const freshTurn = (h: HandView | null, prev: HandView | null | undefined) =>
  h !== null && h.deadline !== null && !h.timeBank && !h.runItTwice && turnOf(h) !== null && turnOf(h) !== turnOf(prev);

const ended = (phase: Phase) => phase === 'unauthorized' || phase === 'kicked';

export function reduce(s: OnlineState, e: OnlineEvent): OnlineState {
  switch (e.type) {
    case 'connecting':
      return ended(s.phase) ? s : { ...s, phase: s.attempts === 0 ? 'connecting' : 'retrying' };
    case 'closed':
      if (e.code === UNAUTHORIZED_CLOSE) return { ...s, phase: 'unauthorized' };
      if (e.code === KICKED_CLOSE || e.code === KICKED_HAND_CLOSE) return { ...s, phase: 'kicked' };
      if (ended(s.phase)) return s;
      return { ...s, phase: 'retrying', attempts: s.attempts + 1 };
    case 'frame': {
      const f = e.frame;
      switch (f.t) {
        case 'welcome':
          return { ...s, phase: 'open', attempts: 0, me: { userId: f.userId, name: f.name } };
        case 'state': {
          const h = f.table.hand;
          let skew = s.skew;
          if (freshTurn(h, s.table?.hand)) {
            const guess = e.now - (h!.deadline! - TURN_MS);
            if (Math.abs(guess) < 10 * 60_000) skew = guess;
          }
          return { ...s, phase: 'open', attempts: 0, table: f.table, skew };
        }
        case 'error':
          if (f.code === 'unauthorized') return { ...s, phase: 'unauthorized' };
          return { ...s, error: { code: f.code, seq: (s.error?.seq ?? 0) + 1 } };
        case 'kicked':
          return { ...s, phase: 'kicked' };
        default:
          return s;
      }
    }
  }
}

/* ---------- reading the table ---------- */

/** Milliseconds left on the current turn, time bank included, by the local clock. */
export function timeLeft(t: TableView, skew: number, now: number): number | null {
  const h = t.hand;
  if (!h || h.deadline === null) return null;
  const cap = h.timeBank ? Infinity : TURN_MS;
  return Math.max(0, Math.min(cap, h.deadline + skew - now));
}

export const seatOf = (t: TableView, userId: string): number | null => {
  const i = t.seats.findIndex((s) => s?.userId === userId);
  return i === -1 ? null : i;
};

export const nameOf = (t: TableView, userId: string): string =>
  t.members.find((m) => m.userId === userId)?.name ?? t.seats.find((s) => s?.userId === userId)?.name ?? 'Игрок';

export const myTurn = (t: TableView): boolean => t.you.legal !== null && t.hand !== null && t.hand.toActSeat === t.you.seat;

/** Seats in screen order: the viewer's own seat first (bottom), then clockwise. */
export function screenOrder(t: TableView): number[] {
  const base = t.you.seat ?? t.you.lookout ?? 0;
  return Array.from({ length: MAX_SEATS }, (_, i) => (base + i) % MAX_SEATS);
}

/** Opponents still holding cards in the hand. */
export const liveOpponents = (t: TableView): number =>
  t.seats.filter((s, i) => s && s.inHand && !s.folded && i !== t.you.seat).length;

/** Players who would be dealt into the next hand. */
export const readyPlayers = (t: TableView): number => t.seats.filter((s) => s && s.chips > 0 && !s.sittingOut).length;

export interface Pot {
  amount: number;
  /** Seats that can win it. */
  eligible: number[];
}

/**
 * Main and side pots from what each seat put in this hand (the action log keeps every seat's bet per
 * street). Pots split at the levels of players who are all in; folded chips stay in the pots, and a
 * player who is not all in can still win every pot.
 */
export function livePots(h: HandView, seats: readonly (SeatView | null)[]): Pot[] {
  const per = new Map<string, number>();
  for (const a of h.actions) per.set(`${a.seat}:${a.street}`, a.to);
  const put = new Map<number, number>();
  for (const [key, to] of per) {
    const seat = Number(key.split(':')[0]);
    put.set(seat, (put.get(seat) ?? 0) + to);
  }
  const given = (i: number) => put.get(i) ?? 0;
  const live = seats.flatMap((s, i) => (s && s.inHand && !s.folded ? [i] : []));
  const levels = [...new Set(live.filter((i) => seats[i]!.allIn).map(given))].sort((a, b) => a - b);
  const pots: Pot[] = [];
  let floor = 0;
  for (const level of [...levels, Infinity]) {
    let amount = 0;
    for (const c of put.values()) amount += Math.max(0, Math.min(c, level) - floor);
    const eligible = live.filter((i) => !seats[i]!.allIn || given(i) >= level);
    if (amount > 0) {
      if (eligible.length === 0 && pots.length) pots[pots.length - 1]!.amount += amount;
      else pots.push({ amount, eligible });
    }
    floor = level;
  }
  return pots;
}

/** Side pots worth showing: only when more than one pot is contested. */
export function shownPots(h: HandView, seats: readonly (SeatView | null)[]): Pot[] {
  const pots = livePots(h, seats).filter((p) => p.eligible.length > 1);
  return pots.length > 1 ? pots : [];
}

export interface RaisePreset {
  label: string;
  to: number;
}

export interface RaiseOptions {
  min: number;
  max: number;
  /** «Ставка» when nobody has bet on this street, else «Рейз до». */
  bet: boolean;
  /** The top of the range is the whole stack; at pot limit it may be only the pot. */
  allIn: boolean;
  /** What the top of the range is called: «Олл-ин», or «Пот» when the pot caps it. */
  top: string;
  presets: RaisePreset[];
  step: number;
}

export function raiseOptions(t: TableView): RaiseOptions | null {
  const l = t.you.legal;
  const h = t.hand;
  if (!l || !h || !l.canRaise) return null;
  const step = t.smallBlind;
  const clamp = (x: number) => snapRaise(x, { min: l.minRaiseTo, max: l.maxRaiseTo, step });
  const base = h.pot + l.toCall;
  const me = t.you.seat !== null ? t.seats[t.you.seat] : null;
  const allIn = t.limit !== 'pot-limit' || !me || l.maxRaiseTo >= me.chips + me.bet;
  const top = allIn ? 'Олл-ин' : 'Пот';
  const presets: RaisePreset[] = [];
  for (const [label, fraction] of [['⅓', 1/3], ['½', 1/2], ['¾', 3/4], ['Банк', 1]] as const) {
    const to = clamp(h.currentBet + base * fraction);
    if (to < l.maxRaiseTo && !presets.some((p) => p.to === to)) presets.push({ label, to });
  }
  presets.push({ label: top, to: l.maxRaiseTo });
  return {
    min: l.minRaiseTo,
    max: l.maxRaiseTo,
    bet: h.currentBet === 0,
    allIn,
    top,
    presets,
    step,
  };
}

/** A slider value rounded to the blind step, never outside [min, max]; the ends stay exact. */
export function snapRaise(value: number, o: Pick<RaiseOptions, 'min' | 'max' | 'step'>): number {
  if (value >= o.max) return o.max;
  if (value <= o.min) return o.min;
  const snapped = Math.round(value / o.step) * o.step;
  return Math.max(o.min, Math.min(o.max, snapped));
}

export type Move =
  | { action: 'check'; label: string }
  | { action: 'call'; label: string; amount: number; allIn: boolean };

export function passiveMove(l: Legal, stack: number): Move {
  if (l.canCheck) return { action: 'check', label: 'Чек' };
  const allIn = l.toCall >= stack;
  return { action: 'call', label: allIn ? 'Колл олл-ин' : 'Колл', amount: l.toCall, allIn };
}

/** The frame for a raise to `to`: an all-in when it is everything the player has. */
export const raiseFrame = (o: Pick<RaiseOptions, 'max' | 'allIn'>, to: number) =>
  to >= o.max && o.allIn ? ({ t: 'act', action: 'allin' } as const) : ({ t: 'act', action: 'raise', amount: Math.min(to, o.max) } as const);

export interface ResultLine {
  amount: number;
  main: boolean;
  winners: string[];
  category: number | null;
}

export function resultLines(t: TableView): ResultLine[] {
  const last = t.lastHand;
  if (!last) return [];
  return last.pots
    .filter((p) => p.winners.length > 0 && p.amount > 0)
    .map((p, i) => ({
      amount: p.amount,
      main: i === 0,
      winners: p.winners,
      category: last.byFold ? null : (last.shown[p.winners[0]!]?.category ?? null),
    }));
}

export const categoryName = (c: number | null): string => (c === null ? '' : (CATEGORY_NAMES[c] ?? ''));

/** The last hand is on show between hands, until the next one is dealt. */
export const showingResult = (t: TableView): boolean => t.hand === null && t.lastHand !== null;

export function statusLine(t: TableView, now: number, skew: number): string {
  const h = t.hand;
  if (h) {
    if (h.deadline === null && h.pausedLeft !== null) return 'Пауза';
    if (h.runItTwice) return 'Раздать дважды?';
    if (h.toActSeat === null) return '';
    if (h.toActSeat === t.you.seat) return 'Твой ход';
    return `Ходит ${t.seats[h.toActSeat]?.name ?? 'игрок'}`;
  }
  const tv = t.tournament;
  if (tv?.status === 'registering') return t.you.isCreator ? 'Начни турнир, когда все сядут' : 'Ждём старта турнира';
  if (tv?.status === 'finished') return 'Турнир окончен';
  if (tv && !t.running) return 'Турнир на паузе';
  if (!t.running && t.lastHand) return 'Пауза';
  if (!t.running) return t.you.isCreator ? 'Выдай фишки и начни игру' : 'Ждём, когда создатель начнёт игру';
  if (t.nextHandAt !== null && readyPlayers(t) >= 2) {
    const secs = (at: number) => Math.max(1, Math.ceil((at + skew - now) / 1000));
    const waiting = t.lastHand?.deciding ?? [];
    if (now < t.nextHandAt + skew || !waiting.length || !t.waitUntil) return `Новая раздача через ${secs(t.nextHandAt)} с`;
    const left = secs(t.waitUntil);
    if (waiting.includes(t.you.userId)) return `Ждём твоего решения · ${left} с`;
    if (waiting.length === 1) return `Ждём, покажет ли ${nameOf(t, waiting[0]!)} карты · ${left} с`;
    return `Ждём, покажут ли карты · ${left} с`;
  }
  return 'Нужны двое с фишками за столом';
}

const ERRORS: Record<string, string> = {
  forbidden: 'Это может только создатель стола',
  not_a_member: 'Ты ещё не за этим столом',
  table_full: 'Стол заполнен',
  bad_seat: 'Такого места нет',
  seat_taken: 'Место уже заняли',
  already_seated: 'Ты уже сидишь за столом',
  not_seated: 'Сначала сядь за стол',
  no_hand: 'Раздача ещё не началась',
  no_action_pending: 'Сейчас никто не ходит',
  not_your_turn: 'Сейчас не твой ход',
  bad_action: 'Так походить нельзя',
  bad_amount: 'Неверная сумма',
  amount_too_small: 'Слишком маленькая ставка',
  amount_too_big: 'Столько фишек нет',
  cannot_check: 'Чек нельзя, нужно уравнять',
  nothing_to_call: 'Уравнивать нечего',
  cannot_raise: 'Повышать сейчас нельзя',
  in_hand: 'Игрок в раздаче, фишки можно выдать после неё',
  bad_blinds: 'Малый блайнд не больше большого, от 1 до 1 000 000',
  bad_value: 'Неверное значение',
  bad_tournament: 'Такой турнир не собрать, проверь стек и уровни',
  cash_only: 'В турнире так нельзя',
  registration_closed: 'Регистрация в турнир закрыта',
  busted: 'Ты уже выбыл из этого турнира',
  not_enough_players: 'Для турнира нужны хотя бы двое',
  tournament_over: 'Турнир уже окончен',
  bad_variant: 'Такой игры нет',
};

export const errorText = (code: string): string => ERRORS[code] ?? RULE_ERRORS[code] ?? 'Что-то пошло не так, попробуй ещё раз';

/** Telegram invite: a named Mini App link when its short name is known, else the bot's main Mini App. */
export function inviteLink(bot: string, app: string, tableId: string): string | null {
  const b = bot.trim().replace(/^@/, '');
  if (!b) return null;
  const a = app.trim();
  return a ? `https://t.me/${b}/${a}?startapp=${tableId}` : `https://t.me/${b}?startapp=${tableId}`;
}

/** A table id typed or pasted by hand, or taken out of an invite link. */
export function parseCode(input: string): string | null {
  const s = input.trim().toLowerCase();
  const m = /(?:startapp=|table=)([a-z0-9]+)/.exec(s);
  const id = m ? m[1]! : s.replace(/[\s-]/g, '');
  return isTableId(id) ? id : null;
}

export const chipsText = (n: number): string => n.toLocaleString('ru-RU').replace(/ /g, ' ');

export function signed(n: number): string {
  return n > 0 ? `+${chipsText(n)}` : n < 0 ? `−${chipsText(-n)}` : '0';
}
