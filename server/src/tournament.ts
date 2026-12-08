import { GameError } from './errors.ts';

export const MAX_BLIND = 1_000_000;
export const MAX_STACK = 10_000_000;
export const MAX_LEVELS = 40;
export const MAX_LEVEL_MINUTES = 120;
export const MAX_LEVEL_HANDS = 200;
export const DEFAULT_STACK = 1500;

export type Preset = 'fast' | 'normal' | 'long';

export interface Level {
  small: number;
  big: number;
  ante: number;
}

export interface TournamentConfig {
  startingStack: number;
  levels: Level[];
  levelMinutes: number | null;
  levelHands: number | null;
  lateRegLevels: number;
}

export interface Standing {
  place: number;
  userId: string;
  hands: number;
  bustedAt: number | null;
  handId: number | null;
}

export interface Tournament {
  config: TournamentConfig;
  status: 'registering' | 'running' | 'finished';
  level: number;
  levelEndsAt: number | null;
  levelLeftMs: number | null;
  handsInLevel: number;
  entrants: string[];
  hands: Record<string, number>;
  standings: Standing[];
  startedAt: number | null;
  finishedAt: number | null;
  next?: Rematch;
}

export interface Rematch {
  table: string;
  by: string;
}

const PRESET_MINUTES: Record<Preset, number> = { fast: 5, normal: 10, long: 15 };

const BASE_STACK = 1500;
const BASE_LEVELS: readonly (readonly [number, number, number])[] = [
  [10, 20, 0],
  [15, 30, 0],
  [25, 50, 0],
  [50, 100, 0],
  [75, 150, 0],
  [100, 200, 25],
  [150, 300, 25],
  [200, 400, 50],
  [300, 600, 75],
  [400, 800, 100],
  [600, 1200, 150],
  [800, 1600, 200],
  [1000, 2000, 250],
  [1500, 3000, 400],
  [2000, 4000, 500],
  [3000, 6000, 750],
  [4000, 8000, 1000],
  [6000, 12000, 1500],
  [8000, 16000, 2000],
  [10000, 20000, 2500],
];

const STEPS = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 7.5, 8, 10];

export function roundChips(x: number): number {
  if (x === 0) return 0;
  if (x <= 1) return 1;
  const p = 10 ** Math.floor(Math.log10(x));
  let best = 1;
  for (const s of STEPS) {
    const v = Math.max(1, Math.round(s * p));
    if (Math.abs(v - x) < Math.abs(best - x)) best = v;
  }
  return best;
}

export function presetLevels(startingStack: number): Level[] {
  const k = startingStack / BASE_STACK;
  const out: Level[] = [];
  for (const [small, big, ante] of BASE_LEVELS) {
    const l = { small: roundChips(small * k), big: roundChips(big * k), ante: roundChips(ante * k) };
    if (l.big > MAX_BLIND) break;
    const prev = out.at(-1);
    if (!prev || prev.small !== l.small || prev.big !== l.big || prev.ante !== l.ante) out.push(l);
  }
  return out;
}

const int = (x: unknown, min: number, max: number): x is number =>
  Number.isSafeInteger(x) && (x as number) >= min && (x as number) <= max;

function bad(): never {
  throw new GameError('bad_tournament');
}

function parseLevel(x: unknown): Level {
  if (typeof x !== 'object' || x === null) bad();
  const { small, big, ante = 0 } = x as Record<string, unknown>;
  if (!int(small, 1, MAX_BLIND) || !int(big, 1, MAX_BLIND) || small > big) bad();
  if (!int(ante, 0, big)) bad();
  return { small, big, ante };
}

export function parseTournament(x: unknown): TournamentConfig {
  if (typeof x !== 'object' || x === null) bad();
  const o = x as Record<string, unknown>;
  const startingStack = o.startingStack ?? DEFAULT_STACK;
  if (!int(startingStack, 1, MAX_STACK)) bad();

  let levels: Level[];
  let minutes: number | null = null;
  if (o.preset !== undefined) {
    if (o.levels !== undefined || typeof o.preset !== 'string' || !Object.hasOwn(PRESET_MINUTES, o.preset)) bad();
    levels = presetLevels(startingStack);
    minutes = PRESET_MINUTES[o.preset as Preset];
  } else {
    if (!Array.isArray(o.levels) || o.levels.length < 1 || o.levels.length > MAX_LEVELS) bad();
    levels = o.levels.map(parseLevel);
  }

  if (o.levelMinutes !== undefined && o.levelHands !== undefined) bad();
  let levelHands: number | null = null;
  if (o.levelMinutes !== undefined) {
    if (!int(o.levelMinutes, 1, MAX_LEVEL_MINUTES)) bad();
    minutes = o.levelMinutes;
  } else if (o.levelHands !== undefined) {
    if (!int(o.levelHands, 1, MAX_LEVEL_HANDS)) bad();
    levelHands = o.levelHands;
    minutes = null;
  }
  if (minutes === null && levelHands === null) bad();

  const lateRegLevels = o.lateRegLevels ?? 0;
  if (!int(lateRegLevels, 0, levels.length)) bad();
  return { startingStack, levels, levelMinutes: minutes, levelHands, lateRegLevels };
}

export function newTournament(config: TournamentConfig): Tournament {
  return {
    config,
    status: 'registering',
    level: 0,
    levelEndsAt: null,
    levelLeftMs: null,
    handsInLevel: 0,
    entrants: [],
    hands: {},
    standings: [],
    startedAt: null,
    finishedAt: null,
  };
}

export const levelMs = (c: TournamentConfig): number | null =>
  c.levelMinutes === null ? null : c.levelMinutes * 60_000;

export const registrationOpen = (t: Tournament): boolean =>
  t.status === 'registering' || (t.status === 'running' && t.level < t.config.lateRegLevels);

export interface Bust {
  userId: string;
  start: number;
}

/** Places for players busted in one hand: more chips at the start of the hand finish higher, equal stacks share. */
export function placesFor(busted: readonly Bust[], left: number): Map<string, number> {
  const sorted = [...busted].sort((a, b) => b.start - a.start);
  const places = new Map<string, number>();
  let next = left + 1;
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j < sorted.length && sorted[j]!.start === sorted[i]!.start) places.set(sorted[j++]!.userId, next);
    next += j - i;
    i = j;
  }
  return places;
}
