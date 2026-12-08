import { describe, expect, it } from 'vitest';
import { act, foldOut, legal, timeout, vote, VOTE_MS, type HandState } from '../src/hand.ts';
import { cards, deal, play, stacks, toActId } from './helpers.ts';

const playOut = (h: HandState, river?: (h: HandState) => void) => {
  while (!h.result) {
    if (river && h.street === 'river') {
      river(h);
      return;
    }
    const i = h.toAct!;
    act(h, h.players[i]!.userId, legal(h, i).canCheck ? 'check' : 'call', undefined, 0);
  }
};

describe('run it twice', () => {
  const allIn = () => {
    const h = deal({
      stacks: [101, 301, 301],
      button: 0,
      holes: ['AsAh', 'KsKh', 'QsQh'],
      board: 'Ad7c2d9h3s' + 'Qd7d2c8h4s',
      options: { offerTwice: true },
    });
    play(h, [['p0', 'allin'], ['p1', 'allin'], ['p2', 'call']]);
    return h;
  };

  it('asks every live player before dealing the rest of the board', () => {
    const h = allIn();
    expect(h.result).toBeNull();
    expect(h.board).toEqual([]);
    expect(h.toAct).toBeNull();
    expect(h.votes).toEqual({ p0: null, p1: null, p2: null });
    expect(h.deadline).toBe(VOTE_MS);
  });

  it('when all agree, each half of every pot goes by its own board, odd chip to the first run', () => {
    const h = allIn();
    vote(h, 'p0', true);
    vote(h, 'p1', true);
    expect(h.result).toBeNull();
    vote(h, 'p2', true);
    const r = h.result!;
    expect(h.board).toEqual(cards('Ad7c2d9h3s'));
    expect(r.runs!.map((run) => run.board)).toEqual([cards('Ad7c2d9h3s'), cards('Qd7d2c8h4s')]);
    expect(r.runs![0]!.pots).toEqual([
      { amount: 152, winners: ['p0'] },
      { amount: 200, winners: ['p1'] },
    ]);
    expect(r.runs![1]!.pots).toEqual([
      { amount: 151, winners: ['p2'] },
      { amount: 200, winners: ['p2'] },
    ]);
    expect(r.pots).toEqual([
      { amount: 303, eligible: ['p0', 'p1', 'p2'], winners: ['p2', 'p0'] },
      { amount: 400, eligible: ['p1', 'p2'], winners: ['p1', 'p2'] },
    ]);
    expect(stacks(h)).toEqual({ p0: 152, p1: 200, p2: 351 });
    expect(r.won).toEqual({ p0: 152, p1: 200, p2: 351 });
    expect(Object.keys(r.shown).sort()).toEqual(['p0', 'p1', 'p2']);
  });

  it('one refusal runs it once at once', () => {
    const h = allIn();
    vote(h, 'p0', true);
    vote(h, 'p1', false);
    expect(h.result!.runs).toBeNull();
    expect(h.board).toEqual(cards('Ad7c2d9h3s'));
    expect(stacks(h)).toEqual({ p0: 303, p1: 400, p2: 0 });
    expect(() => vote(h, 'p2', true)).toThrow('no_vote');
  });

  it('no answer in time runs it once', () => {
    const h = allIn();
    vote(h, 'p0', true);
    vote(h, 'p1', true);
    timeout(h, VOTE_MS);
    expect(h.result!.runs).toBeNull();
    expect(stacks(h)).toEqual({ p0: 303, p1: 400, p2: 0 });
  });

  it('a second run after the flop keeps the flop and deals the next cards of the deck', () => {
    const h = deal({
      stacks: [500, 500],
      button: 0,
      holes: ['JcJd', 'TcTd'],
      board: 'AcKdQh7s2h' + '3c4d5h6s8c',
      options: { offerTwice: true },
    });
    play(h, [['p0', 'call'], ['p1', 'check']]);
    expect(h.board).toEqual(cards('AcKdQh'));
    play(h, [['p1', 'allin'], ['p0', 'call']]);
    vote(h, 'p1', true);
    vote(h, 'p0', true);
    expect(h.result!.runs!.map((run) => run.board)).toEqual([cards('AcKdQh7s2h'), cards('AcKdQh3c4d')]);
    expect(h.result!.runs!.map((run) => run.pots)).toEqual([
      [{ amount: 500, winners: ['p0'] }],
      [{ amount: 500, winners: ['p0'] }],
    ]);
    expect(stacks(h)).toEqual({ p0: 1000, p1: 0 });
  });

  it('only players still in the hand vote; folded players and strangers cannot', () => {
    const h = deal({ stacks: [500, 200, 500], button: 0, options: { offerTwice: true } });
    play(h, [['p0', 'fold'], ['p1', 'allin'], ['p2', 'call']]);
    expect(h.votes).toEqual({ p1: null, p2: null });
    expect(() => vote(h, 'p0', true)).toThrow('not_in_hand');
    expect(() => vote(h, 'zz', true)).toThrow('not_in_hand');
  });

  it('leaving while the table votes counts as no; the hand still plays out with the leaver in it', () => {
    const h = allIn();
    foldOut(h, 'p1', 0);
    expect(h.result!.runs).toBeNull();
    expect(h.players[1]!.folded).toBe(false);
    expect(stacks(h)).toEqual({ p0: 303, p1: 400, p2: 0 });
  });

  it('is not offered when the river is already out or the option is off', () => {
    const river = deal({ stacks: [500, 500], button: 0, options: { offerTwice: true } });
    playOut(river, (x) => play(x, [['p1', 'allin'], ['p0', 'call']]));
    expect(river.result).not.toBeNull();
    const off = deal({ stacks: [100, 100], button: 0 });
    play(off, [['p0', 'allin'], ['p1', 'call']]);
    expect(off.votes).toBeNull();
    expect(off.board).toHaveLength(5);
  });
});

