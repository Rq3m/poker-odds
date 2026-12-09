import { describe, expect, it } from 'vitest';
import { evaluate } from '../../src/engine/evaluator.ts';
import { VARIANTS, type Variant } from '../../src/engine/variants.ts';
import { act, legal, vote, type HandState } from '../src/hand.ts';
import type { Random } from '../src/random.ts';
import { createTable, isVariant, restore, Table } from '../src/table.ts';
import { viewFor } from '../src/view.ts';
import { Harness, idToAct, seatAll } from './harness.ts';
import { cards, deal, deckFor, play, seeded, stacked, stacks, total } from './helpers.ts';

const CREATOR = 'c';

function makeTable(variant: Variant, players: string[], chips = 1000, random: Random = seeded(1)) {
  const state = createTable({ id: 't', creatorId: CREATOR, creatorName: 'Host', variant, smallBlind: 5, bigBlind: 10, now: 0 });
  const t = new Table(state, random);
  players.forEach((id, seat) => {
    t.join(id, id.toUpperCase());
    t.sit(id, seat, 0);
    t.issue(CREATOR, id, chips, 0);
  });
  return t;
}

const toAct = (h: HandState) => h.players[h.toAct!]!.userId;

function checkDown(h: HandState): void {
  while (!h.result) {
    if (h.votes) {
      for (const id of Object.keys(h.votes)) if (!h.result) vote(h, id, false);
      continue;
    }
    act(h, toAct(h), legal(h, h.toAct!).canCheck ? 'check' : 'call', undefined, 0);
  }
}

function playTable(t: Table, now = 0): void {
  while (t.state.hand) {
    const h = t.state.hand;
    if (h.votes) t.tick(h.deadline!);
    else t.act(toAct(h), legal(h, h.toAct!).canCheck ? 'check' : 'call', undefined, now);
  }
}

describe('table variant', () => {
  it('is chosen at creation, hold’em by default, and fixed for the table', () => {
    expect(['holdem', 'omaha', 'shortdeck'].every(isVariant)).toBe(true);
    for (const bad of ['plo', 'Omaha', '', null, 1, 'toString']) expect(isVariant(bad)).toBe(false);
    const plain = createTable({ id: 't', creatorId: CREATOR, creatorName: 'Host', smallBlind: 1, bigBlind: 2, now: 0 });
    expect(plain.variant).toBe('holdem');
    expect(viewFor(plain, CREATOR, new Set())).toMatchObject({ variant: 'holdem', limit: 'no-limit' });
    const omaha = makeTable('omaha', []);
    expect(viewFor(omaha.state, CREATOR, new Set())).toMatchObject({ variant: 'omaha', limit: 'pot-limit' });
    const short = makeTable('shortdeck', []);
    expect(viewFor(short.state, CREATOR, new Set())).toMatchObject({ variant: 'shortdeck', limit: 'no-limit' });
  });

  it('a table saved before variants existed plays hold’em', () => {
    const t = makeTable('holdem', ['c', 'a']);
    t.start(CREATOR, 0);
    const old = JSON.parse(JSON.stringify(t.state));
    delete old.variant;
    delete old.bomb;
    for (const k of ['variant', 'potLimit', 'bomb']) delete old.hand[k];
    const back = new Table(restore(old), seeded(2));
    expect(back.state.variant).toBe('holdem');
    expect(back.state.hand).toMatchObject({ variant: 'holdem', potLimit: false, bomb: null });
    expect(back.state.bomb).toEqual({ every: null, blinds: 2, marked: false, dealt: 0 });
    playTable(back);
    expect(back.state.lastHand!.board).toHaveLength(5);
  });
});

