import { describe, expect, it } from 'vitest';
import { parseFrame } from '../app/online/protocol.ts';
import type { ChatLine, SeatView, TableView } from '../app/online/protocol.ts';
import { flight, nextSeries } from '../app/online/flight.ts';
import { Presence } from '../app/online/presence.ts';
import {
  BACKOFF_MS,
  ITEMS,
  GIFTS,
  TALK_BURST,
  TALK_WINDOW_MS,
  bubbleText,
  canReact,
  freshLimiter,
  itemOf,
  lastId,
  mergeLines,
  refused,
  spend,
  targets,
  unreadCount,
  waitFor,
} from '../app/online/talk.ts';

const line = (id: number, userId = '2', over: Partial<ChatLine> = {}): ChatLine => ({
  id,
  userId,
  name: `P${userId}`,
  text: `строка ${id}`,
  phrase: null,
  at: id * 1000,
  ...over,
});

const seat = (userId: string): SeatView => ({
  userId,
  name: `P${userId}`,
  photo: null,
  chips: 1000,
  online: true,
  sittingOut: false,
  inHand: false,
  folded: false,
  allIn: false,
  bet: 0,
  timeBank: 60_000,
  straddle: false,
  owesBlind: false,
});

const table = (mySeat: number | null): TableView => ({
  id: 'k3m9x2pq7a',
  mode: 'cash',
  creatorId: '1',
  smallBlind: 5,
  bigBlind: 10,
  helper: false,
  running: false,
  seats: [seat('1'), seat('2'), null, seat('3'), null, null, null, null, null],
  members: [],
  hand: null,
  lastHand: null,
  nextHandAt: null,
  issued: [],
  rules: { straddle: false, runItTwice: false },
  groupLink: null,
  tournament: null,
  you: { userId: '1', isCreator: true, seat: mySeat, chips: 1000, hole: null, legal: null, canRabbit: false, rabbit: null },
});

describe('chat lines', () => {
  it('merges history and live lines in order, each once, keeping the last 50', () => {
    const history = [line(3), line(1), line(2)];
    const merged = mergeLines([], history);
    expect(merged.map((l) => l.id)).toEqual([1, 2, 3]);
    expect(mergeLines(merged, [line(3, '2', { text: 'правка' }), line(4)]).map((l) => [l.id, l.text])).toEqual([
      [1, 'строка 1'],
      [2, 'строка 2'],
      [3, 'правка'],
      [4, 'строка 4'],
    ]);
    const many = Array.from({ length: 80 }, (_, i) => line(i + 1));
    const kept = mergeLines([], many);
    expect(kept).toHaveLength(50);
    expect(kept[0]!.id).toBe(31);
    expect(mergeLines(kept, [])).toBe(kept);
  });

  it('counts what others wrote after I last read, never my own lines', () => {
    const lines = [line(1), line(2, '1'), line(3), line(4)];
    expect(unreadCount(lines, 0, '1')).toBe(3);
    expect(unreadCount(lines, 3, '1')).toBe(1);
    expect(unreadCount(lines, lastId(lines), '1')).toBe(0);
    expect(lastId([])).toBe(0);
  });

  it('shortens a long line for a speech bubble without breaking an emoji', () => {
    expect(bubbleText('коротко')).toBe('коротко');
    const long = 'очень длинное сообщение, которое не помещается в пузырь над игроком';
    const short = bubbleText(long);
    expect([...short]).toHaveLength(46);
    expect(short.endsWith('…')).toBe(true);
    expect(bubbleText('🙂'.repeat(10), 5)).toBe('🙂🙂🙂🙂…');
  });

  it('parses chat, reaction and throw frames and drops broken ones', () => {
    expect(parseFrame(JSON.stringify({ t: 'chat', lines: [{ id: 1, userId: '2', name: 'Оля', text: 'привет', at: 5 }, { id: 'x' }] }))).toEqual({
      t: 'chat',
      lines: [{ id: 1, userId: '2', name: 'Оля', text: 'привет', at: 5, phrase: null }],
    });
    expect(parseFrame(JSON.stringify({ t: 'chat', lines: [] }))).toEqual({ t: 'chat', lines: [] });
    expect(parseFrame(JSON.stringify({ t: 'reaction', from: '2', emoji: '🔥', at: 9 }))).toEqual({ t: 'reaction', from: '2', emoji: '🔥', at: 9 });
    expect(parseFrame(JSON.stringify({ t: 'throw', from: '2', to: '3', item: 'tomato', at: 9 }))).toEqual({ t: 'throw', from: '2', to: '3', item: 'tomato', at: 9 });
    expect(parseFrame(JSON.stringify({ t: 'throw', from: '2', item: 'tomato' }))).toBeNull();
    expect(parseFrame(JSON.stringify({ t: 'reaction', emoji: '🔥' }))).toBeNull();
  });
});

