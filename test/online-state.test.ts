import { describe, expect, it } from 'vitest';
import { TURN_MS, parseFrame, type HandView, type SeatView, type TableView } from '../app/online/protocol.ts';
import {
  initial,
  inviteLink,
  livePots,
  liveOpponents,
  myTurn,
  parseCode,
  passiveMove,
  raiseFrame,
  raiseOptions,
  reduce,
  resultLines,
  screenOrder,
  shownPots,
  signed,
  snapRaise,
  statusLine,
  timeLeft,
  type OnlineState,
} from '../app/online/state.ts';

const seat = (userId: string, over: Partial<SeatView> = {}): SeatView => ({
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
  ...over,
});

const hand = (over: Partial<HandView> = {}): HandView => ({
  id: 1,
  street: 'preflop',
  button: 0,
  sbSeat: 1,
  bbSeat: 2,
  board: [],
  pot: 15,
  currentBet: 10,
  toActSeat: 0,
  deadline: 1_000_000 + TURN_MS,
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

function table(over: Partial<TableView> = {}): TableView {
  const seats: (SeatView | null)[] = Array(9).fill(null);
  seats[0] = seat('1', { inHand: true });
  seats[1] = seat('2', { inHand: true, bet: 5, chips: 995 });
  seats[2] = seat('3', { inHand: true, bet: 10, chips: 990 });
  return {
    id: 'k3m9x2pq7a',
    mode: 'cash',
    creatorId: '1',
    smallBlind: 5,
    bigBlind: 10,
    helper: false,
    running: true,
    seats,
    members: seats.filter((s): s is SeatView => s !== null).map((s, i) => ({ userId: s.userId, name: s.name, chips: s.chips, seat: i, online: true })),
    hand: hand(),
    lastHand: null,
    nextHandAt: null,
    issued: [],
    rules: { straddle: false, runItTwice: true },
    groupLink: null,
    tournament: null,
    you: {
      userId: '1',
      isCreator: true,
      seat: 0,
      chips: 1000,
      hole: ['Ah', 'Kd'],
      legal: { canCheck: false, toCall: 10, canRaise: true, minRaiseTo: 20, maxRaiseTo: 1000 },
      canRabbit: false,
      rabbit: null,
    },
    ...over,
  };
}

const state = (t: TableView, now = 1_000_000): OnlineState =>
  reduce(reduce(initial(t.id), { type: 'connecting' }), { type: 'frame', frame: { t: 'state', table: t }, now });

describe('parseFrame', () => {
  it('reads the server frames and rejects anything else', () => {
    expect(parseFrame('{"t":"welcome","userId":"7","name":"Петя"}')).toEqual({ t: 'welcome', userId: '7', name: 'Петя' });
    expect(parseFrame('{"t":"error","code":"seat_taken"}')).toEqual({ t: 'error', code: 'seat_taken' });
    expect(parseFrame('{"t":"pong"}')).toEqual({ t: 'pong' });
    expect(parseFrame('{"t":"state","table":{"id":"x"}}')?.t).toBe('state');
    for (const bad of ['', 'nope', '{"t":"state"}', '{"t":"welcome"}', '{"t":"other"}', '42', 'null', 7]) {
      expect(parseFrame(bad)).toBeNull();
    }
  });
});

describe('reduce', () => {
  it('goes connecting → open on welcome and keeps who I am', () => {
    let s = reduce(initial('k3m9x2pq7a'), { type: 'connecting' });
    expect(s.phase).toBe('connecting');
    s = reduce(s, { type: 'frame', frame: { t: 'welcome', userId: '1', name: 'Сергей' }, now: 0 });
    expect(s).toMatchObject({ phase: 'open', me: { userId: '1', name: 'Сергей' } });
  });

  it('keeps the last table through a drop and counts retries', () => {
    let s = state(table());
    s = reduce(s, { type: 'closed', code: 1006 });
    expect(s.phase).toBe('retrying');
    expect(s.table?.id).toBe('k3m9x2pq7a');
    s = reduce(s, { type: 'connecting' });
    expect(s.phase).toBe('retrying');
    s = reduce(s, { type: 'closed', code: 1006 });
    expect(s.attempts).toBe(2);
    s = reduce(s, { type: 'frame', frame: { t: 'state', table: table() }, now: 0 });
    expect(s).toMatchObject({ phase: 'open', attempts: 0 });
  });

  it('stops at a refused login, by close code or by error frame', () => {
    const closed = reduce(state(table()), { type: 'closed', code: 4001 });
    expect(closed.phase).toBe('unauthorized');
    expect(reduce(closed, { type: 'connecting' }).phase).toBe('unauthorized');
    expect(reduce(closed, { type: 'closed', code: 1006 }).phase).toBe('unauthorized');
    const err = reduce(initial('k3m9x2pq7a'), { type: 'frame', frame: { t: 'error', code: 'unauthorized' }, now: 0 });
    expect(err.phase).toBe('unauthorized');
  });

  it('numbers errors so the same code twice is two errors', () => {
    let s = state(table());
    s = reduce(s, { type: 'frame', frame: { t: 'error', code: 'seat_taken' }, now: 0 });
    const first = s.error;
    s = reduce(s, { type: 'frame', frame: { t: 'error', code: 'seat_taken' }, now: 0 });
    expect(first).toEqual({ code: 'seat_taken', seq: 1 });
    expect(s.error).toEqual({ code: 'seat_taken', seq: 2 });
  });

  it('learns the clock skew from a fresh turn only', () => {
    const t = table({ hand: hand({ deadline: 500_000 + TURN_MS }) });
    let s = state(t, 503_000);
    expect(s.skew).toBe(3_000);
    expect(timeLeft(s.table!, s.skew, 503_000)).toBe(TURN_MS);
    s = reduce(s, { type: 'frame', frame: { t: 'state', table: t }, now: 520_000 });
    expect(s.skew).toBe(3_000);
    expect(timeLeft(s.table!, s.skew, 520_000)).toBe(13_000);
    const next = table({ hand: hand({ toActSeat: 1, deadline: 521_000 + TURN_MS }) });
    s = reduce(s, { type: 'frame', frame: { t: 'state', table: next }, now: 521_500 });
    expect(s.skew).toBe(500);
  });

  it('caps the timer at 30 s and at zero', () => {
    const t = table({ hand: hand({ deadline: 100_000 }) });
    expect(timeLeft(t, 0, 0)).toBe(TURN_MS);
    expect(timeLeft(t, 0, 200_000)).toBe(0);
    expect(timeLeft(table({ hand: null }), 0, 0)).toBeNull();
  });
});

describe('table reading', () => {
  it('puts my seat at the bottom and goes round from there', () => {
    expect(screenOrder(table({ you: { ...table().you, seat: 6 } }))).toEqual([6, 7, 8, 0, 1, 2, 3, 4, 5]);
    expect(screenOrder(table({ you: { ...table().you, seat: null } }))).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(screenOrder(table({ you: { ...table().you, seat: null, lookout: 4 } }))).toEqual([4, 5, 6, 7, 8, 0, 1, 2, 3]);
  });

  it('counts live opponents and knows whose turn it is', () => {
    const t = table();
    expect(liveOpponents(t)).toBe(2);
    t.seats[1] = { ...t.seats[1]!, folded: true };
    expect(liveOpponents(t)).toBe(1);
    expect(myTurn(t)).toBe(true);
    expect(myTurn(table({ hand: hand({ toActSeat: 1 }), you: { ...table().you, legal: null } }))).toBe(false);
  });

  it('says what is going on in plain words', () => {
    expect(statusLine(table(), 0, 0)).toBe('Твой ход');
    expect(statusLine(table({ hand: hand({ toActSeat: 2 }) }), 0, 0)).toBe('Ходит P3');
    expect(statusLine(table({ hand: null, running: false }), 0, 0)).toBe('Выдай фишки и начни игру');
    const guest = table({ hand: null, running: false, you: { ...table().you, isCreator: false } });
    expect(statusLine(guest, 0, 0)).toBe('Ждём, когда создатель начнёт игру');
    expect(statusLine(table({ hand: null, nextHandAt: 10_000 }), 5_500, 0)).toBe('Новая раздача через 5 с');
    const broke = table({ hand: null, nextHandAt: 10_000 });
    broke.seats[1] = { ...broke.seats[1]!, chips: 0 };
    broke.seats[2] = { ...broke.seats[2]!, sittingOut: true };
    expect(statusLine(broke, 0, 0)).toBe('Нужны двое с фишками за столом');
  });

  it('between hands: counts down 10 s, then who the table is waiting for and how long at most', () => {
    const last = { id: 1, board: [], byFold: true, pots: [], delta: {}, shown: {}, runs: null };
    const at = (deciding: string[] | undefined, now: number) =>
      statusLine(table({ hand: null, nextHandAt: 10_000, waitUntil: deciding?.length ? 15_000 : null, lastHand: { ...last, deciding } }), now, 0);
    expect(at(['2'], 1_000)).toBe('Новая раздача через 9 с');
    expect(at(['2'], 10_000)).toBe('Ждём, покажет ли P2 карты · 5 с');
    expect(at(['2'], 13_200)).toBe('Ждём, покажет ли P2 карты · 2 с');
    expect(at(['1'], 10_000)).toBe('Ждём твоего решения · 5 с');
    expect(at(['2', '3'], 11_000)).toBe('Ждём, покажут ли карты · 4 с');
    expect(at([], 10_500)).toBe('Новая раздача через 1 с');
    expect(at(undefined, 10_500)).toBe('Новая раздача через 1 с');
  });
});

describe('pots', () => {
  it('is one pot while nobody is all in, bets on the street included', () => {
    const t = table();
    expect(livePots(t.hand!, t.seats)).toEqual([{ amount: 15, eligible: [0, 1, 2] }]);
    expect(shownPots(t.hand!, t.seats)).toEqual([]);
  });

  it('splits main and side pots at the all-in level, folded chips stay in', () => {
    // Seat 1 all in for 100, seat 2 and 0 go on to the flop; seat 3 folded after putting in 10.
    const seats: (SeatView | null)[] = Array(9).fill(null);
    seats[0] = seat('1', { inHand: true });
    seats[1] = seat('2', { inHand: true, allIn: true, chips: 0 });
    seats[2] = seat('3', { inHand: true });
    seats[3] = seat('4', { inHand: true, folded: true });
    const h = hand({
      street: 'flop',
      pot: 410,
      actions: [
        { seat: 1, street: 'preflop', action: 'sb', to: 5 },
        { seat: 2, street: 'preflop', action: 'bb', to: 10 },
        { seat: 3, street: 'preflop', action: 'call', to: 10 },
        { seat: 0, street: 'preflop', action: 'raise', to: 40 },
        { seat: 1, street: 'preflop', action: 'allin', to: 100 },
        { seat: 2, street: 'preflop', action: 'call', to: 100 },
        { seat: 3, street: 'preflop', action: 'fold', to: 10 },
        { seat: 0, street: 'preflop', action: 'call', to: 100 },
        { seat: 2, street: 'flop', action: 'bet', to: 50 },
        { seat: 0, street: 'flop', action: 'call', to: 50 },
      ],
    });
    const pots = livePots(h, seats);
    expect(pots).toEqual([
      { amount: 310, eligible: [0, 1, 2] },
      { amount: 100, eligible: [0, 2] },
    ]);
    expect(pots.reduce((a, p) => a + p.amount, 0)).toBe(h.pot);
    expect(shownPots(h, seats)).toHaveLength(2);
  });

  it('keeps a player who has not acted yet in the side pot', () => {
    const seats: (SeatView | null)[] = Array(9).fill(null);
    seats[0] = seat('1', { inHand: true });
    seats[1] = seat('2', { inHand: true, allIn: true });
    seats[2] = seat('3', { inHand: true });
    const h = hand({
      actions: [
        { seat: 1, street: 'preflop', action: 'sb', to: 5 },
        { seat: 2, street: 'preflop', action: 'bb', to: 10 },
        { seat: 0, street: 'preflop', action: 'raise', to: 30 },
        { seat: 1, street: 'preflop', action: 'allin', to: 20 },
      ],
    });
    expect(livePots(h, seats)).toEqual([
      { amount: 50, eligible: [0, 1, 2] },
      { amount: 10, eligible: [0, 2] },
    ]);
  });

  it('hides an uncalled excess that only one player can win', () => {
    const seats: (SeatView | null)[] = Array(9).fill(null);
    seats[0] = seat('1', { inHand: true });
    seats[1] = seat('2', { inHand: true, allIn: true });
    const h = hand({
      actions: [
        { seat: 1, street: 'preflop', action: 'sb', to: 5 },
        { seat: 0, street: 'preflop', action: 'bb', to: 10 },
        { seat: 1, street: 'preflop', action: 'allin', to: 60 },
        { seat: 0, street: 'preflop', action: 'raise', to: 200 },
      ],
    });
    expect(livePots(h, seats)).toEqual([
      { amount: 120, eligible: [0, 1] },
      { amount: 140, eligible: [0] },
    ]);
    expect(shownPots(h, seats)).toEqual([]);
  });
});

describe('actions', () => {
  it('offers check, call or a call for everything', () => {
    expect(passiveMove({ canCheck: true, toCall: 0, canRaise: true, minRaiseTo: 10, maxRaiseTo: 500 }, 500)).toEqual({ action: 'check', label: 'Чек' });
    expect(passiveMove({ canCheck: false, toCall: 40, canRaise: true, minRaiseTo: 80, maxRaiseTo: 500 }, 460)).toEqual({ action: 'call', label: 'Колл', amount: 40, allIn: false });
    expect(passiveMove({ canCheck: false, toCall: 300, canRaise: false, minRaiseTo: 300, maxRaiseTo: 300 }, 300)).toMatchObject({ label: 'Колл олл-ин', allIn: true });
  });

  it('builds raise presets from the pot, inside the legal range', () => {
    // Preflop, blinds 5/10 in: pot 15, to call 10. Pot raise = 10 + 25 = 35, half = 10 + 12.5 → 25 on the 5 step.
    const o = raiseOptions(table())!;
    expect(o).toMatchObject({ min: 20, max: 1000, bet: false, step: 5 });
    expect(o.presets).toEqual([
      { label: '⅓', to: 20 },
      { label: '½', to: 25 },
      { label: '¾', to: 30 },
      { label: 'Банк', to: 35 },
      { label: 'Олл-ин', to: 1000 },
    ]);
  });

  it('calls it a bet when nobody bet yet, and lifts small presets to the minimum', () => {
    const t = table({
      hand: hand({ street: 'flop', pot: 30, currentBet: 0 }),
      you: { ...table().you, legal: { canCheck: true, toCall: 0, canRaise: true, minRaiseTo: 10, maxRaiseTo: 990 } },
    });
    const o = raiseOptions(t)!;
    expect(o.bet).toBe(true);
    expect(o.presets.map((p) => p.to)).toEqual([10, 15, 25, 30, 990]);
    const odd = table({
      hand: hand({ street: 'flop', pot: 37, currentBet: 0 }),
      you: { ...table().you, legal: { canCheck: true, toCall: 0, canRaise: true, minRaiseTo: 10, maxRaiseTo: 990 } },
    });
    expect(raiseOptions(odd)!.presets.map((p) => p.to)).toEqual([10, 20, 30, 35, 990]);
    const tiny = table({
      hand: hand({ street: 'flop', pot: 8, currentBet: 0 }),
      you: { ...table().you, legal: { canCheck: true, toCall: 0, canRaise: true, minRaiseTo: 10, maxRaiseTo: 990 } },
    });
    expect(raiseOptions(tiny)!.presets.map((p) => p.to)).toEqual([10, 990]);
  });

  it('drops presets that are all in anyway, and has none when raising is closed', () => {
    const short = table({ you: { ...table().you, legal: { canCheck: false, toCall: 10, canRaise: true, minRaiseTo: 20, maxRaiseTo: 30 } } });
    expect(raiseOptions(short)!.presets).toEqual([
      { label: '⅓', to: 20 },
      { label: '½', to: 25 },
      { label: 'Олл-ин', to: 30 },
    ]);
    expect(raiseOptions(table({ you: { ...table().you, legal: { canCheck: false, toCall: 10, canRaise: false, minRaiseTo: 20, maxRaiseTo: 1000 } } }))).toBeNull();
    expect(raiseOptions(table({ you: { ...table().you, legal: null } }))).toBeNull();
  });

  it('snaps the slider to the blind and keeps the ends exact', () => {
    const o = { min: 23, max: 997, step: 5 };
    expect(snapRaise(23, o)).toBe(23);
    expect(snapRaise(24, o)).toBe(25);
    expect(snapRaise(512, o)).toBe(510);
    expect(snapRaise(996, o)).toBe(995);
    expect(snapRaise(5000, o)).toBe(997);
    expect(snapRaise(1, o)).toBe(23);
  });

  it('sends everything as an all-in and the rest as a raise to the total', () => {
    const o = raiseOptions(table())!;
    expect(raiseFrame(o, 1000)).toEqual({ t: 'act', action: 'allin' });
    expect(raiseFrame(o, 35)).toEqual({ t: 'act', action: 'raise', amount: 35 });
  });
});

describe('result', () => {
  it('names winners of each pot with the hand at showdown', () => {
    const t = table({
      hand: null,
      lastHand: {
        id: 6,
        board: ['Ah', 'Tc', '4d', '4s', '9h'],
        byFold: false,
        pots: [
          { amount: 300, eligible: ['1', '2', '3'], winners: ['2'] },
          { amount: 100, eligible: ['1', '3'], winners: ['1', '3'] },
        ],
        delta: { '1': -50, '2': 200, '3': -150 },
        shown: {
          '1': { cards: ['Ks', 'Kd'], category: 2 },
          '2': { cards: ['4c', '4h'], category: 7 },
          '3': { cards: ['Kh', 'Kc'], category: 2 },
        },
        runs: null,
      },
    });
    expect(resultLines(t)).toEqual([
      { amount: 300, main: true, winners: ['2'], category: 7 },
      { amount: 100, main: false, winners: ['1', '3'], category: 2 },
    ]);
  });

  it('has no hand name when everybody folded', () => {
    const t = table({
      hand: null,
      lastHand: { id: 2, board: [], byFold: true, pots: [{ amount: 15, eligible: ['2'], winners: ['2'] }], delta: {}, shown: {}, runs: null },
    });
    expect(resultLines(t)).toEqual([{ amount: 15, main: true, winners: ['2'], category: null }]);
  });
});

describe('invite and codes', () => {
  it('links to the named Mini App, or the bot main app, or nothing', () => {
    expect(inviteLink('TERN_TUAPSE_BOT', 'poker', 'k3m9x2pq7a')).toBe('https://t.me/TERN_TUAPSE_BOT/poker?startapp=k3m9x2pq7a');
    expect(inviteLink('@TERN_TUAPSE_BOT', '', 'k3m9x2pq7a')).toBe('https://t.me/TERN_TUAPSE_BOT?startapp=k3m9x2pq7a');
    expect(inviteLink('', 'poker', 'k3m9x2pq7a')).toBeNull();
  });

  it('reads a code typed by hand or pasted inside a link', () => {
    expect(parseCode(' K3M9-X2PQ-7A ')).toBe('k3m9x2pq7a');
    expect(parseCode('https://t.me/bot/poker?startapp=k3m9x2pq7a')).toBe('k3m9x2pq7a');
    expect(parseCode('http://localhost:5173/?table=k3m9x2pq7a')).toBe('k3m9x2pq7a');
    expect(parseCode('k3m9x2pq7')).toBeNull();
    expect(parseCode('k3m9x2pq70')).toBeNull();
  });

  it('writes chip numbers the Russian way', () => {
    expect(signed(1500)).toBe('+1 500');
    expect(signed(-20)).toBe('−20');
    expect(signed(0)).toBe('0');
  });
});
