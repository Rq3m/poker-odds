import { describe, expect, it } from 'vitest';
import type { Card } from '../../src/engine/cards.ts';
import { act, legal, potTotal, startHand, TURN_MS, type ActionKind } from '../src/hand.ts';
import type { Random } from '../src/random.ts';
import { Room, type Peer } from '../src/room.ts';
import { createTable, HAND_PAUSE_MS, HAND_WAIT_MS, Table, type TableState } from '../src/table.ts';
import { parseTournament, placesFor, presetLevels, roundChips, type TournamentConfig } from '../src/tournament.ts';
import type { TableView } from '../src/view.ts';
import { deckFor, seeded, seats } from './helpers.ts';

const CREATOR = 'c';

function rigged(decks: readonly Card[][], fallback = 1): Random {
  const queue: number[] = [];
  for (const target of decks) {
    const deck = Array.from({ length: 52 }, (_, i) => i);
    for (let i = 51; i > 0; i--) {
      const j = deck.indexOf(target[i]!);
      queue.push(j);
      [deck[i], deck[j]] = [deck[j]!, deck[i]!];
    }
  }
  const rest = seeded(fallback);
  return { int: (n) => (queue.length ? queue.shift()! : rest.int(n)) };
}

const config = (o: Partial<TournamentConfig> & Record<string, unknown> = {}): TournamentConfig =>
  parseTournament({ startingStack: 1000, levels: [{ small: 10, big: 20 }, { small: 20, big: 40 }, { small: 50, big: 100 }], levelHands: 100, ...o });

function makeTournament(players: string[], cfg: TournamentConfig = config(), random: Random = seeded(1)) {
  const state = createTable({
    id: 't',
    creatorId: CREATOR,
    creatorName: 'Host',
    smallBlind: 1,
    bigBlind: 2,
    now: 0,
    tournament: cfg,
  });
  const t = new Table(state, random);
  players.forEach((id, seat) => {
    t.join(id, id.toUpperCase());
    t.sit(id, seat, 0);
  });
  return t;
}

const hand = (t: Table) => t.state.hand!;
const toAct = (t: Table) => hand(t).players[hand(t).toAct!]!.userId;
const chipsInPlay = (s: TableState): number =>
  Object.values(s.members).reduce((sum, m) => {
    const p = s.hand?.players.find((q) => q.userId === m.id);
    return sum + (p ? p.stack + p.committed : m.chips);
  }, 0);

