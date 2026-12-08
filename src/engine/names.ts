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
  categoryOf,
} from './evaluator.ts';

const RANKS_ONE = [
  'двойка', 'тройка', 'четвёрка', 'пятёрка', 'шестёрка', 'семёрка', 'восьмёрка',
  'девятка', 'десятка', 'валет', 'дама', 'король', 'туз',
];

const RANKS_UP_TO = [
  'двойки', 'тройки', 'четвёрки', 'пятёрки', 'шестёрки', 'семёрки', 'восьмёрки',
  'девятки', 'десятки', 'валета', 'дамы', 'короля', 'туза',
];

export const RANKS_PLURAL = [
  'двойки', 'тройки', 'четвёрки', 'пятёрки', 'шестёрки', 'семёрки', 'восьмёрки',
  'девятки', 'десятки', 'валеты', 'дамы', 'короли', 'тузы',
];

const RANKS_OF = [
  'двоек', 'троек', 'четвёрок', 'пятёрок', 'шестёрок', 'семёрок', 'восьмёрок',
  'девяток', 'десяток', 'валетов', 'дам', 'королей', 'тузов',
];

/**
 * Russian name of a made hand: «Пара валетов», «Стрит до девятки», «Каре дам».
 * Works for a value of any variant, since all of them keep the Hold'em layout in the low 24 bits.
 */
export function handName(value: number): string {
  const first = (value >> 16) & 15;
  const second = (value >> 12) & 15;
  switch (categoryOf(value)) {
    case HIGH_CARD:
      return `Старшая карта — ${RANKS_ONE[first]}`;
    case PAIR:
      return `Пара ${RANKS_OF[first]}`;
    case TWO_PAIR:
      return `Две пары: ${RANKS_PLURAL[first]} и ${RANKS_PLURAL[second]}`;
    case TRIPS:
      return `Тройка ${RANKS_OF[first]}`;
    case STRAIGHT:
      return `Стрит до ${RANKS_UP_TO[first]}`;
    case FLUSH:
      return `Флеш до ${RANKS_UP_TO[first]}`;
    case FULL_HOUSE:
      return `Фулл-хаус: ${RANKS_PLURAL[first]} и ${RANKS_PLURAL[second]}`;
    case QUADS:
      return `Каре ${RANKS_OF[first]}`;
    case STRAIGHT_FLUSH:
      return first === 12 ? 'Роял-флеш' : `Стрит-флеш до ${RANKS_UP_TO[first]}`;
    default:
      throw new Error(`not a hand value: ${value}`);
  }
}