describe('Omaha', () => {
  it('deals four hole cards each from one fair deck; a player sees only their own', () => {
    const h = new Harness(5, 'omaha');
    const [c, a, , s] = ['c', 'a', 'b', 's'].map((id) => h.connect(id));
    seatAll(h, ['c', 'a', 'b']);
    h.send('c', { t: 'start' });
    const hand = h.room.state.hand!;
    expect(hand.players.map((p) => p.hole.length)).toEqual([4, 4, 4]);
    const out = [...hand.players.flatMap((p) => p.hole), ...hand.rest, ...hand.spare];
    expect(new Set(out).size).toBe(22);
    expect(c!.last.you.hole).toHaveLength(4);
    expect(a!.last.you.hole).toHaveLength(4);
    expect(s!.last.you.hole).toBeNull();
    for (const code of c!.last.you.hole!) {
      expect(JSON.stringify(a!.inbox)).not.toContain(`"${code}"`);
      expect(JSON.stringify(s!.inbox)).not.toContain(`"${code}"`);
    }
  });

  it('nine players still leave a full board and a second run in the deck', () => {
    const t = makeTable('omaha', ['c', 'a', 'b', 'd', 'e', 'f', 'g', 'i', 'j'], 1000, seeded(7));
    t.start(CREATOR, 0);
    const h = t.state.hand!;
    expect(h.rest).toHaveLength(5);
    expect(h.spare).toHaveLength(5);
    expect(new Set([...h.players.flatMap((p) => p.hole), ...h.rest, ...h.spare]).size).toBe(46);
  });

  it('a hand plays with exactly two hole cards and three from the board', () => {
    const spots = [
      { board: '2s5s8sTsKh', p0: 'AsQhJcJd', p1: '7s3s4c4d', winner: 'p1', why: 'one spade in hand is no flush' },
      { board: 'KsKhKdKc2h', p0: 'AsAhQcJd', p1: 'Qs8d7c3h', winner: 'p0', why: 'quads on board are only trips' },
      { board: '9h8d7c6s5h', p0: 'AsAdKcKh', p1: '2c3d4h4s', winner: 'p1', why: 'a straight on board does not play' },
    ];
    for (const spot of spots) {
      const h = deal({ stacks: [1000, 1000], holes: [spot.p0, spot.p1], board: spot.board, options: { variant: 'omaha' } });
      checkDown(h);
      expect(h.result!.pots[0]!.winners, spot.why).toEqual([spot.winner]);
    }
    const holdem = (hole: string, board: string) => evaluate([...cards(hole), ...cards(board)]);
    expect(holdem('AsQhJcJd', '2s5s8sTsKh')).toBeGreaterThan(holdem('7s3s4c4d', '2s5s8sTsKh'));
  });

  it('at the table the four-card winner is shown with its category, the loser mucks', () => {
    const t = makeTable('omaha', ['c', 'a'], 1000, stacked(deckFor(['AsQhJcJd', '7s3s4c4d'], '2s5s8sTsKh')));
    t.start(CREATOR, 0);
    playTable(t);
    const last = viewFor(t.state, 'x', new Set()).lastHand!;
    expect(last.pots).toEqual([{ amount: 20, eligible: ['c', 'a'], winners: ['a'] }]);
    expect(last.shown).toEqual({ a: { cards: ['7s', '3s', '4c', '4d'], category: 5 } });
    expect(() => t.show('c', [0, 1, 2, 3, 3], 0)).toThrow('bad_value');
    expect(() => t.show('c', [4], 0)).toThrow('bad_value');
    t.show('c', [2, 3], 0);
    expect(viewFor(t.state, 'x', new Set()).lastHand!.shown.c).toEqual({ cards: ['Jc', 'Jd'], category: null });
    t.show('c', [0, 1, 3], 0);
    expect(viewFor(t.state, 'x', new Set()).lastHand!.shown.c).toEqual({ cards: ['As', 'Qh', 'Jc', 'Jd'], category: 1 });
  });

  it('runs it twice with the Omaha rules on each board', () => {
    const h = deal({
      stacks: [30, 30],
      holes: ['AsQhJcJd', '7s3s4c4d'],
      board: '2s5s8sTsKh' + 'Jh9c6d2h3c',
      options: { variant: 'omaha', offerTwice: true },
    });
    expect(legal(h, h.toAct!).maxRaiseTo).toBe(30);
    play(h, [['p0', 'allin'], ['p1', 'call']]);
    expect(h.votes).toEqual({ p0: null, p1: null });
    vote(h, 'p0', true);
    vote(h, 'p1', true);
    const runs = h.result!.runs!;
    expect(runs.map((r) => r.board)).toEqual([cards('2s5s8sTsKh'), cards('Jh9c6d2h3c')]);
    expect(runs.map((r) => r.pots)).toEqual([[{ amount: 30, winners: ['p1'] }], [{ amount: 30, winners: ['p0'] }]]);
    expect(stacks(h)).toEqual({ p0: 30, p1: 30 });
  });
});

