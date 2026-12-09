import { TURN_MS, VOTE_MS, type LastHandView, type TableView } from './protocol.ts';

export const RULE_ERRORS: Record<string, string> = {
  paused: 'Игра на паузе',
  no_vote: 'Голосование уже закончилось',
  not_in_hand: 'Ты не играл в этой раздаче',
  not_folded: 'Посмотреть можно, только если сбросил карты',
  no_rabbit: 'Раздача дошла до ривера, смотреть нечего',
  straddle_off: 'Стрэддл за этим столом выключен',
  bad_link: 'Нужна ссылка на группу вида https://t.me/…',
  kicked: 'Создатель убрал тебя из-за стола',
  bad_text: 'Сообщение — от 1 до 200 символов',
  bad_phrase: 'Такой фразы нет',
  bad_emoji: 'Такой реакции нет',
  bad_item: 'Такого предмета нет',
  bad_target: 'Бросить можно только в игрока за столом',
  rate_limited: 'Не так часто — подожди пару секунд',
  cash_only: 'Только за обычным столом, не в турнире',
};

/* ---------- run it twice ---------- */

export interface Vote {
  /** I am one of the players asked. */
  asked: boolean;
  /** My answer, null until I give it. */
  mine: boolean | null;
  agreed: string[];
  waiting: string[];
}

export function voteOf(t: TableView): Vote | null {
  const votes = t.hand?.runItTwice;
  if (!votes) return null;
  const ids = Object.keys(votes);
  const asked = Object.hasOwn(votes, t.you.userId);
  return {
    asked,
    mine: asked ? votes[t.you.userId]! : null,
    agreed: ids.filter((id) => votes[id] === true),
    waiting: ids.filter((id) => votes[id] === null),
  };
}

export interface RunLine {
  run: number;
  amount: number;
  winners: string[];
}

/** Who took each half when the board was run twice, pot by pot. */
export function runLines(last: LastHandView | null): RunLine[] {
  if (!last?.runs) return [];
  return last.runs.flatMap((r, run) => r.pots.filter((p) => p.amount > 0 && p.winners.length).map((p) => ({ run, amount: p.amount, winners: p.winners })));
}

/* ---------- the clock ---------- */

export interface Clock {
  phase: 'turn' | 'bank' | 'vote';
  left: number;
  total: number;
}

/** What the clock on the table is counting now: the 30 s turn, the time bank after it, or the vote. */
export function clockOf(t: TableView, skew: number, now: number): Clock | null {
  const h = t.hand;
  if (!h || h.deadline === null) return null;
  const raw = Math.max(0, h.deadline + skew - now);
  if (h.runItTwice) return { phase: 'vote', left: Math.min(raw, VOTE_MS), total: VOTE_MS };
  if (h.toActSeat === null) return null;
  if (h.timeBank) {
    const total = Math.max(1, t.seats[h.toActSeat]?.timeBank ?? 0);
    return { phase: 'bank', left: Math.min(raw, total), total };
  }
  return { phase: 'turn', left: Math.min(raw, TURN_MS), total: TURN_MS };
}

export const secondsOf = (c: Clock): number => Math.ceil(c.left / 1000);

/** Dash offset of a ring of this length that empties as the clock runs: 0 full, −length empty. */
export const ringOffset = (c: Clock, length: number): number => -length * (1 - c.left / c.total);

/* ---------- after the hand ---------- */

export interface Held {
  handId: number;
  cards: string[];
}

/** The server stops sending my cards when the hand ends; keep them to offer showing. */
export function rememberHole(held: Held | null, t: TableView): Held | null {
  const h = t.hand;
  const hole = t.you.hole;
  if (!h || !hole) return held;
  if (held?.handId === h.id && held.cards.join() === hole.join()) return held;
  return { handId: h.id, cards: hole };
}

export interface ShowChoice {
  cards: string[];
  /** Which of my cards are already face up for everyone. */
  shown: boolean[];
  won: boolean;
}

export function showChoice(t: TableView, held: Held | null, dismissed: number | null): ShowChoice | null {
  const last = t.lastHand;
  if (t.hand || !last || !held || held.handId !== last.id || dismissed === last.id) return null;
  const open = last.shown[t.you.userId]?.cards ?? [];
  const shown = held.cards.map((c) => open.includes(c));
  if (shown.every(Boolean)) return null;
  return { cards: held.cards, shown, won: last.pots.some((p) => p.winners.includes(t.you.userId)) };
}

/** Rabbit cards are mine alone and only make sense while the last hand is on the table. */
export function rabbitCards(t: TableView): string[] | null {
  return !t.hand && t.lastHand && t.you.rabbit?.length ? t.you.rabbit : null;
}

export const canAskRabbit = (t: TableView): boolean => !t.hand && !!t.lastHand && t.you.canRabbit && !t.you.rabbit;

/* ---------- seats ---------- */

export const freeSeats = (t: TableView): number[] => t.seats.flatMap((s, i) => (s ? [] : [i]));

/** Sat down while a hand runs: dealt in from the next one. */
export function waitsForNext(t: TableView, seat: number): boolean {
  const s = t.seats[seat];
  return !!t.hand && !!s && !s.inHand && !s.sittingOut && s.chips > 0;
}

export function seatNote(t: TableView, seat: number): string {
  const s = t.seats[seat];
  if (!s) return '';
  if (!s.online) return 'не в сети';
  if (s.sittingOut) return s.owesBlind ? 'отошёл · ББ' : 'отошёл';
  if (waitsForNext(t, seat)) return 'ждёт раздачи';
  if (s.owesBlind && !t.hand) return 'ставит ББ';
  if (t.hand?.straddleSeat === seat && t.hand.street === 'preflop') return 'стрэддл';
  return '';
}

/** The straddle switch is offered when the table allows it and it could be posted. */
export function straddleOffer(t: TableView): { on: boolean } | null {
  const me = t.you.seat === null ? null : t.seats[t.you.seat];
  if (!t.rules.straddle || !me || me.sittingOut) return null;
  if (me.straddle) return { on: true };
  const ready = t.seats.filter((s) => s && s.chips > 0 && !s.sittingOut).length;
  return me.chips >= 2 * t.bigBlind && ready >= 3 ? { on: false } : null;
}

/* ---------- creator ---------- */

/** Paused by the creator: mid-hand with the clock stopped, or between hands after play began. A tournament not yet started or over is not paused. */
export const isPaused = (t: TableView): boolean =>
  !t.running && (t.hand !== null || t.lastHand !== null) && (!t.tournament || t.tournament.status === 'running' || t.tournament.status === 'paused');

/** A member dealt into the hand in progress cannot be given or lose chips until it ends. */
export function inPlay(t: TableView, userId: string): boolean {
  const seat = t.seats.findIndex((s) => s?.userId === userId);
  return !!t.hand && seat !== -1 && !!t.seats[seat]!.inHand;
}

const LINK = /^https:\/\/t\.me\/[A-Za-z0-9_+/-]{1,128}$/;

/** A group link as the creator typed it: `t.me/…` or `@name` are fine, anything else is null. */
export function groupLink(input: string): string | null {
  let s = input.trim().replace(/\/+$/, '');
  if (s.startsWith('@')) s = `t.me/${s.slice(1)}`;
  s = `https://${s.replace(/^https?:\/\//, '').replace(/^www\./, '')}`;
  return LINK.test(s) ? s : null;
}
