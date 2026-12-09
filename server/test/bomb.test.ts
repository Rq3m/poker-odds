import { describe, expect, it } from 'vitest';
import type { Variant } from '../../src/engine/variants.ts';
import { legal, type HandState } from '../src/hand.ts';
import type { Random } from '../src/random.ts';
import { createTable, HAND_PAUSE_MS, Table } from '../src/table.ts';
import { viewFor } from '../src/view.ts';
import { Harness, idToAct, seatAll } from './harness.ts';
import { deckFor, seeded, stacked } from './helpers.ts';

const CREATOR = 'c';

function makeTable(stacks: Record<string, number>, random: Random = seeded(1), variant: Variant = 'holdem') {
  const state = createTable({ id: 't', creatorId: CREATOR, creatorName: 'Host', variant, smallBlind: 5, bigBlind: 10, now: 0 });
  const t = new Table(state, random);
  Object.entries(stacks).forEach(([id, chips], seat) => {
    t.join(id, id.toUpperCase());
    t.sit(id, seat, 0);
    t.issue(CREATOR, id, chips, 0);
  });
  return t;
}

const hand = (t: Table): HandState => t.state.hand!;
const toAct = (t: Table) => hand(t).players[hand(t).toAct!]!.userId;
const chips = (t: Table) => Object.fromEntries(Object.values(t.state.members).map((m) => [m.id, m.chips]));
const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
const bombIn = (t: Table) => viewFor(t.state, 'x', new Set()).bomb.handsLeft;

function checkDown(t: Table): void {
  while (t.state.hand) {
    const h = hand(t);
    if (h.votes) t.tick(h.deadline!);
    else t.act(toAct(t), legal(h, h.toAct!).canCheck ? 'check' : 'call', undefined, 0);
  }
}

function next(t: Table): HandState {
  checkDown(t);
  t.tick(t.state.nextHandAt!);
  return hand(t);
}

describe('bomb pot settings', () => {
  it('only the creator sets them, with whole numbers in range', () => {
    const t = makeTable({ c: 1000, a: 1000 });
    expect(t.state.bomb).toEqual({ every: null, blinds: 2, marked: false, dealt: 0 });
    expect(() => t.setBomb('a', { next: true })).toThrow('forbidden');
    for (const bad of [{}, { next: 1 }, { every: 0 }, { every: 101 }, { every: 2.5 }, { blinds: 0 }, { blinds: 21 }, { blinds: null }]) {
      expect(() => t.setBomb(CREATOR, bad), JSON.stringify(bad)).toThrow('bad_value');
    }
    t.setBomb(CREATOR, { every: 5, blinds: 3 });
    expect(viewFor(t.state, 'a', new Set()).bomb).toEqual({ every: 5, blinds: 3, marked: false, handsLeft: 4 });
    t.setBomb(CREATOR, { every: null });
    expect(viewFor(t.state, 'a', new Set()).bomb).toEqual({ every: null, blinds: 3, marked: false, handsLeft: null });
  });

  it('is a cash-table thing', () => {
    const state = createTable({
      id: 't',
      creatorId: CREATOR,
      creatorName: 'Host',
      smallBlind: 0,
      bigBlind: 0,
      now: 0,
      tournament: { startingStack: 1000, levels: [{ small: 5, big: 10, ante: 0 }], levelMinutes: null, levelHands: 10, lateRegLevels: 0 },
    });
    const t = new Table(state, seeded(1));
    expect(() => t.setBomb(CREATOR, { next: true })).toThrow('cash_only');
    expect(viewFor(state, CREATOR, new Set()).bomb.handsLeft).toBeNull();
  });
});

