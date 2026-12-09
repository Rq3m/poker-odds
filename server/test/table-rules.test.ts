import { describe, expect, it } from 'vitest';
import { legal, TURN_MS, VOTE_MS } from '../src/hand.ts';
import type { Random } from '../src/random.ts';
import {
  BANK_REFILL_MS,
  createTable,
  HAND_PAUSE_MS,
  HAND_WAIT_MS,
  restore,
  Table,
  TIME_BANK_MS,
  type TableState,
} from '../src/table.ts';
import { cardCode, viewFor } from '../src/view.ts';
import { Harness, idToAct, seatAll } from './harness.ts';
import { deckFor, seeded, stacked } from './helpers.ts';

const CREATOR = 'c';

function makeTable(players: string[], chips = 1000, random: Random = seeded(1)) {
  const state = createTable({ id: 't', creatorId: CREATOR, creatorName: 'Host', smallBlind: 5, bigBlind: 10, now: 0 });
  const t = new Table(state, random);
  players.forEach((id, seat) => {
    t.join(id, id.toUpperCase());
    t.sit(id, seat, 0);
    t.issue(CREATOR, id, chips, 0);
  });
  return t;
}

const hand = (t: Table) => t.state.hand!;
const toAct = (t: Table) => hand(t).players[hand(t).toAct!]!.userId;
const dealt = (t: Table) => hand(t).players.map((p) => p.userId);
const chipsAt = (s: TableState) =>
  Object.values(s.members).reduce((sum, m) => sum + m.chips, 0) +
  (s.hand ? s.hand.players.reduce((sum, p) => sum + p.stack + p.committed - s.members[p.userId]!.chips, 0) : 0);

function finish(t: Table, now = 0, otherwise: 'fold' | 'call' = 'fold'): void {
  while (t.state.hand) {
    const h = hand(t);
    if (h.votes) t.tick(h.deadline!);
    else t.act(toAct(t), legal(h, h.toAct!).canCheck ? 'check' : otherwise, undefined, now);
  }
}

describe('run it twice at the table', () => {
  it('is offered at cash tables by default and can be switched off by the creator', () => {
    const t = makeTable(['c', 'a']);
    expect(t.state.rules).toEqual({ straddle: false, runItTwice: true });
    t.start(CREATOR, 0);
    t.act(toAct(t), 'allin', undefined, 0);
    t.act(toAct(t), 'call', undefined, 0);
    expect(hand(t).votes).toEqual({ c: null, a: null });
    expect(t.nextWake()).toBe(VOTE_MS);
    t.vote('c', true, 0);
    t.vote('a', true, 0);
    expect(t.state.lastHand!.runs).toHaveLength(2);
    expect(chipsAt(t.state)).toBe(2000);

    const off = makeTable(['c', 'a']);
    expect(() => off.setRules('a', { runItTwice: false })).toThrow('forbidden');
    expect(() => off.setRules(CREATOR, {})).toThrow('bad_value');
    expect(() => off.setRules(CREATOR, { runItTwice: 'no' })).toThrow('bad_value');
    off.setRules(CREATOR, { runItTwice: false });
    off.start(CREATOR, 0);
    off.act(toAct(off), 'allin', undefined, 0);
    off.act(toAct(off), 'call', undefined, 0);
    expect(off.state.hand).toBeNull();
    expect(off.state.lastHand!.runs).toBeNull();
  });

  it('the vote times out on the table clock and the board runs once', () => {
    const t = makeTable(['c', 'a']);
    t.start(CREATOR, 0);
    t.act(toAct(t), 'allin', undefined, 0);
    t.act(toAct(t), 'call', undefined, 0);
    expect(() => t.vote('c', 'yes', 0)).toThrow('bad_value');
    t.vote('c', true, 0);
    t.tick(VOTE_MS - 1);
    expect(t.state.hand).not.toBeNull();
    t.tick(VOTE_MS);
    expect(t.state.hand).toBeNull();
    expect(t.state.lastHand!.runs).toBeNull();
  });

  it('every client sees both boards and both halves of the pot', () => {
    const h = new Harness();
    const clients = ['c', 'a', 's'].map((id) => h.connect(id));
    seatAll(h, ['c', 'a']);
    h.send('c', { t: 'start' });
    h.send(idToAct(h), { t: 'act', action: 'allin' });
    h.send(idToAct(h), { t: 'act', action: 'call' });
    expect(clients[2]!.last.hand!.runItTwice).toEqual({ c: null, a: null });
    expect(h.send('s', { t: 'runTwice', agree: true })).toBe('not_in_hand');
    h.send('c', { t: 'runTwice', agree: true });
    expect(clients[2]!.last.hand!.runItTwice).toEqual({ c: true, a: null });
    h.send('a', { t: 'runTwice', agree: true });
    const last = clients[2]!.last.lastHand!;
    expect(last.runs).toHaveLength(2);
    expect(last.runs![0]!.board).toEqual(last.board);
    expect(last.runs!.map((r) => r.pots[0]!.amount)).toEqual([1000, 1000]);
    expect(Object.values(last.delta).reduce((a, b) => a + b, 0)).toBe(0);
  });
});