describe('tournament settings', () => {
  it('presets: the base schedule at 1500, scaled to other stacks with round numbers', () => {
    const base = parseTournament({ preset: 'normal' });
    expect(base.startingStack).toBe(1500);
    expect(base.levelMinutes).toBe(10);
    expect(base.levelHands).toBeNull();
    expect(base.lateRegLevels).toBe(0);
    expect(base.levels.slice(0, 6)).toEqual([
      { small: 10, big: 20, ante: 0 },
      { small: 15, big: 30, ante: 0 },
      { small: 25, big: 50, ante: 0 },
      { small: 50, big: 100, ante: 0 },
      { small: 75, big: 150, ante: 0 },
      { small: 100, big: 200, ante: 25 },
    ]);
    expect(parseTournament({ preset: 'fast' }).levelMinutes).toBe(5);
    expect(parseTournament({ preset: 'long' }).levelMinutes).toBe(15);
    expect(parseTournament({ preset: 'fast', levelHands: 8 })).toMatchObject({ levelMinutes: null, levelHands: 8 });

    expect(presetLevels(3000)[0]).toEqual({ small: 20, big: 40, ante: 0 });
    expect(presetLevels(10_000)[0]).toEqual({ small: 60, big: 120, ante: 0 });
    for (const stack of [1, 7, 100, 1000, 1500, 2500, 10_000, 123_456, 10_000_000]) {
      const levels = presetLevels(stack);
      expect(levels.length).toBeGreaterThan(0);
      levels.forEach((l, i) => {
        expect(l.small).toBeGreaterThanOrEqual(1);
        expect(l.small).toBeLessThanOrEqual(l.big);
        expect(l.ante).toBeLessThanOrEqual(l.big);
        expect(l.big).toBeLessThanOrEqual(1_000_000);
        if (i > 0) expect(l.big).toBeGreaterThanOrEqual(levels[i - 1]!.big);
      });
    }
    expect([1, 12, 15, 74, 75, 333, 1000, 1999].map(roundChips)).toEqual([1, 12, 15, 75, 75, 300, 1000, 2000]);
  });

  it('custom schedule by minutes or by hands, late registration, and bad input', () => {
    const c = parseTournament({
      startingStack: 5000,
      levels: [{ small: 25, big: 50 }, { small: 50, big: 100, ante: 10 }],
      levelMinutes: 7,
      lateRegLevels: 2,
    });
    expect(c).toEqual({
      startingStack: 5000,
      levels: [
        { small: 25, big: 50, ante: 0 },
        { small: 50, big: 100, ante: 10 },
      ],
      levelMinutes: 7,
      levelHands: null,
      lateRegLevels: 2,
    });
    const bad = [
      null,
      'normal',
      { preset: 'turbo' },
      { preset: 'normal', levels: [{ small: 1, big: 2 }] },
      { levels: [{ small: 1, big: 2 }] },
      { levels: [], levelHands: 5 },
      { levels: [{ small: 3, big: 2 }], levelHands: 5 },
      { levels: [{ small: 1, big: 2, ante: 3 }], levelHands: 5 },
      { levels: [{ small: 1, big: 2 }], levelHands: 5, levelMinutes: 5 },
      { levels: [{ small: 1, big: 2 }], levelMinutes: 0 },
      { levels: [{ small: 1, big: 2 }], levelHands: 1.5 },
      { levels: [{ small: 1, big: 2 }], levelHands: 5, lateRegLevels: 2 },
      { preset: 'normal', startingStack: 0 },
      { preset: 'normal', startingStack: 20_000_000 },
    ];
    for (const x of bad) expect(() => parseTournament(x), JSON.stringify(x)).toThrow('bad_tournament');
  });

  it('places for one hand: more chips at the start of the hand finish higher, equal stacks share', () => {
    const p = placesFor(
      [
        { userId: 'a', start: 500 },
        { userId: 'b', start: 900 },
        { userId: 'c', start: 500 },
        { userId: 'd', start: 100 },
      ],
      3,
    );
    expect(Object.fromEntries(p)).toEqual({ b: 4, a: 5, c: 5, d: 7 });
  });
});

describe('registration and start', () => {
  it('sitting registers, leaving unregisters, start gives everyone the same stack', () => {
    const t = makeTournament(['c', 'a', 'b']);
    expect(t.state.smallBlind).toBe(10);
    expect(t.state.bigBlind).toBe(20);
    t.leave('b', 0);
    expect(t.state.seats[2]).toBeNull();
    expect(() => t.start('a', 0)).toThrow('forbidden');
    t.start(CREATOR, 0);
    expect(t.tournament!.status).toBe('running');
    expect(t.tournament!.entrants).toEqual(['c', 'a']);
    expect(hand(t).players.map((p) => p.start)).toEqual([1000, 1000]);
    expect(t.state.members.b!.chips).toBe(0);
    t.join('d', 'D');
    expect(() => t.sit('d', 5, 0)).toThrow('registration_closed');
    expect(() => t.sit('b', 5, 0)).toThrow('registration_closed');
  });

  it('cannot start with fewer than two players', () => {
    const t = makeTournament(['c']);
    expect(() => t.start(CREATOR, 0)).toThrow('not_enough_players');
    expect(t.tournament!.status).toBe('registering');
    expect(t.state.hand).toBeNull();
  });

  it('no chip issuing, no blind changes and no rebuys in tournament mode', () => {
    const t = makeTournament(['c', 'a']);
    expect(() => t.issue(CREATOR, 'a', 100, 0)).toThrow('cash_only');
    expect(() => t.setBlinds(CREATOR, 50, 100)).toThrow('cash_only');
    t.start(CREATOR, 0);
    expect(() => t.issue(CREATOR, 'a', 100, 0)).toThrow('cash_only');
    expect(() => t.issue(CREATOR, CREATOR, 100, 0)).toThrow('cash_only');
    expect(t.state.issued).toEqual([]);
  });

  it('late registration: open for the first levels, the latecomer gets the starting stack from the next hand', () => {
    const t = makeTournament(['c', 'a'], config({ levelHands: 1, lateRegLevels: 2 }));
    t.start(CREATOR, 0);
    t.join('d', 'D');
    t.sit('d', 4, 0);
    expect(t.state.members.d!.chips).toBe(1000);
    expect(t.tournament!.entrants).toEqual(['c', 'a', 'd']);
    expect(hand(t).players.map((p) => p.userId)).toEqual(['c', 'a']);
    t.act(toAct(t), 'fold', undefined, 0);
    t.tick(HAND_PAUSE_MS);
    expect(t.tournament!.level).toBe(1);
    expect(hand(t).players.map((p) => p.userId)).toEqual(['c', 'a', 'd']);
    t.join('e', 'E');
    t.sit('e', 5, 0);
    while (t.state.hand) t.act(toAct(t), 'fold', undefined, HAND_PAUSE_MS);
    t.tick(2 * HAND_PAUSE_MS);
    expect(t.tournament!.level).toBe(2);
    t.join('f', 'F');
    expect(() => t.sit('f', 6, 0)).toThrow('registration_closed');
  });
});

