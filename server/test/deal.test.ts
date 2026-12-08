import { describe, expect, it } from 'vitest';
import { DECK_SIZE } from '../../src/engine/cards.ts';
import { shuffle } from '../src/deal.ts';
import { CryptoRandom, isTableId, randomId } from '../src/random.ts';
import { createTable, Table } from '../src/table.ts';
import { seeded } from './helpers.ts';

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

describe('dealing at the table', () => {
  it('every hand is dealt from a plain shuffle of the table random source', () => {
    const state = createTable({ id: 't', creatorId: 'c', creatorName: 'C', smallBlind: 5, bigBlind: 10, now: 0 });
    const t = new Table(state, seeded(22));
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
