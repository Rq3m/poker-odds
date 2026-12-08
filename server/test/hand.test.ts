import { describe, expect, it } from 'vitest';
import { act, buildPots, foldOut, legal, timeout, TURN_MS, type HandPlayer, type HandState } from '../src/hand.ts';
import { deal, play, stacks, toActId } from './helpers.ts';

const sumStacks = (h: HandState) => h.players.reduce((s, p) => s + p.stack, 0);
const timeoutNow = (h: HandState) => timeout(h, h.deadline!);

describe('betting order', () => {
  it('heads-up: button posts the small blind, acts first preflop and last after the flop', () => {
    const h = deal({ stacks: [1000, 1000], seats: [0, 3], button: 3 });
    expect(h.sbSeat).toBe(3);
    expect(h.bbSeat).toBe(0);
    expect(stacks(h)).toEqual({ p0: 990, p3: 995 });
    expect(toActId(h)).toBe('p3');
    play(h, [['p3', 'call']]);
    expect(toActId(h)).toBe('p0');
    play(h, [['p0', 'check']]);
    expect(h.street).toBe('flop');
    expect(h.board).toHaveLength(3);
    expect(toActId(h)).toBe('p0');
    play(h, [['p0', 'check'], ['p3', 'check']]);
    expect(h.street).toBe('turn');
    expect(toActId(h)).toBe('p0');
  });

  it('multiway: UTG first preflop, first seat after the button postflop, empty seats skipped', () => {
    const h = deal({ stacks: [500, 500, 500, 500], seats: [0, 2, 5, 7], button: 2 });
    expect([h.sbSeat, h.bbSeat]).toEqual([5, 7]);
    const order: string[] = [];
    for (let i = 0; i < 4; i++) {
      const who = toActId(h)!;
      order.push(who);
      act(h, who, who === 'p7' ? 'check' : 'call', undefined, 0);
    }
    expect(order).toEqual(['p0', 'p2', 'p5', 'p7']);
    expect(h.street).toBe('flop');
    const post: string[] = [];
    for (let i = 0; i < 4; i++) {
      const who = toActId(h)!;
      post.push(who);
      act(h, who, 'check', undefined, 0);
    }
    expect(post).toEqual(['p5', 'p7', 'p0', 'p2']);
  });

  it('button wraps around to the lowest seat', () => {
    const h = deal({ stacks: [500, 500, 500], seats: [1, 4, 8], button: 8 });
    expect([h.sbSeat, h.bbSeat]).toEqual([1, 4]);
    expect(toActId(h)).toBe('p8');
  });

  it('big blind gets the option, and a raise there reopens the action', () => {
    const h = deal({ stacks: [500, 500, 500] });
    play(h, [['p0', 'call'], ['p1', 'call']]);
    expect(toActId(h)).toBe('p2');
    expect(legal(h, 2).canCheck).toBe(true);
    play(h, [['p2', 'raise', 40]]);
    expect(toActId(h)).toBe('p0');
    play(h, [['p0', 'call'], ['p1', 'fold']]);
    expect(h.street).toBe('flop');
    expect(toActId(h)).toBe('p2');
  });

  it('rejects out-of-turn and illegal actions', () => {
    const h = deal({ stacks: [500, 500, 500] });
    expect(() => act(h, 'p1', 'call', undefined, 0)).toThrow('not_your_turn');
    expect(() => act(h, 'p0', 'check', undefined, 0)).toThrow('cannot_check');
    play(h, [['p0', 'call'], ['p1', 'call']]);
    expect(() => act(h, 'p2', 'call', undefined, 0)).toThrow('nothing_to_call');
  });
});

