import { describe, expect, it } from 'vitest';
import { cardLabel } from '../../src/engine/cards.ts';
import type { ActionKind, HandState } from '../src/hand.ts';
import { allInEquities } from '../src/memory/achievements.ts';
import { shareText } from '../src/memory/share.ts';
import type { LedgerStore } from '../src/memory/store.ts';
import { cards, deal, play } from './helpers.ts';
import { newStore, recordOf, type RecordOptions } from './memory.ts';

type Move = readonly [string, ActionKind, number?];

const CHECK_DOWN: Move[] = [
  ['p0', 'call'],
  ['p1', 'check'],
  ...Array.from({ length: 3 }, (): Move[] => [
    ['p1', 'check'],
    ['p0', 'check'],
  ]).flat(),
];

function headsUp(holes: [string, string], board: string, moves: readonly Move[] = CHECK_DOWN): HandState {
  const h = deal({ stacks: [1000, 1000], holes, board });
  play(h, moves);
  expect(h.result).not.toBeNull();
  return h;
}

const codes = (store: LedgerStore, user: string) => store.achievements(user).map((a) => a.code);

function written(h: HandState, o?: RecordOptions): LedgerStore {
  const store = newStore();
  store.record(recordOf(h, o));
  return store;
}

describe('made hands', () => {
  it.each([
    ['royal_flush', 'AhKh'],
    ['straight_flush', '9h8h'],
  ])('%s', (code, hole) => {
    const store = written(headsUp([hole, '2c3d'], 'QhJhTh4s5c'));
    expect(codes(store, 'p0')).toEqual([code]);
    expect(codes(store, 'p1')).toEqual([]);
  });

  it.each([
    ['quads', 'QhQcTh4s5c'],
    ['full_house', 'QhTcTh4s5c'],
  ])('%s', (code, board) => {
    const store = written(headsUp(['QsQd', '2c3d'], board));
    expect(codes(store, 'p0')).toEqual([code]);
  });

  it('waits until the cards are shown', () => {
    const h = headsUp(['QsQd', '2c3d'], 'QhQcTh4s5c', [
      ...CHECK_DOWN.slice(0, 6),
      ['p1', 'check'],
      ['p0', 'bet', 20],
      ['p1', 'fold'],
    ]);
    const store = written(h);
    expect(codes(store, 'p0')).toEqual([]);
    store.reveal({ tableId: 'tablaaaaaa', handId: 1, shown: { p0: cards('Qs') } });
    expect(codes(store, 'p0')).toEqual([]);
    store.reveal({ tableId: 'tablaaaaaa', handId: 1, shown: { p0: cards('QsQd') } });
    expect(store.achievements('p0')).toEqual([
      {
        code: 'quads',
        title: 'Каре',
        description: 'Собрать каре',
        at: expect.any(Number),
        tableId: 'tablaaaaaa',
        handId: 1,
      },
    ]);
  });

  it('are stored once, with the first hand', () => {
    const store = newStore();
    store.record(recordOf(headsUp(['QsQd', '2c3d'], 'QhQcTh4s5c'), { handId: 1 }));
    store.record(recordOf(headsUp(['QsQd', '2c3d'], 'QhQcTh4s5c'), { handId: 2 }));
    expect(store.achievements('p0').map((a) => [a.code, a.handId])).toEqual([['quads', 1]]);
  });
});

describe('win streaks', () => {
  const win = (): HandState => {
    const h = deal({ stacks: [1000, 1000] });
    play(h, [
      ['p0', 'raise', 30],
      ['p1', 'fold'],
    ]);
    return h;
  };
  const lose = (): HandState => {
    const h = deal({ stacks: [1000, 1000] });
    play(h, [['p0', 'fold']]);
    return h;
  };

  it('counts hands won in a row at one table', () => {
    const store = newStore();
    const hands = [win, win, win, lose, ...Array<() => HandState>(10).fill(win)];
    hands.forEach((next, i) => {
      store.record(recordOf(next(), { handId: i + 1 }));
      if (i === 1) expect(codes(store, 'p0')).toEqual([]);
    });
    expect(store.achievements('p0').map((a) => [a.code, a.handId])).toEqual([
      ['streak_3', 3],
      ['streak_5', 9],
      ['streak_10', 14],
    ]);
  });

  it('does not carry a streak to another table', () => {
    const store = newStore();
    let id = 0;
    for (const tableId of ['tablaaaaaa', 'tablaaaaaa', 'tablbbbbbb', 'tablbbbbbb']) {
      store.record(recordOf(win(), { tableId, handId: ++id }));
    }
    expect(codes(store, 'p0')).toEqual([]);
    store.record(recordOf(win(), { tableId: 'tablbbbbbb', handId: ++id }));
    expect(store.achievements('p0').map((a) => [a.code, a.tableId])).toEqual([['streak_3', 'tablbbbbbb']]);
  });
});

