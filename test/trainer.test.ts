import { describe, expect, it } from 'vitest';
import { STREET_CARDS, STREETS } from '../src/engine/actions.ts';
import { analyze, rangesFor } from '../src/engine/analyze.ts';
import { DECK_SIZE } from '../src/engine/cards.ts';
import { calculateEquity } from '../src/engine/equity.ts';
import { Sfc32 } from '../src/engine/random.ts';
import { styleRange } from '../src/engine/ranges.ts';
import {
  CALL_POINTS,
  TRIVIAL_HIGH,
  TRIVIAL_LOW,
  dealSpot,
  makeQuestion,
  requiredEquity,
  scoreCall,
  scoreGuess,
  type TrainerSpot,
} from '../src/engine/trainer.ts';
import { averageError, callRate, emptyProgress, parseProgress, record, restartSession, sessionAt } from '../app/progress.ts';
import { EVENING_GAP } from '../app/stats.ts';

function spots(seed: number, n: number): TrainerSpot[] {
  const rng = new Sfc32(seed);
  return Array.from({ length: n }, () => dealSpot(rng));
}

describe('trainer: dealt spots are valid', () => {
  const all = spots(7, 3000);

  it('no card twice, every card a real card, board is preflop / flop / turn / river', () => {
    for (const { query: q } of all) {
      const cards = [...q.hero, ...q.board, ...q.dead];
      expect(new Set(cards).size).toBe(cards.length);
      for (const c of cards) expect(Number.isInteger(c) && c >= 0 && c < DECK_SIZE).toBe(true);
      expect([0, 3, 4, 5]).toContain(q.board.length);
      expect(q.dead.length).toBeLessThanOrEqual(2);
    }
  });

  it('1–4 opponents, a real style, hero from the loose range', () => {
    const loose = new Set(styleRange('loose').combos.map(([a, b]) => `${a},${b}`));
    for (const { query: q } of all) {
      expect(q.opponents).toBeGreaterThanOrEqual(1);
      expect(q.opponents).toBeLessThanOrEqual(4);
      expect(['tight', 'normal', 'loose']).toContain(q.style);
      expect(loose.has(`${q.hero[0]},${q.hero[1]}`)).toBe(true);
    }
  });

  it('actions only on streets already dealt, at least one bet or raise when there are any', () => {
    let withActions = 0;
    for (const { query: q } of all) {
      if (!q.actions) continue;
      withActions++;
      expect(q.board.length).toBeGreaterThanOrEqual(3);
      for (const st of Object.keys(q.actions)) {
        expect(STREETS).toContain(st);
        expect(q.board.length).toBeGreaterThanOrEqual(STREET_CARDS[st as keyof typeof STREET_CARDS]);
      }
      expect(Object.values(q.actions).some((a) => a !== 'check')).toBe(true);
    }
    expect(withActions).toBeGreaterThan(all.length * 0.25);
    expect(all.some((s) => s.query.board.length === 0 && !s.query.actions)).toBe(true);
  });

  it('a call question has a pot and a bet in chips; an equity question has neither', () => {
    for (const { kind, query: q } of all) {
      if (kind === 'equity') {
        expect(q.pot).toBeUndefined();
        expect(q.bet).toBeUndefined();
        continue;
      }
      expect(q.bet!).toBeGreaterThanOrEqual(5);
      expect(q.bet! % 5).toBe(0);
      expect(q.pot! % 5).toBe(0);
      expect(q.pot!).toBeGreaterThan(q.bet!);
      const r = requiredEquity(q)!;
      expect(r).toBeGreaterThan(0.1);
      expect(r).toBeLessThan(0.4);
    }
  });

  it('every kind of spot shows up: streets, opponent counts, dead cards, both question kinds', () => {
    const share = (f: (s: TrainerSpot) => boolean) => all.filter(f).length / all.length;
    for (const n of [0, 3, 4, 5]) expect(share((s) => s.query.board.length === n)).toBeGreaterThan(0.08);
    for (const n of [1, 2, 3, 4]) expect(share((s) => s.query.opponents === n)).toBeGreaterThan(0.08);
    expect(share((s) => s.query.dead.length > 0)).toBeGreaterThan(0.08);
    expect(share((s) => s.kind === 'call')).toBeGreaterThan(0.35);
    expect(share((s) => s.kind === 'equity')).toBeGreaterThan(0.45);
  });

  it('the same seed deals the same spots, another seed other ones', () => {
    expect(spots(42, 50)).toEqual(spots(42, 50));
    expect(spots(43, 50)).not.toEqual(spots(42, 50));
  });
});