describe('between tournament hands', () => {
  it('the same pause as at a cash table: 10 s, longer only while a player may still show, at most 15 s', () => {
    const t = makeTournament(['c', 'a'], config({ levelHands: undefined, levelMinutes: 10 }));
    const online = new Set(['c', 'a']);
    t.start(CREATOR, 0);
    t.act(toAct(t), 'fold', undefined, 1000);
    expect(t.state.nextHandAt).toBe(1000 + HAND_PAUSE_MS);
    expect(t.state.lastHand!.deciding).toHaveLength(1);
    t.tick(1000 + HAND_PAUSE_MS, online);
    expect(t.state.hand).toBeNull();
    expect(t.tournament!.levelEndsAt).toBe(600_000);
    t.tick(1000 + HAND_WAIT_MS, online);
    expect(hand(t).id).toBe(2);
  });
});

describe('blind levels', () => {
  it('by time: the alarm raises the level, a hand in progress keeps its blinds, the next hand uses the new ones', () => {
    const t = makeTournament(['c', 'a', 'b'], config({ levelHands: undefined, levelMinutes: 10 }));
    t.start(CREATOR, 0);
    expect(t.tournament!.levelEndsAt).toBe(600_000);
    expect(t.nextWake()).toBe(TURN_MS);
    t.act(toAct(t), 'call', undefined, 590_000);
    expect(t.nextWake()).toBe(600_000);
    t.tick(600_000);
    expect(t.tournament!.level).toBe(1);
    expect(t.tournament!.levelEndsAt).toBe(1_200_000);
    expect(t.state.bigBlind).toBe(40);
    expect(hand(t).bigBlind).toBe(20);
    expect(hand(t).currentBet).toBe(20);
    expect(legal(hand(t), hand(t).toAct!).minRaiseTo).toBe(40);
    while (t.state.hand) t.act(toAct(t), 'fold', undefined, 600_000);
    t.tick(600_000 + HAND_PAUSE_MS);
    expect(hand(t).bigBlind).toBe(40);
    expect(hand(t).currentBet).toBe(40);
  });

  it('by time: a late alarm catches up several levels and the last level stays', () => {
    const t = makeTournament(['c', 'a'], config({ levelHands: undefined, levelMinutes: 1 }));
    t.start(CREATOR, 0);
    t.act(toAct(t), 'fold', undefined, 0);
    t.tick(150_000);
    expect(t.tournament!.level).toBe(2);
    expect(t.tournament!.levelEndsAt).toBeNull();
    expect(hand(t).bigBlind).toBe(100);
    t.tick(10_000_000);
    expect(t.tournament!.level).toBe(2);
  });

  it('pause stops the level clock and start resumes it', () => {
    const t = makeTournament(['c', 'a'], config({ levelHands: undefined, levelMinutes: 10 }));
    t.start(CREATOR, 0);
    t.act(toAct(t), 'fold', undefined, 100_000);
    t.pause(CREATOR, 100_000);
    expect(t.tournament!.levelEndsAt).toBeNull();
    expect(t.tournament!.levelLeftMs).toBe(500_000);
    expect(t.nextWake()).toBeNull();
    t.tick(2_000_000);
    expect(t.tournament!.level).toBe(0);
    expect(t.state.hand).toBeNull();
    t.start(CREATOR, 2_000_000);
    expect(t.tournament!.levelEndsAt).toBe(2_500_000);
    expect(t.state.hand).not.toBeNull();
  });

  it('by hands: the level goes up after the given number of hands', () => {
    const t = makeTournament(['c', 'a'], config({ levelHands: 2 }));
    t.start(CREATOR, 0);
    const blinds: number[] = [];
    let now = 0;
    for (let i = 0; i < 6; i++) {
      blinds.push(hand(t).bigBlind);
      t.act(toAct(t), 'fold', undefined, now);
      now += HAND_PAUSE_MS;
      t.tick(now);
    }
    expect(blinds).toEqual([20, 20, 40, 40, 100, 100]);
    expect(t.nextWake()).toBe(now + TURN_MS);
  });

  it('antes are dead money posted by everyone before the blinds', () => {
    const t = makeTournament(['c', 'a', 'b'], config({ levels: [{ small: 10, big: 20, ante: 5 }] }));
    t.start(CREATOR, 0);
    const h = hand(t);
    expect(h.ante).toBe(5);
    expect(potTotal(h)).toBe(45);
    expect(h.players.map((p) => p.stack)).toEqual([995, 985, 975]);
    expect(h.currentBet).toBe(20);
    t.act('c', 'fold', undefined, 0);
    t.act('a', 'fold', undefined, 0);
    expect(t.state.members.b!.chips).toBe(1000 + 5 + 5 + 10);
    expect(chipsInPlay(t.state)).toBe(3000);
  });

  it('a stack smaller than the ante goes all-in for the ante and can win only the main pot', () => {
    const h = startHand(1, seats([3, 1000, 1000]), 0, 10, 20, deckFor(['AsAh', '7c2d', '8h3s'], 'AdKc5h9sJd'), 0, { ante: 5 });
    expect(h.players[0]).toMatchObject({ allIn: true, stack: 0, committed: 3, bet: 0 });
    expect(potTotal(h)).toBe(3 + 15 + 25);
    expect(h.players[h.toAct!]!.userId).toBe('p1');
    act(h, 'p1', 'fold', undefined, 0);
    expect(h.result!.pots).toEqual([
      { amount: 9, eligible: ['p0', 'p2'], winners: ['p0'] },
      { amount: 24, eligible: ['p2'], winners: ['p2'] },
    ]);
    expect(h.players.map((p) => p.stack)).toEqual([9, 985, 1009]);
  });
});

