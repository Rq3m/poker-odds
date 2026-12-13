import { describe, expect, it } from 'vitest';
import { fromCodes } from '../src/engine/cards.ts';
import { equityVsHands } from '../src/engine/equity.ts';
import { chipSplit, shares, stackOf } from '../app/online/chips.ts';
import { stack } from '../app/online/draw.ts';
import { handLabel } from '../app/online/label.ts';
import { DEFAULT_LOOK, parseLook } from '../app/online/look.ts';
import { showdownOdds } from '../app/online/odds.ts';
import { arm, armedFrame, canPreAct, stillArmed } from '../app/online/preact.ts';
import type { HandView, LastHandView, SeatView, TableView } from '../app/online/protocol.ts';
import { dealOrder, stepsBetween, streetBets } from '../app/online/scene.ts';
import { EVENING_GAP, addHand, eveningFor, newEvening, parseEvening, standings } from '../app/online/summary.ts';

const seat = (userId: string, over: Partial<SeatView> = {}): SeatView => ({
  userId,
  name: `P${userId}`,
  photo: null,
  chips: 1000,
  online: true,
  sittingOut: false,
  inHand: true,
  folded: false,
  allIn: false,
  bet: 0,
  timeBank: 60_000,
  straddle: false,
  owesBlind: false,
  ...over,
});

const hand = (over: Partial<HandView> = {}): HandView => ({
  id: 7,
  street: 'preflop',
  button: 0,
  sbSeat: 1,
  bbSeat: 2,
  board: [],
  pot: 15,
  currentBet: 10,
  toActSeat: 0,
  deadline: 30_000,
  timeBank: false,
  pausedLeft: null,
  straddleSeat: null,
  runItTwice: null,
  actions: [
    { seat: 1, street: 'preflop', action: 'sb', to: 5 },
    { seat: 2, street: 'preflop', action: 'bb', to: 10 },
  ],
  ...over,
});

function table(seats: (SeatView | null)[], over: Partial<TableView> = {}): TableView {
  const all = [...seats, ...Array(9 - seats.length).fill(null)];
  return {
    id: 'k3m9x2pq7a',
    mode: 'cash',
    creatorId: '1',
    smallBlind: 5,
    bigBlind: 10,
    helper: false,
    running: true,
    seats: all,
    members: [],
    hand: hand(),
    lastHand: null,
    nextHandAt: null,
    issued: [],
    rules: { straddle: false, runItTwice: true },
    groupLink: null,
    tournament: null,
    you: { userId: '1', isCreator: true, seat: 0, chips: 1000, hole: ['Ah', 'Kd'], legal: null, canRabbit: false, rabbit: null },
    ...over,
  };
}

const three = (b: [number, number, number] = [0, 5, 10], over: Partial<SeatView>[] = []) =>
  ['1', '2', '3'].map((id, i) => seat(id, { bet: b[i], ...over[i] }));

describe('chips', () => {
  it('splits an amount into the fewest chips, biggest first', () => {
    expect(chipSplit(0)).toEqual([]);
    expect(chipSplit(1)).toEqual([{ denom: 1, count: 1 }]);
    expect(chipSplit(37)).toEqual([
      { denom: 25, count: 1 },
      { denom: 5, count: 2 },
      { denom: 1, count: 2 },
    ]);
    expect(chipSplit(2635)).toEqual([
      { denom: 1000, count: 2 },
      { denom: 500, count: 1 },
      { denom: 100, count: 1 },
      { denom: 25, count: 1 },
      { denom: 5, count: 2 },
    ]);
    for (const n of [3, 99, 1234, 98765]) expect(chipSplit(n).reduce((s, c) => s + c.denom * c.count, 0)).toBe(n);
  });

  it('keeps a stack on the felt small: three columns, eight chips high', () => {
    expect(stackOf(2635)).toEqual([
      { denom: 1000, count: 2 },
      { denom: 500, count: 1 },
      { denom: 100, count: 1 },
    ]);
    expect(stackOf(1_000_000)).toEqual([{ denom: 1000, count: 8 }]);
    expect(stackOf(40, 1)).toEqual([{ denom: 25, count: 1 }]);
    expect(stackOf(20).at(0)).toEqual({ denom: 5, count: 4 });
    const taller = [10, 40, 400, 4000].map((n) => stackOf(n).reduce((s, c) => s + c.count, 0));
    expect(taller).toEqual([2, 4, 4, 4]);
  });

  it('draws one coloured chip per counted chip, a column per denomination', () => {
    const html = stack(130);
    expect(html.match(/class="col"/g)).toHaveLength(3);
    expect(html.match(/chip d100/g)).toHaveLength(1);
    expect(html.match(/chip d25/g)).toHaveLength(1);
    expect(html.match(/chip d5/g)).toHaveLength(1);
    expect(stack(20).match(/chip d5/g)).toHaveLength(4);
    expect(stack(20).match(/data-denom="5"/g)).toHaveLength(1);
  });

  it('splits a pot the way the server pays it', () => {
    expect(shares(100, 2)).toEqual([50, 50]);
    expect(shares(101, 2)).toEqual([51, 50]);
    expect(shares(100, 3)).toEqual([34, 33, 33]);
    expect(shares(5, 0)).toEqual([]);
  });
});

