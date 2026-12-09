import { describe, expect, it } from 'vitest';
import { KICKED_CLOSE, KICKED_HAND_CLOSE, TURN_MS, VOTE_MS, parseFrame } from '../app/online/protocol.ts';
import type { HandView, LastHandView, SeatView, TableView } from '../app/online/protocol.ts';
import {
  canAskRabbit,
  clockOf,
  freeSeats,
  groupLink,
  inPlay,
  isPaused,
  rabbitCards,
  rememberHole,
  ringOffset,
  runLines,
  seatNote,
  secondsOf,
  showChoice,
  straddleOffer,
  voteOf,
  waitsForNext,
} from '../app/online/rules.ts';
import { stepsBetween } from '../app/online/scene.ts';
import { errorText, initial, reduce, statusLine } from '../app/online/state.ts';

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
  deadline: 100_000,
  timeBank: false,
  pausedLeft: null,
  straddleSeat: null,
  runItTwice: null,
  actions: [],
  ...over,
});

const last = (over: Partial<LastHandView> = {}): LastHandView => ({
  id: 7,
  board: [],
  byFold: true,
  pots: [{ amount: 30, eligible: ['1', '2'], winners: ['1'] }],
  delta: { '1': 20, '2': -10, '3': -10 },
  shown: {},
  runs: null,
  ...over,
});

function table(over: Partial<TableView> = {}, seats: (SeatView | null)[] = [seat('1'), seat('2'), seat('3')]): TableView {
  return {
    id: 'k3m9x2pq7a',
    mode: 'cash',
    creatorId: '1',
    smallBlind: 5,
    bigBlind: 10,
    helper: false,
    running: true,
    seats: [...seats, ...Array(9 - seats.length).fill(null)],
    members: [],
    hand: hand(),
    lastHand: null,
    nextHandAt: null,
    issued: [],
    rules: { straddle: true, runItTwice: true },
    groupLink: null,
    tournament: null,
    you: { userId: '1', isCreator: true, seat: 0, chips: 1000, hole: ['Ah', 'Kd'], legal: null, canRabbit: false, rabbit: null },
    ...over,
  };
}

const between = (over: Partial<TableView> = {}) => table({ hand: null, lastHand: last(), ...over });

describe('run it twice vote', () => {
  it('is there only while the hand asks', () => {
    expect(voteOf(table())).toBeNull();
  });

  it('tells my answer and who is still deciding', () => {
    const t = table({ hand: hand({ toActSeat: null, runItTwice: { '1': null, '2': true } }) });
    expect(voteOf(t)).toEqual({ asked: true, mine: null, agreed: ['2'], waiting: ['1'] });
    const yes = table({ hand: hand({ runItTwice: { '1': true, '2': null } }) });
    expect(voteOf(yes)).toMatchObject({ mine: true, waiting: ['2'] });
  });

  it('lets someone outside the all-in watch without a vote', () => {
    const t = table({ hand: hand({ runItTwice: { '2': null, '3': false } }) });
    expect(voteOf(t)).toEqual({ asked: false, mine: null, agreed: [], waiting: ['2'] });
  });

  it('lists each half of each pot by run, skipping empty ones', () => {
    const l = last({
      byFold: false,
      runs: [
        { board: ['2c', '3d', '4h', '5s', '9c'], pots: [{ amount: 500, winners: ['1'] }] },
        { board: ['2c', '3d', '4h', 'Kd', 'Ks'], pots: [{ amount: 500, winners: ['2'] }, { amount: 0, winners: [] }] },
      ],
    });
    expect(runLines(l)).toEqual([
      { run: 0, amount: 500, winners: ['1'] },
      { run: 1, amount: 500, winners: ['2'] },
    ]);
    expect(runLines(last())).toEqual([]);
    expect(runLines(null)).toEqual([]);
  });

  it('plays the second board from the cards both runs share, each half to its winner', () => {
    const prev = table({ hand: hand({ street: 'flop', board: ['2c', '3d', '4h'], pot: 1000, toActSeat: null, runItTwice: { '1': true, '2': true } }) });
    const runs = [
      { board: ['2c', '3d', '4h', '5s', '9c'], pots: [{ amount: 500, winners: ['1'] }] },
      { board: ['2c', '3d', '4h', 'Kd', 'Ks'], pots: [{ amount: 500, winners: ['2'] }] },
    ];
    const next = table({
      hand: null,
      lastHand: last({ byFold: false, board: runs[0]!.board, pots: [{ amount: 1000, eligible: ['1', '2'], winners: ['1', '2'] }], shown: { '2': { cards: ['Kc', 'Qh'], category: 3 } }, runs }),
    });
    expect(stepsBetween(prev, next)).toEqual([
      { kind: 'reveal', seats: [1] },
      {
        kind: 'twice',
        from: 3,
        runs: [
          { board: runs[0]!.board, pots: [[{ seat: 0, amount: 500 }]] },
          { board: runs[1]!.board, pots: [[{ seat: 1, amount: 500 }]] },
        ],
      },
    ]);
  });
});

