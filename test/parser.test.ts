import { describe, expect, it } from 'vitest';
import { cardsLabel } from '../src/engine/cards.ts';
import { parseInput, type Query } from '../src/engine/parser.ts';

function ok(input: string): Query {
  const r = parseInput(input);
  if (!r.ok) throw new Error(`«${input}» не разобрано: ${r.error}`);
  return r.query;
}

function error(input: string): string {
  const r = parseInput(input);
  if (r.ok) throw new Error(`«${input}» разобрано, хотя не должно: ${JSON.stringify(r.query)}`);
  return r.error;
}

const view = (q: Query) => ({
  hero: cardsLabel(q.hero),
  board: cardsLabel(q.board),
  opponents: q.opponents,
  ...(q.pot !== undefined ? { pot: q.pot, bet: q.bet } : {}),
});

describe('examples from the brief', () => {
  it.each([
    ['Тт3ч флоп Дп Вб 2т ещё 2', { hero: 'Т♣ 3♥', board: 'Д♠ В♦ 2♣', opponents: 2 }],
    ['ТК', { hero: 'Т♠ К♥', board: '', opponents: 1 }],
    ['ТКо', { hero: 'Т♠ К♥', board: '', opponents: 1 }],
    ['ТКs', { hero: 'Т♠ К♠', board: '', opponents: 1 }],
    ['AKs', { hero: 'Т♠ К♠', board: '', opponents: 1 }],
    ['99 x3', { hero: '9♠ 9♥', board: '', opponents: 3 }],
    ['AhKh flop Qh 7h 2c', { hero: 'Т♥ К♥', board: 'Д♥ 7♥ 2♣', opponents: 1 }],
    [
      'A♠K♠ Q♥ J♦ 2♣ терн 9т ривер 3п против 4 банк 120 ставка 40',
      { hero: 'Т♠ К♠', board: 'Д♥ В♦ 2♣ 9♣ 3♠', opponents: 4, pot: 120, bet: 40 },
    ],
    ['7т7б флоп Тт Дп 2ч тёрн Кп', { hero: '7♣ 7♦', board: 'Т♣ Д♠ 2♥ К♠', opponents: 1 }],
    ['Тт3ч флоп Дп Вб 2т ещё 2 банк 100 ставка 25', { hero: 'Т♣ 3♥', board: 'Д♠ В♦ 2♣', opponents: 2, pot: 100, bet: 25 }],
  ])('%s', (input, expected) => {
    expect(view(ok(input))).toEqual(expected);
  });
});

describe('notation', () => {
  it('Russian ranks and suits, any case for unambiguous letters', () => {
    expect(view(ok('Дч Вп'))).toMatchObject({ hero: 'Д♥ В♠' });
    expect(view(ok('дч вп'))).toMatchObject({ hero: 'Д♥ В♠' });
    expect(view(ok('КБ 10П'))).toMatchObject({ hero: 'К♦ 10♠' });
  });

  it('English ranks and suits, case-insensitive', () => {
    expect(view(ok('as KD'))).toMatchObject({ hero: 'Т♠ К♦' });
    expect(view(ok('Tc Jd'))).toMatchObject({ hero: '10♣ В♦' });
    expect(view(ok('qh 2S'))).toMatchObject({ hero: 'Д♥ 2♠' });
  });

  it('suit symbols, with or without emoji variation selectors', () => {
    expect(view(ok('A♠ 10♥'))).toMatchObject({ hero: 'Т♠ 10♥' });
    expect(view(ok('К♦\uFE0FВ♣\uFE0F'))).toMatchObject({ hero: 'К♦ В♣' });
  });

  it('cards glued together and board without street words', () => {
    expect(view(ok('Тт3чДпВб2т'))).toMatchObject({ hero: 'Т♣ 3♥', board: 'Д♠ В♦ 2♣' });
    expect(view(ok('AhKh Qh 7h 2c 3d'))).toMatchObject({ board: 'Д♥ 7♥ 2♣ 3♦' });
  });

  it('street words in several forms', () => {
    expect(view(ok('Тт Кт флопе Дт Вт 2ч терн 3п river 4п'))).toMatchObject({
      board: 'Д♣ В♣ 2♥ 3♠ 4♠',
    });
  });

  it('flop word followed by flop and turn cards', () => {
    expect(view(ok('Тт Кт флоп Дт Вт 2ч 3п'))).toMatchObject({ board: 'Д♣ В♣ 2♥ 3♠' });
  });
});