describe('straddle at the table', () => {
  it('is off by default; with it on, the player who asked posts it when left of the big blind', () => {
    const t = makeTable(['c', 'a', 'b', 'd']);
    expect(() => t.setStraddle('d', true)).toThrow('straddle_off');
    t.setRules(CREATOR, { straddle: true });
    expect(() => t.setStraddle('d', 1)).toThrow('bad_value');
    t.join('s', 'S');
    expect(() => t.setStraddle('s', true)).toThrow('not_seated');
    t.setStraddle('d', true);
    t.start(CREATOR, 0);
    expect(hand(t)).toMatchObject({ button: 0, sbSeat: 1, bbSeat: 2, straddleSeat: 3, currentBet: 20 });
    expect(toAct(t)).toBe('c');
    expect(viewFor(t.state, 'c', new Set()).seats[3]).toMatchObject({ straddle: true, bet: 20 });

    finish(t);
    t.tick(HAND_PAUSE_MS);
    expect(hand(t).straddleSeat).toBeNull();
    t.setRules(CREATOR, { straddle: false });
    expect(t.state.members.d!.straddle).toBe(false);
  });
});

describe('show or muck', () => {
  it('the winner without a showdown mucks by default and may show one card or both', () => {
    const h = new Harness();
    const clients = ['c', 'a', 'b', 's'].map((id) => h.connect(id));
    seatAll(h, ['c', 'a', 'b']);
    h.send('c', { t: 'start' });
    const hole = clients[0]!.last.you.hole!;
    h.send(idToAct(h), { t: 'act', action: 'raise', amount: 100 });
    h.send(idToAct(h), { t: 'act', action: 'fold' });
    h.send(idToAct(h), { t: 'act', action: 'fold' });
    const view = () => clients[3]!.last.lastHand!;
    expect(view()).toMatchObject({ byFold: true, shown: {} });
    expect(h.send('s', { t: 'show', cards: [0] })).toBe('not_in_hand');
    for (const bad of [[2], [0, 0], [], 'both', [0, 1, 1]]) expect(h.send('c', { t: 'show', cards: bad })).toBe('bad_value');
    expect(h.send('c', { t: 'show', cards: [1] })).toBeNull();
    expect(view().shown).toEqual({ c: { cards: [hole[1]], category: null } });
    h.send('c', { t: 'show', cards: [0] });
    expect(view().shown).toEqual({ c: { cards: hole, category: null } });
    for (const raw of clients[3]!.inbox.slice(0, -2)) for (const card of hole) expect(raw).not.toContain(`"${card}"`);
  });

  it('a loser who mucked at showdown may still show afterwards', () => {
    const t = makeTable(['c', 'a', 'b'], 1000, stacked(deckFor(['QdQs', 'JdJs', 'AdAs'], 'Kc9d6h3s2c')));
    t.start(CREATOR, 0);
    finish(t, 0, 'call');
    const last = t.state.lastHand!;
    expect(Object.keys(last.shown).sort()).toEqual(['a', 'b']);
    expect(viewFor(t.state, 'x', new Set()).lastHand!.shown.b).toEqual({ cards: ['Ad', 'As'], category: 1 });
    t.show('c', [0, 1], 0);
    expect(viewFor(t.state, 'x', new Set()).lastHand!.shown.c).toEqual({ cards: ['Qd', 'Qs'], category: 1 });
  });
});

