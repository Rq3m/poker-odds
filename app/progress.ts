import { EVENING_GAP } from './stats.ts';

export const PROGRESS_KEY = 'poker-odds:trainer';

/** One sitting with the trainer; it starts over after EVENING_GAP without answers or by «Заново». */
export interface Session {
  start: number;
  last: number;
  answered: number;
  score: number;
  streak: number;
  best: number;
}

export interface Progress {
  v: 1;
  /** All time: equity guesses and the sum of their errors in pp; call/fold answers and the right ones. */
  guesses: number;
  errorSum: number;
  calls: number;
  correct: number;
  session: Session;
}

export type Answer =
  | { kind: 'equity'; error: number; points: number; hit: boolean }
  | { kind: 'call'; correct: boolean; points: number };

const freshSession = (now: number): Session => ({ start: now, last: now, answered: 0, score: 0, streak: 0, best: 0 });

export const emptyProgress = (now: number): Progress => ({ v: 1, guesses: 0, errorSum: 0, calls: 0, correct: 0, session: freshSession(now) });

/** The session as of `now`: a stale one is replaced by a fresh one. */
export const sessionAt = (p: Progress, now: number): Session =>
  p.session.answered > 0 && now - p.session.last >= EVENING_GAP ? freshSession(now) : p.session;

export const restartSession = (p: Progress, now: number): Progress => ({ ...p, session: freshSession(now) });

export function record(p: Progress, a: Answer, now: number): Progress {
  const s = sessionAt(p, now);
  const hit = a.kind === 'equity' ? a.hit : a.correct;
  const streak = hit ? s.streak + 1 : 0;
  return {
    v: 1,
    guesses: p.guesses + (a.kind === 'equity' ? 1 : 0),
    errorSum: p.errorSum + (a.kind === 'equity' ? a.error : 0),
    calls: p.calls + (a.kind === 'call' ? 1 : 0),
    correct: p.correct + (a.kind === 'call' && a.correct ? 1 : 0),
    session: { start: s.start, last: now, answered: s.answered + 1, score: s.score + a.points, streak, best: Math.max(s.best, streak) },
  };
}

export const averageError = (p: Progress): number | null => (p.guesses ? p.errorSum / p.guesses : null);
export const callRate = (p: Progress): number | null => (p.calls ? p.correct / p.calls : null);

const count = (x: unknown): x is number => Number.isInteger(x) && (x as number) >= 0;
const amount = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;

export function parseProgress(raw: string | null, now: number): Progress {
  try {
    const p = JSON.parse(raw ?? '') as Record<string, unknown>;
    const s = p.session as Record<string, unknown>;
    const ok =
      p.v === 1 &&
      count(p.guesses) &&
      amount(p.errorSum) &&
      count(p.calls) &&
      count(p.correct) &&
      (p.correct as number) <= (p.calls as number) &&
      typeof s === 'object' &&
      s !== null &&
      ['start', 'last', 'score'].every((k) => amount(s[k])) &&
      ['answered', 'streak', 'best'].every((k) => count(s[k]));
    return ok ? (p as unknown as Progress) : emptyProgress(now);
  } catch {
    return emptyProgress(now);
  }
}