describe('bluff', () => {
  const RIVER_BLUFF: Move[] = [
    ['p0', 'raise', 50],
    ['p1', 'call'],
    ['p1', 'check'],
    ['p0', 'check'],
    ['p1', 'check'],
    ['p0', 'check'],
    ['p1', 'check'],
    ['p0', 'bet', 60],
    ['p1', 'fold'],
  ];

  it('is a river bet that takes 10 big blinds with less than a pair, kept secret', () => {
    const store = written(headsUp(['2c3d', '4h5s'], 'AcKdQh7s9h', RIVER_BLUFF));
    expect(codes(store, 'p0')).toEqual(['bluff']);
    const hand = store.hand('tablaaaaaa', 1)!;
    expect(hand.summary.players[0]!.shown).toEqual([]);
    const text = shareText(hand.summary, hand.title);
    for (const c of cards('2c3d')) expect(text).not.toContain(cardLabel(c));
    expect(JSON.stringify(store.achievements('p0'))).not.toMatch(/2c|3d|двой|трой/);
  });

  it('is not awarded when the hand was decent', () => {
    expect(codes(written(headsUp(['Ad3d', '4h5s'], 'AcKdQh7s9h', RIVER_BLUFF)), 'p0')).toEqual([]);
    expect(codes(written(headsUp(['3c3d', '4h5s'], 'AcKdQh7s9h', RIVER_BLUFF)), 'p0')).toEqual([]);
  });

  it('needs a pot of 10 big blinds', () => {
    const small = RIVER_BLUFF.map((m): Move => (m[1] === 'raise' ? ['p0', 'raise', 40] : m));
    expect(codes(written(headsUp(['2c3d', '4h5s'], 'AcKdQh7s9h', small)), 'p0')).toEqual([]);
  });

  it('needs the bet to come on the river', () => {
    const turn: Move[] = [...RIVER_BLUFF.slice(0, 4), ['p1', 'check'], ['p0', 'bet', 60], ['p1', 'fold']];
    expect(codes(written(headsUp(['2c3d', '4h5s'], 'AcKdQh7s9h', turn)), 'p0')).toEqual([]);
  });

  it('is not a bluff when the river bet was called', () => {
    const called: Move[] = [...RIVER_BLUFF.slice(0, -1), ['p1', 'call']];
    expect(codes(written(headsUp(['2c3d', '4h5s'], 'AcKdQh7s9h', called)), 'p0')).toEqual([]);
  });
});

describe('funny ones', () => {
  const ALL_IN: Move[] = [
    ['p0', 'allin'],
    ['p1', 'call'],
  ];

  it('lost with pocket aces', () => {
    const store = written(headsUp(['AsAd', 'KcKs'], 'Kd7c2h3s9d', ALL_IN));
    expect(codes(store, 'p0')).toEqual(['aces_lost']);
    expect(codes(written(headsUp(['AsAd', 'KcKs'], '2d7c8h3s9d', ALL_IN)), 'p0')).toEqual([]);
  });

  it('won with seven-deuce offsuit', () => {
    expect(codes(written(headsUp(['7c2d', 'QcJd'], 'Kd9c4s7h2s')), 'p0')).toEqual(['seven_deuce']);
    expect(codes(written(headsUp(['7c2c', 'QcJd'], 'Kd9h4s7h2s')), 'p0')).toEqual([]);
    expect(codes(written(headsUp(['7c2d', 'KcKs'], 'Kd9c4s7h2s')), 'p0')).toEqual([]);
  });

  it('seven-deuce won without a showdown counts once shown', () => {
    const store = written(
      headsUp(['7c2d', 'QcJd'], 'Kd9c4s5h8s', [
        ['p0', 'raise', 30],
        ['p1', 'fold'],
      ]),
    );
    expect(codes(store, 'p0')).toEqual([]);
    store.reveal({ tableId: 'tablaaaaaa', handId: 1, shown: { p0: cards('7c2d') } });
    expect(codes(store, 'p0')).toEqual(['seven_deuce']);
  });

  it('lost an all-in as a 90% favourite, by the equity when the money went in', () => {
    const flopAllIn: Move[] = [
      ['p0', 'call'],
      ['p1', 'check'],
      ['p1', 'check'],
      ['p0', 'allin'],
      ['p1', 'call'],
    ];
    const h = headsUp(['AsAh', 'KhKd'], 'AdKs3cKc8h', flopAllIn);
    const rec = recordOf(h);
    expect(rec.allInBoard).toBe(3);
    expect(allInEquities(rec)!.get('p0')).toBeCloseTo(947 / 990, 12);
    const store = newStore();
    store.record(rec);
    expect(codes(store, 'p0')).toEqual(['aces_lost', 'bad_beat', 'full_house']);
    expect(codes(store, 'p1')).toEqual(['quads']);
  });

  it('a favourite under 90% is no bad beat', () => {
    const rec = recordOf(headsUp(['AsAd', 'KcKs'], 'Kd7c2h3s9d', ALL_IN));
    expect(allInEquities(rec)!.get('p0')).toBeLessThan(0.9);
    const store = newStore();
    store.record(rec);
    expect(codes(store, 'p0')).not.toContain('bad_beat');
  });

  it('an all-in on the river has no equity to judge', () => {
    const river: Move[] = [...CHECK_DOWN.slice(0, 6), ['p1', 'check'], ['p0', 'allin'], ['p1', 'call']];
    expect(recordOf(headsUp(['AsAh', 'KhKd'], 'AdKs3cKc8h', river)).allInBoard).toBeNull();
  });
});