describe('rabbit hunt', () => {
  it('only the folded player who asks sees the cards that would have come', () => {
    const h = new Harness();
    const clients = ['c', 'a', 'b', 's'].map((id) => h.connect(id));
    seatAll(h, ['c', 'a', 'b']);
    expect(h.send('a', { t: 'rabbit' })).toBe('no_hand');
    h.send('c', { t: 'start' });
    const folder = idToAct(h);
    h.send(folder, { t: 'act', action: 'fold' });
    h.send(idToAct(h), { t: 'act', action: 'fold' });
    const last = h.room.state.lastHand!;
    const winner = last.pots[0]!.winners[0]!;
    const rabbit = last.rabbit.map(cardCode);
    expect(rabbit).toHaveLength(5);
    const byId = Object.fromEntries(clients.map((c) => [c.userId, c]));
    expect(byId[folder]!.last.you).toMatchObject({ canRabbit: true, rabbit: null });
    expect(byId[winner]!.last.you.canRabbit).toBe(false);

    expect(h.send(winner, { t: 'rabbit' })).toBe('not_folded');
    expect(h.send('s', { t: 'rabbit' })).toBe('not_folded');
    expect(h.send(folder, { t: 'rabbit' })).toBeNull();
    expect(byId[folder]!.last.you.rabbit).toEqual(rabbit);
    for (const c of clients) {
      if (c.userId === folder) continue;
      expect(c.last.you.rabbit).toBeNull();
      for (const raw of c.inbox) for (const card of rabbit) expect(raw).not.toContain(`"${card}"`);
    }
  });

  it('there is nothing to hunt when the hand reached the river', () => {
    const t = makeTable(['c', 'a', 'b']);
    t.start(CREATOR, 0);
    while (hand(t).street !== 'river') {
      const h = hand(t);
      t.act(toAct(t), legal(h, h.toAct!).canCheck ? 'check' : 'call', undefined, 0);
    }
    t.act(toAct(t), 'bet', 20, 0);
    const folder = toAct(t);
    t.act(folder, 'fold', undefined, 0);
    t.act(toAct(t), 'fold', undefined, 0);
    expect(t.state.lastHand!.byFold).toBe(true);
    expect(() => t.rabbit(folder)).toThrow('no_rabbit');
  });
});

describe('spectators', () => {
  it('see the board, pot and actions but never a hole card that was not shown', () => {
    const h = new Harness(11);
    const players = ['c', 'a', 'b'];
    for (const id of players) h.connect(id);
    const s = h.connect('s');
    seatAll(h, players, 300);
    h.send('c', { t: 'start' });
    const r = seeded(4);
    for (let step = 0; step < 3000 && h.room.state.handNo < 25; step++) {
      const hd = h.room.state.hand;
      if (!hd) {
        for (const m of Object.values(h.room.state.members)) {
          if (m.seat !== null && m.chips === 0) h.send('c', { t: 'issue', userId: m.id, amount: 300 });
        }
        h.tick(h.now + HAND_PAUSE_MS);
        continue;
      }
      if (hd.votes) {
        const voter = Object.keys(hd.votes).find((id) => hd.votes![id] === null)!;
        h.send(voter, { t: 'runTwice', agree: r.int(2) === 0 });
        continue;
      }
      const l = legal(hd, hd.toAct!);
      const options = [l.canCheck ? 'check' : 'call', l.canCheck ? 'check' : 'call', 'fold', 'allin'];
      h.send(idToAct(h), { t: 'act', action: options[r.int(options.length)] });
    }
    expect(h.room.state.handNo).toBeGreaterThanOrEqual(25);

    const card = /"[2-9TJQKA][cdhs]"/;
    for (const frame of s.frames('state')) {
      const v = frame.table;
      expect(v.you).toMatchObject({ seat: null, hole: null, legal: null, rabbit: null });
      const { hand, lastHand, ...rest } = v;
      expect(JSON.stringify(rest)).not.toMatch(card);
      if (hand) expect(JSON.stringify({ ...hand, board: [] })).not.toMatch(card);
      if (lastHand) expect(JSON.stringify({ ...lastHand, board: [], shown: {}, runs: null })).not.toMatch(card);
    }
    const shownAt = s.frames('state').map((f) => f.table.lastHand).filter((l) => l && !l.byFold);
    expect(shownAt.length).toBeGreaterThan(0);
  });

  it('a player can sit down while a hand runs and is dealt in from the next one', () => {
    const t = makeTable(['c', 'a']);
    t.start(CREATOR, 0);
    t.join('b', 'B');
    expect(() => t.sit('b', 1, 0)).toThrow('seat_taken');
    t.sit('b', 5, 0);
    t.issue(CREATOR, 'b', 500, 0);
    expect(dealt(t)).toEqual(['c', 'a']);
    finish(t);
    t.tick(HAND_PAUSE_MS);
    expect(dealt(t)).toEqual(['c', 'a', 'b']);
    expect(hand(t).log.filter((a) => a.action === 'post')).toEqual([]);
  });
});

