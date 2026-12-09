import { describe, expect, it } from 'vitest';
import type { ActionKind, HandState } from '../src/hand.ts';
import { moscowMonth } from '../src/memory/month.ts';
import { actionsBySeat, type HandRecord, type TableMeta } from '../src/memory/record.ts';
import { plant } from '../src/memory/reopen.ts';
import { shareText } from '../src/memory/share.ts';
import { statsOf } from '../src/memory/stats.ts';
import { LedgerError, MY_TABLES, type LedgerStore } from '../src/memory/store.ts';
import { createTable, Table } from '../src/table.ts';
import { parseTournament } from '../src/tournament.ts';
import { deal, play, seeded } from './helpers.ts';
import { DEC_1_MSK, MINUTE, newStore, recordOf } from './memory.ts';

type Move = readonly [string, ActionKind, number?];

function hand(moves: readonly Move[], stacks = [1000, 1000]): HandState {
  const h = deal({ stacks });
  play(h, moves);
  return h;
}

const p0Wins = (): HandState =>
  hand([
    ['p0', 'raise', 30],
    ['p1', 'fold'],
  ]);

function as(rec: HandRecord, ids: string[]): HandRecord {
  const map = new Map(rec.players.map((p, i) => [p.userId, ids[i]!]));
  for (const p of rec.players) {
    p.userId = map.get(p.userId)!;
    p.name = p.userId.toUpperCase();
  }
  for (const pot of rec.pots) pot.winners = pot.winners.map((w) => map.get(w)!);
  return rec;
}

function code(work: () => unknown): string {
  try {
    work();
  } catch (e) {
    if (e instanceof LedgerError) return e.code;
    throw e;
  }
  return 'ok';
}

describe('Moscow months', () => {
  it('turn at midnight in Moscow, not in UTC', () => {
    expect(moscowMonth(DEC_1_MSK - 1)).toBe('2026-11');
    expect(moscowMonth(DEC_1_MSK)).toBe('2026-12');
    expect(moscowMonth(Date.UTC(2026, 11, 31, 20, 59, 59, 999))).toBe('2026-12');
    expect(moscowMonth(Date.UTC(2026, 11, 31, 21))).toBe('2027-01');
    expect(moscowMonth(Date.UTC(2027, 0, 31, 23))).toBe('2027-02');
  });

  it('split the monthly rating on that boundary', () => {
    const store = newStore();
    store.record(as(recordOf(p0Wins(), { handId: 1, at: DEC_1_MSK - 1 }), ['a', 'b']));
    store.record(as(recordOf(p0Wins(), { handId: 2, at: DEC_1_MSK }), ['b', 'a']));
    const nets = (rows: { id: string; net: number }[]) => rows.map((r) => [r.id, r.net]);
    expect(nets(store.rating('a', '2026-11').monthly)).toEqual([
      ['a', 10],
      ['b', -10],
    ]);
    expect(nets(store.rating('a', '2026-12').monthly)).toEqual([
      ['b', 10],
      ['a', -10],
    ]);
    expect(nets(store.rating('a', '2026-12').allTime)).toEqual([
      ['a', 0],
      ['b', 0],
    ]);
  });
});

describe('rating among friends', () => {
  const store = newStore();
  const tournament = parseTournament({ preset: 'fast' });
  store.record(as(recordOf(p0Wins(), { tableId: 'tablaaaaaa' }), ['a', 'b']));
  store.record(as(recordOf(p0Wins(), { tableId: 'tablbbbbbb' }), ['b', 'c']));
  store.record(as(recordOf(p0Wins(), { tableId: 'tablcccccc' }), ['d', 'e']));
  store.record(as(recordOf(p0Wins(), { tableId: 'tabldddddd', tournament }), ['e', 'a']));
  const rating = (user: string) => store.rating(user, '2026-12').allTime.map((r) => [r.id, r.net, r.hands]);

  it('lists only players who shared a table with the asking user', () => {
    expect(rating('b')).toEqual([
      ['a', 10, 1],
      ['b', 0, 2],
      ['c', -10, 1],
    ]);
    expect(rating('d')).toEqual([
      ['d', 10, 1],
      ['e', -10, 1],
    ]);
    expect(rating('z')).toEqual([]);
  });

  it('counts cash chips only, yet a tournament table still makes friends', () => {
    expect(rating('a')).toEqual([
      ['a', 10, 1],
      ['b', 0, 2],
      ['e', -10, 1],
    ]);
  });

  it('gives names and photos', () => {
    expect(store.rating('d', '2026-12').monthly[0]).toEqual({ id: 'd', name: 'D', photo: null, net: 10, hands: 1 });
  });
});