describe('short deck', () => {
  it('deals only six to ace, with the CSPRNG shuffle over 36 cards', () => {
    const t = makeTable('shortdeck', ['c', 'a', 'b', 'd', 'e', 'f', 'g', 'i', 'j'], 1000, seeded(11));
    const seen = new Set<number>();
    t.start(CREATOR, 0);
    for (let now = 0; now < 400_000; now += 10_000) {
      if (now) t.tick(now);
      const h = t.state.hand!;
      const out = [...h.players.flatMap((p) => p.hole), ...h.rest, ...h.spare];
      expect(new Set(out).size).toBe(out.length);
      out.forEach((c) => seen.add(c));
      playTable(t, now);
    }
    expect([...seen].sort((a, b) => a - b)).toEqual(VARIANTS.shortdeck.deck);
  });

  it('ranks by Triton rules: flush over full house, trips over straight, A-6-7-8-9 the lowest straight', () => {
    const spots = [
      { board: 'KhKd7h9h6c', p0: 'Ah8h', p1: '7c7d', winner: 'p0' },
      { board: '6c7d8hQsKs', p0: '9cTc', p1: 'QdQh', winner: 'p1' },
      { board: '6c7d8hKsQd', p0: 'Ac9s', p1: 'QhJc', winner: 'p0' },
      { board: '6c7d8hKsQd', p0: 'Ac9s', p1: '9dTh', winner: 'p1' },
    ];
    for (const spot of spots) {
      const h = deal({ stacks: [500, 500], holes: [spot.p0, spot.p1], board: spot.board, options: { variant: 'shortdeck' } });
      checkDown(h);
      expect(h.result!.pots[0]!.winners, spot.board).toEqual([spot.winner]);
      expect(h.result!.shown).toHaveProperty(spot.winner);
    }
  });

  it('keeps the configured blinds', () => {
    const t = makeTable('shortdeck', ['c', 'a', 'b']);
    t.start(CREATOR, 0);
    const h = t.state.hand!;
    expect(h.log.map((x) => [x.action, x.to])).toEqual([['sb', 5], ['bb', 10]]);
    expect(h.ante).toBe(0);
    expect(viewFor(t.state, 'c', new Set()).you.legal).toMatchObject({ toCall: 10, minRaiseTo: 20, maxRaiseTo: 1000 });
  });
});