describe('creator: kick, take chips, pause', () => {
  it('kicks a player between hands: seat freed, stack removed and written in the chip log', () => {
    const t = makeTable(['c', 'a', 'b']);
    t.join('s', 'S');
    expect(() => t.kick('a', 'b', 0)).toThrow('forbidden');
    expect(() => t.kick(CREATOR, CREATOR, 0)).toThrow('bad_value');
    expect(() => t.kick(CREATOR, 'nobody', 0)).toThrow('not_a_member');
    t.kick(CREATOR, 'b', 5);
    t.kick(CREATOR, 's', 5);
    expect(t.state.seats[2]).toBeNull();
    expect(t.state.members.b).toBeUndefined();
    expect(t.state.members.s).toBeUndefined();
    expect(t.state.issued.at(-1)).toEqual({ to: 'b', amount: -1000, at: 5 });
    t.join('b', 'B');
    expect(t.state.members.b!.chips).toBe(0);
  });

  it('kicks a player in a hand: folded at once, gone with the rest of the stack when the hand ends', () => {
    const t = makeTable(['c', 'a', 'b']);
    t.start(CREATOR, 0);
    expect(toAct(t)).toBe('c');
    t.act('c', 'call', undefined, 0);
    t.kick(CREATOR, 'a', 0);
    expect(hand(t).players[1]!.folded).toBe(true);
    expect(() => t.join('a', 'A')).toThrow('kicked');
    expect(toAct(t)).toBe('b');
    t.act('b', 'check', undefined, 0);
    finish(t);
    expect(t.state.members.a).toBeUndefined();
    expect(t.state.seats[1]).toBeNull();
    expect(t.state.issued.at(-1)).toMatchObject({ to: 'a', amount: -995 });
    expect(chipsAt(t.state)).toBe(2005);
    t.join('a', 'A');
  });

  it('the kicked user is told and dropped; nobody else gets that frame', () => {
    const h = new Harness();
    const [, a, b] = ['c', 'a', 'b'].map((id) => h.connect(id));
    seatAll(h, ['c', 'a', 'b']);
    expect(h.send('c', { t: 'kick', userId: 'b' })).toBeNull();
    expect(h.room.kicked).toEqual(['b']);
    expect(b!.frames('kicked')).toHaveLength(1);
    expect(a!.frames('kicked')).toHaveLength(0);
    expect(a!.last.seats[2]).toBeNull();
  });

  it('a started tournament keeps its players: no kick of a seated player, no taking chips', () => {
    const state = createTable({
      id: 't',
      creatorId: CREATOR,
      creatorName: 'Host',
      smallBlind: 0,
      bigBlind: 0,
      now: 0,
      tournament: {
        startingStack: 1000,
        levels: [{ small: 5, big: 10, ante: 0 }],
        levelMinutes: null,
        levelHands: 10,
        lateRegLevels: 0,
      },
    });
    const t = new Table(state, seeded(1));
    for (const [seat, id] of ['c', 'a', 'b'].entries()) {
      t.join(id, id);
      t.sit(id, seat, 0);
    }
    t.kick(CREATOR, 'b', 0);
    expect(t.state.seats[2]).toBeNull();
    t.start(CREATOR, 0);
    expect(() => t.kick(CREATOR, 'a', 0)).toThrow('cash_only');
    expect(() => t.take(CREATOR, 'a', 10, 0)).toThrow('cash_only');
  });

  it('takes chips back from a stack between hands', () => {
    const t = makeTable(['c', 'a']);
    expect(() => t.take('a', 'a', 10, 0)).toThrow('forbidden');
    for (const bad of [0, -5, 2.5, '10']) expect(() => t.take(CREATOR, 'a', bad, 0)).toThrow('bad_amount');
    expect(() => t.take(CREATOR, 'a', 1001, 0)).toThrow('amount_too_big');
    t.take(CREATOR, 'a', 400, 9);
    expect(t.state.members.a!.chips).toBe(600);
    expect(t.state.issued.at(-1)).toEqual({ to: 'a', amount: -400, at: 9 });
    t.start(CREATOR, 10);
    expect(() => t.take(CREATOR, 'a', 1, 10)).toThrow('in_hand');
  });

  it('pause in a hand freezes the clock and the action; resume gives back the time that was left', () => {
    const t = makeTable(['c', 'a', 'b']);
    t.start(CREATOR, 0);
    expect(hand(t).deadline).toBe(TURN_MS);
    expect(() => t.pause('a', 10_000)).toThrow('forbidden');
    t.pause(CREATOR, 10_000);
    expect(t.nextWake()).toBeNull();
    const v = viewFor(t.state, 'c', new Set());
    expect(v.hand).toMatchObject({ deadline: null, pausedLeft: 20_000 });
    expect(v.you.legal).toBeNull();
    expect(() => t.act('c', 'call', undefined, 11_000)).toThrow('paused');
    t.tick(10 * TURN_MS);
    expect(hand(t).log).toHaveLength(2);
    t.start(CREATOR, 100_000);
    expect(hand(t).deadline).toBe(120_000);
    expect(t.nextWake()).toBe(120_000);
    t.act('c', 'call', undefined, 101_000);
    expect(hand(t).deadline).toBe(101_000 + TURN_MS);
  });
});

