import { describe, expect, it } from 'vitest';
import { DECK_SIZE } from '../../src/engine/cards.ts';
import { dealDeck, shuffle, winsOutright } from '../src/deal.ts';
import { CryptoRandom, isTableId, randomId, type Random } from '../src/random.ts';
import { legal } from '../src/hand.ts';
import { createTable, HAND_PAUSE_MS, Table } from '../src/table.ts';
import { deckFor, seeded } from './helpers.ts';

const rate = (random: Random, players: number, owner: number, chance: number | null, n: number): number => {
  let wins = 0;
  for (let i = 0; i < n; i++) if (winsOutright(dealDeck(random, players, owner, chance), players, owner)) wins++;
  return wins / n;
};

describe('CSPRNG', () => {
  it('draws whole numbers in range with no visible bias', () => {
    const r = new CryptoRandom();
    const counts = new Array(6).fill(0);
    for (let i = 0; i < 60_000; i++) counts[r.int(6)]++;
    for (const c of counts) expect(Math.abs(c - 10_000)).toBeLessThan(500);
  });

  it('shuffles a full deck', () => {
    const deck = shuffle(new CryptoRandom());
    expect([...deck].sort((a, b) => a - b)).toEqual(Array.from({ length: DECK_SIZE }, (_, i) => i));
  });

  it('every card lands in every position equally often', () => {
    const r = seeded(3);
    const firstCard = new Array(DECK_SIZE).fill(0);
    for (let i = 0; i < 52_000; i++) firstCard[shuffle(r)[0]!]++;
    for (const c of firstCard) expect(Math.abs(c - 1000)).toBeLessThan(160);
  });

  it('table ids are short invite-safe strings', () => {
    const id = randomId(new CryptoRandom());
    expect(isTableId(id)).toBe(true);
    expect(id).toMatch(/^[a-z0-9]{10}$/);
    expect(isTableId('../etc')).toBe(false);
  });
});

describe('owner win chance', () => {
  it('winsOutright: strictly better than every other dealt-in hand; a tie is not a win', () => {
    expect(winsOutright(deckFor(['AhAs', 'KhKs', '2c7d'], '2d5c9hJs3s'), 3, 0)).toBe(true);
    expect(winsOutright(deckFor(['AhAs', 'KhKs', '2c7d'], '2d5c9hJs3s'), 3, 1)).toBe(false);
    expect(winsOutright(deckFor(['2c3d', '2d3c'], 'AsKsQsJsTs'), 2, 0)).toBe(false);
  });

  it('chance 100: the owner wins outright every time; chance 0: never', () => {
    const r = seeded(11);
    expect(rate(r, 6, 2, 100, 400)).toBe(1);
    expect(rate(r, 6, 2, 0, 400)).toBe(0);
    expect(rate(r, 9, 8, 100, 100)).toBe(1);
  });

  it('chance p wins outright about p% of the time', () => {
    const r = seeded(12);
    for (const [players, p] of [[2, 30], [3, 70], [5, 50], [9, 25]] as const) {
      expect(Math.abs(rate(r, players, players - 1, p, 4000) - p / 100)).toBeLessThan(0.025);
    }
  });

  it('off is a fair deal: the owner wins as often as anyone else', () => {
    const r = seeded(13);
    const fair = rate(r, 3, 0, null, 6000);
    const other = rate(r, 3, 2, null, 6000);
    expect(Math.abs(fair - other)).toBeLessThan(0.03);
    expect(fair).toBeGreaterThan(0.28);
    expect(fair).toBeLessThan(0.36);
  });

  it('gives up after a bounded number of shuffles and deals fairly', () => {
    let draws = 0;
    const r = seeded(14);
    const counting: Random = { int: (n) => (draws++, r.int(n)) };
    const deck = dealDeck(counting, 9, 0, 100, 3);
    expect(deck).toHaveLength(DECK_SIZE);
    expect(draws).toBeLessThanOrEqual(1 + 4 * (DECK_SIZE - 1));
    let fallbacks = 0;
    for (let i = 0; i < 300; i++) if (!winsOutright(dealDeck(r, 9, 0, 100, 1), 9, 0)) fallbacks++;
    expect(fallbacks).toBeGreaterThan(150);
  });

  it('at the table: with chance 100 the owner takes every all-in, with 0 never wins outright', () => {
    for (const [chance, expected] of [[100, 'all'], [0, 'none']] as const) {
      const state = createTable({ id: 't', creatorId: 'c', creatorName: 'C', smallBlind: 5, bigBlind: 10, now: 0 });
      const t = new Table(state, { ownerId: 'o', random: seeded(21) });
      for (const [seat, id] of ['c', 'o', 'b'].entries()) {
        t.join(id, id);
        t.sit(id, seat, 0);
      }
      t.setOwnerChance('o', chance);
      t.start('c', 0);
      let ownerWins = 0;
      let hands = 0;
      let now = 0;
      for (; hands < 60; hands++) {
        for (const id of ['c', 'o', 'b']) {
          const m = t.state.members[id]!;
          if (m.chips < 1000) t.issue('c', id, 1000 - m.chips, now);
        }
        now += HAND_PAUSE_MS;
        t.tick(now);
        while (t.state.hand) {
          const h = t.state.hand;
          const i = h.toAct!;
          t.act(h.players[i]!.userId, legal(h, i).canRaise ? 'allin' : 'call', undefined, now);
        }
        const won = t.state.lastHand!.pots[0]!.winners;
        if (won.length === 1 && won[0] === 'o') ownerWins++;
      }
      expect(ownerWins).toBe(expected === 'all' ? hands : 0);
    }
  });

  it('owner not dealt in: the deck is a plain shuffle, no rejection sampling', () => {
    const state = createTable({ id: 't', creatorId: 'c', creatorName: 'C', smallBlind: 5, bigBlind: 10, now: 0 });
    const t = new Table(state, { ownerId: 'o', random: seeded(22) });
    t.join('o', 'o');
    t.setOwnerChance('o', 100);
    for (const [seat, id] of ['c', 'b'].entries()) {
      t.join(id, id);
      t.sit(id, seat, 0);
      t.issue('c', id, 100, 0);
    }
    t.start('c', 0);
    const deck = shuffle(seeded(22));
    expect(t.state.hand!.players.map((p) => [p.userId, p.hole])).toEqual([
      ['c', [deck[0], deck[2]]],
      ['b', [deck[1], deck[3]]],
    ]);
  });
});