describe('heads-up and eliminations', () => {
  it('heads-up: the button posts the small blind, acts first preflop and last after the flop', () => {
    const t = makeTournament(['c', 'a']);
    t.start(CREATOR, 0);
    let h = hand(t);
    expect(h.button).toBe(0);
    expect(h.sbSeat).toBe(0);
    expect(h.bbSeat).toBe(1);
    expect(toAct(t)).toBe('c');
    t.act('c', 'call', undefined, 0);
    t.act('a', 'check', undefined, 0);
    expect(hand(t).street).toBe('flop');
    expect(toAct(t)).toBe('a');
    t.act('a', 'check', undefined, 0);
    t.act('c', 'bet', 20, 0);
    t.act('a', 'fold', undefined, 0);
    t.tick(HAND_PAUSE_MS);
    h = hand(t);
    expect([h.button, h.sbSeat, h.bbSeat]).toEqual([1, 1, 0]);
    expect(toAct(t)).toBe('a');
  });

  it('two busts in one hand: the bigger starting stack places higher; then heads-up to the winner', () => {
    const p4 = (holes: string[], board: string) => deckFor(holes, board);
    const decks = [
      p4(['2c3d', '4h5s', '7c8d', '9hTs'], 'AcKdQh7s2h'),
      p4(['AsAh', '7c2d', '8h3s', '4c6s'], 'AdAc5h9sJd'),
      p4(['KsKh', '2c7d'], 'Kd5c9hJs3s'),
    ];
    const t = makeTournament(['c', 'a', 'b', 'd'], config(), rigged(decks));
    t.start(CREATOR, 0);
    expect(toAct(t)).toBe('d');
    for (const id of ['d', 'c', 'a']) t.act(id, 'fold', undefined, 0);
    expect(Object.values(t.state.members).map((m) => m.chips)).toEqual([1000, 990, 1010, 1000]);

    t.tick(HAND_PAUSE_MS);
    expect(hand(t).button).toBe(1);
    for (const id of ['c', 'a', 'b', 'd']) t.act(id, 'allin', undefined, HAND_PAUSE_MS);
    expect(t.state.hand).toBeNull();
    expect(t.state.members.c!.chips).toBe(3990);
    expect(t.state.members.b!.chips).toBe(10);
    expect(t.tournament!.standings).toEqual([
      { place: 3, userId: 'd', hands: 2, bustedAt: HAND_PAUSE_MS, handId: 2 },
      { place: 4, userId: 'a', hands: 2, bustedAt: HAND_PAUSE_MS, handId: 2 },
    ]);
    expect(t.state.seats).toEqual(['c', null, 'b', null, null, null, null, null, null]);
    expect(t.tournament!.status).toBe('running');

    t.tick(2 * HAND_PAUSE_MS);
    expect(t.tournament!.status).toBe('finished');
    expect(t.state.lastHand!.id).toBe(3);
    expect(t.state.members.c!.chips).toBe(4000);
    expect(t.tournament!.standings.map((s) => [s.place, s.userId, s.hands])).toEqual([
      [1, 'c', 3],
      [2, 'b', 3],
      [3, 'd', 2],
      [4, 'a', 2],
    ]);
    expect(t.state.running).toBe(false);
    expect(t.nextWake()).toBeNull();
  });

  it('heads-up transition: after a bust the button posts the small blind', () => {
    const decks = [deckFor(['AsAh', '7c2d', '8h3s'], 'AdAc5h9sJd')];
    const t = makeTournament(['c', 'a', 'b'], config(), rigged(decks));
    t.start(CREATOR, 0);
    expect([hand(t).button, hand(t).sbSeat, hand(t).bbSeat]).toEqual([0, 1, 2]);
    t.act('c', 'call', undefined, 0);
    t.act('a', 'call', undefined, 0);
    t.act('b', 'allin', undefined, 0);
    t.act('c', 'fold', undefined, 0);
    t.act('a', 'call', undefined, 0);
    expect(t.state.members.a!.chips).toBe(0);
    expect(t.tournament!.standings).toEqual([{ place: 3, userId: 'a', hands: 1, bustedAt: 0, handId: 1 }]);
    t.tick(HAND_PAUSE_MS);
    const h = hand(t);
    expect(h.players.map((p) => p.userId)).toEqual(['c', 'b']);
    expect(h.button).toBe(2);
    expect(h.sbSeat).toBe(2);
    expect(h.bbSeat).toBe(0);
    expect(toAct(t)).toBe('b');
  });

  it('equal stacks busting in one hand share the place', () => {
    const decks = [deckFor(['AsAh', '7c2d', '8h3s'], 'AdAc5h9sJd')];
    const t = makeTournament(['c', 'a', 'b'], config(), rigged(decks));
    t.start(CREATOR, 0);
    for (const id of ['c', 'a', 'b']) t.act(id, 'allin', undefined, 5);
    expect(t.tournament!.status).toBe('finished');
    expect(t.tournament!.finishedAt).toBe(5);
    expect(t.tournament!.standings.map((s) => [s.place, s.userId])).toEqual([
      [1, 'c'],
      [2, 'a'],
      [2, 'b'],
    ]);
  });
});