describe('time bank', () => {
  it('starts the bank when the turn runs out for an online player and charges what was used', () => {
    const t = makeTable(['c', 'a']);
    const online = new Set(['c', 'a']);
    t.start(CREATOR, 0);
    expect(toAct(t)).toBe('c');
    t.tick(TURN_MS, online);
    expect(hand(t).deadline).toBe(TURN_MS + TIME_BANK_MS);
    expect(hand(t).log).toHaveLength(2);
    expect(viewFor(t.state, 'a', online).hand!.timeBank).toBe(true);
    t.act('c', 'call', undefined, TURN_MS + 20_000);
    expect(t.state.members.c!.bank).toBe(TIME_BANK_MS - 20_000);
    expect(hand(t).bankFrom).toBeNull();
    expect(hand(t).deadline).toBe(TURN_MS + 20_000 + TURN_MS);
    finish(t, TURN_MS + 20_000);
    t.tick(TURN_MS + 20_000 + HAND_WAIT_MS, online);
    expect(t.state.members.c!.bank).toBe(TIME_BANK_MS - 20_000 + BANK_REFILL_MS);
    expect(viewFor(t.state, 'a', online).seats[0]!.timeBank).toBe(TIME_BANK_MS - 20_000 + BANK_REFILL_MS);
  });

  it('an empty bank ends in the usual auto-fold', () => {
    const t = makeTable(['c', 'a']);
    const online = new Set(['c', 'a']);
    t.start(CREATOR, 0);
    t.tick(TURN_MS, online);
    t.tick(TURN_MS + TIME_BANK_MS - 1, online);
    expect(t.state.hand!.log).toHaveLength(2);
    t.tick(TURN_MS + TIME_BANK_MS, online);
    expect(t.state.lastHand!.byFold).toBe(true);
    expect(t.state.members.c).toMatchObject({ bank: 0, missed: 1 });
  });

  it('a pause in the bank does not eat it', () => {
    const t = makeTable(['c', 'a']);
    const online = new Set(['c', 'a']);
    t.start(CREATOR, 0);
    t.tick(TURN_MS, online);
    t.pause(CREATOR, TURN_MS + 10_000);
    t.start(CREATOR, TURN_MS + 50_000);
    t.act('c', 'call', undefined, TURN_MS + 55_000);
    expect(t.state.members.c!.bank).toBe(TIME_BANK_MS - 15_000);
  });
});

