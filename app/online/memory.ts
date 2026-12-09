import type { Variant } from '../../src/engine/variants.ts';
import type { LastHandView } from './protocol.ts';

/** Wire types of `/memory/*`, as in server/PROTOCOL.md. */

export interface Person {
  id: string;
  name: string;
  photo: string | null;
}

export interface MyTable {
  id: string;
  name: string;
  standing: boolean;
  variant: Variant;
  mode: 'cash' | 'tournament';
  smallBlind: number;
  bigBlind: number;
  creatorId: string;
  players: Person[];
  hands: number;
  lastActivity: number;
}

export interface RatingRow extends Person {
  net: number;
  hands: number;
}

export interface Rating {
  month: string;
  allTime: RatingRow[];
  monthly: RatingRow[];
}

export interface Award {
  code: string;
  title: string;
  description: string;
}

export interface Earned extends Award {
  at: number;
  tableId: string;
  handId: number;
}

export interface Awards {
  userId: string;
  achievements: Earned[];
  catalogue: Award[];
}

export interface Stats {
  userId: string;
  hands: number;
  vpip: number | null;
  pfr: number | null;
  af: number | null;
  wtsd: number | null;
  wsd: number | null;
  biggestPot: number;
}

export interface Share {
  text: string;
  url: string | null;
}

/* ---------- my tables ---------- */

/** Standing tables first, each group by last activity. */
export const sortTables = (list: MyTable[]): MyTable[] =>
  [...list].sort((a, b) => Number(b.standing) - Number(a.standing) || b.lastActivity - a.lastActivity);

const MONTHS_GEN = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];

const dayStart = (at: number) => new Date(at).setHours(0, 0, 0, 0);
const hhmm = (at: number) => new Date(at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

/** «сегодня 21:40», «вчера 23:05», «3 дек», «3 дек 2025». */
export function whenText(at: number, now: number): string {
  const days = Math.round((dayStart(now) - dayStart(at)) / 86_400_000);
  if (days <= 0) return `сегодня ${hhmm(at)}`;
  if (days === 1) return `вчера ${hhmm(at)}`;
  const d = new Date(at);
  const day = `${d.getDate()} ${MONTHS_GEN[d.getMonth()]}`;
  return d.getFullYear() === new Date(now).getFullYear() ? day : `${day} ${d.getFullYear()}`;
}

export function plural(n: number, one: string, few: string, many: string): string {
  const d = n % 10;
  const dd = n % 100;
  if (d === 1 && dd !== 11) return one;
  if (d >= 2 && d <= 4 && (dd < 12 || dd > 14)) return few;
  return many;
}

export const handsText = (n: number) => `${n.toLocaleString('ru-RU')} ${plural(n, 'раздача', 'раздачи', 'раздач')}`;

export const STANDING_DEFAULT = 'Пятница';

/** What the server takes as a standing name: 1 … 32 characters after trimming. */
export function cleanTitle(raw: string): string | null {
  const t = raw.trim().replace(/\s+/g, ' ');
  return t.length >= 1 && t.length <= 32 ? t : null;
}

/* ---------- rating ---------- */

export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function monthOf(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const k = y * 12 + (m - 1) + by;
  return `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, '0')}`;
}

export function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return `${MONTHS[m - 1]} ${y}`;
}

export interface Placed extends RatingRow {
  place: number;
  me: boolean;
}

/** Places with ties: the same net shares a place, the next one skips. */
export function placed(rows: RatingRow[], me: string | null): Placed[] {
  let place = 0;
  return rows.map((r, i) => {
    if (i === 0 || r.net !== rows[i - 1]!.net) place = i + 1;
    return { ...r, place, me: r.id === me };
  });
}

/* ---------- achievements ---------- */

export const AWARD_GROUPS: { title: string; codes: string[] }[] = [
  { title: 'Редкие руки', codes: ['royal_flush', 'straight_flush', 'quads', 'full_house'] },
  { title: 'Серии', codes: ['streak_3', 'streak_5', 'streak_10'] },
  { title: 'Блеф', codes: ['bluff'] },
  { title: 'Бывает и так', codes: ['aces_lost', 'seven_deuce', 'bad_beat'] },
];

export const EMBLEM: Record<string, string> = {
  royal_flush: 'A♠',
  straight_flush: '9♥',
  quads: '4×',
  full_house: '3+2',
  streak_3: '×3',
  streak_5: '×5',
  streak_10: '×10',
  bluff: '?!',
  aces_lost: 'AA',
  seven_deuce: '7·2',
  bad_beat: '90',
};

export interface AwardCard extends Award {
  earned: Earned | null;
}

/** The catalogue in groups, with what this player has; a code the app does not know yet lands in the last group. */
export function awardBoard(a: Awards): { title: string; cards: AwardCard[] }[] {
  const got = new Map(a.achievements.map((e) => [e.code, e]));
  const known = new Set(AWARD_GROUPS.flatMap((g) => g.codes));
  const byCode = new Map(a.catalogue.map((c) => [c.code, c]));
  const groups = AWARD_GROUPS.map((g, i) => {
    const codes = i === AWARD_GROUPS.length - 1 ? [...g.codes, ...a.catalogue.map((c) => c.code).filter((c) => !known.has(c))] : g.codes;
    return {
      title: g.title,
      cards: codes.flatMap((code) => {
        const c = byCode.get(code);
        return c ? [{ ...c, earned: got.get(code) ?? null }] : [];
      }),
    };
  });
  return groups.filter((g) => g.cards.length > 0);
}

/** Achievements earned since the last look; the first look only learns what is there. */
export function freshAwards(known: ReadonlySet<string> | null, earned: Earned[]): Earned[] {
  return known ? earned.filter((e) => !known.has(e.code)) : [];
}