describe('talk rate limit', () => {
  it('lets five through in ten seconds, then says how long to wait', () => {
    let l = freshLimiter();
    for (let i = 0; i < TALK_BURST; i++) {
      expect(waitFor(l, 1000 + i * 100)).toBe(0);
      l = spend(l, 1000 + i * 100);
    }
    expect(waitFor(l, 1500)).toBe(1000 + TALK_WINDOW_MS - 1500);
    expect(waitFor(l, 1000 + TALK_WINDOW_MS)).toBe(0);
  });

  it('forgets sends older than the window', () => {
    let l = freshLimiter();
    for (let i = 0; i < 20; i++) l = spend(l, i * 3000);
    expect(l.sent.length).toBeLessThanOrEqual(4);
  });

  it('backs off after the server refuses anyway', () => {
    const l = refused(freshLimiter(), 5000);
    expect(waitFor(l, 5000)).toBe(BACKOFF_MS);
    expect(waitFor(refused(l, 4000), 5000)).toBe(BACKOFF_MS);
    expect(waitFor(l, 5000 + BACKOFF_MS)).toBe(0);
  });
});

describe('reactions and throws', () => {
  it('need a seat, and fly only at other seated players', () => {
    expect(canReact(table(0))).toBe(true);
    expect(canReact(table(null))).toBe(false);
    expect(targets(table(0)).map((p) => p.userId)).toEqual(['2', '3']);
    expect(targets(table(null))).toEqual([]);
  });

  it('knows every item the server accepts, each with its splash colours', () => {
    expect(ITEMS.map((i) => i.id)).toEqual(['tomato', 'egg', 'flower', 'beer', 'coffee', 'heart', 'cake', 'fish', 'slipper', 'confetti']);
    for (const i of ITEMS) expect(i.splash).toHaveLength(2);
    expect(itemOf('beer')?.glyph).toBe('🍺');
    expect(itemOf('brick')).toBeUndefined();
  });
});

describe('table throws', () => {
  it('counts only the same direction in a short burst and caps the badge at three', () => {
    const first = nextSeries(undefined, '1', '2', 10);
    const second = nextSeries(first, '1', '2', 1010);
    const third = nextSeries(second, '1', '2', 3010);
    expect([first.count, second.count, third.count]).toEqual([1, 2, 3]);
    expect(nextSeries(third, '1', '2', 3020).count).toBe(3);
    expect(nextSeries(third, '2', '1', 3020).count).toBe(1);
    expect(nextSeries(third, '1', '3', 3020).count).toBe(1);
    expect(nextSeries(third, '1', '2', 7011).count).toBe(1);
  });

  it('bows inward on the top rail and leaves room for the spinning glyph', () => {
    const { frames, duration } = flight({ x: 16, y: 22 }, { x: 280, y: 22 }, 292, 360);
    expect(duration).toBeGreaterThan(1000);
    expect(frames[8]!.y).toBeGreaterThan(frames[0]!.y);
    for (const { x, y } of frames) {
      expect(Math.min(x, y, 292 - x, 360 - y)).toBeGreaterThanOrEqual(28);
    }
    expect(frames.at(-1)?.transform).toContain('rotate(540deg)');
  });
});

describe('presence', () => {
  it('reports only changes, in front only when both the page and Telegram say so', () => {
    const p = new Presence();
    expect(p.set('page', true)).toBe(true);
    expect(p.set('page', true)).toBeNull();
    expect(p.set('app', false)).toBe(false);
    expect(p.set('page', false)).toBeNull();
    expect(p.set('app', true)).toBeNull();
    expect(p.set('page', true)).toBe(true);
  });

  it('tells a fresh socket only when the app is hidden', () => {
    const p = new Presence();
    p.set('page', true);
    expect(p.reconnected()).toBeNull();
    p.set('app', false);
    expect(p.reconnected()).toBe(false);
    expect(p.set('app', true)).toBe(true);
  });
});

it('resolves free gifts separately from the original throw set', () => {
  expect(GIFTS.length).toBeGreaterThanOrEqual(3);
  for (const gift of GIFTS) {
    expect(itemOf(gift.id)?.gift).toBe(true);
    expect(ITEMS).not.toContain(gift);
  }
});