describe('stats', () => {
  it('reads raises, calls and all-ins from the log', () => {
    const h = hand(
      [
        ['p0', 'allin'],
        ['p1', 'allin'],
      ],
      [1000, 500],
    );
    const a = actionsBySeat(h);
    expect(a.get(0)).toMatchObject({ vpip: true, pfr: true });
    expect(a.get(1)).toMatchObject({ vpip: true, pfr: false });
  });

  it('follow the usual formulas', () => {
    const store = newStore();
    const hands = [
      hand([
        ['p0', 'raise', 30],
        ['p1', 'call'],
        ['p1', 'check'],
        ['p0', 'bet', 40],
        ['p1', 'raise', 120],
        ['p0', 'call'],
        ['p1', 'bet', 100],
        ['p0', 'fold'],
      ]),
      hand([['p0', 'fold']]),
      hand([
        ['p0', 'call'],
        ['p1', 'check'],
        ...Array.from({ length: 3 }, (): Move[] => [
          ['p1', 'check'],
          ['p0', 'check'],
        ]).flat(),
      ]),
    ];
    hands.forEach((h, i) => store.record(recordOf(h, { handId: i + 1 })));
    expect(store.stats(['p0', 'p1', 'nobody'])).toEqual([
      { userId: 'p0', hands: 3, vpip: 66.7, pfr: 33.3, af: 1, wtsd: 50, wsd: 100, biggestPot: 20 },
      { userId: 'p1', hands: 3, vpip: 33.3, pfr: 0, af: null, wtsd: 50, wsd: 0, biggestPot: 300 },
      { userId: 'nobody', hands: 0, vpip: null, pfr: null, af: null, wtsd: null, wsd: null, biggestPot: 0 },
    ]);
  });

  it('round the aggression factor to hundredths', () => {
    const t = { hands: 4, vpip: 1, pfr: 1, aggr: 2, calls: 3, sawFlop: 3, showdown: 1, wonShowdown: 1, biggestPot: 5 };
    expect(statsOf('x', t)).toEqual({
      userId: 'x',
      hands: 4,
      vpip: 25,
      pfr: 25,
      af: 0.67,
      wtsd: 33.3,
      wsd: 100,
      biggestPot: 5,
    });
  });
});

describe('share text', () => {
  it('tells the hand with the shown cards only', () => {
    const h = deal({ stacks: [100, 1000, 1000], holes: ['AsAd', 'KcKs', 'QhQd'], board: '2c7d9hJs3c' });
    play(h, [
      ['p0', 'allin'],
      ['p1', 'call'],
      ['p2', 'call'],
      ['p1', 'bet', 200],
      ['p2', 'fold'],
    ]);
    const store = newStore();
    store.record(recordOf(h));
    store.setStanding('p0', 'tablaaaaaa', 'Пятница');
    const { summary, title } = store.hand('tablaaaaaa', 1)!;
    expect(shareText(summary, title)).toBe(
      [
        'Раздача №1 · Пятница · холдем 5/10',
        'Борд: 2♣ 7♦ 9♥ В♠ 3♣',
        'P0: Т♠ Т♦, пара тузов, +200',
        'P1: К♣ К♠, пара королей, −100',
        'P2: пас, −100',
        'Банк 300 — P0',
      ].join('\n'),
    );
  });

  it('shows both boards and every pot', () => {
    const h = deal({ stacks: [100, 300, 1000], holes: ['AsAd', 'KcKs', 'QhQd'], board: '2c7d9hJs3c' });
    play(h, [
      ['p0', 'allin'],
      ['p1', 'allin'],
      ['p2', 'call'],
    ]);
    const rec = recordOf(h);
    rec.runs = [rec.board, rec.board];
    const store = newStore();
    store.record(rec);
    const text = shareText(store.hand('tablaaaaaa', 1)!.summary, null).split('\n');
    expect(text[0]).toBe('Раздача №1 · холдем 5/10');
    expect(text.slice(1, 3)).toEqual(['Борд 1: 2♣ 7♦ 9♥ В♠ 3♣', 'Борд 2: 2♣ 7♦ 9♥ В♠ 3♣']);
    expect(text.slice(-2)).toEqual(['Банк 300 — P0', 'Побочный банк 400 — P1']);
  });
});