describe('bomb pot hand', () => {
  it('everyone puts in the agreed amount, no blinds, no preflop: the hand opens on the flop left of the button', () => {
    const t = makeTable({ c: 1000, a: 1000, b: 1000 });
    t.setBomb(CREATOR, { next: true });
    expect(bombIn(t)).toBe(0);
    t.start(CREATOR, 0);
    const h = hand(t);
    expect(h).toMatchObject({ bomb: 20, street: 'flop', currentBet: 0, lastRaise: 10, straddleSeat: null });
    expect(h.board).toHaveLength(3);
    expect(h.log).toEqual([
      { seat: 0, street: 'preflop', action: 'bomb', to: 20 },
      { seat: 1, street: 'preflop', action: 'bomb', to: 20 },
      { seat: 2, street: 'preflop', action: 'bomb', to: 20 },
    ]);
    expect(h.players.map((p) => [p.stack, p.bet, p.committed])).toEqual([
      [980, 0, 20],
      [980, 0, 20],
      [980, 0, 20],
    ]);
    expect(toAct(t)).toBe('a');
    expect(legal(h, h.toAct!)).toEqual({ canCheck: true, toCall: 0, canRaise: true, minRaiseTo: 10, maxRaiseTo: 980 });
    const view = viewFor(t.state, 'x', new Set());
    expect(view.hand).toMatchObject({ bomb: 20, street: 'flop', pot: 60, currentBet: 0 });
    expect(view.hand!.board).toHaveLength(3);
    expect(view.bomb).toEqual({ every: null, blinds: 2, marked: false, handsLeft: null });

    t.act('a', 'bet', 40, 0);
    t.act('b', 'fold', undefined, 0);
    t.act('c', 'call', undefined, 0);
    expect(hand(t).street).toBe('turn');
    checkDown(t);
    expect(sum(chips(t))).toBe(3000);
    expect(t.state.lastHand!.pots[0]!.amount).toBe(140);

    t.tick(HAND_PAUSE_MS);
    expect(hand(t)).toMatchObject({ bomb: null, street: 'preflop', board: [] });
    expect(hand(t).log.map((x) => x.action)).toEqual(['sb', 'bb']);
  });

  it('every Nth hand by the table setting; a marked hand restarts the count', () => {
    const t = makeTable({ c: 5000, a: 5000, b: 5000 });
    t.setBomb(CREATOR, { every: 3, blinds: 5 });
    expect(bombIn(t)).toBe(2);
    t.start(CREATOR, 0);
    expect(hand(t).bomb).toBeNull();
    expect(bombIn(t)).toBe(1);
    expect(next(t).bomb).toBeNull();
    expect(bombIn(t)).toBe(0);
    expect(next(t).bomb).toBe(50);
    expect(hand(t).players.every((p) => p.committed === 50)).toBe(true);
    expect(bombIn(t)).toBe(2);
    expect(next(t).bomb).toBeNull();
    t.setBomb(CREATOR, { next: true });
    expect(viewFor(t.state, 'x', new Set()).bomb).toMatchObject({ marked: true, handsLeft: 0 });
    expect(next(t).bomb).toBe(50);
    expect(bombIn(t)).toBe(2);
    expect(next(t).bomb).toBeNull();
    expect(next(t).bomb).toBeNull();
    expect(next(t).bomb).toBe(50);
    expect(sum(chips(t))).toBe(15000);
  });

  it('a stack short of the amount goes all in for what it has; the others play a side pot', () => {
    const deck = deckFor(['8cTd', 'KsKh', 'AsAh'], 'Ad7c2d9h3s');
    const t = makeTable({ c: 1000, a: 1000, b: 15 }, stacked(deck));
    t.setBomb(CREATOR, { next: true });
    t.start(CREATOR, 0);
    const h = hand(t);
    expect(h.players.map((p) => [p.userId, p.committed, p.allIn])).toEqual([
      ['c', 20, false],
      ['a', 20, false],
      ['b', 15, true],
    ]);
    expect(h.log.map((x) => x.to)).toEqual([20, 20, 15]);
    expect(h.votes).toBeNull();
    expect(toAct(t)).toBe('a');
    t.act('a', 'bet', 100, 0);
    t.act('c', 'call', undefined, 0);
    checkDown(t);
    const last = t.state.lastHand!;
    expect(last.pots).toEqual([
      { amount: 45, eligible: ['c', 'a', 'b'], winners: ['b'] },
      { amount: 210, eligible: ['c', 'a'], winners: ['a'] },
    ]);
    expect(last.delta).toEqual({ c: -120, a: 90, b: 30 });
    expect(Object.keys(last.shown).sort()).toEqual(['a', 'b', 'c']);
  });

  it('when nobody can bet after the bomb the rest runs out, twice if everyone agrees', () => {
    const t = makeTable({ c: 1000, a: 12 });
    t.setBomb(CREATOR, { next: true });
    t.start(CREATOR, 0);
    const h = hand(t);
    expect(h.toAct).toBeNull();
    expect(h.board).toHaveLength(3);
    expect(h.votes).toEqual({ c: null, a: null });
    t.vote('c', true, 0);
    t.vote('a', true, 0);
    const last = t.state.lastHand!;
    expect(last.runs).toHaveLength(2);
    expect(last.runs![0]!.board.slice(0, 3)).toEqual(last.runs![1]!.board.slice(0, 3));
    expect(last.pots.map((p) => [p.amount, p.eligible])).toEqual([
      [24, ['c', 'a']],
      [8, ['c']],
    ]);
    expect(sum(chips(t))).toBe(1012);
  });

  it('heads-up the player out of position acts first; in Omaha the bet is capped at the pot', () => {
    const t = makeTable({ c: 1000, a: 1000 }, seeded(4), 'omaha');
    t.setBomb(CREATOR, { next: true, blinds: 3 });
    t.start(CREATOR, 0);
    const h = hand(t);
    expect(h.players.map((p) => p.hole.length)).toEqual([4, 4]);
    expect(toAct(t)).toBe('a');
    expect(legal(h, h.toAct!)).toMatchObject({ minRaiseTo: 10, maxRaiseTo: 60 });
    expect(() => t.act('a', 'bet', 61, 0)).toThrow('amount_too_big');
    t.act('a', 'bet', 60, 0);
    expect(legal(h, h.toAct!)).toMatchObject({ minRaiseTo: 120, maxRaiseTo: 240 });
  });
});

describe('bomb pot over the socket', () => {
  it('the creator marks the next hand; every client sees the bomb and the flop', () => {
    const h = new Harness();
    const clients = ['c', 'a', 'b', 's'].map((id) => h.connect(id));
    seatAll(h, ['c', 'a', 'b']);
    expect(h.send('a', { t: 'bomb', next: true })).toBe('forbidden');
    expect(h.send('c', { t: 'bomb', blinds: 'two' })).toBe('bad_value');
    expect(h.send('c', { t: 'bomb', next: true, blinds: 4 })).toBeNull();
    expect(clients[3]!.last.bomb).toEqual({ every: null, blinds: 4, marked: true, handsLeft: 0 });
    h.send('c', { t: 'start' });
    const view = clients[3]!.last;
    expect(view.hand).toMatchObject({ bomb: 40, street: 'flop', pot: 120 });
    expect(view.hand!.board).toHaveLength(3);
    expect(view.hand!.actions.map((x) => x.action)).toEqual(['bomb', 'bomb', 'bomb']);
    expect(view.seats.slice(0, 3).map((s) => [s!.chips, s!.bet])).toEqual([
      [960, 0],
      [960, 0],
      [960, 0],
    ]);
    const first = clients.find((c) => c.userId === idToAct(h))!;
    expect(first.last.you.legal).toMatchObject({ canCheck: true, toCall: 0 });
  });
});
