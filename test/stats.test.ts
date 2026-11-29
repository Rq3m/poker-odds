import { describe, expect, it } from 'vitest';
import type { Entry, Tone } from '../app/history.ts';
import {
  EVENING_GAP,
  EVENINGS_LIMIT,
  LEGACY_HISTORY_KEY,
  STORE_KEY,
  chipsWon,
  countHand,
  eveningStats,
  findHand,
  followed,
  lastActivity,
  loadStore,
  luckLine,
  migrate,
  newEvening,
  parseStore,
  setMark,
  type Evening,
  type Mark,
  type Store,
} from '../app/stats.ts';

const H = 60 * 60 * 1000;
const M = 60 * 1000;
/** Local time, so the midnight cases really cross midnight on the machine running the tests. */
const at = (day: number, hour: number, minute = 0) => new Date(2026, 10, day, hour, minute).getTime();

const hand = (id: string, t: number, tone: Tone = 'nb') => ({ id, at: t, tone });

function play(list: [string, number][], from: Evening[] = []): Evening[] {
  return list.reduce((ev, [id, t]) => countHand(ev, hand(id, t)), from);
}

const mark = (move: Mark['move'], tone: Tone, extra: Partial<Mark> = {}): Mark => ({ move, at: 0, tone, equity: 0.5, ...extra });

function evening(...marks: (Mark | undefined)[]): Evening {
  return { id: 'e', start: 0, hands: marks.map((m, i) => ({ id: `h${i}`, at: i, tone: 'nb', ...(m ? { mark: m } : {}) })) };
}

const entry = (id: string, t: number, extra: Partial<Entry> = {}): Entry => ({
  id,
  at: t,
  mode: 'random',
  hero: [48, 41],
  villain: [],
  board: [44, 22, 0],
  dead: [],
  opponents: 2,
  style: 'normal',
  pot: '120',
  bet: '40',
  equity: 0.527,
  tone: 'go',
  word: 'Колл',
  ...extra,
});

describe('evenings: the 6-hour rule', () => {
  it('the first hand starts the first evening', () => {
    const ev = play([['a', at(28, 19)]]);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ start: at(28, 19), hands: [{ id: 'a' }] });
  });

  it('an evening runs across midnight while the gaps stay under 6 hours', () => {
    const ev = play([
      ['a', at(28, 21)],
      ['b', at(28, 23, 50)],
      ['c', at(29, 0, 10)],
      ['d', at(29, 3, 40)],
    ]);
    expect(ev).toHaveLength(1);
    expect(ev[0]!.hands.map((h) => h.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(lastActivity(ev[0]!)).toBe(at(29, 3, 40));
  });

  it('5 h 59 min of quiet keeps the evening, exactly 6 hours starts a new one', () => {
    const t = at(28, 20);
    expect(play([['a', t], ['b', t + EVENING_GAP - M]])).toHaveLength(1);
    const ev = play([['a', t], ['b', t + EVENING_GAP]]);
    expect(ev).toHaveLength(2);
    expect(ev[0]).toMatchObject({ start: t + EVENING_GAP, hands: [{ id: 'b' }] });
    expect(ev[1]!.hands.map((h) => h.id)).toEqual(['a']);
  });

  it('the gap is measured from the last hand, not from the start of the evening', () => {
    const ev = play([
      ['a', at(28, 18)],
      ['b', at(28, 22)],
      ['c', at(29, 2)],
      ['d', at(29, 7, 30)],
    ]);
    expect(ev).toHaveLength(1);
    expect(play([['e', at(29, 13, 30)]], ev)).toHaveLength(2);
  });

  it('a hand counted again keeps its evening and time and takes the new verdict', () => {
    let ev = play([['a', at(27, 20)], ['b', at(28, 20)]]);
    ev = countHand(ev, hand('a', at(28, 21), 'go'));
    expect(ev).toHaveLength(2);
    expect(ev[1]!.hands[0]).toEqual({ id: 'a', at: at(27, 20), tone: 'go' });
    expect(ev[0]!.hands.map((h) => h.id)).toEqual(['b']);
    expect(lastActivity(ev[1]!)).toBe(at(27, 20));
  });

  it('keeps the last 30 evenings', () => {
    const ev = play(Array.from({ length: 40 }, (_, i) => [`h${i}`, i * 7 * H] as [string, number]));
    expect(ev).toHaveLength(EVENINGS_LIMIT);
    expect(ev[0]!.hands[0]!.id).toBe('h39');
    expect(ev[EVENINGS_LIMIT - 1]!.hands[0]!.id).toBe('h10');
  });
});

