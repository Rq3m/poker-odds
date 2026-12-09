import { rankOf, suitOf, type Card } from '../../../src/engine/cards.ts';
import { categoryOf, FULL_HOUSE, HIGH_CARD, QUADS, STRAIGHT_FLUSH } from '../../../src/engine/evaluator.ts';
import { evaluateHand, variantEquity, VARIANTS, type Variant } from '../../../src/engine/variants.ts';
import type { HandRecord, PlayerLine } from './record.ts';

export const ACHIEVEMENTS = {
  royal_flush: { title: 'Королевская рука', description: 'Собрать роял-флеш' },
  straight_flush: { title: 'Стрит-флеш', description: 'Собрать стрит-флеш' },
  quads: { title: 'Каре', description: 'Собрать каре' },
  full_house: { title: 'Фулл-хаус', description: 'Собрать фулл-хаус' },
  streak_3: { title: 'Хет-трик', description: 'Выиграть три раздачи подряд за одним столом' },
  streak_5: { title: 'Пятёрка', description: 'Выиграть пять раздач подряд за одним столом' },
  streak_10: { title: 'Без промаха', description: 'Выиграть десять раздач подряд за одним столом' },
  bluff: {
    title: 'Покерфейс',
    description: 'Забрать банк от 10 больших блайндов без вскрытия, поставив на ривере без пары',
  },
  aces_lost: { title: 'Тузы биты', description: 'Проиграть с карманными тузами' },
  seven_deuce: { title: 'Семь-два', description: 'Выиграть с 7-2 разномастными' },
  bad_beat: { title: 'Бэд-бит', description: 'Проиграть олл-ин, будучи фаворитом на 90% и больше' },
} as const;

export type AchievementCode = keyof typeof ACHIEVEMENTS;

export const STREAKS: readonly [number, AchievementCode][] = [
  [3, 'streak_3'],
  [5, 'streak_5'],
  [10, 'streak_10'],
];

export const BLUFF_POT_BB = 10;
export const FAVOURITE = 0.9;

const ACE = 12;
const SEVEN = 5;
const DEUCE = 0;

export interface ShownHand {
  variant: Variant;
  boards: Card[][];
  net: number;
  won: number;
  showdown: boolean;
  cards: Card[];
}

function madeHand(variant: Variant, hole: Card[], boards: Card[][]): AchievementCode | null {
  let best = -1;
  for (const board of boards) best = Math.max(best, evaluateHand(variant, hole, board));
  switch (categoryOf(best)) {
    case STRAIGHT_FLUSH:
      return ((best >> 16) & 15) === ACE ? 'royal_flush' : 'straight_flush';
    case QUADS:
      return 'quads';
    case FULL_HOUSE:
      return 'full_house';
    default:
      return null;
  }
}

/** What a fully shown hand earns: its best made hand over the boards, and the funny ones. */
export function shownAwards(h: ShownHand): AchievementCode[] {
  const { variant, cards } = h;
  if (cards.length !== VARIANTS[variant].holeCards) return [];
  const out: AchievementCode[] = [];
  const made = h.boards.every((b) => b.length === 5) && madeHand(variant, cards, h.boards);
  if (made) out.push(made);
  if (cards.length === 2) {
    const [a, b] = cards as [Card, Card];
    const ranks = [rankOf(a), rankOf(b)].sort((x, y) => x - y);
    if (ranks[0] === ACE && h.showdown && h.won === 0) out.push('aces_lost');
    if (ranks[0] === DEUCE && ranks[1] === SEVEN && suitOf(a) !== suitOf(b) && h.net > 0) out.push('seven_deuce');
  }
  return out;
}

/** Judged on the hole cards the server dealt; the award never says what they were. */
export function bluffed(r: HandRecord, p: PlayerLine): boolean {
  return (
    r.byFold &&
    p.net > 0 &&
    p.riverBet &&
    r.board.length === 5 &&
    r.pot >= BLUFF_POT_BB * r.bigBlind &&
    categoryOf(evaluateHand(r.variant, p.hole, r.board)) === HIGH_CARD
  );
}

/** Equity of every player still in when the all-in closed the betting, or null when no cards were left to come. */
export function allInEquities(r: HandRecord): Map<string, number> | null {
  if (r.allInBoard === null) return null;
  const board = r.board.slice(0, r.allInBoard);
  const live = r.players.filter((p) => !p.folded);
  const dead = r.players.filter((p) => p.folded).flatMap((p) => p.hole);
  return new Map(
    live.map((p) => [
      p.userId,
      variantEquity(
        r.variant,
        { hero: p.hole, board, villains: live.filter((q) => q !== p).map((q) => q.hole), dead },
        { iterations: 4000, exactLimit: 60_000 },
      ).equity,
    ]),
  );
}

export function badBeats(r: HandRecord): string[] {
  const equity = allInEquities(r);
  if (!equity) return [];
  return r.players.filter((p) => !p.folded && p.won === 0 && equity.get(p.userId)! >= FAVOURITE).map((p) => p.userId);
}
