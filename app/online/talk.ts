import type { ChatLine, TableView } from './protocol.ts';

export const EMOJIS = ['👍', '👏', '😂', '😎', '😮', '🤔', '😢', '😡', '🔥', '💪', '🙏', '🤡'] as const;

export const PHRASES: readonly (readonly [string, string])[] = [
  ['nice', 'Красиво сыграно'],
  ['lucky', 'Ну ты и везунчик'],
  ['bluff', 'Блеф!'],
  ['wow', 'Вот это раздача!'],
  ['hurry', 'Давай быстрее'],
  ['think', 'Дай подумать'],
  ['oops', 'Упс…'],
  ['gg', 'Хорошая игра'],
  ['thanks', 'Спасибо'],
  ['sorry', 'Извини'],
];

export interface Item {
  gift?: boolean;
  id: string;
  glyph: string;
  name: string;
  /** Colours of the splash where it lands. */
  splash: [string, string];
}

export const ITEMS: readonly Item[] = [
  { id: 'tomato', glyph: '🍅', name: 'Помидор', splash: ['#e5392f', '#ff7a5c'] },
  { id: 'egg', glyph: '🥚', name: 'Яйцо', splash: ['#ffd34d', '#fff5d6'] },
  { id: 'flower', glyph: '🌹', name: 'Роза', splash: ['#e0315b', '#ff9ab3'] },
  { id: 'beer', glyph: '🍺', name: 'Пиво', splash: ['#f2b233', '#fff8e6'] },
  { id: 'coffee', glyph: '☕', name: 'Кофе', splash: ['#7a4a2a', '#d9a273'] },
  { id: 'heart', glyph: '❤️', name: 'Сердце', splash: ['#ff4d6d', '#ffc2cf'] },
  { id: 'cake', glyph: '🎂', name: 'Торт', splash: ['#ffb3c7', '#fff1d6'] },
  { id: 'fish', glyph: '🐟', name: 'Рыба', splash: ['#5aa9e6', '#c9e8ff'] },
  { id: 'slipper', glyph: '🩴', name: 'Тапок', splash: ['#ff9142', '#ffe994'] },
  { id: 'confetti', glyph: '🎉', name: 'Конфетти', splash: ['#ff5588', '#64e6ff'] },
];

export const GIFTS: readonly Item[] = [
  { id: 'duck', gift: true, glyph: '🦆', name: 'Утка удачи', splash: ['#ffda57','#88ebc5'] },
  { id: 'crown', gift: true, glyph: '👑', name: 'Король паса', splash: ['#ffb84c','#ffeeac'] },
  { id: 'crystal', gift: true, glyph: '🔮', name: 'Дар ривера', splash: ['#bd8aff','#72c7ff'] },
];

export const itemOf = (id: string): Item | undefined => [...ITEMS, ...GIFTS].find((i) => i.id === id);

export const CHAT_KEPT = 50;
export const CHAT_MAX = 200;

/** New lines added to what is held, each id once, oldest first, the last 50 kept. */
export function mergeLines(have: readonly ChatLine[], add: readonly ChatLine[], keep = CHAT_KEPT): ChatLine[] {
  if (!add.length) return have as ChatLine[];
  const byId = new Map(have.map((l) => [l.id, l]));
  for (const l of add) byId.set(l.id, l);
  return [...byId.values()].sort((a, b) => a.id - b.id).slice(-keep);
}

export const unreadCount = (lines: readonly ChatLine[], lastRead: number, me: string): number =>
  lines.filter((l) => l.id > lastRead && l.userId !== me).length;

export const lastId = (lines: readonly ChatLine[]): number => lines.at(-1)?.id ?? 0;

export function bubbleText(text: string, max = 46): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('').trimEnd()}…`;
}

/* ---------- rate limit ---------- */

export const TALK_BURST = 5;
export const TALK_WINDOW_MS = 10_000;
/** After the server says «rate_limited» anyway (another tab, a clock jump), wait this long. */
export const BACKOFF_MS = 4_000;

export interface Limiter {
  sent: number[];
  until: number;
}

export const freshLimiter = (): Limiter => ({ sent: [], until: 0 });

/** The server allows 5 talk frames in any 10 s; this keeps the client under it instead of being refused. */
export function waitFor(l: Limiter, now: number): number {
  const recent = l.sent.filter((at) => now - at < TALK_WINDOW_MS);
  const full = recent.length >= TALK_BURST ? recent[recent.length - TALK_BURST]! + TALK_WINDOW_MS - now : 0;
  return Math.max(0, full, l.until - now);
}

export function spend(l: Limiter, now: number): Limiter {
  return { sent: [...l.sent.filter((at) => now - at < TALK_WINDOW_MS), now], until: l.until };
}

export const refused = (l: Limiter, now: number): Limiter => ({ sent: l.sent, until: Math.max(l.until, now + BACKOFF_MS) });

/* ---------- who can do what ---------- */

/** Reactions and throws need a seat; throws go at another seated player. */
export const canReact = (t: TableView): boolean => t.you.seat !== null;

export function targets(t: TableView): { userId: string; name: string; photo: string | null }[] {
  if (t.you.seat === null) return [];
  return t.seats.flatMap((s) => (s && s.userId !== t.you.userId ? [{ userId: s.userId, name: s.name, photo: s.photo }] : []));
}

export const readKey = (tableId: string): string => `poker-online:read:${tableId}`;
