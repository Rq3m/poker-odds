import { describe, expect, it } from 'vitest';
import { hint, potOdds, type Analysis } from '../src/engine/analyze.ts';
import { HISTORY_LIMIT, movesLabel, parseHistory, shortWord, upsert, verdictOf, type Entry } from '../app/history.ts';

function analysis(equity: number, opponents: number, pot?: number, bet?: number): Analysis {
  const odds = pot !== undefined && bet !== undefined ? potOdds(pot, bet, equity) : null;
  return {
    query: { hero: [0, 1], board: [], dead: [], opponents, style: 'normal', pot, bet },
    ranges: { applied: [], aggressor: null, caller: null, note: null },
    equity: { equity, win: equity, tie: 0, stdError: 0, exact: true, samples: 1 },
    outs: null,
    potOdds: odds,
    hint: hint(equity, opponents, odds),
  } as Analysis;
}

const entry = (id: string, at = 0): Entry => ({
  id,
  at,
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
});

describe('verdictOf', () => {
  it('calls with a margin, same numbers as the hand in the design (52.7% vs need 25%)', () => {
    const v = verdictOf(analysis(0.527, 2, 120, 40));
    expect(v.tone).toBe('go');
    expect(v.word).toBe('Колл');
    expect(v.lines).toEqual(['нужно 25.0%', 'запас 27.7 п.п.']);
    expect(v.strong).toBe(true);
  });

  it('a call below the strong margin is not celebrated', () => {
    const v = verdictOf(analysis(0.407, 2, 60, 20));
    expect(v.tone).toBe('go');
    expect(v.strong).toBe(false);
  });

  it('borderline within 2 pp either side, fold below', () => {
    expect(verdictOf(analysis(0.355, 2, 85, 45))).toMatchObject({ tone: 'edge', word: 'На грани', lines: ['нужно 34.6%', 'выше на 0.9 п.п.'] });
    expect(verdictOf(analysis(0.335, 2, 85, 45))).toMatchObject({ tone: 'edge', lines: ['нужно 34.6%', 'ниже на 1.1 п.п.'] });
    expect(verdictOf(analysis(0.081, 3, 200, 100))).toMatchObject({ tone: 'no', word: 'Фолд', lines: ['нужно 33.3%', 'не хватает 25.2 п.п.'] });
  });

  it('without pot odds uses the engine strength bucket', () => {
    expect(verdictOf(analysis(0.506, 2))).toEqual({ tone: 'nb', word: 'Выше среднего', lines: ['средняя доля на троих 33%'], strong: false });
    expect(verdictOf(analysis(0.85, 1))).toMatchObject({ word: 'Сильная рука', strong: true });
    expect(shortWord('Средняя рука')).toBe('Средняя');
    expect(shortWord('Выше среднего')).toBe('Выше среднего');
  });
});

describe('history', () => {
  it('upsert moves the hand to the top, replaces its old copy and keeps the limit', () => {
    let list: Entry[] = [];
    for (let i = 0; i < HISTORY_LIMIT + 5; i++) list = upsert(list, entry(`h${i}`, i));
    expect(list).toHaveLength(HISTORY_LIMIT);
    expect(list[0]!.id).toBe(`h${HISTORY_LIMIT + 4}`);
    list = upsert(list, { ...entry('h10', 99), equity: 0.3 });
    expect(list[0]).toMatchObject({ id: 'h10', equity: 0.3 });
    expect(list.filter((e) => e.id === 'h10')).toHaveLength(1);
    expect(list).toHaveLength(HISTORY_LIMIT);
  });

  it('parseHistory survives junk and drops malformed rows', () => {
    expect(parseHistory(null)).toEqual([]);
    expect(parseHistory('not json')).toEqual([]);
    expect(parseHistory('{"a":1}')).toEqual([]);
    const good = entry('ok');
    const raw = JSON.stringify([good, { ...good, id: 'bad-card', hero: [52, 1] }, { ...good, id: 'bad-opp', opponents: 9 }, 5]);
    expect(parseHistory(raw)).toEqual([good]);
  });
});

describe('history: villain actions', () => {
  it('stores actions per hand; old entries without them still load', () => {
    const withMoves: Entry = { ...entry('m'), board: [44, 22, 0, 31], actions: { flop: 'bet', turn: 'check' } };
    const old = entry('o');
    expect(parseHistory(JSON.stringify([withMoves, old]))).toEqual([withMoves, old]);
  });

  it('drops rows with malformed actions', () => {
    const bad = [{ flop: 'shove' }, { preflop: 'bet' }, ['bet'], 'bet', { flop: 'toString' }, null];
    for (const actions of bad) expect(parseHistory(JSON.stringify([{ ...entry('x'), actions }]))).toEqual([]);
  });

  it('labels the actions in street order', () => {
    expect(movesLabel({ river: 'raise', flop: 'bet' })).toBe('ставка → рейз');
    expect(movesLabel({ flop: 'check', turn: 'bet', river: 'raise' })).toBe('чек → ставка → рейз');
    expect(movesLabel({})).toBe('');
  });
});