describe('evenings: «Новый вечер»', () => {
  it('starts a new evening; the next hand goes there even a minute later', () => {
    let ev = play([['a', at(28, 20)]]);
    ev = newEvening(ev, at(28, 20, 30));
    ev = countHand(ev, hand('b', at(28, 20, 31)));
    expect(ev).toHaveLength(2);
    expect(ev[0]).toMatchObject({ start: at(28, 20, 30), hands: [{ id: 'b' }] });
  });

  it('pressing it twice, or an empty evening going stale, never leaves empty evenings behind', () => {
    let ev = play([['a', at(28, 20)]]);
    ev = newEvening(newEvening(ev, at(28, 21)), at(28, 22));
    expect(ev).toHaveLength(2);
    expect(ev[0]).toMatchObject({ start: at(28, 22), hands: [] });
    ev = countHand(ev, hand('b', at(29, 9)));
    expect(ev).toHaveLength(2);
    expect(ev[0]).toMatchObject({ start: at(29, 9), hands: [{ id: 'b' }] });
  });

  it('works on an empty store', () => {
    expect(newEvening([], 5)).toEqual([{ id: 'e5', start: 5, hands: [] }]);
  });
});

describe('marks', () => {
  it('set, replace and clear a mark by hand id', () => {
    let ev = play([['a', 1], ['b', 2]]);
    ev = setMark(ev, 'b', mark('call', 'go'));
    expect(findHand(ev, 'b')!.mark).toMatchObject({ move: 'call' });
    ev = setMark(ev, 'b', mark('allin', 'go', { pot: 200 }));
    expect(findHand(ev, 'b')!.mark).toMatchObject({ move: 'allin', pot: 200 });
    ev = setMark(ev, 'b', null);
    expect(findHand(ev, 'b')).toEqual({ id: 'b', at: 2, tone: 'nb' });
    expect(setMark(ev, 'nope', mark('fold', 'no'))).toEqual(ev);
  });

  it('followed the verdict: call or all-in on «Колл», fold on «Фолд»; other verdicts do not count', () => {
    expect(followed(mark('call', 'go'))).toBe(true);
    expect(followed(mark('allin', 'go'))).toBe(true);
    expect(followed(mark('fold', 'go'))).toBe(false);
    expect(followed(mark('fold', 'no'))).toBe(true);
    expect(followed(mark('call', 'no'))).toBe(false);
    expect(followed(mark('allin', 'no'))).toBe(false);
    for (const tone of ['edge', 'nb'] as const) for (const move of ['fold', 'call', 'allin'] as const) expect(followed(mark(move, tone))).toBeNull();
  });

  it('chips won: win takes the pot, loss nothing, split the share (½ by default); missing pot or result → null', () => {
    expect(chipsWon(mark('allin', 'go', { pot: 300, outcome: 'win' }))).toBe(300);
    expect(chipsWon(mark('allin', 'go', { pot: 300, outcome: 'lose' }))).toBe(0);
    expect(chipsWon(mark('allin', 'go', { pot: 300, outcome: 'split' }))).toBe(150);
    expect(chipsWon(mark('allin', 'go', { pot: 300, outcome: 'split', share: 1 / 3 }))).toBe(100);
    expect(chipsWon(mark('allin', 'go', { outcome: 'win' }))).toBeNull();
    expect(chipsWon(mark('allin', 'go', { pot: 300 }))).toBeNull();
    expect(chipsWon(mark('call', 'go', { pot: 300, outcome: 'win' }))).toBeNull();
  });
});

describe('evening stats', () => {
  it('counts hands, decisions and how often the verdict was followed', () => {
    const s = eveningStats(
      evening(
        mark('call', 'go'),
        mark('fold', 'go'),
        mark('fold', 'no'),
        mark('fold', 'no'),
        mark('call', 'edge'),
        mark('allin', 'go'),
        mark('fold', 'nb'),
        undefined,
        undefined,
      ),
    );
    expect(s).toMatchObject({ hands: 9, marked: 7, folds: 4, calls: 2, allins: 1, followable: 5, followed: 4 });
  });

  it('luck = Σ chips won − Σ equity × pot over all-ins with a pot and a result', () => {
    const s = eveningStats(
      evening(
        mark('allin', 'go', { equity: 0.8, pot: 400, outcome: 'lose' }),
        mark('allin', 'go', { equity: 0.3, pot: 200, outcome: 'win' }),
        mark('allin', 'edge', { equity: 0.5, pot: 100, outcome: 'split' }),
        mark('allin', 'no', { equity: 0.25, pot: 120, outcome: 'split', share: 1 / 3 }),
      ),
    );
    expect(s.luck.allins).toBe(4);
    expect(s.luck.counted).toBe(4);
    expect(s.luck.won).toBeCloseTo(0 + 200 + 50 + 40, 9);
    expect(s.luck.expected).toBeCloseTo(320 + 60 + 50 + 30, 9);
    expect(s.luck.diff).toBeCloseTo(290 - 460, 9);
  });

  it('a split at the equity it was expected to split is zero luck', () => {
    expect(eveningStats(evening(mark('allin', 'go', { equity: 0.5, pot: 250, outcome: 'split' }))).luck.diff).toBe(0);
  });

  it('all-ins with no pot or no result are listed but left out of luck', () => {
    const s = eveningStats(
      evening(
        mark('allin', 'go', { equity: 0.6, outcome: 'win' }),
        mark('allin', 'go', { equity: 0.6, pot: 500 }),
        mark('allin', 'go', { equity: 0.4, pot: 100, outcome: 'win' }),
      ),
    );
    expect(s.luck).toEqual({ allins: 3, counted: 1, won: 100, expected: 40, diff: 60 });
  });

  it('no all-ins, no marks, no hands: everything zero', () => {
    const zero = { allins: 0, counted: 0, won: 0, expected: 0, diff: 0 };
    expect(eveningStats(evening(mark('call', 'go'), undefined)).luck).toEqual(zero);
    expect(eveningStats(evening())).toEqual({ hands: 0, marked: 0, folds: 0, calls: 0, allins: 0, followable: 0, followed: 0, luck: zero });
  });

  it('luck line in chips with Russian plurals; under half a chip is «ровно»', () => {
    expect(luckLine(340)).toBe('+340 фишек выше ожидания');
    expect(luckLine(-120.4)).toBe('−120 фишек ниже ожидания');
    expect(luckLine(1)).toBe('+1 фишка выше ожидания');
    expect(luckLine(-22)).toBe('−22 фишки ниже ожидания');
    expect(luckLine(111)).toBe('+111 фишек выше ожидания');
    expect(luckLine(0.4)).toBe('ровно по ожиданию');
    expect(luckLine(-0.49)).toBe('ровно по ожиданию');
  });
});