describe('hand label', () => {
  const cases: [string, string][] = [
    ['Ah Kd', 'Старшая карта, туз'],
    ['Jh Js', 'Пара валетов'],
    ['Jh 2s Jc 7d 4h', 'Пара валетов'],
    ['Ah 8s Ac 8d 4h', 'Две пары, тузы и восьмёрки'],
    ['7h 7s 7c Kd 4h', 'Тройка семёрок'],
    ['Th 9s 8c 7d 6h', 'Стрит до десятки'],
    ['Ah 2s 3c 4d 5h Kc', 'Стрит до пятёрки'],
    ['Ah Ks Qc Jd Th', 'Стрит до туза'],
    ['Qh 9h 4h 3h 2h', 'Флеш, старшая дама'],
    ['Ah 9h 4h 3h 2h Kd', 'Флеш, старший туз'],
    ['Kh Ks Kc 7d 7h', 'Фулл-хаус, короли и семёрки'],
    ['5h 5s 5c 5d Ah', 'Каре пятёрок'],
    ['9h 8h 7h 6h 5h', 'Стрит-флеш до девятки'],
    ['Ah Kh Qh Jh Th 2c 3d', 'Роял-флеш'],
    ['2h 2c', 'Пара двоек'],
  ];
  it.each(cases)('%s → %s', (cards, label) => expect(handLabel(cards.split(' '))).toBe(label));
  it('needs two cards', () => expect(handLabel([])).toBe(''));
});

describe('showdown odds', () => {
  const check = (hands: string[], board: string) => {
    const hs = hands.map(fromCodes);
    const b = fromCodes(board);
    const odds = showdownOdds(hs, b);
    hs.forEach((h, i) => {
      const others = hs.filter((_, j) => j !== i);
      expect(odds[i]).toBeCloseTo(equityVsHands(h, others, b).equity, 9);
    });
    expect(odds.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 12);
  };

  it('agrees with the engine on the flop and the turn, three ways', () => {
    check(['Ah Ad', 'Kc Kh', '9s 8s'], 'Ts 7s 2d');
    check(['Ah Kd', 'Qc Qh', 'Jd Tc'], '9h 8c 2s 3d');
  });

  it('agrees with the engine before the flop, heads-up', () => check(['As Ks', '7d 7c'], ''));

  it('a decided board, and a board that splits', () => {
    expect(showdownOdds([fromCodes('Ah Ad'), fromCodes('Kc Kh')], fromCodes('2c 7d 9s Jh 3c'))).toEqual([1, 0]);
    expect(showdownOdds([fromCodes('2h 3d'), fromCodes('2c 3h')], fromCodes('Ah Kd Qs Jc Td'))).toEqual([0.5, 0.5]);
  });
});

