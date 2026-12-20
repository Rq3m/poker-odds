import { GameError } from './errors.ts';
import type { TableState } from './table.ts';

export const CHAT_MAX = 200;
export const CHAT_KEPT = 50;
export const TALK_BURST = 5;
export const TALK_WINDOW_MS = 10_000;

export const EMOJIS: readonly string[] = ['👍', '👏', '😂', '😎', '😮', '🤔', '😢', '😡', '🔥', '💪', '🙏', '🤡'];

export const PHRASES: Readonly<Record<string, string>> = {
  bluff: 'Блеф!',
  lucky: 'Ну ты и везунчик',
  nice: 'Красиво сыграно',
  hurry: 'Давай быстрее',
  think: 'Дай подумать',
  wow: 'Вот это раздача!',
  oops: 'Упс…',
  gg: 'Хорошая игра',
  thanks: 'Спасибо',
  sorry: 'Извини',
};

export const ITEMS: readonly string[] = ['tomato', 'egg', 'flower', 'beer', 'coffee', 'heart', 'cake', 'fish', 'slipper', 'confetti', 'duck', 'crown', 'crystal'];

export interface ChatLine {
  id: number;
  userId: string;
  name: string;
  text: string;
  phrase: string | null;
  at: number;
}

export type TalkFrame =
  | { t: 'chat'; lines: ChatLine[] }
  | { t: 'reaction'; from: string; emoji: string; at: number }
  | { t: 'throw'; from: string; to: string; item: string; at: number };

export function cleanText(raw: unknown): string {
  if (typeof raw !== 'string') throw new GameError('bad_text');
  const text = raw.replace(/[\s\p{Cc}]+/gu, ' ').trim();
  const length = [...text].length;
  // A pasted table invitation must never become shared chat history.
  if (/[a-z0-9]{10}_[a-f0-9]{32}/i.test(text)) throw new GameError('bad_text');
  if (length < 1 || length > CHAT_MAX) throw new GameError('bad_text');
  return text;
}

import { validVoice, FORMAT } from './voice.ts';

export class Talk {
  private readonly recent = new Map<string, number[]>();

  constructor(private readonly state: TableState) {}

  voice(userId: string, format: unknown, data: unknown, now: number) {
    this.seated(userId);
    if (!validVoice(format, data)) throw new GameError('bad_voice');
    this.limit(userId, now);
    return { t: 'voice', from: userId, format: FORMAT, data };
  }

  chat(userId: string, text: unknown, now: number): TalkFrame {
    return this.say(userId, cleanText(text), null, now);
  }

  phrase(userId: string, id: unknown, now: number): TalkFrame {
    if (typeof id !== 'string' || !Object.hasOwn(PHRASES, id)) throw new GameError('bad_phrase');
    return this.say(userId, PHRASES[id]!, id, now);
  }

  react(userId: string, emoji: unknown, now: number): TalkFrame {
    this.seated(userId);
    if (typeof emoji !== 'string' || !EMOJIS.includes(emoji)) throw new GameError('bad_emoji');
    this.limit(userId, now);
    return { t: 'reaction', from: userId, emoji, at: now };
  }

  toss(userId: string, item: unknown, to: unknown, now: number): TalkFrame {
    this.seated(userId);
    if (typeof item !== 'string' || !ITEMS.includes(item)) throw new GameError('bad_item');
    if (typeof to !== 'string' || to === userId || this.state.members[to]?.seat == null) throw new GameError('bad_target');
    this.limit(userId, now);
    return { t: 'throw', from: userId, to, item, at: now };
  }

  private say(userId: string, text: string, phrase: string | null, now: number): TalkFrame {
    const m = this.state.members[userId];
    if (!m) throw new GameError('not_a_member');
    this.limit(userId, now);
    const chat = this.state.chat;
    const line = { id: (chat.at(-1)?.id ?? 0) + 1, userId, name: m.name, text, phrase, at: now };
    chat.push(line);
    if (chat.length > CHAT_KEPT) chat.splice(0, chat.length - CHAT_KEPT);
    return { t: 'chat', lines: [line] };
  }

  private seated(userId: string): void {
    const m = this.state.members[userId];
    if (!m) throw new GameError('not_a_member');
    if (m.seat === null) throw new GameError('not_seated');
  }

  private limit(userId: string, now: number): void {
    const times = (this.recent.get(userId) ?? []).filter((t) => now - t < TALK_WINDOW_MS);
    if (times.length >= TALK_BURST) throw new GameError('rate_limited');
    times.push(now);
    this.recent.set(userId, times);
  }
}