describe('disconnect and sitting out', () => {
  it('a disconnected player gets no time bank: auto check or fold at 30 s, the seat is kept', () => {
    const h = new Harness();
    const [, a] = ['c', 'a', 'b'].map((id) => h.connect(id));
    seatAll(h, ['c', 'a', 'b']);
    h.send('c', { t: 'start' });
    h.drop('c');
    h.tick(TURN_MS);
    expect(h.room.state.hand!.log.at(-1)).toMatchObject({ seat: 0, action: 'fold', auto: true });
    expect(h.room.state.seats[0]).toBe('c');
    expect(a!.last.seats[0]).toMatchObject({ userId: 'c', online: false, folded: true });
  });

  it('two missed turns sit the player out; the seat is kept and skipped until they sit back in', () => {
    const t = makeTable(['c', 'a', 'b']);
    t.start(CREATOR, 0);
    t.tick(TURN_MS);
    finish(t, TURN_MS);
    let now = TURN_MS + HAND_PAUSE_MS;
    t.tick(now);
    expect(toAct(t)).toBe('a');
    t.act('a', 'call', undefined, now);
    t.act('b', 'call', undefined, now);
    t.tick(now + TURN_MS);
    expect(t.state.members.c).toMatchObject({ sittingOut: true, seat: 0 });
    finish(t, now + TURN_MS);
    now += TURN_MS + HAND_PAUSE_MS;
    t.tick(now);
    expect(dealt(t)).toEqual(['a', 'b']);
    expect(viewFor(t.state, 'a', new Set()).seats[0]).toMatchObject({ sittingOut: true, owesBlind: true, inHand: false });
  });

  it('back from sitting out: one big blind is posted in the first hand back, unless the player is in a blind', () => {
    const t = makeTable(['c', 'a', 'b', 'd']);
    t.start(CREATOR, 0);
    expect(hand(t)).toMatchObject({ button: 0, sbSeat: 1, bbSeat: 2 });
    t.sitOut('b', 0);
    expect(t.state.members.b!.owes).toBe(false);
    finish(t);
    t.tick(HAND_PAUSE_MS);
    expect(dealt(t)).toEqual(['c', 'a', 'd']);
    expect(t.state.members.b!.owes).toBe(true);
    t.sitIn('b', HAND_PAUSE_MS);
    finish(t, HAND_PAUSE_MS);
    t.tick(2 * HAND_PAUSE_MS);
    expect(hand(t)).toMatchObject({ button: 2, sbSeat: 3, bbSeat: 0 });
    expect(hand(t).log.at(-1)).toEqual({ seat: 2, street: 'preflop', action: 'post', to: 10 });
    expect(t.state.members.b!.owes).toBe(false);
    expect(toAct(t)).toBe('a');
    t.act('a', 'call', undefined, 2 * HAND_PAUSE_MS);
    expect(legal(hand(t), 2)).toMatchObject({ canCheck: true });

    const blindAnyway = makeTable(['c', 'a', 'b']);
    blindAnyway.state.members.a!.owes = true;
    blindAnyway.start(CREATOR, 0);
    expect(hand(blindAnyway).sbSeat).toBe(1);
    expect(hand(blindAnyway).log.map((x) => x.action)).toEqual(['sb', 'bb']);
  });
});

describe('telegram «your turn»', () => {
  it('is due when the player to act has no visible app, at most once per three minutes', () => {
    const t = makeTable(['c', 'a', 'b']);
    t.start(CREATOR, 0);
    expect(t.turnNotice(new Set(['c']), 0)).toBeNull();
    expect(t.turnNotice(new Set(['a', 'b']), 0)).toBe('c');
    expect(t.turnNotice(new Set(), 1000)).toBeNull();
    t.act('c', 'call', undefined, 1000);
    expect(t.turnNotice(new Set(), 1000)).toBe('a');
    t.act('a', 'call', undefined, 2000);
    t.act('b', 'check', undefined, 2000);
    expect(toAct(t)).toBe('a');
    expect(t.turnNotice(new Set(), 2000)).toBeNull();
    t.act('a', 'check', undefined, 2000);
    t.act('b', 'check', undefined, 2000);
    expect(toAct(t)).toBe('c');
    expect(t.turnNotice(new Set(), 180_000 - 1)).toBeNull();
    expect(t.turnNotice(new Set(), 180_000)).toBe('c');
    t.pause(CREATOR, 400_000);
    expect(t.turnNotice(new Set(), 400_000)).toBeNull();
  });
});