describe('my tables and standing tables', () => {
  function played(): { store: LedgerStore; rec: HandRecord } {
    const store = newStore();
    const rec = recordOf(p0Wins(), { tableId: 'tablfriday' });
    rec.table.settings = {
      ...rec.table.settings,
      helper: true,
      rules: { straddle: true, runItTwice: false },
      groupLink: 'https://t.me/+friends',
    };
    store.record(rec);
    return { store, rec };
  }

  it('lists tables created or played at, most recent first', () => {
    const { store } = played();
    const meta = (id: string, at: number): TableMeta => ({
      id,
      creator: { id: 'p1', name: 'P1', photo: 'https://t.me/i/userpic/1.jpg' },
      createdAt: at,
      settings: {
        variant: 'omaha',
        smallBlind: 1,
        bigBlind: 2,
        helper: false,
        rules: { straddle: false, runItTwice: true },
        groupLink: null,
        tournament: null,
      },
    });
    store.open(meta('tablnewone', DEC_1_MSK + 60 * MINUTE));
    store.open(meta('tabloldone', 0));
    expect(store.tables('p1').map((t) => [t.id, t.name, t.variant, t.hands])).toEqual([
      ['tablnewone', 'P1, 1/2', 'omaha', 0],
      ['tablfriday', 'P0, 5/10', 'holdem', 1],
      ['tabloldone', 'P1, 1/2', 'omaha', 0],
    ]);
    expect(store.tables('p0').map((t) => t.id)).toEqual(['tablfriday']);
    expect(store.tables('p0')[0]).toMatchObject({
      creatorId: 'p0',
      mode: 'cash',
      standing: false,
      lastActivity: DEC_1_MSK + MINUTE,
      players: [
        { id: 'p0', name: 'P0', photo: null },
        { id: 'p1', name: 'P1', photo: 'https://t.me/i/userpic/1.jpg' },
      ],
    });
  });

  it('only the creator marks a table as standing, with a short name', () => {
    const { store } = played();
    expect(code(() => store.setStanding('p1', 'tablfriday', 'Пятница'))).toBe('forbidden');
    expect(code(() => store.setStanding('p0', 'tablnoneyt', 'Пятница'))).toBe('not_found');
    expect(code(() => store.setStanding('p0', 'tablfriday', '   '))).toBe('bad_title');
    expect(code(() => store.setStanding('p0', 'tablfriday', 'я'.repeat(33)))).toBe('bad_title');
    expect(code(() => store.setStanding('p0', 'tablfriday', 5))).toBe('bad_title');
    expect(code(() => store.reopenPlan('p0', 'tablfriday'))).toBe('not_standing');
    expect(code(() => store.setStanding('p0', 'tablfriday', '  Пятница   вечер '))).toBe('ok');
    expect(store.tables('p1')[0]).toMatchObject({ name: 'Пятница вечер', standing: true });
    store.setStanding('p0', 'tablfriday', null);
    expect(store.tables('p1')[0]).toMatchObject({ name: 'P0, 5/10', standing: false });
  });

  it('keeps standing tables past the list limit', () => {
    const store = newStore();
    for (let i = 0; i <= MY_TABLES + 4; i++) {
      store.open({
        id: `tabl${String(i).padStart(6, 'a')}`,
        creator: { id: 'u', name: 'U', photo: null },
        createdAt: i,
        settings: {
          variant: 'holdem',
          smallBlind: 1,
          bigBlind: 2,
          helper: false,
          rules: { straddle: false, runItTwice: true },
          groupLink: null,
          tournament: null,
        },
      });
    }
    store.setStanding('u', 'tablaaaaa0', 'Старый');
    const list = store.tables('u');
    expect(list).toHaveLength(MY_TABLES + 1);
    expect(list.at(-1)).toMatchObject({ id: 'tablaaaaa0', standing: true });
  });

  it('reopens with the same players and settings', () => {
    const { store } = played();
    store.setStanding('p0', 'tablfriday', 'Пятница');
    expect(code(() => store.reopenPlan('p1', 'tablfriday'))).toBe('forbidden');
    const plan = store.reopenPlan('p0', 'tablfriday');
    expect(plan.members).toEqual([{ id: 'p1', name: 'P1', photo: null }]);

    const s = createTable({
      id: 'tablnextfr',
      creatorId: 'p0',
      creatorName: 'P0',
      smallBlind: plan.settings.smallBlind,
      bigBlind: plan.settings.bigBlind,
      now: DEC_1_MSK + 7 * 24 * 60 * MINUTE,
    });
    plant(new Table(s, seeded(1)), { ...plan.settings, members: plan.members });
    expect(s).toMatchObject({
      smallBlind: 5,
      bigBlind: 10,
      helper: true,
      rules: { straddle: true, runItTwice: false },
      groupLink: 'https://t.me/+friends',
    });
    expect(Object.values(s.members).map((m) => [m.id, m.name, m.chips, m.seat])).toEqual([
      ['p0', 'P0', 0, null],
      ['p1', 'P1', 0, null],
    ]);

    store.reopened(
      'tablfriday',
      { id: s.id, creator: plan.creator, createdAt: s.createdAt, settings: plan.settings },
      plan.title,
    );
    expect(store.tables('p0').map((t) => [t.id, t.name, t.standing])).toEqual([
      ['tablnextfr', 'Пятница', true],
      ['tablfriday', 'P0, 5/10', false],
    ]);
    expect(code(() => store.reopenPlan('p0', 'tablfriday'))).toBe('not_standing');
    expect(store.reopenPlan('p0', 'tablnextfr').title).toBe('Пятница');
  });

  it('a late open of the new table keeps its standing name', () => {
    const { store } = played();
    store.setStanding('p0', 'tablfriday', 'Пятница');
    const plan = store.reopenPlan('p0', 'tablfriday');
    const meta: TableMeta = {
      id: 'tablnextfr',
      creator: plan.creator,
      createdAt: DEC_1_MSK + 60 * MINUTE,
      settings: plan.settings,
    };
    store.reopened('tablfriday', meta, plan.title);
    store.open(meta);
    expect(store.tables('p0')[0]).toMatchObject({ id: 'tablnextfr', standing: true });
  });
});