/* ---------- player stats ---------- */

export const MIN_HANDS_FOR_STYLE = 30;

export interface StatRow {
  label: string;
  value: string;
  hint: string;
}

const pct = (v: number | null) => (v === null ? '—' : `${v.toLocaleString('ru-RU', { maximumFractionDigits: 1 })}%`);

export function statRows(s: Stats): StatRow[] {
  return [
    { label: 'Входит в игру', value: pct(s.vpip), hint: 'сам кладёт фишки до флопа' },
    { label: 'Повышает до флопа', value: pct(s.pfr), hint: 'ставит или рейзит префлоп' },
    {
      label: 'Агрессия',
      value: s.af === null ? '—' : s.af.toLocaleString('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
      hint: 'ставок и рейзов на один колл после флопа',
    },
    { label: 'Доходит до вскрытия', value: pct(s.wtsd), hint: 'из раздач, где видел флоп' },
    { label: 'Выигрывает на вскрытии', value: pct(s.wsd), hint: 'из вскрытий' },
  ];
}

/** A plain-words read of the numbers, once there are enough hands to trust them. */
export function playStyle(s: Stats): string | null {
  if (s.hands < MIN_HANDS_FOR_STYLE || s.vpip === null || s.pfr === null) return null;
  const width = s.vpip < 22 ? 'тайтовый' : s.vpip > 38 ? 'лузовый' : 'ровный';
  const share = s.vpip > 0 ? s.pfr / s.vpip : 0;
  const push = share >= 0.6 || (s.af !== null && s.af >= 2.5) ? 'агрессивный' : share < 0.35 && (s.af === null || s.af < 1.2) ? 'пассивный' : '';
  if (!push) return width === 'ровный' ? 'Играет ровно' : `${width[0]!.toUpperCase()}${width.slice(1)}`;
  if (width === 'ровный') return `${push[0]!.toUpperCase()}${push.slice(1)}`;
  return `${width[0]!.toUpperCase()}${width.slice(1)} и ${push}`;
}

/* ---------- hands to share ---------- */

export interface PlayedHand {
  tableId: string;
  id: number;
  at: number;
  board: string[];
  pot: number;
  /** My chips after minus before, null when I was not dealt in. */
  net: number | null;
  winners: string[];
}

export const KEEP_HANDS = 12;

/** Remembers a finished hand the table just showed; newest first, one entry per hand. */
export function keepHand(list: PlayedHand[], tableId: string, last: LastHandView, me: string, now: number): PlayedHand[] {
  if (list.some((h) => h.tableId === tableId && h.id === last.id)) return list;
  const entry: PlayedHand = {
    tableId,
    id: last.id,
    at: now,
    board: last.board,
    pot: last.pots.reduce((sum, p) => sum + p.amount, 0),
    net: me in last.delta ? last.delta[me]! : null,
    winners: [...new Set(last.pots.flatMap((p) => p.winners))],
  };
  return [entry, ...list.filter((h) => h.tableId === tableId)].slice(0, KEEP_HANDS);
}

export type ShareRoute = { kind: 'link'; url: string } | { kind: 'native'; text: string } | { kind: 'copy'; text: string };

/** Telegram's share screen when the server gave a link, else the phone's share sheet, else the clipboard. */
export function shareRoute(s: Share, can: { telegram: boolean; native: boolean }): ShareRoute {
  if (s.url && can.telegram) return { kind: 'link', url: s.url };
  if (can.native) return { kind: 'native', text: s.url ? `${s.text}\n\n${new URL(s.url).searchParams.get('url') ?? ''}`.trim() : s.text };
  return { kind: 'copy', text: s.text };
}

/* ---------- reading answers ---------- */

/** The caller's Telegram id from initData (or a dev login), to mark «me» before any table is open. */
export function userIdOf(initData: string | null): string | null {
  if (!initData) return null;
  const dev = /^dev:([^:]+):/.exec(initData);
  if (dev) return dev[1]!;
  try {
    const user = JSON.parse(new URLSearchParams(initData).get('user') ?? 'null') as { id?: unknown } | null;
    return user && (typeof user.id === 'number' || typeof user.id === 'string') ? String(user.id) : null;
  } catch {
    return null;
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export function readList<T>(body: unknown, key: string): T[] | null {
  return isObj(body) && Array.isArray(body[key]) ? (body[key] as T[]) : null;
}

export function readRating(body: unknown): Rating | null {
  if (!isObj(body) || typeof body.month !== 'string' || !Array.isArray(body.allTime) || !Array.isArray(body.monthly)) return null;
  return body as unknown as Rating;
}

export function readAwards(body: unknown): Awards | null {
  if (!isObj(body) || typeof body.userId !== 'string' || !Array.isArray(body.achievements) || !Array.isArray(body.catalogue)) return null;
  return body as unknown as Awards;
}

export function readShare(body: unknown): Share | null {
  if (!isObj(body) || typeof body.text !== 'string') return null;
  const url = typeof body.url === 'string' && /^https:\/\/t\.me\//.test(body.url) ? body.url : null;
  return { text: body.text, url };
}

export function memoryError(code: string): string {
  switch (code) {
    case 'forbidden':
      return 'Это может только создатель стола';
    case 'not_standing':
      return 'Сначала сделай стол постоянным';
    case 'bad_title':
      return 'Название — от 1 до 32 символов';
    case 'not_found':
      return 'Этой раздачи нет в истории';
    case 'unauthorized':
      return 'Telegram не подтвердил вход';
    default:
      return 'Сервер не отвечает, попробуй ещё раз';
  }
}
