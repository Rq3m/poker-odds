import { fromCode } from '../../src/engine/cards.ts';
import {
  FLUSH,
  FULL_HOUSE,
  HIGH_CARD,
  PAIR,
  QUADS,
  STRAIGHT,
  STRAIGHT_FLUSH,
  TRIPS,
  TWO_PAIR,
  evaluate,
} from '../../src/engine/evaluator.ts';

/** Ranks 2 … A in the forms a hand name needs. */
const OF_MANY = ['двоек', 'троек', 'четвёрок', 'пятёрок', 'шестёрок', 'семёрок', 'восьмёрок', 'девяток', 'десяток', 'валетов', 'дам', 'королей', 'тузов'];
const MANY = ['двойки', 'тройки', 'четвёрки', 'пятёрки', 'шестёрки', 'семёрки', 'восьмёрки', 'девятки', 'десятки', 'валеты', 'дамы', 'короли', 'тузы'];
const OF_ONE = ['двойки', 'тройки', 'четвёрки', 'пятёрки', 'шестёрки', 'семёрки', 'восьмёрки', 'девятки', 'десятки', 'валета', 'дамы', 'короля', 'туза'];
const ONE = ['двойка', 'тройка', 'четвёрка', 'пятёрка', 'шестёрка', 'семёрка', 'восьмёрка', 'девятка', 'десятка', 'валет', 'дама', 'король', 'туз'];

const ACE = 12;
const QUEEN = 10;
const JACK = 9;

const highest = (r: number) => `${r >= JACK && r !== QUEEN ? 'старший' : 'старшая'} ${ONE[r]}`;

/** The best hand the cards make, in Russian: «Пара валетов», «Две пары, тузы и восьмёрки», «Флеш». */
export function handLabel(cards: readonly string[]): string {
  return cards.length < 2 ? '' : valueLabel(evaluate(cards.map(fromCode)));
}

/** The same for a hand value of any variant: all of them keep the Hold'em layout in the low 24 bits. */
export function valueLabel(v: number): string {
  const a = (v >> 16) & 15;
  const b = (v >> 12) & 15;
  switch ((v >> 20) & 15) {
    case HIGH_CARD:
      return `Старшая карта, ${ONE[a]}`;
    case PAIR:
      return `Пара ${OF_MANY[a]}`;
    case TWO_PAIR:
      return `Две пары, ${MANY[a]} и ${MANY[b]}`;
    case TRIPS:
      return `Тройка ${OF_MANY[a]}`;
    case STRAIGHT:
      return `Стрит до ${OF_ONE[a]}`;
    case FLUSH:
      return `Флеш, ${highest(a)}`;
    case FULL_HOUSE:
      return `Фулл-хаус, ${MANY[a]} и ${MANY[b]}`;
    case QUADS:
      return `Каре ${OF_MANY[a]}`;
    case STRAIGHT_FLUSH:
      return a === ACE ? 'Роял-флеш' : `Стрит-флеш до ${OF_ONE[a]}`;
    default:
      return '';
  }
}