describe('absent players and the finished table', () => {
  it('a player who stops acting is timed out, then blinded and folded at once', () => {
    const t = makeTournament(['c', 'a', 'b']);
    t.start(CREATOR, 0);
    expect(toAct(t)).toBe('c');
    t.tick(TURN_MS);
    t.act('a', 'fold', undefined, TURN_MS);
    let now = TURN_MS + HAND_PAUSE_MS;
    t.tick(now);
    expect(toAct(t)).toBe('a');
    t.act('a', 'call', undefined, now);
    t.act('b', 'call', undefined, now);
    expect(toAct(t)).toBe('c');
    t.tick(now + TURN_MS);
    expect(t.state.members.c!.sittingOut).toBe(true);
    for (let i = 0; i < 3; i++) {
      t.act(toAct(t), 'check', undefined, now + TURN_MS);
      t.act(toAct(t), 'check', undefined, now + TURN_MS);
      if (!t.state.hand) break;
    }
    now += TURN_MS + HAND_PAUSE_MS;
    t.tick(now);
    expect(hand(t).players.map((p) => p.userId)).toEqual(['c', 'a', 'b']);
    const c = hand(t).players[0]!;
    expect(c.committed).toBeGreaterThan(0);
    while (t.state.hand && toAct(t) !== 'c' && !hand(t).players[0]!.folded) t.act(toAct(t), 'raise', hand(t).currentBet * 2, now);
    expect(hand(t).players[0]!.folded).toBe(true);
    expect(hand(t).log.find((x) => x.seat === 0 && x.action === 'fold')).toMatchObject({ auto: true });
  });

  it('leave in a running tournament folds and sits the player out; the chips stay in play', () => {
    const t = makeTournament(['c', 'a', 'b']);
    t.start(CREATOR, 0);
    t.leave('a', 0);
    expect(t.state.members.a!.seat).toBe(1);
    expect(t.state.members.a!.sittingOut).toBe(true);
    expect(hand(t).players[1]!.folded).toBe(true);
    t.sitIn('a', 0);
    expect(t.state.members.a!.sittingOut).toBe(false);
  });

  it('after the last hand the table is read-only', () => {
    const decks = [deckFor(['AsAh', '7c2d'], 'AdAc5h9sJd')];
    const t = makeTournament(['c', 'a'], config(), rigged(decks));
    t.join('s', 'S');
    t.start(CREATOR, 0);
    t.act('c', 'allin', undefined, 0);
    t.act('a', 'allin', undefined, 0);
    expect(t.tournament!.status).toBe('finished');
    expect(() => t.sit('s', 4, 1)).toThrow('tournament_over');
    expect(() => t.start(CREATOR, 1)).toThrow('tournament_over');
    expect(() => t.pause(CREATOR, 1)).toThrow('tournament_over');
    expect(() => t.issue(CREATOR, 'a', 5, 1)).toThrow('tournament_over');
    expect(() => t.act('c', 'check', undefined, 1)).toThrow('tournament_over');
    expect(() => t.sitOut('c', 1)).toThrow('tournament_over');
    expect(() => t.leave('c', 1)).toThrow('tournament_over');
    expect(() => t.setHelper(CREATOR, true)).toThrow('tournament_over');
    t.tick(1_000_000);
    expect(t.state.hand).toBeNull();
    t.join('late', 'Late');
  });
});