describe('pre-actions', () => {
  const waiting = (over: Partial<HandView> = {}) =>
    table(three(), { hand: hand({ toActSeat: 1, ...over }) });

  it('can be picked only while I hold cards and someone else is to act', () => {
    expect(canPreAct(waiting())).toBe(true);
    expect(canPreAct(waiting({ toActSeat: 0 }))).toBe(false);
    expect(canPreAct(table(three([0, 5, 10], [{ folded: true }]), { hand: hand({ toActSeat: 1 }) }))).toBe(false);
    expect(canPreAct(table(three([0, 5, 10], [{ allIn: true }]), { hand: hand({ toActSeat: 1 }) }))).toBe(false);
    expect(canPreAct({ ...waiting(), hand: null })).toBe(false);
    expect(arm('callAny', { ...waiting(), hand: hand({ toActSeat: 0 }) })).toBeNull();
  });

  it('«Чек/Фолд» goes when the bet changes, «Колл любой» stays for the street', () => {
    const cf = arm('checkFold', waiting())!;
    const ca = arm('callAny', waiting())!;
    const raised = waiting({ currentBet: 40, toActSeat: 2 });
    expect(stillArmed(cf, raised)).toBeNull();
    expect(stillArmed(ca, raised)).toBe(ca);
    const flop = waiting({ street: 'flop', currentBet: 0 });
    expect(stillArmed(ca, flop)).toBeNull();
    expect(stillArmed(cf, waiting({ id: 8 }))).toBeNull();
    expect(stillArmed(cf, waiting())).toBe(cf);
  });

  it('fires the right move when my turn comes', () => {
    const cf = arm('checkFold', waiting())!;
    const ca = arm('callAny', waiting())!;
    const facing = waiting({ toActSeat: 0 });
    facing.you.legal = { canCheck: false, toCall: 10, canRaise: true, minRaiseTo: 20, maxRaiseTo: 1000 };
    expect(armedFrame(cf, facing)).toEqual({ t: 'act', action: 'fold' });
    expect(armedFrame(ca, facing)).toEqual({ t: 'act', action: 'call' });
    const free = { ...facing, you: { ...facing.you, legal: { ...facing.you.legal!, canCheck: true, toCall: 0 } } };
    expect(armedFrame(cf, free)).toEqual({ t: 'act', action: 'check' });
    expect(armedFrame(ca, free)).toEqual({ t: 'act', action: 'check' });
    expect(armedFrame(ca, { ...facing, you: { ...facing.you, legal: null } })).toBeNull();
    expect(armedFrame(cf, { ...facing, hand: hand({ toActSeat: 0, currentBet: 30 }) })).toBeNull();
  });
});