describe('group link', () => {
  it('only the creator sets it, only to a t.me link, null removes it', () => {
    const h = new Harness();
    const a = h.connect('a');
    h.connect('c');
    expect(h.send('a', { t: 'group', link: 'https://t.me/+AbC' })).toBe('forbidden');
    for (const bad of ['http://t.me/x', 'https://evil.com/x', 'https://t.me/', 'https://t.me/a b', 5]) {
      expect(h.send('c', { t: 'group', link: bad })).toBe('bad_link');
    }
    expect(h.send('c', { t: 'group', link: 'https://t.me/+AbC_d-9' })).toBeNull();
    expect(a.last.groupLink).toBe('https://t.me/+AbC_d-9');
    h.send('c', { t: 'group', link: null });
    expect(a.last.groupLink).toBeNull();
    h.send('c', { t: 'rules', straddle: true });
    expect(a.last.rules).toEqual({ straddle: true, runItTwice: true });
  });
});

describe('tables saved by the previous server', () => {
  it('get the new fields with their defaults and keep playing', () => {
    const t = makeTable(['c', 'a']);
    t.start(CREATOR, 0);
    const old = JSON.parse(JSON.stringify(t.state));
    for (const k of ['rules', 'groupLink', 'chat', 'notified']) delete old[k];
    for (const m of Object.values(old.members) as Record<string, unknown>[]) {
      for (const k of ['bank', 'owes', 'straddle', 'kicked']) delete m[k];
    }
    for (const k of ['straddleSeat', 'spare', 'aggressor', 'bankFrom', 'pausedAt', 'offerTwice', 'votes']) delete old.hand[k];
    const back = new Table(restore(old), seeded(2));
    expect(back.state.rules).toEqual({ straddle: false, runItTwice: true });
    expect(back.state.members.c).toMatchObject({ bank: TIME_BANK_MS, owes: false, straddle: false, kicked: false });
    back.act(toAct(back), 'allin', undefined, 0);
    back.act(toAct(back), 'call', undefined, 0);
    expect(back.state.lastHand!.runs).toBeNull();
    expect(viewFor(back.state, 'c', new Set()).lastHand!.board).toHaveLength(5);
  });
});