describe('every variant', () => {
  const checkDown = (n: number): Move[] =>
    Array.from({ length: 3 }, () => Array.from({ length: n }, (_, i): Move => [`p${(i + 1) % n}`, 'check'])).flat();
  const headsUp: Move[] = [['p0', 'call'], ['p1', 'check'], ...checkDown(2)];

  it('records Omaha with four shown cards and its hand names', () => {
    const h = deal({
      stacks: [1000, 1000],
      holes: ['AhAdKhKd', '2c3d4s5c'],
      board: 'AsKs7h7c9d',
      options: { variant: 'omaha' },
    });
    play(h, headsUp);
    const store = newStore();
    store.record(recordOf(h));
    const { summary } = store.hand('tablaaaaaa', 1)!;
    expect(summary.variant).toBe('omaha');
    expect(summary.players.map((p) => p.shown.length)).toEqual([4, 4]);
    expect(shareText(summary, null).split('\n').slice(0, 3)).toEqual([
      'Раздача №1 · омаха 5/10',
      'Борд: Т♠ К♠ 7♥ 7♣ 9♦',
      'P0: Т♥ Т♦ К♥ К♦, фулл-хаус: тузы и семёрки, +10',
    ]);
    expect(store.achievements('p0').map((a) => a.code)).toEqual(['full_house']);
    expect(store.rating('p0', '2026-12').allTime.map((r) => [r.id, r.net])).toEqual([
      ['p0', 10],
      ['p1', -10],
    ]);
    expect(store.stats(['p0'])[0]).toMatchObject({ hands: 1, vpip: 100, wtsd: 100, wsd: 100 });
  });

  it('records short deck under its own rules', () => {
    const h = deal({
      stacks: [1000, 1000],
      holes: ['AcAd', 'KcKs'],
      board: 'AhKdTh7s9h',
      options: { variant: 'shortdeck' },
    });
    play(h, headsUp);
    const store = newStore();
    store.record(recordOf(h));
    const text = shareText(store.hand('tablaaaaaa', 1)!.summary, null);
    expect(text).toContain('шорт-дек 5/10');
    expect(text).toContain('P0: Т♣ Т♦, тройка тузов, +10');
    expect(store.rating('p1', '2026-12').allTime.map((r) => [r.id, r.net])).toEqual([
      ['p0', 10],
      ['p1', -10],
    ]);
  });

  it('counts a bomb pot, with nobody voluntary before the flop', () => {
    const h = deal({ stacks: [1000, 1000, 1000], options: { bomb: 20 } });
    play(h, checkDown(3));
    const rec = recordOf(h);
    expect(rec).toMatchObject({ pot: 60, byFold: false, allInBoard: null });
    expect(rec.players.map((p) => [p.vpip, p.pfr, p.sawFlop, p.showdown])).toEqual(
      Array(3).fill([false, false, true, true]),
    );
    const store = newStore();
    store.record(rec);
    expect(store.stats(['p0', 'p1', 'p2']).map((s) => [s.hands, s.vpip, s.wtsd])).toEqual(Array(3).fill([1, 0, 100]));
    const rating = store.rating('p0', '2026-12').allTime;
    expect(rating.reduce((sum, r) => sum + r.net, 0)).toBe(0);
    expect(rating[0]!.net).toBe(40);
  });
});