describe('raise sizes', () => {
  it('minimum raise is the last full raise; minimum bet is the big blind', () => {
    const h = deal({ stacks: [1000, 1000, 1000] });
    expect(legal(h, 0).minRaiseTo).toBe(20);
    expect(() => act(h, 'p0', 'raise', 15, 0)).toThrow('amount_too_small');
    play(h, [['p0', 'raise', 35]]);
    expect(legal(h, 1).minRaiseTo).toBe(60);
    expect(() => act(h, 'p1', 'raise', 59, 0)).toThrow('amount_too_small');
    expect(() => act(h, 'p1', 'raise', 1001, 0)).toThrow('amount_too_big');
    play(h, [['p1', 'raise', 100], ['p2', 'fold']]);
    expect(legal(h, 0).minRaiseTo).toBe(165);
    play(h, [['p0', 'call']]);
    expect(h.street).toBe('flop');
    expect(legal(h, 1).minRaiseTo).toBe(10);
    expect(() => act(h, 'p1', 'bet', 9, 0)).toThrow('amount_too_small');
    play(h, [['p1', 'bet', 10]]);
    expect(h.log.at(-1)).toMatchObject({ action: 'bet', to: 10 });
    expect(legal(h, 0).minRaiseTo).toBe(20);
  });

  it('a short all-in may go below the minimum raise', () => {
    const h = deal({ stacks: [1000, 1000, 1000, 55] });
    play(h, [['p3', 'call'], ['p0', 'raise', 40]]);
    expect(legal(h, 1).minRaiseTo).toBe(70);
    play(h, [['p1', 'fold'], ['p2', 'fold']]);
    expect(legal(h, 3)).toMatchObject({ canRaise: true, minRaiseTo: 55, maxRaiseTo: 55 });
    expect(() => act(h, 'p3', 'raise', 50, 0)).toThrow('amount_too_small');
    play(h, [['p3', 'raise', 55]]);
    expect(h.players[3]!.allIn).toBe(true);
  });

  it('an incomplete all-in raise does not reopen betting for players who already acted', () => {
    const h = deal({ stacks: [1000, 55, 1000, 1000], button: 1 });
    play(h, [['p0', 'raise', 40]]);
    play(h, [['p1', 'allin']]);
    expect(h.currentBet).toBe(55);
    play(h, [['p2', 'fold'], ['p3', 'call']]);
    expect(toActId(h)).toBe('p0');
    expect(legal(h, 0)).toMatchObject({ canRaise: false, toCall: 15 });
    expect(() => act(h, 'p0', 'raise', 200, 0)).toThrow('cannot_raise');
    expect(() => act(h, 'p0', 'allin', undefined, 0)).toThrow('cannot_raise');
    play(h, [['p0', 'call']]);
    expect(h.street).toBe('flop');
  });

  it('players who have not acted may still raise over an incomplete all-in', () => {
    const h = deal({ stacks: [1000, 55, 1000, 1000], button: 1 });
    play(h, [['p0', 'raise', 40], ['p1', 'allin']]);
    expect(legal(h, 2)).toMatchObject({ canRaise: true, minRaiseTo: 85 });
  });

  it('two short all-ins that add up to a full raise reopen the betting', () => {
    const h = deal({ stacks: [1000, 160, 220, 1000], button: 0 });
    play(h, [['p3', 'call'], ['p0', 'call'], ['p1', 'call'], ['p2', 'check']]);
    expect(toActId(h)).toBe('p1');
    play(h, [['p1', 'check'], ['p2', 'check'], ['p3', 'bet', 100], ['p0', 'call'], ['p1', 'allin']]);
    expect(h.currentBet).toBe(150);
    play(h, [['p2', 'allin']]);
    expect(h.currentBet).toBe(210);
    expect(toActId(h)).toBe('p3');
    expect(legal(h, 3).canRaise).toBe(true);
    play(h, [['p3', 'raise', 400]]);
    expect(legal(h, 0).canRaise).toBe(true);
  });

  it('nobody may raise when every opponent is already all-in', () => {
    const h = deal({ stacks: [1000, 300], button: 0 });
    play(h, [['p0', 'call'], ['p1', 'allin']]);
    expect(legal(h, 0)).toMatchObject({ canRaise: false, toCall: 290 });
  });
});

describe('all-in and uncalled bets', () => {
  it('a call for less than the bet puts the caller all-in and returns the uncalled part', () => {
    const h = deal({ stacks: [1000, 25], button: 0, holes: ['2c7d', 'AhAs'] });
    play(h, [['p0', 'raise', 100], ['p1', 'call']]);
    expect(h.players[1]!.allIn).toBe(true);
    expect(h.result).not.toBeNull();
    expect(h.board).toHaveLength(5);
    expect(h.players[0]!.committed).toBe(25);
    expect(h.result!.pots).toEqual([{ amount: 50, eligible: ['p0', 'p1'], winners: ['p1'] }]);
    expect(stacks(h)).toEqual({ p0: 975, p1: 50 });
  });

  it('the last bet nobody called comes back when everyone folds', () => {
    const h = deal({ stacks: [500, 500, 500] });
    play(h, [['p0', 'raise', 200], ['p1', 'fold'], ['p2', 'fold']]);
    expect(h.result!.byFold).toBe(true);
    expect(h.result!.shown).toEqual({});
    expect(stacks(h)).toEqual({ p0: 515, p1: 495, p2: 490 });
  });

  it('blinds that put both players all-in run the board out at once', () => {
    const h = deal({ stacks: [5, 8], button: 0, holes: ['KcKs', '2c7d'] });
    expect(h.toAct).toBeNull();
    expect(h.board).toHaveLength(5);
    expect(stacks(h)).toEqual({ p0: 10, p1: 3 });
  });

  it('when only one player still has chips the rest of the board is dealt without betting', () => {
    const h = deal({ stacks: [1000, 300, 1000], button: 0 });
    play(h, [['p0', 'call'], ['p1', 'allin'], ['p2', 'call'], ['p0', 'call']]);
    expect(h.street).toBe('flop');
    play(h, [['p2', 'bet', 500], ['p0', 'fold']]);
    expect(h.result).not.toBeNull();
    expect(h.board).toHaveLength(5);
    expect(h.players[2]!.committed).toBe(300);
  });
});

