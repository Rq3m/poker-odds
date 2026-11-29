import { STREET_CARDS, STREETS, actionLabel, actionRanges, type Combo, type Street } from './actions.ts';
import { cardsLabel } from './cards.ts';
import { calculateEquity, type EquityOptions, type EquityResult, type Live } from './equity.ts';
import { findOuts, type Chances, type OutsResult } from './outs.ts';
import type { Query } from './parser.ts';
import { styleLabel, styleRange } from './ranges.ts';

export interface PotOdds {
  pot: number;
  bet: number;
  required: number;
  margin: number;
  profitable: boolean;
}

/** Opponent ranges of a query once the villains' actions are applied. */
export interface Ranges {
  /** One per opponent (the aggressor first), or none: every opponent from `opponentRange`. */
  opponentRanges?: Combo[][];
  opponentRange?: Live;
  /** Streets whose bet or raise narrowed the ranges. */
  applied: Street[];
  /** Live combos of the aggressor and of each caller; null without narrowing. */
  aggressor: number | null;
  caller: number | null;
  /** Why some actions were left out, in Russian. */
  note: string | null;
}

export function rangesFor(query: Query): Ranges {
  const base = query.style === 'any' ? undefined : styleRange(query.style).combos;
  const plain: Ranges = { opponentRange: base, applied: [], aggressor: null, caller: null, note: null };
  if (query.board.length < 3 || !query.actions) return plain;
  const r = actionRanges(
    base ?? styleRange('any').combos,
    query.board,
    query.actions,
    query.style,
    query.opponents,
    [...query.hero, ...query.board, ...query.dead],
  );
  if (!r.applied.length) return { ...plain, note: r.note };
  return {
    opponentRanges: r.ranges,
    applied: r.applied,
    aggressor: r.ranges[0]!.length,
    caller: query.opponents > 1 ? r.ranges[1]!.length : null,
    note: r.note,
  };
}

export interface Analysis {
  query: Query;
  ranges: Ranges;
  equity: EquityResult;
  outs: OutsResult | null;
  potOdds: PotOdds | null;
  hint: string;
}

export const BORDERLINE = 0.02;

export function potOdds(pot: number, bet: number, equity: number): PotOdds {
  const required = bet / (pot + bet);
  const margin = equity - required;
  return { pot, bet, required, margin, profitable: margin > 0 };
}

export function analyze(query: Query, options?: EquityOptions): Analysis {
  const ranges = rangesFor(query);
  const equity = calculateEquity(
    {
      hero: query.hero,
      board: query.board,
      randomOpponents: query.opponents,
      opponentRange: ranges.opponentRange,
      opponentRanges: ranges.opponentRanges,
      dead: query.dead,
    },
    options,
  );
  const outs = findOuts(query.hero, query.board, query.dead);
  const odds =
    query.pot !== undefined && query.bet !== undefined ? potOdds(query.pot, query.bet, equity.equity) : null;
  return { query, ranges, equity, outs, potOdds: odds, hint: hint(equity.equity, query.opponents, odds) };
}

const TABLE_OF = ['', '', 'двоих', 'троих', 'четверых', 'пятерых', 'шестерых', 'семерых', 'восьмерых', 'девятерых'];

export function hint(equity: number, opponents: number, odds: PotOdds | null): string {
  if (odds) {
    const gap = pp(Math.abs(odds.margin));
    if (Math.abs(odds.margin) < BORDERLINE) {
      return `На грани: эквити ${odds.margin >= 0 ? 'выше' : 'ниже'} нужного всего на ${gap}`;
    }
    return odds.profitable ? `Колл окупается с запасом ${gap}` : `Колл не окупается: не хватает ${gap}`;
  }
  const fair = 1 / (opponents + 1);
  const ratio = equity / fair;
  const bucket =
    ratio >= 1.6 ? 'Сильная рука' : ratio >= 1.15 ? 'Выше среднего' : ratio >= 0.85 ? 'Средняя рука' : 'Слабая рука';
  return `${bucket}: средняя доля на ${TABLE_OF[opponents + 1]} — ${pct(fair, 0)}`;
}

const plural = (n: number, one: string, few: string, many: string): string => {
  const t = n % 100;
  const u = n % 10;
  return t >= 11 && t <= 14 ? many : u === 1 ? one : u >= 2 && u <= 4 ? few : many;
};
export const hands = (n: number): string => `${n} ${plural(n, 'рука', 'руки', 'рук')}`;

export const pct = (x: number, digits = 1): string => `${(x * 100).toFixed(digits)}%`;
const pp = (x: number): string => `${(x * 100).toFixed(1)} п.п.`;

export function formatResult(a: Analysis): string {
  const { query, equity, outs, potOdds: odds } = a;
  const head = query.board.length ? `${cardsLabel(query.hero)} | ${cardsLabel(query.board)}` : cardsLabel(query.hero);
  const versus = `против ${query.opponents} (${styleLabel(query.style, query.opponents)})`;
  const lines = [`${head} · ${versus}` + (query.dead.length ? ` · без ${cardsLabel(query.dead)}` : '')];

  const said = STREETS.filter((st) => query.actions?.[st] && query.board.length >= STREET_CARDS[st]);
  if (said.length) {
    const r = a.ranges;
    const sizes =
      r.aggressor === null
        ? ''
        : ` → у агрессора ${hands(r.aggressor)}` + (r.caller === null ? '' : `, у остальных по ${hands(r.caller)}`);
    lines.push(`Действия: ${said.map((st) => actionLabel(st, query.actions![st]!)).join(', ')}${sizes}`);
    if (r.note) lines.push(r.note);
  }

  lines.push(`Эквити ${pct(equity.equity)}` + (equity.tie >= 0.01 ? ` · делёж ${pct(equity.tie, 0)}` : ''));

  if (outs) {
    const chances = (c: Chances): string =>
      outs.street === 'flop' ? `тёрн ${pct(c.nextCard)} · к риверу ${pct(c.byRiver)}` : `ривер ${pct(c.nextCard)}`;
    const pair = outs.pair && `на пару: ${outs.pair.count} (${outs.pair.groups.map((g) => g.label).join(', ')})`;

    if (outs.count > 0) {
      const groups =
        outs.groups.length === 1
          ? outs.groups[0]!.label
          : outs.groups.map((g) => `${g.label} ${g.cards.length}`).join(', ');
      lines.push(`Ауты ${outs.count} (${groups}) → ${chances(outs)}`);
      if (outs.pair) lines.push(`${pair![0]!.toUpperCase()}${pair!.slice(1)} → ${chances(outs.pair)}`);
    } else if (outs.pair) {
      lines.push(`Ауты 0 · ${pair} → ${chances(outs.pair)}`);
    } else {
      lines.push('Аутов на усиление нет');
    }
  }

  lines.push(odds ? `Пот-оддс: нужно ${pct(odds.required)} → ${a.hint[0]!.toLowerCase()}${a.hint.slice(1)}` : a.hint);
  return lines.join('\n');
}