describe('the clock', () => {
  const now = 50_000;

  it('runs the 30 s turn, capped at 30 s whatever the skew', () => {
    const c = clockOf(table({ hand: hand({ deadline: now + 12_000 }) }), 0, now)!;
    expect(c).toEqual({ phase: 'turn', left: 12_000, total: TURN_MS });
    expect(secondsOf(c)).toBe(12);
    expect(clockOf(table({ hand: hand({ deadline: now + 90_000 }) }), 0, now)!.left).toBe(TURN_MS);
    expect(clockOf(table({ hand: hand({ deadline: now - 1 }) }), 0, now)!.left).toBe(0);
  });

  it('switches to the bank ring, counted against the bank the seat started it with', () => {
    const t = table({ hand: hand({ deadline: now + 45_000, timeBank: true }) }, [seat('1', { timeBank: 60_000 }), seat('2'), seat('3')]);
    const c = clockOf(t, 0, now)!;
    expect(c).toEqual({ phase: 'bank', left: 45_000, total: 60_000 });
    expect(ringOffset(c, 100)).toBeCloseTo(-25);
    expect(secondsOf({ ...c, left: 400 })).toBe(1);
  });

  it('counts the vote down from 10 s', () => {
    const t = table({ hand: hand({ toActSeat: null, deadline: now + 7_200, runItTwice: { '1': null, '2': null } }) });
    expect(clockOf(t, 0, now)).toEqual({ phase: 'vote', left: 7_200, total: VOTE_MS });
  });

  it('has nothing to count while paused or between hands', () => {
    expect(clockOf(table({ hand: hand({ deadline: null, pausedLeft: 9_000 }) }), 0, now)).toBeNull();
    expect(clockOf(between(), 0, now)).toBeNull();
  });

  it('moves the deadline into local time with the skew', () => {
    expect(clockOf(table({ hand: hand({ deadline: now + 10_000 }) }), 2_000, now)!.left).toBe(12_000);
  });

  it('an empty ring is a whole length away, a full one none', () => {
    expect(ringOffset({ phase: 'turn', left: TURN_MS, total: TURN_MS }, 120)).toBeCloseTo(0);
    expect(ringOffset({ phase: 'turn', left: 0, total: TURN_MS }, 120)).toBe(-120);
  });
});

describe('showing after the hand', () => {
  it('remembers my cards for the hand they were dealt in', () => {
    const held = rememberHole(null, table());
    expect(held).toEqual({ handId: 7, cards: ['Ah', 'Kd'] });
    expect(rememberHole(held, table())).toBe(held);
    expect(rememberHole(held, between({ you: { ...table().you, hole: null } }))).toBe(held);
    expect(rememberHole(held, table({ hand: hand({ id: 8 }), you: { ...table().you, hole: ['2c', '2d'] } }))).toEqual({ handId: 8, cards: ['2c', '2d'] });
  });

  it('offers both, one or none to the winner, and to a loser who kept cards', () => {
    const held = { handId: 7, cards: ['Ah', 'Kd'] };
    expect(showChoice(between(), held, null)).toEqual({ cards: ['Ah', 'Kd'], shown: [false, false], won: true });
    const lost = between({ lastHand: last({ pots: [{ amount: 30, eligible: ['1', '2'], winners: ['2'] }] }) });
    expect(showChoice(lost, held, null)?.won).toBe(false);
  });

  it('keeps offering the other card after one is shown, then stops', () => {
    const held = { handId: 7, cards: ['Ah', 'Kd'] };
    const one = between({ lastHand: last({ shown: { '1': { cards: ['Kd'], category: null } } }) });
    expect(showChoice(one, held, null)?.shown).toEqual([false, true]);
    const both = between({ lastHand: last({ shown: { '1': { cards: ['Ah', 'Kd'], category: null } } }) });
    expect(showChoice(both, held, null)).toBeNull();
  });

  it('is gone once dismissed, in a new hand, or for cards from another hand', () => {
    const held = { handId: 7, cards: ['Ah', 'Kd'] };
    expect(showChoice(between(), held, 7)).toBeNull();
    expect(showChoice(table(), held, null)).toBeNull();
    expect(showChoice(between(), { handId: 6, cards: ['2c', '2d'] }, null)).toBeNull();
    expect(showChoice(between(), null, null)).toBeNull();
  });

  it('turns newly shown cards over on the table for everyone', () => {
    const prev = between();
    const next = between({ lastHand: last({ shown: { '2': { cards: ['Qs'], category: null } } }) });
    expect(stepsBetween(prev, next)).toEqual([{ kind: 'reveal', seats: [1] }]);
    expect(stepsBetween(next, next)).toEqual([]);
  });
});