describe('steps between table states', () => {
  it('nothing to play on the first state', () => expect(stepsBetween(null, table(three()))).toEqual([]));

  it('a new hand: cards from the seat after the button, then the blinds', () => {
    const before = table(three([0, 0, 0], [{ inHand: false }, { inHand: false }, { inHand: false }]), { hand: null });
    const after = table(three());
    expect(dealOrder(after)).toEqual([1, 2, 0]);
    expect(stepsBetween(before, after)).toEqual([
      { kind: 'deal', seats: [1, 2, 0] },
      { kind: 'bet', seat: 1, amount: 5 },
      { kind: 'bet', seat: 2, amount: 10 },
    ]);
  });

  it('a raise and a fold on the same street', () => {
    const before = table(three());
    const after = table(three([30, 5, 10], [{}, { folded: true }]), { hand: hand({ currentBet: 30, toActSeat: 2 }) });
    expect(stepsBetween(before, after)).toEqual([
      { kind: 'fold', seat: 1 },
      { kind: 'bet', seat: 0, amount: 30 },
    ]);
  });

  it('a call that closes the street: the call, the bets to the pot, the flop', () => {
    const before = table(three([30, 5, 30], [{}, { folded: true }]), { hand: hand({ currentBet: 30, toActSeat: 2, pot: 65 }) });
    before.seats[2]!.bet = 10;
    const flop = hand({
      street: 'flop',
      board: ['Ah', 'Td', '4c'],
      pot: 65,
      currentBet: 0,
      toActSeat: 2,
      actions: [
        ...hand().actions,
        { seat: 0, street: 'preflop', action: 'raise', to: 30 },
        { seat: 1, street: 'preflop', action: 'fold', to: 5 },
        { seat: 2, street: 'preflop', action: 'call', to: 30 },
      ],
    });
    const after = table(three([0, 0, 0], [{}, { folded: true }]), { hand: flop });
    expect(streetBets(flop, 'preflop')).toEqual(new Map([[1, 5], [2, 30], [0, 30]]));
    expect(stepsBetween(before, after)).toEqual([
      { kind: 'bet', seat: 2, amount: 20 },
      {
        kind: 'collect',
        bets: [
          { seat: 1, amount: 5 },
          { seat: 2, amount: 30 },
          { seat: 0, amount: 30 },
        ],
      },
      { kind: 'board', from: 0, cards: ['Ah', 'Td', '4c'] },
    ]);
  });

  it('turn and river come one card at a time', () => {
    const flop = table(three([0, 0, 0]), { hand: hand({ street: 'flop', board: ['Ah', 'Td', '4c'], currentBet: 0 }) });
    const turn = table(three([0, 0, 0]), { hand: hand({ street: 'turn', board: ['Ah', 'Td', '4c', '9s'], currentBet: 0 }) });
    expect(stepsBetween(flop, turn)).toEqual([{ kind: 'board', from: 3, cards: ['9s'] }]);
  });

  const last = (over: Partial<LastHandView>): LastHandView => ({
    id: 7,
    board: ['Ah', 'Td', '4c', '9s', '2h'],
    byFold: false,
    pots: [],
    delta: {},
    runs: null,
    shown: {},
    ...over,
  });

  it('a hand won by a fold: the fold, the bets in, the pot to the winner', () => {
    const before = table(three([40, 5, 10]), { hand: hand({ currentBet: 40, toActSeat: 2, pot: 55 }) });
    const after = table(three([0, 0, 0], [{ inHand: false }, { inHand: false }, { inHand: false }]), {
      hand: null,
      lastHand: last({ board: [], byFold: true, pots: [{ amount: 25, eligible: ['1'], winners: ['1'] }] }),
    });
    expect(stepsBetween(before, after)).toEqual([
      { kind: 'fold', seat: 2 },
      {
        kind: 'collect',
        bets: [
          { seat: 0, amount: 40 },
          { seat: 1, amount: 5 },
          { seat: 2, amount: 10 },
        ],
      },
      { kind: 'payout', pots: [[{ seat: 0, amount: 25 }]] },
    ]);
  });

  it('a showdown on the river: the last call, the cards shown, a split pot paid to both', () => {
    const river = hand({ street: 'river', board: ['Ah', 'Td', '4c', '9s', '2h'], pot: 250, currentBet: 50, toActSeat: 2 });
    const before = table(three([50, 0, 0], [{}, { folded: true }]), { hand: river });
    const after = table(three([0, 0, 0]), {
      hand: null,
      lastHand: last({
        pots: [{ amount: 301, eligible: ['1', '3'], winners: ['1', '3'] }],
        shown: { '1': { cards: ['Kh', 'Qd'], category: 0 }, '3': { cards: ['Kd', 'Qs'], category: 0 } },
      }),
    });
    expect(stepsBetween(before, after)).toEqual([
      { kind: 'bet', seat: 2, amount: 51 },
      {
        kind: 'collect',
        bets: [
          { seat: 0, amount: 50 },
          { seat: 2, amount: 51 },
        ],
      },
      { kind: 'reveal', seats: [0, 2] },
      {
        kind: 'payout',
        pots: [
          [
            { seat: 0, amount: 151 },
            { seat: 2, amount: 150 },
          ],
        ],
      },
    ]);
  });

  it('all in before the flop: the hands, then the board card by card, main and side pot', () => {
    const before = table(three([300, 1000, 1000], [{ allIn: true }, { allIn: true }]), {
      hand: hand({ currentBet: 1000, toActSeat: 2, pot: 2300 }),
    });
    before.seats[2]!.bet = 1000;
    const after = table(three([0, 0, 0]), {
      hand: null,
      lastHand: last({
        board: ['Ah', 'Td', '4c', '9s', '2h'],
        pots: [
          { amount: 900, eligible: ['1', '2', '3'], winners: ['1'] },
          { amount: 1400, eligible: ['2', '3'], winners: ['3'] },
        ],
        shown: {
          '1': { cards: ['As', 'Ac'], category: 3 },
          '2': { cards: ['Kd', 'Kh'], category: 1 },
          '3': { cards: ['Ts', 'Tc'], category: 3 },
        },
      }),
    });
    const steps = stepsBetween(before, after);
    expect(steps.map((s) => s.kind)).toEqual(['collect', 'reveal', 'runout', 'payout']);
    expect(steps[2]).toEqual({
      kind: 'runout',
      from: 0,
      board: ['Ah', 'Td', '4c', '9s', '2h'],
      hands: [
        { seat: 0, cards: ['As', 'Ac'] },
        { seat: 1, cards: ['Kd', 'Kh'] },
        { seat: 2, cards: ['Ts', 'Tc'] },
      ],
    });
    expect(steps[3]).toEqual({ kind: 'payout', pots: [[{ seat: 0, amount: 900 }], [{ seat: 2, amount: 1400 }]] });
  });
});