describe('pot limit', () => {
  const omaha = (stacks: number[], button = 0) => deal({ stacks, button, options: { variant: 'omaha' } });
  const limits = (h: HandState) => {
    const l = legal(h, h.toAct!);
    return [l.minRaiseTo, l.maxRaiseTo];
  };

  it('preflop the pot raise counts the call: 3.5 big blinds first in, then each re-raise on top', () => {
    const h = omaha([1000, 1000, 1000]);
    expect(toAct(h)).toBe('p0');
    expect(limits(h)).toEqual([20, 35]);
    expect(() => act(h, 'p0', 'raise', 36, 0)).toThrow('amount_too_big');
    expect(() => act(h, 'p0', 'allin', undefined, 0)).toThrow('amount_too_big');
    act(h, 'p0', 'raise', 35, 0);
    expect(limits(h)).toEqual([60, 115]);
    act(h, 'p1', 'raise', 115, 0);
    expect(limits(h)).toEqual([195, 380]);
    expect(() => act(h, 'p2', 'raise', 381, 0)).toThrow('amount_too_big');
    play(h, [['p2', 'call'], ['p0', 'call']]);

    expect(h.street).toBe('flop');
    expect(toAct(h)).toBe('p1');
    expect(limits(h)).toEqual([10, 345]);
    act(h, 'p1', 'bet', 100, 0);
    expect(limits(h)).toEqual([200, 645]);
    act(h, 'p2', 'raise', 300, 0);
    expect(limits(h)).toEqual([500, 885]);
    act(h, 'p0', 'allin', undefined, 0);
    expect(h.players[0]!).toMatchObject({ allIn: true, bet: 885 });
    expect(total(h)).toBe(3000);
  });

  it('the big blind’s option in a limped pot, and heads-up from the small blind', () => {
    const limped = omaha([1000, 1000, 1000]);
    play(limped, [['p0', 'call'], ['p1', 'call']]);
    expect(toAct(limped)).toBe('p2');
    expect(limits(limped)).toEqual([20, 40]);

    const hu = omaha([1000, 1000]);
    expect(toAct(hu)).toBe('p0');
    expect(limits(hu)).toEqual([20, 30]);
  });

  it('a stack smaller than the pot may go all in; the cap is the stack', () => {
    const h = omaha([25, 1000, 1000]);
    expect(limits(h)).toEqual([20, 25]);
    act(h, 'p0', 'allin', undefined, 0);
    expect(h.currentBet).toBe(25);
  });

  it('side pots count in full: the pot is every chip in the middle', () => {
    const h = omaha([20, 1000, 1000]);
    expect(limits(h)).toEqual([20, 20]);
    act(h, 'p0', 'allin', undefined, 0);
    expect(limits(h)).toEqual([30, 70]);
    act(h, 'p1', 'raise', 70, 0);
    expect(limits(h)).toEqual([120, 230]);
    act(h, 'p2', 'call', undefined, 0);
    expect(h.street).toBe('flop');
    expect(limits(h)).toEqual([10, 160]);
    act(h, 'p1', 'bet', 160, 0);
    expect(limits(h)).toEqual([320, 640]);
    act(h, 'p2', 'call', undefined, 0);
    checkDown(h);
    expect(h.result!.pots.map((p) => [p.amount, p.eligible])).toEqual([
      [60, ['p0', 'p1', 'p2']],
      [420, ['p1', 'p2']],
    ]);
    expect(Object.values(stacks(h)).reduce((x, y) => x + y)).toBe(2020);
  });

  it('a short all-in counts in the pot but does not reopen the raise', () => {
    const h = omaha([1000, 1000, 50]);
    play(h, [['p0', 'call'], ['p1', 'call'], ['p2', 'check']]);
    act(h, 'p1', 'bet', 30, 0);
    act(h, 'p2', 'allin', undefined, 0);
    expect(h.currentBet).toBe(40);
    expect(limits(h)).toEqual([70, 180]);
    act(h, 'p0', 'call', undefined, 0);
    const l = legal(h, h.toAct!);
    expect(l.canRaise).toBe(false);
  });

  it('hold’em and short deck stay no limit', () => {
    for (const variant of ['holdem', 'shortdeck'] as const) {
      const h = deal({ stacks: [1000, 1000, 1000], options: { variant } });
      expect(limits(h)).toEqual([20, 1000]);
      act(h, 'p0', 'allin', undefined, 0);
      expect(h.currentBet).toBe(1000);
    }
  });

  it('the view gives the player to act the pot-limited range', () => {
    const h = new Harness(5, 'omaha');
    const clients = ['c', 'a', 'b'].map((id) => h.connect(id));
    seatAll(h, ['c', 'a', 'b']);
    h.send('c', { t: 'start' });
    const first = clients.find((c) => c.userId === idToAct(h))!;
    expect(first.last.limit).toBe('pot-limit');
    expect(first.last.you.legal).toEqual({ canCheck: false, toCall: 10, canRaise: true, minRaiseTo: 20, maxRaiseTo: 35 });
    expect(h.send(first.userId, { t: 'act', action: 'raise', amount: 40 })).toBe('amount_too_big');
    expect(h.send(first.userId, { t: 'act', action: 'raise', amount: 35 })).toBeNull();
    expect(clients.find((c) => c.userId === idToAct(h))!.last.you.legal!.maxRaiseTo).toBe(115);
  });
});