describe('straddle', () => {
  it('the player left of the big blind posts 2× big blind before the cards and acts last preflop', () => {
    const h = deal({ stacks: [1000, 1000, 1000, 1000], button: 0, options: { straddle: ['p3'] } });
    expect(h.log).toEqual([
      { seat: 1, street: 'preflop', action: 'sb', to: 5 },
      { seat: 2, street: 'preflop', action: 'bb', to: 10 },
      { seat: 3, street: 'preflop', action: 'straddle', to: 20 },
    ]);
    expect(h.straddleSeat).toBe(3);
    expect(h.currentBet).toBe(20);
    expect(toActId(h)).toBe('p0');
    expect(legal(h, 0)).toMatchObject({ toCall: 20, minRaiseTo: 40 });
    const order: string[] = [];
    for (const kind of ['call', 'call', 'call'] as const) {
      order.push(toActId(h)!);
      act(h, toActId(h)!, kind, undefined, 0);
    }
    expect(order).toEqual(['p0', 'p1', 'p2']);
    expect(toActId(h)).toBe('p3');
    expect(legal(h, 3)).toMatchObject({ canCheck: true, canRaise: true, minRaiseTo: 40 });
    play(h, [['p3', 'raise', 60]]);
    expect(toActId(h)).toBe('p0');
    play(h, [['p0', 'call'], ['p1', 'fold'], ['p2', 'call']]);
    expect(h.street).toBe('flop');
    expect(toActId(h)).toBe('p2');
  });

  it('everyone calling the straddle ends preflop after the straddler checks', () => {
    const h = deal({ stacks: [1000, 1000, 1000], button: 0, options: { straddle: ['p0'] } });
    expect(h.straddleSeat).toBe(0);
    play(h, [['p1', 'call'], ['p2', 'call'], ['p0', 'check']]);
    expect(h.street).toBe('flop');
    expect(h.players.map((p) => p.committed)).toEqual([20, 20, 20]);
  });

  it('is not posted heads-up, by a player who did not ask, or by a stack under 2× big blind', () => {
    expect(deal({ stacks: [1000, 1000], options: { straddle: ['p0', 'p1'] } }).straddleSeat).toBeNull();
    expect(deal({ stacks: [1000, 1000, 1000], button: 0, options: { straddle: ['p1'] } }).straddleSeat).toBeNull();
    const short = deal({ stacks: [15, 1000, 1000], button: 0, options: { straddle: ['p0'] } });
    expect(short.straddleSeat).toBeNull();
    expect(short.currentBet).toBe(10);
  });
});

describe('who shows at showdown', () => {
  const threeWay = () =>
    deal({ stacks: [500, 500, 500], button: 0, holes: ['QdQs', 'JdJs', 'AdAs'], board: 'Kc9d6h3s2c' });

  it('checked down: the first player left of the button shows, then only hands that beat or tie', () => {
    const h = threeWay();
    playOut(h);
    expect(Object.keys(h.result!.shown).sort()).toEqual(['p1', 'p2']);
    expect(h.result!.shown.p2).toEqual(cards('AdAs'));
    expect(h.result!.pots[0]!.winners).toEqual(['p2']);
  });

  it('after a river bet the bettor shows first; a worse caller mucks', () => {
    const h = threeWay();
    playOut(h, (x) => play(x, [['p1', 'check'], ['p2', 'check'], ['p0', 'bet', 20], ['p1', 'call'], ['p2', 'call']]));
    expect(Object.keys(h.result!.shown).sort()).toEqual(['p0', 'p2']);
  });

  it('a tie is shown so both can take their half', () => {
    const h = deal({ stacks: [500, 500], button: 0, holes: ['AdKs', 'AhKc'], board: 'Qc9d6h3s2c' });
    playOut(h);
    expect(Object.keys(h.result!.shown).sort()).toEqual(['p0', 'p1']);
    expect(stacks(h)).toEqual({ p0: 500, p1: 500 });
  });

  it('with an all-in every live hand is turned up', () => {
    const h = deal({ stacks: [100, 500, 500], button: 0, holes: ['AdAs', 'JdJs', '7c2d'], board: 'Kc9d6h3s2c' });
    play(h, [['p0', 'allin'], ['p1', 'call'], ['p2', 'call']]);
    playOut(h);
    expect(Object.keys(h.result!.shown).sort()).toEqual(['p0', 'p1', 'p2']);
  });
});

describe('missed blind', () => {
  it('a player who owes posts a live big blind and still has the option', () => {
    const h = deal({ stacks: [1000, 1000, 1000, 1000], button: 0, options: { posting: ['p0'] } });
    expect(h.log.at(-1)).toEqual({ seat: 0, street: 'preflop', action: 'post', to: 10 });
    play(h, [['p3', 'call'], ['p0', 'check'], ['p1', 'call'], ['p2', 'check']]);
    expect(h.street).toBe('flop');
    expect(h.players.map((p) => p.committed)).toEqual([10, 10, 10, 10]);
  });

  it('nothing extra is posted by a player who is in a blind anyway', () => {
    const h = deal({ stacks: [1000, 1000, 1000], button: 0, options: { posting: ['p1', 'p2'] } });
    expect(h.log.map((a) => a.action)).toEqual(['sb', 'bb']);
  });
});
