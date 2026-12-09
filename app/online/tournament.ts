import { MAX_LEVEL_HANDS, MAX_LEVEL_MINUTES, MAX_STACK, presetLevels } from '../../server/src/tournament.ts';
import type { Level, SeatView, StandingView, TableView, TournamentView } from './protocol.ts';
import { chipsText } from './state.ts';

export type Structure = 'fast' | 'normal' | 'long' | 'custom';
export type LevelUnit = 'min' | 'hands';

export const STRUCTURES: { id: Exclude<Structure, 'custom'>; name: string; minutes: number }[] = [
  { id: 'fast', name: 'Быстрый', minutes: 5 },
  { id: 'normal', name: 'Обычный', minutes: 10 },
  { id: 'long', name: 'Долгий', minutes: 15 },
];

export const STACKS = [1000, 1500, 3000, 5000];

export interface Draft {
  stack: string;
  structure: Structure;
  length: string;
  unit: LevelUnit;
}

export const DEFAULT_DRAFT: Draft = { stack: '1500', structure: 'normal', length: '3', unit: 'hands' };

export interface TournamentBody {
  startingStack: number;
  preset?: Exclude<Structure, 'custom'>;
  levels?: Level[];
  levelMinutes?: number;
  levelHands?: number;
  lateRegLevels?: number;
}

const whole = (s: string, min: number, max: number): number | null => {
  const n = Number(s.trim().replace(/\s/g, ''));
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
};

/** What the lobby form asks the server for, or why it cannot be sent. */
export function tournamentBody(d: Draft): { body: TournamentBody } | { error: string } {
  const startingStack = whole(d.stack, 1, MAX_STACK);
  if (startingStack === null) return { error: `Стек от 1 до ${chipsText(MAX_STACK)}` };
  if (d.structure !== 'custom') return { body: { preset: d.structure, startingStack } };
  const max = d.unit === 'min' ? MAX_LEVEL_MINUTES : MAX_LEVEL_HANDS;
  const length = whole(d.length, 1, max);
  if (length === null) return { error: d.unit === 'min' ? `Уровень от 1 до ${max} минут` : `Уровень от 1 до ${max} раздач` };
  return { body: { preset: 'normal', startingStack, ...(d.unit === 'min' ? { levelMinutes: length } : { levelHands: length }) } };
}

/** The same tournament once more: stack, levels and their length as they were. */
export function rematchBody(tv: TournamentView): TournamentBody {
  return {
    startingStack: tv.startingStack,
    levels: tv.levels,
    ...(tv.levelMinutes !== null ? { levelMinutes: tv.levelMinutes } : { levelHands: tv.levelHands! }),
    lateRegLevels: tv.lateRegLevels,
  };
}

/** The first levels the form would make, for a line under it. */
export function draftLevels(d: Draft): Level[] {
  const stack = whole(d.stack, 1, MAX_STACK);
  return stack === null ? [] : presetLevels(stack);
}

export const blindsText = (l: Level): string => `${chipsText(l.small)}/${chipsText(l.big)}`;

export const anteText = (l: Level): string => (l.ante ? `анте ${chipsText(l.ante)}` : '');

export type LevelClock =
  | { kind: 'time'; left: number; total: number }
  | { kind: 'paused'; left: number; total: number }
  | { kind: 'hands'; left: number; total: number }
  | { kind: 'last' }
  | { kind: 'none' };

/** How long the current level still runs, by the local clock. */
export function levelClock(tv: TournamentView, skew: number, now: number): LevelClock {
  if (tv.status === 'registering' || tv.status === 'finished') return { kind: 'none' };
  if (tv.level >= tv.levels.length - 1) return { kind: 'last' };
  if (tv.levelMinutes !== null) {
    const total = tv.levelMinutes * 60_000;
    if (tv.levelEndsAt !== null) return { kind: 'time', left: Math.max(0, Math.min(total, tv.levelEndsAt + skew - now)), total };
    return { kind: 'paused', left: Math.min(total, tv.levelLeftMs ?? total), total };
  }
  return { kind: 'hands', left: tv.levelHandsLeft ?? 0, total: tv.levelHands ?? 1 };
}

