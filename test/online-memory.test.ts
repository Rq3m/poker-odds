import { describe, expect, it } from 'vitest';
import {
  AWARD_GROUPS,
  EMBLEM,
  KEEP_HANDS,
  awardBoard,
  cleanTitle,
  freshAwards,
  handsText,
  keepHand,
  memoryError,
  monthLabel,
  monthOf,
  placed,
  playStyle,
  readAwards,
  readList,
  readRating,
  readShare,
  shareRoute,
  shiftMonth,
  sortTables,
  statRows,
  userIdOf,
  whenText,
  type Awards,
  type Earned,
  type MyTable,
  type Stats,
} from '../app/online/memory.ts';
import type { LastHandView } from '../app/online/protocol.ts';

const table = (over: Partial<MyTable>): MyTable => ({
  id: 'k3m9x2pq7a',
  name: 'Сергей, 5/10',
  standing: false,
  variant: 'holdem',
  mode: 'cash',
  smallBlind: 5,
  bigBlind: 10,
  creatorId: '1',
  players: [],
  hands: 0,
  lastActivity: 0,
  ...over,
});

const CATALOGUE = [
  { code: 'royal_flush', title: 'Королевская рука', description: 'Собрать роял-флеш' },
  { code: 'quads', title: 'Каре', description: 'Собрать каре' },
  { code: 'streak_3', title: 'Хет-трик', description: 'Три подряд' },
  { code: 'bluff', title: 'Покерфейс', description: 'Блеф на ривере' },
  { code: 'seven_deuce', title: 'Семь-два', description: 'Выиграть с 7-2' },
];

const earned = (code: string, at = 1): Earned => ({ code, title: code, description: '', at, tableId: 'k3m9x2pq7a', handId: 3 });

const stats = (over: Partial<Stats>): Stats => ({
  userId: '1',
  hands: 100,
  vpip: 25,
  pfr: 12,
  af: 1.5,
  wtsd: 30,
  wsd: 50,
  biggestPot: 1000,
  ...over,
});

const last = (over: Partial<LastHandView>): LastHandView => ({
  id: 7,
  board: ['As', 'Kd', '7c', '2h', '9s'],
  byFold: false,
  pots: [{ amount: 480, eligible: ['1', '2'], winners: ['1'] }],
  delta: { '1': 240, '2': -230 },
  runs: null,
  shown: {},
  ...over,
});

describe('my tables', () => {
  it('puts standing tables first, each group by last activity', () => {
    const list = [
      table({ id: 'a', lastActivity: 5 }),
      table({ id: 'b', lastActivity: 1, standing: true }),
      table({ id: 'c', lastActivity: 9 }),
      table({ id: 'd', lastActivity: 3, standing: true }),
    ];
    expect(sortTables(list).map((t) => t.id)).toEqual(['d', 'b', 'c', 'a']);
    expect(list[0]!.id).toBe('a');
  });

  it('says when, in short Russian', () => {
    const now = new Date(2026, 11, 9, 20, 0).getTime();
    expect(whenText(new Date(2026, 11, 9, 9, 5).getTime(), now)).toBe('сегодня 09:05');
    expect(whenText(new Date(2026, 11, 8, 23, 40).getTime(), now)).toBe('вчера 23:40');
    expect(whenText(new Date(2026, 11, 3, 21, 0).getTime(), now)).toBe('3 дек');
    expect(whenText(new Date(2025, 4, 1).getTime(), now)).toBe('1 мая 2025');
  });

  it('counts hands with the right word', () => {
    expect(handsText(1)).toBe('1 раздача');
    expect(handsText(3)).toBe('3 раздачи');
    expect(handsText(11)).toBe('11 раздач');
    expect(handsText(57)).toBe('57 раздач');
  });

  it('takes a standing name of 1 to 32 characters', () => {
    expect(cleanTitle('  Пятница  ')).toBe('Пятница');
    expect(cleanTitle('Вечер   у   Лёши')).toBe('Вечер у Лёши');
    expect(cleanTitle('   ')).toBeNull();
    expect(cleanTitle('x'.repeat(33))).toBeNull();
  });
});

describe('rating', () => {
  it('moves between months across the year', () => {
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(shiftMonth('2026-05', -14)).toBe('2025-03');
    expect(monthLabel('2026-12')).toBe('Декабрь 2026');
    expect(monthOf(new Date(2026, 1, 3).getTime())).toBe('2026-02');
  });

  it('shares a place on equal nets and marks me', () => {
    const rows = [
      { id: '1', name: 'Сергей', photo: null, net: 300, hands: 9 },
      { id: '2', name: 'Петя', photo: null, net: 100, hands: 9 },
      { id: '3', name: 'Оля', photo: null, net: 100, hands: 4 },
      { id: '4', name: 'Лёша', photo: null, net: -500, hands: 9 },
    ];
    const p = placed(rows, '3');
    expect(p.map((r) => r.place)).toEqual([1, 2, 2, 4]);
    expect(p.filter((r) => r.me).map((r) => r.id)).toEqual(['3']);
  });
});