describe('storage: versioned schema and migration', () => {
  const reader = (data: Record<string, string>) => (key: string) => data[key] ?? null;

  it('nothing stored: an empty v2 store', () => {
    expect(loadStore(reader({}))).toEqual({ v: 2, history: [], evenings: [] });
  });

  it('migrates the v1 history array: entries unchanged (also pre-slice-6 ones), hands counted into evenings', () => {
    const old = [
      entry('c', at(29, 0, 20), { tone: 'no', actions: { flop: 'bet' } }),
      entry('b', at(28, 22)),
      entry('a', at(27, 21), { tone: 'edge' }),
    ];
    const raw = JSON.stringify(old);
    const store = loadStore(reader({ [LEGACY_HISTORY_KEY]: raw }));
    expect(store.v).toBe(2);
    expect(store.history).toEqual(old);
    expect(store.evenings).toHaveLength(2);
    expect(store.evenings[0]!.hands).toEqual([
      { id: 'b', at: at(28, 22), tone: 'go' },
      { id: 'c', at: at(29, 0, 20), tone: 'no' },
    ]);
    expect(store.evenings[1]!.hands).toEqual([{ id: 'a', at: at(27, 21), tone: 'edge' }]);
  });

  it('a stored v2 document wins over the legacy key and round-trips through JSON', () => {
    let evenings = play([['x', 10], ['y', 20]]);
    evenings = setMark(evenings, 'y', mark('allin', 'go', { pot: 90, outcome: 'split', share: 1 / 3, hero: [48, 41], board: [44, 22, 0] }));
    const store: Store = { v: 2, history: [entry('y', 20)], evenings };
    const loaded = loadStore(reader({ [STORE_KEY]: JSON.stringify(store), [LEGACY_HISTORY_KEY]: JSON.stringify([entry('old', 1)]) }));
    expect(loaded).toEqual(store);
  });

  it('junk, another version or a broken document fall back to migrating the legacy history', () => {
    const legacy = JSON.stringify([entry('a', 5)]);
    for (const bad of ['not json', 'null', '[]', '{"v":3,"history":[],"evenings":[]}', '{"history":[]}']) {
      expect(parseStore(bad)).toBeNull();
      expect(loadStore(reader({ [STORE_KEY]: bad, [LEGACY_HISTORY_KEY]: legacy })).history.map((e) => e.id)).toEqual(['a']);
    }
  });

  it('drops malformed entries, evenings, hands and marks one by one', () => {
    const good = play([['a', 1], ['b', 2]]);
    const raw = JSON.stringify({
      v: 2,
      history: [entry('ok', 1), { ...entry('bad', 1), hero: [99, 1] }],
      evenings: [
        {
          ...good[0],
          hands: [
            ...good[0]!.hands,
            { id: 'm', at: 3, tone: 'go', mark: { move: 'shove', at: 3, tone: 'go', equity: 0.5 } },
            { id: 'p', at: 4, tone: 'go', mark: { move: 'allin', at: 4, tone: 'go', equity: 0.5, pot: -5 } },
            { id: 's', at: 5, tone: 'go', mark: { move: 'allin', at: 5, tone: 'go', equity: 0.5, share: 2 } },
            { id: 'q', at: 6, tone: 'maybe' },
          ],
        },
        { id: 'broken', start: 'yesterday', hands: [] },
        7,
      ],
    });
    const s = parseStore(raw)!;
    expect(s.history.map((e) => e.id)).toEqual(['ok']);
    expect(s.evenings).toHaveLength(1);
    expect(s.evenings[0]!.hands.map((h) => h.id)).toEqual(['a', 'b']);
  });

  it('migration of junk is an empty store', () => {
    expect(migrate('{oops')).toEqual({ v: 2, history: [], evenings: [] });
    expect(migrate(null)).toEqual({ v: 2, history: [], evenings: [] });
  });
});