describe('rabbit hunt', () => {
  const folded = { ...table().you, canRabbit: true };

  it('is offered to a folded player once the hand is over', () => {
    expect(canAskRabbit(between({ you: folded }))).toBe(true);
    expect(canAskRabbit(between())).toBe(false);
    expect(canAskRabbit(table({ you: folded }))).toBe(false);
    expect(canAskRabbit(between({ you: { ...folded, rabbit: ['9c', 'Td'] } }))).toBe(false);
  });

  it('shows the cards only while that hand is on the table', () => {
    const mine = { ...folded, rabbit: ['9c', 'Td'] };
    expect(rabbitCards(between({ you: mine }))).toEqual(['9c', 'Td']);
    expect(rabbitCards(table({ you: mine }))).toBeNull();
    expect(rabbitCards(between({ you: { ...mine, rabbit: [] } }))).toBeNull();
  });

  it('deals them after the real board when they arrive', () => {
    const prev = between({ lastHand: last({ board: ['2c', '3d', '4h'] }), you: folded });
    const next = between({ lastHand: last({ board: ['2c', '3d', '4h'] }), you: { ...folded, rabbit: ['9c', 'Td'] } });
    expect(stepsBetween(prev, next)).toEqual([{ kind: 'board', from: 3, cards: ['9c', 'Td'] }]);
  });
});