export function clockText(ms: number): string {
  const s = Math.ceil(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

export const nextLevel = (tv: TournamentView): Level | null => tv.levels[tv.level + 1] ?? null;

const stake = (s: SeatView) => s.chips + s.bet;

/** My place by chips among the players still in: equal stacks share it. */
export function chipPlace(t: TableView): { place: number; of: number } | null {
  const me = t.you.seat !== null ? t.seats[t.you.seat] : null;
  if (!t.tournament || t.tournament.status === 'registering' || !me) return null;
  const alive = t.seats.filter((s): s is SeatView => !!s && stake(s) > 0);
  return { place: 1 + alive.filter((s) => stake(s) > stake(me)).length, of: t.tournament.playersLeft };
}

export interface Row {
  place: number;
  userId: string;
  name: string;
  photo: string | null;
  chips: number | null;
  out: StandingView | null;
}

/** Everyone in the tournament from the top: players still in by chips, then the busted by place. */
export function standingRows(t: TableView): Row[] {
  const tv = t.tournament;
  if (!tv) return [];
  const out = new Set(tv.standings.map((x) => x.userId));
  const alive = t.seats
    .filter((s): s is SeatView => !!s && !out.has(s.userId))
    .sort((a, b) => stake(b) - stake(a));
  const rows: Row[] = alive.map((s) => ({
    place: 1 + alive.filter((o) => stake(o) > stake(s)).length,
    userId: s.userId,
    name: s.name,
    photo: s.photo,
    chips: stake(s),
    out: null,
  }));
  for (const x of tv.standings) rows.push({ place: x.place, userId: x.userId, name: x.name, photo: x.photo, chips: null, out: x });
  return rows;
}

const sameTournament = (prev: TableView | null, next: TableView): prev is TableView & { tournament: TournamentView } =>
  !!prev && prev.id === next.id && !!prev.tournament && !!next.tournament;

/** Players who went out between two states, best place first. */
export function newBusts(prev: TableView | null, next: TableView): StandingView[] {
  if (!sameTournament(prev, next)) return [];
  const known = new Set(prev.tournament.standings.map((x) => x.userId));
  return next.tournament!.standings.filter((x) => x.bustedAt !== null && !known.has(x.userId));
}

export type Rise = { kind: 'start' | 'level'; level: Level };

/** The tournament started or the blinds went up between two states. */
export function levelRise(prev: TableView | null, next: TableView): Rise | null {
  if (!sameTournament(prev, next)) return null;
  const a = prev.tournament;
  const b = next.tournament!;
  const level = b.levels[b.level]!;
  if (a.status === 'registering' && b.status === 'running') return { kind: 'start', level };
  return b.level > a.level && b.status !== 'finished' ? { kind: 'level', level } : null;
}

export const finishedNow = (prev: TableView | null, next: TableView): boolean =>
  sameTournament(prev, next) && prev.tournament.status !== 'finished' && next.tournament!.status === 'finished';

/**
 * The table with busted players still in their seats, as they were when the hand ended, and the
 * tournament as it stood before, so the felt can finish showing that hand before anyone is out.
 */
export function holdBusted(prev: TableView, next: TableView, ids: readonly string[]): TableView {
  const seats = [...next.seats];
  let mine: number | null = next.you.seat;
  prev.seats.forEach((s, i) => {
    if (!s || !ids.includes(s.userId) || seats[i]) return;
    seats[i] = { ...s, chips: 0, bet: 0 };
    if (s.userId === next.you.userId) mine = i;
  });
  return { ...next, seats, running: prev.running, tournament: prev.tournament, you: { ...next.you, seat: mine } };
}

/** Before the start nobody has chips yet: seats show the stack they will get. */
export function withStacks(t: TableView): TableView {
  const stack = t.tournament!.startingStack;
  return { ...t, seats: t.seats.map((s) => s && { ...s, chips: stack }) };
}

/** First, second, third as they stand on a podium: second on the left, the winner in the middle. */
export function podium(standings: readonly StandingView[]): StandingView[] {
  const [a, b, c] = standings;
  return [b, a, c].filter((x): x is StandingView => !!x);
}

export const placeText = (place: number): string => `${place} место`;