describe('the pause between hands', () => {
  const showdown = () => {
    const t = makeTable(['c', 'a', 'b'], 1000, stacked(deckFor(['QdQs', 'JdJs', 'AdAs'], 'Kc9d6h3s2c')));
    t.start(CREATOR, 0);
    finish(t, 1000, 'call');
    return t;
  };
  const everyone = new Set(['c', 'a', 'b']);

  it('is 10 s, and up to 15 s while someone may still show or muck', () => {
    expect(HAND_PAUSE_MS).toBe(10_000);
    expect(HAND_WAIT_MS).toBe(15_000);
    const t = showdown();
    expect(t.state.nextHandAt).toBe(11_000);
    expect(t.state.waitUntil).toBe(16_000);
    expect(t.nextWake(1000)).toBe(11_000);
  });

  it('waits past 10 s for a loser who mucked at showdown, but not for the players who showed', () => {
    const t = showdown();
    expect(t.state.lastHand!.deciding).toEqual(['c']);
    t.tick(11_000, everyone);
    expect(t.state.hand).toBeNull();
    expect(t.nextWake(11_000)).toBe(16_000);
    t.tick(15_999, everyone);
    expect(t.state.hand).toBeNull();
    t.tick(16_000, everyone);
    expect(t.state.hand!.id).toBe(2);
    expect(t.state.waitUntil).toBeNull();
  });

  it('deals as soon as the last one decides after 10 s, with muck or show', () => {
    const t = showdown();
    t.tick(11_000, everyone);
    t.muck('c', 12_500, everyone);
    expect(t.state.hand!.id).toBe(2);

    const u = showdown();
    u.tick(11_000, everyone);
    u.show('c', [1], 13_000, everyone);
    expect(u.state.hand!.id).toBe(2);
  });

  it('a choice made early does not shorten the 10 s', () => {
    const t = showdown();
    t.muck('c', 2000, everyone);
    expect(t.state.lastHand!.deciding).toEqual([]);
    expect(t.state.hand).toBeNull();
    t.tick(10_999, everyone);
    expect(t.state.hand).toBeNull();
    t.tick(11_000, everyone);
    expect(t.state.hand!.id).toBe(2);
  });

  it('waits for the winner of an uncontested pot, not for those who folded', () => {
    const t = makeTable(['c', 'a', 'b']);
    t.start(CREATOR, 0);
    t.act(toAct(t), 'fold', undefined, 0);
    t.act(toAct(t), 'fold', undefined, 0);
    const winner = t.state.lastHand!.pots[0]!.winners[0]!;
    expect(t.state.lastHand!.deciding).toEqual([winner]);
    t.tick(HAND_PAUSE_MS, everyone);
    expect(t.state.hand).toBeNull();
    t.muck(winner, HAND_PAUSE_MS + 1, everyone);
    expect(t.state.hand!.id).toBe(2);
  });

  it('does not wait for a player who is not connected', () => {
    const t = showdown();
    t.tick(11_000, new Set(['a', 'b']));
    expect(t.state.hand!.id).toBe(2);
  });

  it('nobody decides after an all-in showdown: every hand is face up', () => {
    const t = makeTable(['c', 'a'], 1000, stacked(deckFor(['QdQs', 'AdAs'], 'Kc9d6h3s2c')));
    t.setRules(CREATOR, { runItTwice: false });
    t.start(CREATOR, 0);
    t.act(toAct(t), 'allin', undefined, 0);
    t.act(toAct(t), 'call', undefined, 0);
    expect(Object.keys(t.state.lastHand!.shown).sort()).toEqual(['a', 'c']);
    expect(t.state.lastHand!.deciding).toEqual([]);
  });

  it('muck needs a last hand the player was dealt into and changes nothing for others', () => {
    const t = makeTable(['c', 'a', 'b']);
    t.join('s', 'S');
    expect(() => t.muck('c', 0)).toThrow('no_hand');
    t.start(CREATOR, 0);
    finish(t);
    expect(() => t.muck('s', 0)).toThrow('not_in_hand');
    const before = [...t.state.lastHand!.deciding];
    const folded = t.state.lastHand!.folded[0]!;
    t.muck(folded, 0);
    expect(t.state.lastHand!.deciding).toEqual(before);
  });

  it('the view tells who is still deciding, among those online, and until when', () => {
    const t = showdown();
    t.tick(11_000, everyone);
    const v = viewFor(t.state, 'a', everyone);
    expect(v.nextHandAt).toBe(11_000);
    expect(v.waitUntil).toBe(16_000);
    expect(v.lastHand!.deciding).toEqual(['c']);
    const away = viewFor(t.state, 'a', new Set(['a', 'b']));
    expect(away.lastHand!.deciding).toEqual([]);
    expect(away.waitUntil).toBeNull();
  });

  it('over the socket: muck is a frame, and the wait ends with it', () => {
    const h = new Harness();
    h.connect('c');
    h.connect('a');
    seatAll(h, ['c', 'a']);
    h.send('c', { t: 'start' });
    h.send(idToAct(h), { t: 'act', action: 'fold' });
    const winner = h.room.state.lastHand!.pots[0]!.winners[0]!;
    h.tick(h.now + HAND_PAUSE_MS);
    expect(h.room.state.hand).toBeNull();
    expect(h.send(winner, { t: 'muck' })).toBeNull();
    expect(h.room.state.hand!.id).toBe(2);
  });

  it('a resume after a pause deals at once, without waiting', () => {
    const t = showdown();
    t.pause(CREATOR, 2000);
    t.start(CREATOR, 3000);
    expect(t.state.hand!.id).toBe(2);
  });
});