describe('seats', () => {
  it('lists the free seats to tap', () => {
    expect(freeSeats(table())).toEqual([3, 4, 5, 6, 7, 8]);
    expect(freeSeats(table({}, [null, seat('2')]))).toEqual([0, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('marks a player who sat down mid-hand as waiting for the next one', () => {
    const t = table({}, [seat('1'), seat('2'), seat('3'), seat('4', { inHand: false })]);
    expect(waitsForNext(t, 3)).toBe(true);
    expect(seatNote(t, 3)).toBe('ждёт раздачи');
    expect(waitsForNext(t, 0)).toBe(false);
    expect(waitsForNext(table({ hand: null }, [seat('4', { inHand: false })]), 0)).toBe(false);
    expect(waitsForNext(table({}, [seat('4', { inHand: false, chips: 0 })]), 0)).toBe(false);
  });

  it('notes who is away, owes the big blind, is offline or straddled', () => {
    const t = table({ hand: hand({ straddleSeat: 2 }) }, [
      seat('1', { online: false }),
      seat('2', { sittingOut: true, owesBlind: true }),
      seat('3'),
      seat('4', { sittingOut: true }),
    ]);
    expect([0, 1, 2, 3, 4].map((i) => seatNote(t, i))).toEqual(['не в сети', 'отошёл · ББ', 'стрэддл', 'отошёл', '']);
    expect(seatNote(table({ hand: null }, [seat('1', { owesBlind: true })]), 0)).toBe('ставит ББ');
    expect(seatNote(table({ hand: hand({ street: 'flop', straddleSeat: 0 }) }), 0)).toBe('');
  });

  it('offers the straddle when the table allows it and it can be posted', () => {
    expect(straddleOffer(table())).toEqual({ on: false });
    expect(straddleOffer(table({ rules: { straddle: false, runItTwice: true } }))).toBeNull();
    expect(straddleOffer(table({}, [seat('1', { chips: 15 }), seat('2'), seat('3')]))).toBeNull();
    expect(straddleOffer(table({}, [seat('1'), seat('2'), seat('3', { sittingOut: true })]))).toBeNull();
    expect(straddleOffer(table({}, [seat('1', { straddle: true }), seat('2')]))).toEqual({ on: true });
    expect(straddleOffer(table({ you: { ...table().you, seat: null } }))).toBeNull();
  });
});

describe('creator tools', () => {
  it('reads a pause mid-hand and between hands, not before the first one', () => {
    expect(isPaused(table({ running: false }))).toBe(true);
    expect(isPaused(between({ running: false }))).toBe(true);
    expect(isPaused(table({ running: false, hand: null }))).toBe(false);
    expect(isPaused(table())).toBe(false);
    const tv = (status: 'registering' | 'running' | 'paused' | 'finished') => ({ status }) as TableView['tournament'];
    expect(isPaused(between({ running: false, tournament: tv('paused') }))).toBe(true);
    expect(isPaused(between({ running: false, tournament: tv('finished') }))).toBe(false);
    expect(isPaused(table({ running: false, hand: null, tournament: tv('registering') }))).toBe(false);
    expect(statusLine(table({ running: false, hand: hand({ deadline: null, pausedLeft: 12_000 }) }), 0, 0)).toBe('Пауза');
  });

  it('holds chips of a player still in the hand', () => {
    expect(inPlay(table(), '2')).toBe(true);
    expect(inPlay(table({}, [seat('1'), seat('2', { inHand: false })]), '2')).toBe(false);
    expect(inPlay(between(), '2')).toBe(false);
    expect(inPlay(table(), '9')).toBe(false);
  });

  it('takes a group link in the forms people paste', () => {
    expect(groupLink('https://t.me/+AbC_12-x')).toBe('https://t.me/+AbC_12-x');
    expect(groupLink(' t.me/poker_friends/ ')).toBe('https://t.me/poker_friends');
    expect(groupLink('@poker_friends')).toBe('https://t.me/poker_friends');
    expect(groupLink('http://www.t.me/joinchat/xyz')).toBe('https://t.me/joinchat/xyz');
    expect(groupLink('https://example.com/t.me/x')).toBeNull();
    expect(groupLink('t.me/')).toBeNull();
    expect(groupLink('')).toBeNull();
  });

  it('explains the new refusals in Russian', () => {
    expect(errorText('rate_limited')).toMatch(/часто/i);
    expect(errorText('straddle_off')).not.toBe(errorText('something_else'));
  });
});

describe('kicked', () => {
  const open = reduce(reduce(initial('k3m9x2pq7a'), { type: 'connecting' }), { type: 'frame', frame: { t: 'state', table: table() }, now: 0 });

  it('ends the session on the kicked frame or close code, and stays ended', () => {
    expect(reduce(open, { type: 'frame', frame: { t: 'kicked' }, now: 0 }).phase).toBe('kicked');
    for (const code of [KICKED_CLOSE, KICKED_HAND_CLOSE]) {
      const s = reduce(open, { type: 'closed', code });
      expect(s.phase).toBe('kicked');
      expect(reduce(s, { type: 'connecting' }).phase).toBe('kicked');
      expect(reduce(s, { type: 'closed', code: 1006 }).phase).toBe('kicked');
    }
  });

  it('parses the frame', () => {
    expect(parseFrame('{"t":"kicked"}')).toEqual({ t: 'kicked' });
  });
});

describe('clock skew', () => {
  const at = (s: ReturnType<typeof initial>, t: TableView, now: number) => reduce(s, { type: 'frame', frame: { t: 'state', table: t }, now });
  const start = at(initial('k3m9x2pq7a'), table({ hand: hand({ deadline: 100_000 }) }), 75_000);

  it('learns from a turn that has just begun', () => {
    expect(start.skew).toBe(5_000);
  });

  it('does not relearn when a paused turn resumes with less time on it', () => {
    const paused = at(start, table({ running: false, hand: hand({ deadline: null, pausedLeft: 20_000 }) }), 85_000);
    const resumed = at(paused, table({ hand: hand({ deadline: 400_000 }) }), 385_000);
    expect(resumed.skew).toBe(5_000);
  });

  it('does not learn from the time bank or the vote', () => {
    expect(at(start, table({ hand: hand({ toActSeat: 1, deadline: 500_000, timeBank: true }) }), 0).skew).toBe(5_000);
    expect(at(start, table({ hand: hand({ toActSeat: null, deadline: 500_000, runItTwice: { '1': null } }) }), 0).skew).toBe(5_000);
  });
});