describe('side pots', () => {
  it('three all-ins of different sizes build a main pot and two side pots', () => {
    const h = deal({
      stacks: [50, 100, 200, 1000],
      button: 3,
      holes: ['AhAs', 'KhKs', 'QhQs', 'JhJs'],
      board: '2c5d9h3s8c',
    });
    play(h, [['p2', 'allin'], ['p3', 'call'], ['p0', 'allin'], ['p1', 'allin']]);
    expect(h.result!.pots).toEqual([
      { amount: 200, eligible: ['p0', 'p1', 'p2', 'p3'], winners: ['p0'] },
      { amount: 150, eligible: ['p1', 'p2', 'p3'], winners: ['p1'] },
      { amount: 200, eligible: ['p2', 'p3'], winners: ['p2'] },
    ]);
    expect(stacks(h)).toEqual({ p0: 200, p1: 150, p2: 200, p3: 800 });
  });

  it('four all-ins: one pot per level, all won by the best hand', () => {
    const h = deal({
      stacks: [30, 70, 120, 400, 400],
      button: 4,
      holes: ['KhKs', 'QhQs', 'JhJs', 'AhAs', 'ThTs'],
      board: '2c5d9h3s8c',
    });
    play(h, [['p2', 'allin'], ['p3', 'allin'], ['p4', 'call'], ['p0', 'allin'], ['p1', 'allin']]);
    const pots = h.result!.pots;
    expect(pots.map((p) => p.amount)).toEqual([150, 160, 150, 560]);
    expect(pots.map((p) => p.eligible.length)).toEqual([5, 4, 3, 2]);
    expect(pots.every((p) => p.winners.join() === 'p3')).toBe(true);
    expect(stacks(h)).toEqual({ p0: 0, p1: 0, p2: 0, p3: 1020, p4: 0 });
    expect(sumStacks(h)).toBe(1020);
  });

  it('folded chips stay in the pots they were bet into', () => {
    const h = deal({
      stacks: [1000, 60, 1000, 1000],
      button: 0,
      holes: ['2c7d', 'AhAs', 'KhKs', '3c8d'],
      board: '2s5d9h4s8c',
    });
    play(h, [['p3', 'call'], ['p0', 'call'], ['p1', 'allin'], ['p2', 'raise', 200], ['p3', 'fold'], ['p0', 'fold']]);
    expect(h.result!.pots).toEqual([
      { amount: 140, eligible: ['p1', 'p2'], winners: ['p1'] },
    ]);
    expect(stacks(h)).toEqual({ p0: 990, p1: 140, p2: 940, p3: 990 });
  });

  it('a side pot goes to the best hand among the players who paid into it', () => {
    const h = deal({
      stacks: [100, 500, 500],
      button: 0,
      holes: ['AhAs', 'KhKs', 'QhQs'],
      board: '2c5d9h3s8c',
    });
    play(h, [['p0', 'allin'], ['p1', 'call'], ['p2', 'call']]);
    play(h, [['p1', 'bet', 200], ['p2', 'call'], ['p1', 'check'], ['p2', 'check'], ['p1', 'check'], ['p2', 'check']]);
    expect(h.result!.pots).toEqual([
      { amount: 300, eligible: ['p0', 'p1', 'p2'], winners: ['p0'] },
      { amount: 400, eligible: ['p1', 'p2'], winners: ['p1'] },
    ]);
    expect(stacks(h)).toEqual({ p0: 300, p1: 600, p2: 200 });
  });

  it('buildPots merges nothing it should not and ignores empty levels', () => {
    const p = (userId: string, committed: number, folded = false): HandPlayer => ({
      userId, seat: 0, start: 0, stack: 0, bet: 0, committed, folded, allIn: false, acted: true, actedAt: 0, hole: [],
    });
    expect(buildPots([p('a', 100), p('b', 100), p('c', 40, true)])).toEqual([{ amount: 240, eligible: ['a', 'b'] }]);
    expect(buildPots([p('a', 20), p('b', 100), p('c', 100), p('d', 70, true)])).toEqual([
      { amount: 80, eligible: ['a', 'b', 'c'] },
      { amount: 210, eligible: ['b', 'c'] },
    ]);
  });
});