describe('achievements', () => {
  it('lays out the catalogue in groups with what was earned', () => {
    const a: Awards = { userId: '1', achievements: [earned('quads', 50)], catalogue: CATALOGUE };
    const board = awardBoard(a);
    expect(board.map((g) => g.title)).toEqual(['Редкие руки', 'Серии', 'Блеф', 'Бывает и так']);
    expect(board[0]!.cards.map((c) => [c.code, c.earned?.at ?? null])).toEqual([
      ['royal_flush', null],
      ['quads', 50],
    ]);
  });

  it('keeps an award the app does not know yet, in the last group', () => {
    const a: Awards = { userId: '1', achievements: [], catalogue: [...CATALOGUE, { code: 'river_rat', title: 'Крыса', description: '' }] };
    expect(awardBoard(a).at(-1)!.cards.map((c) => c.code)).toEqual(['seven_deuce', 'river_rat']);
  });

  it('has an emblem for every known code', () => {
    for (const code of AWARD_GROUPS.flatMap((g) => g.codes)) expect(EMBLEM[code]).toBeTruthy();
  });

  it('toasts only what appeared since the last look', () => {
    const list = [earned('quads'), earned('bluff')];
    expect(freshAwards(null, list)).toEqual([]);
    expect(freshAwards(new Set(['quads']), list).map((e) => e.code)).toEqual(['bluff']);
    expect(freshAwards(new Set(['quads', 'bluff']), list)).toEqual([]);
  });
});

describe('player stats', () => {
  it('prints the numbers, dashes for nothing to divide by', () => {
    const rows = statRows(stats({ vpip: 31.7, af: 1.75, wsd: null }));
    expect(rows.map((r) => r.value)).toEqual(['31,7%', '12%', '1,8', '30%', '—']);
    expect(rows.every((r) => r.label && r.hint)).toBe(true);
  });

  it('reads a style only after enough hands', () => {
    expect(playStyle(stats({ hands: 10 }))).toBeNull();
    expect(playStyle(stats({ vpip: 15, pfr: 12, af: 3 }))).toBe('Тайтовый и агрессивный');
    expect(playStyle(stats({ vpip: 50, pfr: 8, af: 0.6 }))).toBe('Лузовый и пассивный');
    expect(playStyle(stats({ vpip: 28, pfr: 13, af: 1.5 }))).toBe('Играет ровно');
    expect(playStyle(stats({ vpip: 28, pfr: 22, af: 1.5 }))).toBe('Агрессивный');
    expect(playStyle(stats({ vpip: 18, pfr: 8, af: 1.5 }))).toBe('Тайтовый');
  });
});

describe('hands to share', () => {
  it('keeps public facts of the hand and my result', () => {
    const list = keepHand([], 'k3m9x2pq7a', last({}), '2', 100);
    expect(list).toEqual([{ tableId: 'k3m9x2pq7a', id: 7, at: 100, board: ['As', 'Kd', '7c', '2h', '9s'], pot: 480, net: -230, winners: ['1'] }]);
    expect(keepHand(list, 'k3m9x2pq7a', last({}), '2', 200)).toBe(list);
  });

  it('marks a hand I was not dealt, keeps the newest few of one table', () => {
    let list = keepHand([], 'aaaaaaaaaa', last({ id: 1 }), '1', 0);
    list = keepHand(list, 'k3m9x2pq7a', last({ id: 2 }), '9', 0);
    expect(list.map((h) => [h.tableId, h.net])).toEqual([['k3m9x2pq7a', null]]);
    for (let id = 3; id < 30; id++) list = keepHand(list, 'k3m9x2pq7a', last({ id }), '1', id);
    expect(list).toHaveLength(KEEP_HANDS);
    expect(list[0]!.id).toBe(29);
  });

  it('sends through Telegram when the server gave a link', () => {
    const url = `https://t.me/share/url?url=${encodeURIComponent('https://t.me/bot?startapp=k3m9x2pq7a')}&text=hi`;
    expect(shareRoute({ text: 'hi', url }, { telegram: true, native: true })).toEqual({ kind: 'link', url });
    expect(shareRoute({ text: 'hi', url }, { telegram: false, native: true })).toEqual({
      kind: 'native',
      text: 'hi\n\nhttps://t.me/bot?startapp=k3m9x2pq7a',
    });
    expect(shareRoute({ text: 'hi', url: null }, { telegram: true, native: false })).toEqual({ kind: 'copy', text: 'hi' });
  });
});

describe('answers', () => {
  it('reads what the server sends and refuses what it does not', () => {
    expect(readList<MyTable>({ tables: [] }, 'tables')).toEqual([]);
    expect(readList({ tables: 1 }, 'tables')).toBeNull();
    expect(readRating({ month: '2026-12', allTime: [], monthly: [] })?.month).toBe('2026-12');
    expect(readRating({ month: '2026-12' })).toBeNull();
    expect(readAwards({ userId: '1', achievements: [], catalogue: [] })?.userId).toBe('1');
    expect(readAwards(null)).toBeNull();
  });

  it('takes only a t.me share link', () => {
    expect(readShare({ text: 'x', url: 'https://t.me/share/url?url=a' })).toEqual({ text: 'x', url: 'https://t.me/share/url?url=a' });
    expect(readShare({ text: 'x', url: 'https://evil.example/' })).toEqual({ text: 'x', url: null });
    expect(readShare({ url: 'https://t.me/x' })).toBeNull();
  });

  it('finds my id in Telegram initData and in a dev login', () => {
    const user = encodeURIComponent(JSON.stringify({ id: 123456, first_name: 'Сергей' }));
    expect(userIdOf(`query_id=AA&user=${user}&auth_date=1&hash=ff`)).toBe('123456');
    expect(userIdOf('dev:42:Петя')).toBe('42');
    expect(userIdOf('user=%7Bbroken')).toBeNull();
    expect(userIdOf(null)).toBeNull();
  });

  it('explains every server refusal in Russian', () => {
    for (const code of ['forbidden', 'not_standing', 'bad_title', 'not_found', 'unauthorized', 'offline']) {
      expect(memoryError(code)).toMatch(/[а-я]/);
    }
  });
});
