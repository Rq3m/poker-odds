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
  ...(q.dead.length ? { dead: cardsLabel(q.dead) } : {}),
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

describe('dead cards', () => {
  it.each(['нет', 'вышли', 'вышла', 'вышел', 'мёртвые', 'мертвые', 'мёртвая', 'мертвый', 'dead', 'Нет', 'DEAD'])(
    '%s Кп 7ч',
    (word) => {
      expect(view(ok(`Тт Кч флоп Дп Вб 2т ${word} Кп 7ч`))).toMatchObject({ board: 'Д♠ В♦ 2♣', dead: 'К♠ 7♥' });
    },
  );

  it('anywhere after the hand; the next keyword ends the clause', () => {
    expect(view(ok('Тт Кч нет Кп флоп Дп Вб 2т ещё 2'))).toEqual({
      hero: 'Т♣ К♥',
      board: 'Д♠ В♦ 2♣',
      dead: 'К♠',
      opponents: 2,
    });
    expect(view(ok('Тт Кч флоп Дп Вб 2т нет Кп 7ч против 3 банк 100 ставка 20'))).toMatchObject({
      dead: 'К♠ 7♥',
      opponents: 3,
      pot: 100,
    });
    expect(view(ok('AhKh flop Qh 7h 2c dead 9h3h'))).toMatchObject({ dead: '9♥ 3♥' });
  });

  it('shorthand hands avoid dead cards and keep their shape', () => {
    expect(view(ok('ТКо нет Тп Тб x2 банк 100 ставка 30'))).toMatchObject({ hero: 'Т♥ К♠', dead: 'Т♠ Т♦' });
    expect(view(ok('ТКs нет Кп Тч'))).toMatchObject({ hero: 'Т♦ К♦' });
    expect(view(ok('99 нет 9п'))).toMatchObject({ hero: '9♥ 9♦' });
    expect(view(ok('ТК нет Кп Кч Кб'))).toMatchObject({ hero: 'Т♠ К♣' });
  });

  it('shorthand with every fitting card dead is an error', () => {
    expect(error('ТТ нет Тп Тб Тч')).toBe('Для «ТТ» не осталось карт: все подходящие указаны как вышедшие');
    expect(error('ТКs нет Тп Тч Тб Тт')).toMatch(/Для «ТКs» не осталось карт/);
  });

  it('defaults to none', () => {
    expect(ok('Тт Кч').dead).toEqual([]);
  });

  it('errors', () => {
    expect(error('Тт Кч нет')).toMatch(/После «нет» нужны карты с мастью/);
    expect(error('Тт Кч вышли флоп Дп Вб 2т')).toMatch(/После «вышли» нужны карты/);
    expect(error('Тт Кч нет К')).toMatch(/нет масти/);
    expect(error('Тт Кч нет 99')).toMatch(/Вышедшие карты пиши с мастью/);
    expect(error('нет Кп Тт Кч')).toMatch(/Сначала свои две карты, потом вышедшие/);
    expect(error('Тт Кч нет Тт')).toBe('Карта Т♣ не может быть сразу вышедшей и в игре');
    expect(error('Тт Кч флоп Дп Вб 2т нет Дп')).toBe('Карта Д♠ не может быть сразу вышедшей и в игре');
    expect(error('Тт Кч нет 7ч 7ч')).toBe('Карта 7♥ указана дважды');
    expect(error('Тт Кч нет Tп')).toMatch(/латинская T — десятка/);
  });

  it('refuses more dead cards than the deck allows', () => {
    const many = '2т 3т 4т 5т 6т 7т 8т 9т 10т Вт Дт Кт 2б 3б 4б 5б 6б 7б 8б 9б 10б Вб Дб Кб Тб 2п 3п 4п 5п 6п';
    expect(error(`Тт Кч против 8 нет ${many}`)).toMatch(/Слишком много вышедших карт/);
    expect(ok(`Тт Кч нет ${many}`).dead).toHaveLength(30);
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

describe('opponent style', () => {
  it('defaults to normal', () => {
    expect(ok('Тт Кч').style).toBe('normal');
    expect(ok('Тт Кч флоп Дп Вб 2т против 3').style).toBe('normal');
  });

  it.each([
    ['тайт', 'tight'],
    ['тайтовые', 'tight'],
    ['тайтовых', 'tight'],
    ['ТАЙТ', 'tight'],
    ['tight', 'tight'],
    ['обычный', 'normal'],
    ['обычные', 'normal'],
    ['обычных', 'normal'],
    ['normal', 'normal'],
    ['луз', 'loose'],
    ['лузовые', 'loose'],
    ['лузовых', 'loose'],
    ['Loose', 'loose'],
    ['любые', 'any'],
    ['любых', 'any'],
    ['любой', 'any'],
    ['any', 'any'],
  ])('«%s» → %s', (word, style) => {
    expect(ok(`Тт Кч против 2 ${word}`).style).toBe(style);
  });

  it('works anywhere in the text', () => {
    expect(ok('тайт Тт Кч флоп Дп Вб 2т').style).toBe('tight');
    expect(view(ok('Тт Кч луз флоп Дп Вб 2т против 3'))).toEqual({ hero: 'Т♣ К♥', board: 'Д♠ В♦ 2♣', opponents: 3 });
    expect(view(ok('Тт Кч флоп Дп любые Вб 2т'))).toEqual({ hero: 'Т♣ К♥', board: 'Д♠ В♦ 2♣', opponents: 1 });
    expect(ok('Тт Кч против 2 лузовых соперников банк 100 ставка 20')).toMatchObject({ style: 'loose', opponents: 2, pot: 100 });
    expect(ok('Тт Кч 3 тайтовых игрока')).toMatchObject({ style: 'tight', opponents: 3 });
    expect(ok('Тт Кч 2 игрока тайт')).toMatchObject({ style: 'tight', opponents: 2 });
  });

  it('ends a dead-card clause', () => {
    const q = ok('Тт Кч нет Кп тайт флоп Дп Вб 2т');
    expect(q.style).toBe('tight');
    expect(cardsLabel(q.dead)).toBe('К♠');
  });

  it('the same style twice is fine, two different ones are an error', () => {
    expect(ok('Тт Кч тайт против 2 тайтовые').style).toBe('tight');
    expect(error('Тт Кч тайт луз')).toBe('Стиль соперников указан дважды: «тайт» и «луз». Оставь один');
    expect(error('Тт Кч обычные против 3 any')).toMatch(/Стиль соперников указан дважды: «обычные» и «any»/);
  });

  it('a range with no hands left is an error, «любые» still works', () => {
    const fives = '9т 9б 9ч 9п 8т 8б 8ч 8п 7т 7б 7ч 7п 6т 6б 6ч 6п 5т 5б 5ч 5п';
    expect(error(`Тч Кч флоп Дп Вб 10т нет ${fives} против 8 тайт`)).toBe(
      'На 8 соперников не хватает рук из диапазона «тайтовые»: нужные карты уже у тебя, на столе или вышли. Попробуй «любые»',
    );
    expect(ok(`Тч Кч флоп Дп Вб 10т нет ${fives} против 7 тайт`).opponents).toBe(7);
    expect(ok(`Тч Кч флоп Дп Вб 10т нет ${fives} против 8 любые`).style).toBe('any');
  });
});

describe('villain actions', () => {
  const FLOP = 'Тт Кч флоп Дп Вб 2т';
  const TURN = `${FLOP} терн 5ч`;
  const RIVER = `${TURN} ривер 9п`;

  it.each([
    [`${FLOP} бет`, { flop: 'bet' }],
    [`${FLOP} флоп: бет`, { flop: 'bet' }],
    [`Тт Кч флоп: бет Дп Вб 2т`, { flop: 'bet' }],
    [`${FLOP} флоп — рейз`, { flop: 'raise' }],
    [`${TURN} тёрн рейз`, { turn: 'raise' }],
    [`${TURN} терн: чек`, { turn: 'check' }],
    [`${FLOP} соперник поставил на флопе`, { flop: 'bet' }],
    [`${FLOP} поставил на флопе`, { flop: 'bet' }],
    [`${TURN} на флопе чек на тёрне рейз`, { flop: 'check', turn: 'raise' }],
    [`${TURN} на тёрне соперник рейзнул`, { turn: 'raise' }],
    [`${FLOP} чек`, { flop: 'check' }],
    [`${FLOP} все чекнули терн 5ч бет`, { flop: 'check', turn: 'bet' }],
    [`${FLOP} чек-чек терн 5ч соперник бетнул ривер 9п рейз`, { flop: 'check', turn: 'bet', river: 'raise' }],
    [`${RIVER} флоп бет терн бет ривер чек`, { flop: 'bet', turn: 'bet', river: 'check' }],
    [`Тт Кч Дп Вб 2т бет 5ч рейз`, { flop: 'bet', turn: 'raise' }],
    [`${FLOP} ререйз`, { flop: 'raise' }],
    [`${FLOP} БЕТ`, { flop: 'bet' }],
    ['Ah Kc flop Qs Jd 2c check turn 5h bet river 9s raise', { flop: 'check', turn: 'bet', river: 'raise' }],
    ['Ah Kc flop Qs Jd 2c bet', { flop: 'bet' }],
    [`${FLOP} бет бет`, { flop: 'bet' }],
  ])('%s', (input, actions) => {
    expect(ok(input).actions).toEqual(actions);
  });

  it('keeps cards, opponents, style, dead cards and money around the actions', () => {
    const q = ok(`${TURN} флоп бет против 3 тайт нет Кп терн рейз банк 120 ставка 40`);
    expect(view(q)).toEqual({ hero: 'Т♣ К♥', board: 'Д♠ В♦ 2♣ 5♥', opponents: 3, pot: 120, bet: 40, dead: 'К♠' });
    expect(q.style).toBe('tight');
    expect(q.actions).toEqual({ flop: 'bet', turn: 'raise' });
    expect(cardsLabel(ok(`${FLOP} нет Кп 7ч бет`).dead)).toBe('К♠ 7♥');
  });

  it('«ставка», «колл» and English «bet» with a number stay the sum to call', () => {
    for (const input of [`${FLOP} банк 120 ставка 40`, `${FLOP} банк 120 колл 40`, `${FLOP} pot 120 bet 40`, `${FLOP} ставка 40 банк 120`]) {
      const q = ok(input);
      expect(q).toMatchObject({ pot: 120, bet: 40 });
      expect(q.actions).toBeUndefined();
    }
    expect(ok(`${FLOP} bet pot 120 bet 40`)).toMatchObject({ pot: 120, bet: 40, actions: { flop: 'bet' } });
    expect(ok(`${FLOP} бет банк 120 ставка 40`)).toMatchObject({ pot: 120, bet: 40, actions: { flop: 'bet' } });
  });

  it('no actions means no field', () => {
    expect(ok(RIVER).actions).toBeUndefined();
    expect('actions' in ok('Тт Кч')).toBe(false);
  });

  it('errors', () => {
    expect(error('Тт Кч бет')).toBe(
      '«бет» до флопа не учитывается: действия соперников пиши после карт улицы, например: флоп Дп Вб 2т бет',
    );
    expect(error(`${FLOP} тёрн рейз`)).toBe('Действие на тёрне указано, а карт этой улицы на столе нет');
    expect(error(`${FLOP} поставил на ривере`)).toBe('Действие на ривере указано, а карт этой улицы на столе нет');
    expect(error(`${FLOP} чек бет`)).toBe('Действие на флопе указано дважды: «чек» и «бет». Оставь одно');
    expect(error(`${TURN} флоп рейз на флопе чек`)).toBe('Действие на флопе указано дважды: «рейз» и «чек». Оставь одно');
    expect(error(`${FLOP} рейз 80`)).toBe(
      '«рейз» — это действие соперника, сумма после него не нужна. Сколько тебе доставить, пиши так: ставка 80',
    );
    expect(error(`${FLOP} бет 40`)).toMatch(/^«бет» — это действие соперника/);
    expect(error(`${FLOP} на флопе`)).toBe('После «на флопе» нужно действие: чек, бет или рейз');
  });
});