describe('full tournaments', () => {
  function run(seed: number, cfg: TournamentConfig, players: string[]) {
    const t = makeTournament(players, cfg, seeded(seed));
    const r = seeded(seed * 31 + 7);
    t.start(CREATOR, 0);
    const total = cfg.startingStack * players.length;
    let now = 0;
    let hands = 0;
    let headsUp = 0;
    let antes = 0;
    for (let step = 0; step < 200_000 && t.tournament!.status !== 'finished'; step++) {
      const h = t.state.hand;
      if (!h) {
        hands++;
        const last = t.state.lastHand!;
        if (Object.keys(last.delta).length === 2) headsUp++;
        expect(Object.values(t.state.members).reduce((s, m) => s + m.chips, 0)).toBe(total);
        now += HAND_PAUSE_MS + r.int(60_000);
        t.tick(now);
        continue;
      }
      if (h.log.length === 2 && h.ante > 0) antes++;
      const i = h.toAct!;
      const l = legal(h, i);
      const options: [ActionKind, number?][] = [['fold']];
      if (l.canCheck) options.push(['check'], ['check']);
      else options.push(['call'], ['call'], ['call']);
      if (l.canRaise) options.push(['raise', l.minRaiseTo], ['allin']);
      const [kind, amount] = options[r.int(options.length)]!;
      if (r.int(40) === 0) t.tick(h.deadline!);
      else t.act(h.players[i]!.userId, kind, amount, now);
      expect(chipsInPlay(t.state)).toBe(total);
      for (const p of t.state.hand?.players ?? []) expect(p.stack).toBeGreaterThanOrEqual(0);
    }
    const tr = t.tournament!;
    expect(tr.status).toBe('finished');
    const winner = tr.standings[0]!;
    expect(winner.place).toBe(1);
    expect(t.state.members[winner.userId]!.chips).toBe(total);
    expect(tr.standings.map((s) => s.userId).sort()).toEqual([...players].sort());
    expect(tr.standings.filter((s) => s.place === 1)).toHaveLength(1);
    for (const [k, s] of tr.standings.entries()) {
      expect(s.place).toBeLessThanOrEqual(k + 1);
      if (k > 0) {
        expect(s.place).toBeGreaterThanOrEqual(tr.standings[k - 1]!.place);
        expect(s.bustedAt).not.toBeNull();
        expect(t.state.members[s.userId]!.chips).toBe(0);
        expect(t.state.members[s.userId]!.seat).toBeNull();
      }
      expect(s.hands).toBeGreaterThan(0);
    }
    return { hands, headsUp, antes, tr };
  }

  it('random play to a single winner, chips conserved after every action (hand levels with antes)', () => {
    let hands = 0;
    let headsUp = 0;
    let antes = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const players = ['c', 'a', 'b', 'd', 'e', 'f', 'g', 'h', 'i'].slice(0, 2 + (seed % 8));
      const cfg = parseTournament({ preset: 'fast', startingStack: 1000, levelHands: 1 + (seed % 3) * 2 });
      const r = run(seed, cfg, players);
      hands += r.hands;
      headsUp += r.headsUp;
      antes += r.antes;
    }
    expect(hands).toBeGreaterThan(100);
    expect(headsUp).toBeGreaterThan(20);
    expect(antes).toBeGreaterThan(20);
  });

  it('random play to a single winner with time levels', () => {
    const levels: number[] = [];
    for (let seed = 100; seed < 110; seed++) {
      levels.push(run(seed, parseTournament({ preset: 'fast', startingStack: 3000 }), ['c', 'a', 'b', 'd', 'e', 'f']).tr.level);
    }
    expect(Math.max(...levels)).toBeGreaterThan(1);
  });
});