describe('evening at the table', () => {
  const won = (id: number, pots: LastHandView['pots'], delta: Record<string, number>, shown: LastHandView['shown'] = {}): LastHandView => ({
    id,
    board: [],
    byFold: Object.keys(shown).length === 0,
    pots,
    delta,
    shown,
    runs: null,
  });

  it('adds up each player, counts a hand once, keeps the biggest pot', () => {
    let e = newEvening('t', 0);
    const names = { a: 'Оля', b: 'Петя', c: 'Вася' };
    e = addHand(e, won(1, [{ amount: 30, eligible: ['a', 'b'], winners: ['a'] }], { a: 15, b: -15 }), names, 10);
    e = addHand(e, won(1, [{ amount: 30, eligible: ['a', 'b'], winners: ['a'] }], { a: 15, b: -15 }), names, 11);
    e = addHand(
      e,
      won(2, [{ amount: 600, eligible: ['a', 'b', 'c'], winners: ['b', 'c'] }], { a: -200, b: 100, c: 100 }, {
        b: { cards: ['Ah', 'Kh'], category: 4 },
        c: { cards: ['Ad', 'Kd'], category: 4 },
      }),
      names,
      12,
    );
    e = addHand(e, won(3, [{ amount: 40, eligible: ['a', 'c'], winners: ['c'] }], { a: -20, c: 20 }), names, 13);
    expect(e.hands).toBe(3);
    expect(standings(e)).toEqual([
      { userId: 'c', name: 'Вася', net: 120 },
      { userId: 'b', name: 'Петя', net: 85 },
      { userId: 'a', name: 'Оля', net: -205 },
    ]);
    expect(e.biggest).toEqual({ handId: 2, amount: 600, winners: ['b', 'c'], category: 4 });
    expect(Object.values(e.net).reduce((s, x) => s + x, 0)).toBe(0);
  });

  it('starts over at another table or after a long break, and survives storage', () => {
    const e = addHand(newEvening('t', 0), won(1, [{ amount: 30, eligible: ['a'], winners: ['a'] }], { a: 15, b: -15 }), { a: 'A' }, 100);
    expect(eveningFor(e, 't', 100 + EVENING_GAP - 1)).toBe(e);
    expect(eveningFor(e, 't', 100 + EVENING_GAP).hands).toBe(0);
    expect(eveningFor(e, 'other', 200).tableId).toBe('other');
    expect(parseEvening(JSON.stringify(e))).toEqual(e);
    for (const bad of [null, '', '{', '42', '{"tableId":"t"}', JSON.stringify({ ...e, net: { a: 'x' } })]) expect(parseEvening(bad)).toBeNull();
  });
});

describe('table look', () => {
  it('keeps a saved choice and falls back to the default for anything unknown', () => {
    expect(parseLook(null)).toEqual(DEFAULT_LOOK);
    expect(parseLook('not json')).toEqual(DEFAULT_LOOK);
    expect(parseLook('{"felt":"night","back":"onyx","sound":false}')).toEqual({ frame: 'plain', felt: 'night', back: 'onyx', sound: false });
    expect(parseLook('{"felt":"pink","back":"navy","sound":"yes"}')).toEqual({ frame: 'plain', felt: 'emerald', back: 'navy', sound: true });
  });
});

it('reserves time for payouts even preflop and skips a late runout', async () => {
  const { runoutGap } = await import('../app/online/scene.ts');
  const gap = runoutGap(10000, 3830, 3, 720)!;
  expect(gap).toBeGreaterThan(1000);
  expect(3830 + gap * 4 + 720).toBeLessThan(10000);
  expect(runoutGap(2400, 1770, 1, 720)).toBeNull();
});

it('labels only the exposed chip of each tower, including the largest denomination', async () => {
  const { stack } = await import('../app/online/draw.ts');
  expect(stack(2525).match(/data-denom="\d+"/g)).toEqual(['data-denom="1000"', 'data-denom="500"', 'data-denom="25"']);
  expect(stack(0)).toBe('');
});

it('restores a personal frame and rail while preserving mute', () => {
  const look = { frame: 'ice', felt: 'wood', back: 'navy', sound: false };
  expect(parseLook(JSON.stringify(look))).toEqual(look);
  expect(parseLook('{"frame":"invalid"}').frame).toBe('plain');
});

it('removes first-board outs only when computing the second board', () => {
  const hs = [fromCodes('As Ah'), fromCodes('Kd Kc')];
  const board = fromCodes('2h 4c 7s 9s');
  expect(showdownOdds(hs, board)[1]).toBeCloseTo(2/44);
  expect(showdownOdds(hs, board, fromCodes('Kh'))[1]).toBeCloseTo(1/43);
});