describe('trainer: questions', () => {
  const seeds = Array.from({ length: 40 }, (_, i) => 1000 + i);
  const questions = seeds.map(makeQuestion);

  it('the answer is exactly what the main screen computes for the spot, dead cards and actions included', () => {
    for (const q of questions.slice(0, 15)) {
      const a = analyze(q.query);
      expect(q.equity).toEqual(a.equity);
      expect(q.required).toBe(a.potOdds?.required ?? null);
      expect(q.required).toBe(requiredEquity(q.query));
      expect(rangesFor(q.query).note).toBeNull();
    }
  });

  it('dead cards change the answer the way the engine says', () => {
    const q = questions.find((x) => x.query.dead.length > 0)!;
    expect(q).toBeDefined();
    const { opponentRange, opponentRanges } = rangesFor(q.query);
    const spot = { hero: q.query.hero, board: q.query.board, randomOpponents: q.query.opponents, opponentRange, opponentRanges };
    expect(calculateEquity({ ...spot, dead: q.query.dead }).equity).toBe(q.equity.equity);
  });

  it('deterministic by seed', () => {
    expect(makeQuestion(1003)).toEqual(questions[3]);
  });

  it('obvious spots are rare: equity ≥ 95% or ≤ 5% in at most a few of 40', () => {
    const trivial = questions.filter((q) => q.equity.equity >= TRIVIAL_HIGH || q.equity.equity <= TRIVIAL_LOW - 0.01);
    expect(trivial.length).toBeLessThanOrEqual(4);
    expect(questions.filter((q) => q.equity.equity >= TRIVIAL_HIGH).length).toBeLessThanOrEqual(2);
  });

  it('without the filter the same deals would have more obvious spots (the filter does work)', () => {
    const raw = spots(5, 300).filter((s) => !rangesFor(s.query).note);
    let obvious = 0;
    for (const s of raw.slice(0, 120)) {
      const { opponentRange, opponentRanges } = rangesFor(s.query);
      const e = calculateEquity(
        { hero: s.query.hero, board: s.query.board, randomOpponents: s.query.opponents, opponentRange, opponentRanges, dead: s.query.dead },
        { iterations: 20_000, exactLimit: 300_000 },
      ).equity;
      if (e >= TRIVIAL_HIGH || e <= TRIVIAL_LOW) obvious++;
    }
    expect(obvious).toBeGreaterThan(8);
  });
});

