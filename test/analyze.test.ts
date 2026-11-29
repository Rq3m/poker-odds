import { describe, expect, it } from 'vitest';
import { analyze, formatResult, hint, potOdds } from '../src/engine/analyze.ts';
import { calculateEquity } from '../src/engine/equity.ts';
import { parseInput, type Query } from '../src/engine/parser.ts';
import { styleRange } from '../src/engine/ranges.ts';

const query = (input: string): Query => {
  const r = parseInput(input);
  if (!r.ok) throw new Error(r.error);
  return r.query;
};

describe('pot odds', () => {
  it('required equity is bet / (pot + bet)', () => {
    expect(potOdds(120, 40, 0.3).required).toBe(0.25);
    expect(potOdds(100, 25, 0.3).required).toBe(0.2);
    expect(potOdds(100, 100, 0.3).required).toBe(0.5);
  });

  it('margin and verdict', () => {
    const odds = potOdds(120, 40, 0.314);
    expect(odds.margin).toBeCloseTo(0.064, 12);
    expect(odds.profitable).toBe(true);
    expect(potOdds(120, 40, 0.2).profitable).toBe(false);
  });
});

describe('hint', () => {
  it('with pot odds: pays off, does not, or borderline', () => {
    expect(hint(0.314, 2, potOdds(120, 40, 0.314))).toBe('Колл окупается с запасом 6.4 п.п.');
    expect(hint(0.15, 2, potOdds(120, 40, 0.15))).toBe('Колл не окупается: не хватает 10.0 п.п.');
    expect(hint(0.26, 2, potOdds(120, 40, 0.26))).toBe('На грани: эквити выше нужного всего на 1.0 п.п.');
    expect(hint(0.24, 2, potOdds(120, 40, 0.24))).toBe('На грани: эквити ниже нужного всего на 1.0 п.п.');
  });

  it('without pot odds the bucket depends on the number of opponents', () => {
    expect(hint(0.4, 1, null)).toBe('Слабая рука: средняя доля на двоих — 50%');
    expect(hint(0.4, 3, null)).toBe('Сильная рука: средняя доля на четверых — 25%');
    expect(hint(0.6, 1, null)).toBe('Выше среднего: средняя доля на двоих — 50%');
    expect(hint(0.12, 8, null)).toBe('Средняя рука: средняя доля на девятерых — 11%');
  });
});

describe('analyze + formatResult', () => {
  it('flop with draw and pot odds', () => {
    const a = analyze(query('Тч Кч флоп Дч 7ч 2т банк 100 ставка 25 любые'));
    expect(a.equity.exact).toBe(true);
    expect(a.outs?.count).toBe(9);
    expect(formatResult(a)).toBe(
      [
        'Т♥ К♥ | Д♥ 7♥ 2♣ · против 1 (любой)',
        'Эквити 72.7%',
        'Ауты 9 (флеш) → тёрн 19.1% · к риверу 35.0%',
        'На пару: 6 (тузы, короли) → тёрн 12.8% · к риверу 24.1%',
        'Пот-оддс: нужно 20.0% → колл окупается с запасом 52.7 п.п.',
      ].join('\n'),
    );
  });

  it('preflop: no outs line, strength hint', () => {
    const text = formatResult(analyze(query('ТТ x8 any')));
    const lines = text.split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe('Т♠ Т♥ · против 8 (любые)');
    expect(lines[1]).toMatch(/^Эквити 34\.\d%$/);
    expect(lines[2]).toBe('Сильная рука: средняя доля на девятерых — 11%');
  });

  it('turn: chance for the river only', () => {
    const text = formatResult(analyze(query('9п 8п флоп 7б 6т 2ч терн Кб')));
    expect(text).toContain('Ауты 8 (стрит) → ривер 17.4%');
    expect(text).not.toContain('на пару');
  });

  it('only top-pair outs: one line', () => {
    const text = formatResult(analyze(query('Тт3ч флоп Дп Вб 2т ещё 2')));
    expect(text.split('\n')[2]).toBe('Ауты 0 · на пару: 3 (тузы) → тёрн 6.4% · к риверу 12.5%');
  });

  it('dead cards are marked in the first line', () => {
    const lines = formatResult(analyze(query('AhKh flop Qh 7h 2c dead 9h 3h any'))).split('\n');
    expect(lines[0]).toBe('Т♥ К♥ | Д♥ 7♥ 2♣ · против 1 (любой) · без 9♥ 3♥');
    expect(lines[2]).toBe('Ауты 7 (флеш) → тёрн 15.6% · к риверу 29.0%');
  });

  it('never more than 5 lines', () => {
    const text = formatResult(analyze(query('Тч Кч флоп Дч 7ч 2т против 3 банк 100 ставка 25')));
    expect(text.split('\n')).toHaveLength(5);
  });

  it('split share is shown when it matters', () => {
    const text = formatResult(analyze(query('2т 3б Тп Кп Дб Вт 10ч')));
    expect(text).toContain('Эквити 50.0% · делёж 100%');
  });

  it('no outs', () => {
    const text = formatResult(analyze(query('9т 3ч флоп Дп Вб 2т ещё 2 банк 100 ставка 25 любые')));
    expect(text.split('\n')[2]).toBe('Аутов на усиление нет');
    expect(text.split('\n')[3]).toBe('Пот-оддс: нужно 20.0% → колл не окупается: не хватает 7.8 п.п.');
  });
});

describe('opponent style in analyze and formatResult', () => {
  it('the first line names the style, singular for one opponent', () => {
    expect(formatResult(analyze(query('Тт Кч против 2'))).split('\n')[0]).toBe('Т♣ К♥ · против 2 (обычные)');
    expect(formatResult(analyze(query('Тт Кч тайт'))).split('\n')[0]).toBe('Т♣ К♥ · против 1 (тайтовый)');
    expect(formatResult(analyze(query('Тт Кч луз x3 нет 2п'))).split('\n')[0]).toBe('Т♣ К♥ · против 3 (лузовые) · без 2♠');
  });

  it('equity is the style range equity', () => {
    const q = query('Тт Кч флоп Дп Вб 2т против 2 тайт');
    const r = calculateEquity({
      hero: q.hero,
      board: q.board,
      randomOpponents: 2,
      opponentRange: styleRange('tight').combos,
    });
    expect(analyze(q).equity).toEqual(r);
    expect(analyze(query('Тт Кч флоп Дп Вб 2т против 2 любые')).equity).toEqual(
      calculateEquity({ hero: q.hero, board: q.board, randomOpponents: 2 }),
    );
  });

  // K♠Q♥ heads-up: 61.3% vs any two cards, 42.1% vs tight (Monte Carlo, SE 0.11 pp).
  it('the strength hint follows the style equity', () => {
    expect(analyze(query('КДо любые')).hint).toBe('Выше среднего: средняя доля на двоих — 50%');
    expect(analyze(query('КДо тайт')).hint).toBe('Слабая рука: средняя доля на двоих — 50%');
    expect(analyze(query('ТДо против 2 любые')).hint).toBe('Выше среднего: средняя доля на троих — 33%');
    expect(analyze(query('ТДо против 2 тайт')).hint).toBe('Средняя рука: средняя доля на троих — 33%');
  });
});
