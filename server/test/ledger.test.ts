import { afterEach, describe, expect, it, vi } from 'vitest';
import { cardLabel } from '../../src/engine/cards.ts';
import { Recorder } from '../src/memory/recorder.ts';
import type { LedgerEntry } from '../src/memory/record.ts';
import { shareText } from '../src/memory/share.ts';
import type { LedgerStore } from '../src/memory/store.ts';
import { HAND_WAIT_MS } from '../src/table.ts';
import { Harness, idToAct, seatAll } from './harness.ts';
import { deckFor, stacked } from './helpers.ts';
import { newStore } from './memory.ts';

function finishHand(h: Harness): void {
  for (let i = 0; i < 50 && h.room.state.hand; i++) {
    const id = idToAct(h);
    if (h.send(id, { t: 'act', action: 'call' })) h.send(id, { t: 'act', action: 'check' });
  }
  expect(h.room.state.hand).toBeNull();
}

function setup(deliver?: (e: LedgerEntry) => Promise<void>) {
  const h = new Harness(stacked(deckFor(['7c2d', 'AhAd'], 'KsQs3c8d9h')));
  const store = newStore();
  const jobs: Promise<void>[] = [];
  const sent: LedgerEntry[] = [];
  const recorder = new Recorder(
    deliver ??
      (async (e) => {
        sent.push(e);
        store.write(structuredClone(e));
      }),
    (job) => jobs.push(job),
    h.room.state,
  );
  h.connect('c');
  h.connect('a');
  h.connect('b');
  seatAll(h, ['a', 'b']);
  return { h, store, jobs, sent, recorder };
}

const handsIn = (store: LedgerStore, user: string) => store.stats([user])[0]!.hands;

afterEach(() => vi.restoreAllMocks());

describe('recording', () => {
  it('sends every finished hand once, with the table and the players', async () => {
    const { h, store, jobs, sent, recorder } = setup();
    recorder.opened(h.room.state);
    h.send('c', { t: 'start' });
    recorder.collect(h.room.table, h.now);
    expect(sent.map((e) => e.t)).toEqual([]);
    await Promise.all(jobs);
    finishHand(h);
    recorder.collect(h.room.table, h.now);
    recorder.collect(h.room.table, h.now);
    await Promise.all(jobs);

    expect(sent.map((e) => e.t)).toEqual(['open', 'hand']);
    const rec = sent[1]!.t === 'hand' ? sent[1]!.hand : null;
    expect(rec).toMatchObject({ handId: 1, variant: 'holdem', bigBlind: 10, byFold: false, pot: 20 });
    expect(rec!.table).toMatchObject({ id: 'tbl', creator: { id: 'c', name: 'C' } });
    expect(rec!.players.map((p) => [p.userId, p.name, p.net, p.shown.length])).toEqual([
      ['a', 'A', -10, 0],
      ['b', 'B', 10, 2],
    ]);
    expect(handsIn(store, 'a')).toBe(1);
    expect(store.tables('c').map((t) => t.id)).toEqual(['tbl']);
    expect(store.tables('a')[0]!.players.map((p) => p.id)).toEqual(['c', 'a', 'b']);
  });

  it('keeps only the cards that were shown', async () => {
    const { h, store, jobs, recorder } = setup();
    h.send('c', { t: 'start' });
    finishHand(h);
    recorder.collect(h.room.table, h.now);
    await Promise.all(jobs);
    const last = h.room.state.lastHand!;
    expect(Object.keys(last.shown)).toEqual(['b']);
    const kept = store.hand('tbl', 1)!;
    expect(kept.summary.players.map((p) => [p.userId, p.shown])).toEqual([
      ['a', []],
      ['b', last.holes.b],
    ]);
    const text = shareText(kept.summary, kept.title);
    expect(text).toContain('B: Т♥ Т♦, пара тузов, +10');
    for (const c of last.holes.a!) expect(text).not.toContain(cardLabel(c));
  });

  it('passes a show after the hand as a reveal', async () => {
    const { h, store, jobs, sent, recorder } = setup();
    h.send('c', { t: 'start' });
    h.send(idToAct(h), { t: 'act', action: 'fold' });
    recorder.collect(h.room.table, h.now);
    const winner = Object.keys(h.room.state.lastHand!.won)[0]!;
    expect(h.send(winner, { t: 'show', cards: [0, 1] })).toBeNull();
    recorder.collect(h.room.table, h.now);
    recorder.collect(h.room.table, h.now);
    await Promise.all(jobs);

    expect(sent.map((e) => e.t)).toEqual(['hand', 'reveal']);
    const hole = h.room.state.lastHand!.holes[winner]!;
    expect(store.hand('tbl', 1)!.summary.players.find((p) => p.userId === winner)!.shown).toEqual(hole);
  });

  it('writes a hand sent twice only once', async () => {
    const { h, store, jobs, sent, recorder } = setup();
    h.send('c', { t: 'start' });
    finishHand(h);
    recorder.collect(h.room.table, h.now);
    await Promise.all(jobs);
    store.write(sent[0]!);
    store.write(sent[0]!);
    expect(handsIn(store, 'a')).toBe(1);
    expect(store.tables('a')[0]!.hands).toBe(1);
  });
});

describe('a failing ledger', () => {
  it('never breaks or delays the table', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { h, jobs, recorder } = setup(() => {
      throw new Error('ledger is down');
    });
    h.send('c', { t: 'start' });
    finishHand(h);
    expect(() => recorder.collect(h.room.table, h.now)).not.toThrow();
    await expect(Promise.all(jobs)).resolves.toBeDefined();
    expect(warn).toHaveBeenCalledWith('ledger: hand not saved', expect.any(Error));
    h.tick(h.now + HAND_WAIT_MS);
    expect(h.room.state.hand?.id).toBe(2);
  });

  it('does not wait for a ledger that never answers', () => {
    const { h, recorder } = setup(() => new Promise<void>(() => {}));
    h.send('c', { t: 'start' });
    finishHand(h);
    recorder.collect(h.room.table, h.now);
    h.tick(h.now + HAND_WAIT_MS);
    finishHand(h);
    recorder.collect(h.room.table, h.now);
    expect(h.room.state.lastHand!.id).toBe(2);
  });

  it('keeps delivering after one write fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const store = newStore();
    let calls = 0;
    const { h, jobs, recorder } = setup(async (e) => {
      if (calls++ === 0) throw new Error('blip');
      store.write(e);
    });
    h.send('c', { t: 'start' });
    finishHand(h);
    recorder.collect(h.room.table, h.now);
    h.tick(h.now + HAND_WAIT_MS);
    finishHand(h);
    recorder.collect(h.room.table, h.now);
    await Promise.all(jobs);
    expect(store.hand('tbl', 1)).toBeNull();
    expect(store.hand('tbl', 2)).not.toBeNull();
  });

  it('survives a record it cannot build', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { h, jobs, sent, recorder } = setup();
    h.send('c', { t: 'start' });
    h.room.table.finished.push({ ...h.room.state.hand!, result: null });
    recorder.collect(h.room.table, h.now);
    await Promise.all(jobs);
    expect(sent).toEqual([]);
    expect(warn).toHaveBeenCalledWith('ledger: could not build a record', expect.any(TypeError));
    finishHand(h);
    recorder.collect(h.room.table, h.now);
    await Promise.all(jobs);
    expect(sent.map((e) => e.t)).toEqual(['hand']);
  });
});