describe('Cyrillic / Latin look-alikes', () => {
  it('Cyrillic Т is an ace, Latin T is a ten', () => {
    expect(view(ok('Тп Кп'))).toMatchObject({ hero: 'Т♠ К♠' });
    expect(view(ok('Ts Ks'))).toMatchObject({ hero: '10♠ К♠' });
    expect(view(ok('10п Кп'))).toMatchObject({ hero: '10♠ К♠' });
  });

  it('lowercase т right after a rank is the clubs suit, uppercase Т is a new rank', () => {
    expect(view(ok('Тт Кч'))).toMatchObject({ hero: 'Т♣ К♥' });
    expect(view(ok('тт кч'))).toMatchObject({ hero: 'Т♣ К♥' });
    expect(view(ok('ТТ'))).toMatchObject({ hero: 'Т♠ Т♥' });
    expect(view(ok('КТ'))).toMatchObject({ hero: 'К♠ Т♥' });
    expect(view(ok('Кт Дт'))).toMatchObject({ hero: 'К♣ Д♣' });
  });

  it('Latin T with a Russian suit is ambiguous', () => {
    expect(error('Tп Кп')).toMatch(/латинская T — десятка/);
    expect(error('Tт Кп')).toMatch(/латинская T — десятка/);
  });

  it('Cyrillic Т with an English suit is ambiguous', () => {
    expect(error('Тs Kd')).toMatch(/русская Т — туз/);
  });

  it('mixing Russian and English letters is refused when a Т/T is involved', () => {
    expect(error('Тп K♠')).toMatch(/Смешаны русские и латинские/);
    expect(error('T♠ Кп')).toMatch(/Смешаны русские и латинские/);
    expect(view(ok('Кh Дd'))).toMatchObject({ hero: 'К♥ Д♦' });
  });

  it('Cyrillic В is a jack, Latin B is not a card', () => {
    expect(view(ok('Вч Вп'))).toMatchObject({ hero: 'В♥ В♠' });
    expect(error('Bч Кп')).toMatch(/«B» латинская.*Валет — русская В или J/);
  });

  it('the suggested spelling uses the Cyrillic Т', () => {
    expect(error('Tп Кп')).toContain('или Тп');
    expect(error('Тт Кч 1ч')).toMatch(/десятка пишется как 10/);
  });

  it('a lone «тт» is the ace of clubs and gets a hint', () => {
    expect(error('тт')).toMatch(/«Тт» — это одна карта, туз треф; пара тузов без мастей — «ТТ»/);
  });
});

describe('opponents', () => {
  it.each([
    ['Тт Кч ещё 2', 2],
    ['Тт Кч еще 2', 2],
    ['Тт Кч x2', 2],
    ['Тт Кч х2', 2],
    ['Тт Кч x 5', 5],
    ['Тт Кч 2 игрока', 2],
    ['Тт Кч против 3', 3],
    ['Тт Кч против 3 игроков', 3],
    ['Тт Кч vs 3', 3],
    ['Тт Кч', 1],
    ['Тт Кч против 8', 8],
  ])('%s → %i', (input, n) => {
    expect(ok(input).opponents).toBe(n);
  });

  it('out of range', () => {
    expect(error('Тт Кч против 9')).toMatch(/от 1 до 8/);
    expect(error('Тт Кч x0')).toMatch(/от 1 до 8/);
    expect(error('Тт Кч против')).toMatch(/нужно число соперников/);
  });

  it('conflicting counts', () => {
    expect(error('Тт Кч x2 против 3')).toMatch(/указано дважды/);
  });
});

describe('pot and bet', () => {
  it('Russian and English words, decimals', () => {
    expect(ok('Тт Кч банк 120 ставка 40')).toMatchObject({ pot: 120, bet: 40 });
    expect(ok('Тт Кч pot 120 bet 40')).toMatchObject({ pot: 120, bet: 40 });
    expect(ok('Тт Кч банк 12,5 ставка 2.5')).toMatchObject({ pot: 12.5, bet: 2.5 });
  });

  it('needs both numbers', () => {
    expect(error('Тт Кч банк 120')).toMatch(/нужна ещё ставка/);
    expect(error('Тт Кч ставка 40')).toMatch(/нужен ещё банк/);
    expect(error('Тт Кч банк ставка 40')).toMatch(/После «банк» нужна сумма/);
    expect(error('Тт Кч банк 100 ставка 0')).toMatch(/больше нуля/);
  });
});

describe('errors', () => {
  it('empty input', () => {
    expect(error('   ')).toMatch(/Пусто/);
  });

  it('duplicate cards', () => {
    expect(error('Тт Кч флоп Тт Дп 2ч')).toBe('Карта Т♣ указана дважды');
    expect(error('AhAh')).toBe('Карта Т♥ указана дважды');
  });

  it('board sizes other than 0, 3, 4, 5', () => {
    expect(error('Тт Кч Дп')).toMatch(/0, 3, 4 или 5 карт, а указано 1/);
    expect(error('Тт Кч Дп Вп')).toMatch(/указано 2/);
    expect(error('Тт Кч Дп Вп 2п 3п 4п 5п')).toMatch(/указано 6/);
    expect(error('Тт Кч флоп Дп Вп')).toMatch(/После «флоп» нужно 3 карты, а указано: 2/);
    expect(error('Тт Кч флоп Дп Вп 2ч терн 3п 4п')).toMatch(/После «тёрн» нужно 1 карта/);
  });

  it('turn or river without the earlier streets', () => {
    expect(error('7т7б тёрн Кп')).toMatch(/Перед словом «тёрн» на столе должно быть 3 карты, а сейчас 0/);
    expect(error('7т7б флоп Тт Дп 2ч ривер Кп')).toMatch(/«ривер».*4 карты, а сейчас 3/);
  });

  it('missing hole cards', () => {
    expect(error('флоп Дп Вб 2т')).toMatch(/Сначала свои две карты/);
    expect(error('Кп')).toMatch(/Нужно две свои карты, понятно только: К♠/);
    expect(error('против 2')).toMatch(/Нужно две свои карты/);
  });

  it('card without a suit', () => {
    expect(error('Тт К')).toMatch(/нет масти/);
    expect(error('Тт Кч Д В 2')).toMatch(/нет масти/);
  });

  it('suits are required after the flop', () => {
    expect(error('ТК флоп Дп Вб 2т')).toMatch(/Без мастей можно только до флопа/);
  });

  it('suited pair is impossible', () => {
    expect(error('99s')).toMatch(/пара не бывает одномастной/);
  });

  it('unknown words and symbols', () => {
    expect(error('Тт Кч привет')).toMatch(/Непонятно «привет»/);
    expect(error('Тт Кч Zp')).toMatch(/символ «Z»/);
  });
});
