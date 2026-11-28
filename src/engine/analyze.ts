import { cardsLabel } from './cards.ts';
import { calculateEquity, type EquityOptions, type EquityResult } from './equity.ts';
import { findOuts, type OutsResult } from './outs.ts';
import type { Query } from './parser.ts';

export interface PotOdds {
  pot: number;
  bet: number;
  required: number;
  margin: number;
  profitable: boolean;
}

export interface Analysis {
  query: Query;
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
  const equity = calculateEquity(
    { hero: query.hero, board: query.board, randomOpponents: query.opponents },
    options,
  );
  const outs = findOuts(query.hero, query.board);
  const odds =
    query.pot !== undefined && query.bet !== undefined ? potOdds(query.pot, query.bet, equity.equity) : null;
  return { query, equity, outs, potOdds: odds, hint: hint(equity.equity, query.opponents, odds) };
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

export const pct = (x: number, digits = 1): string => `${(x * 100).toFixed(digits)}%`;
const pp = (x: number): string => `${(x * 100).toFixed(1)} п.п.`;

export function formatResult(a: Analysis): string {
  const { query, equity, outs, potOdds: odds } = a;
  const head = query.board.length ? `${cardsLabel(query.hero)} | ${cardsLabel(query.board)}` : cardsLabel(query.hero);
  const lines = [`${head} · против ${query.opponents}`];

  lines.push(`Эквити ${pct(equity.equity)}` + (equity.tie >= 0.01 ? ` · делёж ${pct(equity.tie, 0)}` : ''));

  if (outs) {
    if (outs.count === 0) lines.push('Аутов на усиление нет');
    else {
      const groups =
        outs.groups.length === 1
          ? outs.groups[0]!.label
          : outs.groups.map((g) => `${g.label} ${g.cards.length}`).join(', ');
      const chances =
        outs.street === 'flop'
          ? `тёрн ${pct(outs.nextCard)} · к риверу ${pct(outs.byRiver)}`
          : `ривер ${pct(outs.nextCard)}`;
      lines.push(`Ауты ${outs.count} (${groups}) → ${chances}`);
    }
  }

  if (odds) lines.push(`Пот-оддс: нужно ${pct(odds.required)} · у тебя ${pct(equity.equity)}`);
  lines.push(a.hint);
  return lines.join('\n');
}