class Client implements Peer {
  readonly inbox: string[] = [];
  constructor(readonly userId: string) {}
  send(text: string): void {
    this.inbox.push(text);
  }
  get last(): TableView {
    return JSON.parse(this.inbox.at(-1)!).table;
  }
}

describe('protocol', () => {
  it('tournament state and final standings go to every client; cash tables say mode cash', () => {
    const decks = [deckFor(['AsAh', '7c2d'], 'AdAc5h9sJd')];
    const room = new Room(
      createTable({ id: 'x', creatorId: CREATOR, creatorName: 'Host', smallBlind: 1, bigBlind: 2, now: 0, tournament: config({ levelHands: 3, lateRegLevels: 1 }) }),
      rigged(decks),
    );
    const clients = ['c', 'a', 's'].map((id) => new Client(id));
    for (const c of clients) room.table.join(c.userId, c.userId.toUpperCase());
    expect(room.command('c', '{"t":"sit","seat":0}', 0)).toBeNull();
    expect(room.command('a', '{"t":"sit","seat":3}', 0)).toBeNull();
    room.broadcast(clients);
    expect(clients[2]!.last.tournament).toMatchObject({ status: 'registering', entrants: 0, registrationOpen: true, level: 0 });
    expect(room.command('c', '{"t":"issue","userId":"a","amount":5}', 0)).toBe('cash_only');
    expect(room.command('c', '{"t":"start"}', 0)).toBeNull();
    room.broadcast(clients);
    const v = clients[1]!.last;
    expect(v.mode).toBe('tournament');
    expect(v.tournament).toMatchObject({
      status: 'running',
      startingStack: 1000,
      levelHands: 3,
      levelMinutes: null,
      levelHandsLeft: 2,
      entrants: 2,
      playersLeft: 2,
      registrationOpen: true,
      standings: [],
    });
    expect(v.hand!.ante).toBe(0);
    expect(v.seats[0]!.chips + v.seats[0]!.bet).toBe(1000);
    expect(room.command('c', '{"t":"pause"}', 0)).toBeNull();
    room.broadcast(clients);
    expect(clients[0]!.last.tournament!.status).toBe('paused');
    expect(room.command('c', '{"t":"start"}', 0)).toBeNull();
    expect(room.command('c', '{"t":"act","action":"allin"}', 9)).toBeNull();
    expect(room.command('a', '{"t":"act","action":"allin"}', 9)).toBeNull();
    room.broadcast(clients);
    for (const c of clients) {
      expect(c.last.tournament).toMatchObject({
        status: 'finished',
        finishedAt: 9,
        playersLeft: 1,
        registrationOpen: false,
        standings: [
          { place: 1, userId: 'c', name: 'C', hands: 1, bustedAt: null, handId: null },
          { place: 2, userId: 'a', name: 'A', hands: 1, bustedAt: 9, handId: 1 },
        ],
      });
      expect(c.last.running).toBe(false);
    }
    expect(room.command('a', '{"t":"sit","seat":5}', 10)).toBe('tournament_over');

    const cash = new Room(createTable({ id: 'y', creatorId: CREATOR, creatorName: 'Host', smallBlind: 5, bigBlind: 10, now: 0 }), seeded(1));
    const viewer = new Client(CREATOR);
    cash.broadcast([viewer]);
    expect(viewer.last.mode).toBe('cash');
    expect(viewer.last.tournament).toBeNull();
    expect(viewer.last.smallBlind).toBe(5);
  });

  it('final standings carry photos; after the end only the owner can point the table at a new one, the first wins', () => {
    const decks = [deckFor(['AsAh', '7c2d'], 'AdAc5h9sJd')];
    const room = new Room(createTable({ id: 'abcdefghjk', creatorId: CREATOR, creatorName: 'Host', smallBlind: 1, bigBlind: 2, now: 0, tournament: config() }), rigged(decks));
    const clients = ['c', 'a', 's'].map((id) => new Client(id));
    room.table.join('c', 'C');
    room.table.join('a', 'A', 'https://t.me/i/a.jpg');
    room.table.join('s', 'S');
    room.command('c', '{"t":"sit","seat":0}', 0);
    room.command('a', '{"t":"sit","seat":1}', 0);
    room.command('c', '{"t":"start"}', 0);
    expect(room.command('a', '{"t":"rematch","table":"mnpqrstuvw"}', 1)).toBe('not_finished');
    room.command('c', '{"t":"act","action":"allin"}', 2);
    room.command('a', '{"t":"act","action":"allin"}', 2);
    room.broadcast(clients);
    expect(clients[2]!.last.tournament!.standings.map((x) => x.photo)).toEqual([null, 'https://t.me/i/a.jpg']);
    expect(clients[2]!.last.tournament!.next).toBeNull();

    expect(room.command('s', '{"t":"rematch","table":"mnpqrstuvw"}', 3)).toBe('forbidden');
    expect(room.command('c', '{"t":"rematch","table":"nope"}', 3)).toBe('bad_value');
    expect(room.command('c', '{"t":"rematch","table":"abcdefghjk"}', 3)).toBe('bad_value');
    expect(room.command('a', '{"t":"rematch","table":"mnpqrstuvw"}', 3)).toBe('forbidden');
    expect(room.command('c', '{"t":"rematch","table":"mnpqrstuvw"}', 3)).toBeNull();
    expect(room.command('c', '{"t":"rematch","table":"zzzzzzzzzz"}', 3)).toBeNull();
    room.broadcast(clients);
    for (const c of clients) expect(c.last.tournament!.next).toEqual({ table: 'mnpqrstuvw', by: 'c' });

    const cash = new Room(createTable({ id: 'y', creatorId: CREATOR, creatorName: 'Host', smallBlind: 5, bigBlind: 10, now: 0 }), seeded(1));
    expect(cash.command(CREATOR, '{"t":"rematch","table":"mnpqrstuvw"}', 0)).toBe('tournament_only');
  });
});
