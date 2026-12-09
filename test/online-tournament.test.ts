import { describe, expect, it } from 'vitest';
import type { SeatView, StandingView, TableView, TournamentView } from '../app/online/protocol.ts';
import {
  DEFAULT_DRAFT,
  chipPlace,
  clockText,
  draftLevels,
  finishedNow,
  holdBusted,
  levelClock,
  levelRise,
  newBusts,
  podium,
  rematchBody,
  standingRows,
  tournamentBody,
} from '../app/online/tournament.ts';

const seat = (userId: string, chips: number, over: Partial<SeatView> = {}): SeatView => ({
  userId,
  name: `P${userId}`,
  photo: null,
  chips,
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

const out = (userId: string, place: number, handId: number): StandingView => ({
  place,
  userId,
  name: `P${userId}`,
  photo: null,
  hands: handId,
  bustedAt: handId * 1000,
  handId,
});

const tour = (over: Partial<TournamentView> = {}): TournamentView => ({
  status: 'running',
  startingStack: 1500,
  levels: [
    { small: 10, big: 20, ante: 0 },
    { small: 15, big: 30, ante: 0 },
    { small: 25, big: 50, ante: 5 },
  ],
  levelMinutes: 5,
  levelHands: null,
  lateRegLevels: 0,
  registrationOpen: false,
  level: 0,
  levelEndsAt: 100_000,
  levelLeftMs: null,
  levelHandsLeft: null,
  entrants: 4,
  playersLeft: 4,
  startedAt: 0,
  finishedAt: null,
  standings: [],
  next: null,
  ...over,
});

function table(seats: (SeatView | null)[], tv: Partial<TournamentView> = {}, you = '1'): TableView {
  const all = [...seats, ...Array(9 - seats.length).fill(null)];
  const mine = all.findIndex((s) => s?.userId === you);
  return {
    id: 'k3m9x2pq7a',
    mode: 'tournament',
    creatorId: '1',
    smallBlind: 10,
    bigBlind: 20,
    helper: false,
    running: true,
    seats: all,
    members: [],
    hand: null,
    lastHand: null,
    nextHandAt: null,
    issued: [],
    rules: { straddle: false, runItTwice: true },
    groupLink: null,
    tournament: tour(tv),
    you: { userId: you, isCreator: you === '1', seat: mine === -1 ? null : mine, chips: 0, hole: null, legal: null, canRabbit: false, rabbit: null },
  };
}

describe('tournament form', () => {
  it('a preset goes as a preset; a custom one keeps the preset blinds with its own level length', () => {
    expect(tournamentBody(DEFAULT_DRAFT)).toEqual({ body: { preset: 'normal', startingStack: 1500 } });
    expect(tournamentBody({ ...DEFAULT_DRAFT, structure: 'fast', stack: '3 000' })).toEqual({ body: { preset: 'fast', startingStack: 3000 } });
    expect(tournamentBody({ ...DEFAULT_DRAFT, structure: 'custom', unit: 'min', length: '1' })).toEqual({
      body: { preset: 'normal', startingStack: 1500, levelMinutes: 1 },
    });
    expect(tournamentBody({ ...DEFAULT_DRAFT, structure: 'custom', unit: 'hands', length: '2' })).toEqual({
      body: { preset: 'normal', startingStack: 1500, levelHands: 2 },
    });
  });

  it('refuses what the server would refuse', () => {
    expect(tournamentBody({ ...DEFAULT_DRAFT, stack: '0' })).toHaveProperty('error');
    expect(tournamentBody({ ...DEFAULT_DRAFT, stack: '1.5' })).toHaveProperty('error');
    expect(tournamentBody({ ...DEFAULT_DRAFT, structure: 'custom', unit: 'min', length: '121' })).toHaveProperty('error');
    expect(tournamentBody({ ...DEFAULT_DRAFT, structure: 'custom', unit: 'hands', length: '' })).toHaveProperty('error');
  });

  it('previews the blinds the server will use for the stack', () => {
    expect(draftLevels(DEFAULT_DRAFT).slice(0, 3).map((l) => `${l.small}/${l.big}`)).toEqual(['10/20', '15/30', '25/50']);
    expect(draftLevels({ ...DEFAULT_DRAFT, stack: '3000' })[0]).toEqual({ small: 20, big: 40, ante: 0 });
    expect(draftLevels({ ...DEFAULT_DRAFT, stack: 'x' })).toEqual([]);
  });

  it('another tournament repeats the levels and their length', () => {
    expect(rematchBody(tour())).toEqual({ startingStack: 1500, levels: tour().levels, levelMinutes: 5, lateRegLevels: 0 });
    expect(rematchBody(tour({ levelMinutes: null, levelHands: 3 }))).toMatchObject({ levelHands: 3 });
    expect(rematchBody(tour({ levelMinutes: null, levelHands: 3 }))).not.toHaveProperty('levelMinutes');
  });
});

describe('level countdown', () => {
  it('time levels count down by the local clock, corrected by the skew', () => {
    expect(levelClock(tour(), 0, 40_000)).toEqual({ kind: 'time', left: 60_000, total: 300_000 });
    expect(levelClock(tour(), 2_000, 40_000)).toEqual({ kind: 'time', left: 62_000, total: 300_000 });
    expect(levelClock(tour(), 0, 140_000)).toEqual({ kind: 'time', left: 0, total: 300_000 });
  });

  it('a pause freezes what is left; hand levels count hands; the last level has no countdown', () => {
    expect(levelClock(tour({ status: 'paused', levelEndsAt: null, levelLeftMs: 42_000 }), 0, 1e9)).toEqual({ kind: 'paused', left: 42_000, total: 300_000 });
    expect(levelClock(tour({ levelMinutes: null, levelHands: 3, levelHandsLeft: 2, levelEndsAt: null }), 0, 0)).toEqual({ kind: 'hands', left: 2, total: 3 });
    expect(levelClock(tour({ level: 2, levelEndsAt: null }), 0, 0)).toEqual({ kind: 'last' });
    expect(levelClock(tour({ status: 'registering' }), 0, 0)).toEqual({ kind: 'none' });
  });

  it('reads as minutes and seconds, rounded up', () => {
    expect(clockText(60_000)).toBe('1:00');
    expect(clockText(59_001)).toBe('1:00');
    expect(clockText(9_000)).toBe('0:09');
    expect(clockText(3_725_000)).toBe('1:02:05');
  });

  it('notices the start and every rise of the blinds, not a reconnect or another table', () => {
    const before = table([seat('1', 1500)], { status: 'registering' });
    const started = table([seat('1', 1500)]);
    expect(levelRise(before, started)).toEqual({ kind: 'start', level: { small: 10, big: 20, ante: 0 } });
    expect(levelRise(started, table([seat('1', 1500)], { level: 2 }))).toEqual({ kind: 'level', level: { small: 25, big: 50, ante: 5 } });
    expect(levelRise(started, started)).toBeNull();
    expect(levelRise(null, started)).toBeNull();
    expect(levelRise({ ...started, id: 'other00000' }, table([seat('1', 1500)], { level: 1 }))).toBeNull();
  });
});

describe('places', () => {
  it('my place by chips among those still in, bets on the table count, equal stacks share', () => {
    const t = table([seat('1', 900, { bet: 100 }), seat('2', 2000), seat('3', 1000), seat('4', 500)]);
    expect(chipPlace(t)).toEqual({ place: 2, of: 4 });
    expect(chipPlace(table([seat('1', 1500), seat('2', 1500)], { playersLeft: 2 }))).toEqual({ place: 1, of: 2 });
    expect(chipPlace(table([seat('2', 1500)], {}, '9'))).toBeNull();
    expect(chipPlace(table([seat('1', 1500)], { status: 'registering' }))).toBeNull();
  });

  it('standings: players still in by chips, then the busted by place', () => {
    const t = table([seat('1', 1200), null, seat('3', 3000), seat('4', 1200)], { standings: [out('2', 5, 9), out('5', 6, 4)], playersLeft: 3, entrants: 6 });
    expect(standingRows(t).map((r) => [r.userId, r.place, r.chips])).toEqual([
      ['3', 1, 3000],
      ['1', 2, 1200],
      ['4', 2, 1200],
      ['2', 5, null],
      ['5', 6, null],
    ]);
  });

  it('the podium puts the winner in the middle', () => {
    const final = [out('1', 1, 0), out('2', 2, 9), out('3', 3, 5), out('4', 4, 2)];
    expect(podium(final).map((x) => x.userId)).toEqual(['2', '1', '3']);
    expect(podium(final.slice(0, 2)).map((x) => x.userId)).toEqual(['2', '1']);
  });
});

describe('busting out', () => {
  const prev = table([seat('1', 0, { inHand: true, allIn: true, bet: 300 }), seat('2', 900, { inHand: true, bet: 300 }), seat('3', 400)]);

  it('finds the players who went out since the last state', () => {
    const next = table([null, seat('2', 1500), seat('3', 400)], { standings: [out('1', 3, 7)], playersLeft: 2 });
    expect(newBusts(prev, next).map((x) => x.userId)).toEqual(['1']);
    expect(newBusts(next, next)).toEqual([]);
    expect(newBusts(null, next)).toEqual([]);
  });

  it('the winner added at the end is not a bust; the end itself is noticed once', () => {
    const last = table([seat('1', 500), seat('2', 1000)], { playersLeft: 2, standings: [out('3', 3, 4)] });
    const end = table([null, seat('2', 1500)], { status: 'finished', playersLeft: 1, standings: [{ ...out('2', 1, 0), bustedAt: null, handId: null }, out('1', 2, 9), out('3', 3, 4)] });
    expect(newBusts(last, end).map((x) => x.userId)).toEqual(['1']);
    expect(finishedNow(last, end)).toBe(true);
    expect(finishedNow(end, end)).toBe(false);
    expect(finishedNow(null, end)).toBe(false);
  });

  it('holds the busted seat as it was, mine included, until the felt is done with the hand', () => {
    const next = table([null, seat('2', 1500), seat('3', 400)], { standings: [out('1', 3, 7)] });
    const held = holdBusted(prev, next, ['1']);
    expect(held.seats[0]).toMatchObject({ userId: '1', chips: 0, bet: 0, allIn: true, inHand: true });
    expect(held.you.seat).toBe(0);
    expect(held.tournament).toBe(prev.tournament);
    expect(held.seats[1]).toBe(next.seats[1]);
    expect(next.seats[0]).toBeNull();

    const taken = table([seat('7', 1500), seat('2', 1500), seat('3', 400)], {}, '2');
    expect(holdBusted(prev, taken, ['1']).seats[0]!.userId).toBe('7');
  });
});