describe('split pots', () => {
  it('the board plays for both: the pot is split', () => {
    const h = deal({ stacks: [500, 500], button: 0, holes: ['2c3d', '2d3c'], board: 'AhKhQhJhTh' });
    play(h, [['p0', 'call'], ['p1', 'check']]);
    for (let i = 0; i < 3; i++) play(h, [['p1', 'check'], ['p0', 'check']]);
    expect(h.result!.pots[0]!.winners).toEqual(['p1', 'p0']);
    expect(stacks(h)).toEqual({ p0: 500, p1: 500 });
  });

  it('the odd chip goes to the first winner to the left of the button', () => {
    const h = deal({ stacks: [500, 500, 500], button: 0, holes: ['2c3d', '4c4d', '2d3c'], board: 'AsKsQsJsTs' });
    play(h, [['p0', 'call'], ['p1', 'fold'], ['p2', 'check']]);
    for (let i = 0; i < 3; i++) play(h, [['p2', 'check'], ['p0', 'check']]);
    expect(h.result!.pots).toEqual([{ amount: 25, eligible: ['p0', 'p2'], winners: ['p2', 'p0'] }]);
    expect(stacks(h)).toEqual({ p0: 502, p1: 495, p2: 503 });
  });

  it('odd chips across a three-way split follow seat order from the button', () => {
    const h = deal({ stacks: [500, 500, 500, 500], button: 2, holes: ['2c3d', '2d3c', '2h3h', '9c9d'], board: 'AsKsQsJsTs' });
    play(h, [['p1', 'call'], ['p2', 'call'], ['p3', 'fold'], ['p0', 'raise', 21]]);
    play(h, [['p1', 'call'], ['p2', 'call']]);
    for (let i = 0; i < 3; i++) play(h, [['p0', 'check'], ['p1', 'check'], ['p2', 'check']]);
    expect(h.result!.pots).toEqual([{ amount: 68, eligible: ['p0', 'p1', 'p2'], winners: ['p0', 'p1', 'p2'] }]);
    expect(stacks(h)).toEqual({ p0: 502, p1: 502, p2: 501, p3: 495 });
  });
});

describe('leaving mid-hand', () => {
  it('a player who leaves out of turn folds; a folded blind is not returned', () => {
    const h = deal({ stacks: [500, 500, 500] });
    foldOut(h, 'p2', 0);
    expect(h.players[2]!.folded).toBe(true);
    expect(toActId(h)).toBe('p0');
    play(h, [['p0', 'fold']]);
    expect(h.result!.byFold).toBe(true);
    expect(stacks(h)).toEqual({ p0: 500, p1: 510, p2: 490 });
  });

  it('leaving on your own turn is a fold and passes the action on', () => {
    const h = deal({ stacks: [500, 500, 500] });
    foldOut(h, 'p0', 0);
    expect(h.log.at(-1)).toMatchObject({ seat: 0, action: 'fold' });
    expect(toActId(h)).toBe('p1');
  });

  it('when the leaver was the last opponent who could bet, the board runs out', () => {
    const h = deal({ stacks: [500, 500, 10] });
    play(h, [['p0', 'call'], ['p1', 'call']]);
    expect(h.street).toBe('flop');
    expect(toActId(h)).toBe('p1');
    foldOut(h, 'p0', 0);
    expect(h.result).not.toBeNull();
    expect(h.board).toHaveLength(5);
  });

  it('an all-in player who leaves stays in the hand', () => {
    const h = deal({ stacks: [500, 500, 100] });
    play(h, [['p0', 'call'], ['p1', 'call'], ['p2', 'allin']]);
    foldOut(h, 'p2', 0);
    expect(h.players[2]!.folded).toBe(false);
  });
});

describe('turn timer', () => {
  it('auto-checks when checking is free and auto-folds otherwise', () => {
    const h = deal({ stacks: [500, 500, 500] });
    expect(h.deadline).toBe(TURN_MS);
    play(h, [['p0', 'call'], ['p1', 'call']]);
    expect(toActId(h)).toBe('p2');
    timeoutNow(h);
    expect(h.log.at(-1)).toMatchObject({ seat: 2, action: 'check', auto: true });
    expect(h.street).toBe('flop');
    play(h, [['p1', 'bet', 20]]);
    timeoutNow(h);
    expect(h.log.at(-1)).toMatchObject({ seat: 2, action: 'fold', auto: true });
    expect(toActId(h)).toBe('p0');
  });
});