describe('trainer: scoring', () => {
  it('error in pp, rounded to 0.1 like the screen; grades at 2 / 5 / 10 pp inclusive', () => {
    expect(scoreGuess(50, 0.5)).toEqual({ error: 0, grade: 'exact', points: 3, hit: true });
    expect(scoreGuess(40, 0.42)).toEqual({ error: 2, grade: 'exact', points: 3, hit: true });
    expect(scoreGuess(40, 0.4204)).toMatchObject({ error: 2, grade: 'exact' });
    expect(scoreGuess(40, 0.4206)).toMatchObject({ error: 2.1, grade: 'close', points: 2, hit: true });
    expect(scoreGuess(30, 0.25)).toMatchObject({ error: 5, grade: 'close', hit: true });
    expect(scoreGuess(30, 0.249)).toMatchObject({ error: 5.1, grade: 'near', points: 1, hit: false });
    expect(scoreGuess(70, 0.8)).toMatchObject({ error: 10, grade: 'near' });
    expect(scoreGuess(70, 0.802)).toMatchObject({ error: 10.2, grade: 'miss', points: 0, hit: false });
    expect(scoreGuess(0, 1)).toMatchObject({ error: 100, grade: 'miss' });
  });

  it('call/fold against pot odds: right side of the line, either answer within 2 pp of it', () => {
    const need = 40 / (120 + 40);
    expect(scoreCall(true, 0.31, need)).toMatchObject({ right: 'call', correct: true, error: 0, points: CALL_POINTS });
    expect(scoreCall(false, 0.31, need)).toMatchObject({ right: 'call', correct: false, error: 6, points: 0 });
    expect(scoreCall(false, 0.19, need)).toMatchObject({ right: 'fold', correct: true });
    expect(scoreCall(true, 0.19, need)).toMatchObject({ right: 'fold', correct: false, error: 6 });
    expect(scoreCall(true, 0.265, need)).toMatchObject({ right: 'either', correct: true });
    expect(scoreCall(false, 0.235, need)).toMatchObject({ right: 'either', correct: true });
    expect(scoreCall(false, 0.271, need).right).toBe('call');
    expect(scoreCall(true, 0.229, need).right).toBe('fold');
    expect(scoreCall(true, 0.31, need).margin).toBeCloseTo(0.06, 12);
  });

  it('call/fold of real questions agrees with the main screen verdict', () => {
    for (const seed of [2001, 2002, 2003, 2004, 2005, 2006, 2007, 2008, 2009, 2010, 2011, 2012]) {
      const q = makeQuestion(seed);
      if (q.kind !== 'call') continue;
      const odds = analyze(q.query).potOdds!;
      const s = scoreCall(true, q.equity.equity, q.required!);
      if (s.right !== 'either') expect(s.right === 'call').toBe(odds.profitable);
    }
  });
});

describe('trainer: progress', () => {
  const t0 = 1_000_000;

  it('score, streak, best and all-time average error', () => {
    let p = emptyProgress(t0);
    p = record(p, { kind: 'equity', error: 1.5, points: 3, hit: true }, t0 + 1);
    p = record(p, { kind: 'call', correct: true, points: 2 }, t0 + 2);
    p = record(p, { kind: 'equity', error: 4.5, points: 2, hit: true }, t0 + 3);
    expect(p.session).toMatchObject({ answered: 3, score: 7, streak: 3, best: 3 });
    p = record(p, { kind: 'equity', error: 12, points: 0, hit: false }, t0 + 4);
    p = record(p, { kind: 'call', correct: false, points: 0 }, t0 + 5);
    p = record(p, { kind: 'call', correct: true, points: 2 }, t0 + 6);
    expect(p.session).toMatchObject({ answered: 6, score: 9, streak: 1, best: 3 });
    expect(averageError(p)).toBeCloseTo(18 / 3, 12);
    expect(callRate(p)).toBeCloseTo(2 / 3, 12);
    expect(averageError(emptyProgress(0))).toBeNull();
    expect(callRate(emptyProgress(0))).toBeNull();
  });

  it('a session goes stale after 6 hours without answers; all-time numbers stay', () => {
    let p = record(emptyProgress(t0), { kind: 'equity', error: 3, points: 2, hit: true }, t0);
    expect(sessionAt(p, t0 + EVENING_GAP - 1).answered).toBe(1);
    expect(sessionAt(p, t0 + EVENING_GAP).answered).toBe(0);
    p = record(p, { kind: 'equity', error: 5, points: 2, hit: true }, t0 + EVENING_GAP);
    expect(p.session).toMatchObject({ start: t0 + EVENING_GAP, answered: 1, score: 2, streak: 1 });
    expect(p.guesses).toBe(2);
    expect(restartSession(p, t0 + EVENING_GAP + 5).session).toMatchObject({ answered: 0, score: 0, streak: 0, best: 0 });
    expect(restartSession(p, 9).guesses).toBe(2);
  });

  it('parse round-trips and survives junk', () => {
    const p = record(emptyProgress(t0), { kind: 'call', correct: true, points: 2 }, t0);
    expect(parseProgress(JSON.stringify(p), 5)).toEqual(p);
    for (const bad of [null, 'x', '{}', '{"v":1}', JSON.stringify({ ...p, correct: 3 }), JSON.stringify({ ...p, session: { ...p.session, streak: -1 } })]) {
      expect(parseProgress(bad, 5)).toEqual(emptyProgress(5));
    }
  });
});
