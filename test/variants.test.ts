import { describe, expect, it } from 'vitest';
import { fromCodes, type Card } from '../src/engine/cards.ts';
import { calculateEquity } from '../src/engine/equity.ts';
import { handName } from '../src/engine/names.ts';
import { VARIANTS, evaluateHand, showdown, variantEquity, type Variant, type VariantSpot } from '../src/engine/variants.ts';
import { naive, naiveOmaha, naiveShortDeck } from './naive.ts';

const cards = (codes: string) => fromCodes(codes);

const TEXTBOOK: Record<Variant, (hole: Card[], board: Card[]) => number> = {
  holdem: (hole, board) => naive([...hole, ...board]),
  shortdeck: (hole, board) => naiveShortDeck([...hole, ...board]),
  omaha: naiveOmaha,
};

function combinations(pool: Card[], k: number): Card[][] {
  if (k === 0) return [[]];
  return pool.flatMap((c, i) => combinations(pool.slice(i + 1), k - 1).map((rest) => [c, ...rest]));
}

/** Every runout, and every hand of a random opponent, scored by the textbook evaluator. */
function bruteForce(variant: Variant, spot: VariantSpot): number {
  const score = TEXTBOOK[variant];
  const board = [...(spot.board ?? [])];
  const villains = (spot.villains ?? []).map((v) => [...v]);
  const taken = new Set([...spot.hero, ...board, ...villains.flat(), ...(spot.dead ?? [])]);
  const deck = VARIANTS[variant].deck.filter((c) => !taken.has(c));
  let share = 0;
  let n = 0;
  for (const runout of combinations(deck, 5 - board.length)) {
    const full = [...board, ...runout];
    const rest = deck.filter((c) => !runout.includes(c));
    const opponents = spot.randomOpponents ? combinations(rest, VARIANTS[variant].holeCards) : [[]];
    for (const extra of opponents) {
      const hands = extra.length ? [...villains, extra] : villains;
      const hero = score([...spot.hero], full);
      const others = hands.map((h) => score(h, full));
      const best = Math.max(...others);
      share += hero > best ? 1 : hero === best ? 1 / (1 + others.filter((v) => v === best).length) : 0;
      n++;
    }
  }
  return share / n;
}

describe('rules', () => {
  it('deck and hole cards per variant', () => {
    expect([VARIANTS.holdem.deck.length, VARIANTS.omaha.deck.length, VARIANTS.shortdeck.deck.length]).toEqual([52, 52, 36]);
    expect([VARIANTS.holdem.holeCards, VARIANTS.omaha.holeCards, VARIANTS.shortdeck.holeCards]).toEqual([2, 4, 2]);
    expect(VARIANTS.shortdeck.deck[0]).toBe(cards('6c')[0]);
  });

  it('rejects a wrong number of hole cards and cards below six in short deck', () => {
    expect(() => evaluateHand('omaha', cards('Ah Kh'), cards('Qh Jh 9c 3h 4c'))).toThrow();
    expect(() => evaluateHand('holdem', cards('Ah Kh 7c 2s'), cards('Qh Jh 9c'))).toThrow();
    expect(() => evaluateHand('shortdeck', cards('Ah 5h'), cards('Qh Jh 9c'))).toThrow();
    expect(() => variantEquity('shortdeck', { hero: cards('Ah Kh'), villains: [cards('2c 2d')] })).toThrow();
  });
});

describe('showdown', () => {
  it('Omaha: a four-flush board with one heart in hand loses to a pair', () => {
    const r = showdown('omaha', cards('Qh Jh 9h 3h 4c'), [cards('Ah Kd 7c 2s'), cards('5h 5c 6d 8s')]);
    expect(r.winners).toEqual([1]);
  });

  it('Omaha: the same straight from different suits splits', () => {
    const r = showdown('omaha', cards('Qh Jh Th 7s 6s'), [cards('As Kd 2c 3c'), cards('Ah Kc 2d 3d'), cards('9c 8c 2h 2s')]);
    expect(r.winners).toEqual([0, 1]);
  });

  it('short deck: a flush beats a full house, Hold\'em the other way round', () => {
    const board = cards('Ah 8h 7h Kc Kd');
    const hands = [cards('Jh 6h'), cards('Ks Ac')];
    expect(showdown('shortdeck', board, hands).winners).toEqual([0]);
    expect(showdown('holdem', board, hands).winners).toEqual([1]);
  });

  it('needs the whole board', () => {
    expect(() => showdown('holdem', cards('Ah 8h 7h'), [cards('Jh 6h'), cards('Ks Ac')])).toThrow();
  });
});

describe('hand names', () => {
  it.each([
    ['holdem', 'Ac Qd', '9h 7s 5d 3c 2h', 'Старшая карта — туз'],
    ['holdem', 'Jc Jd', '2h 5s 9d Kc 3h', 'Пара валетов'],
    ['shortdeck', 'Jc Jd', '7h 7s 9d 6c Ah', 'Две пары: валеты и семёрки'],
    ['shortdeck', '6c 6d', '6h 7s 8d 9c Tc', 'Тройка шестёрок'],
    ['holdem', 'Ah 2d', '3c 4s 5h Kd Qc', 'Стрит до пятёрки'],
    ['shortdeck', 'As 6d', '7c 8h 9d Kd Qc', 'Стрит до девятки'],
    ['omaha', 'Ah Kh 7c 2s', 'Qh Jh 9c 3h 4c', 'Флеш до туза'],
    ['holdem', 'Kc Kd', 'Kh 7s 7d 2c 3c', 'Фулл-хаус: короли и семёрки'],
    ['holdem', 'Qc Qd', 'Qh Qs 7d 2c 3c', 'Каре дам'],
    ['holdem', 'Th 9h', '8h 7h 6h 2c 3d', 'Стрит-флеш до десятки'],
    ['shortdeck', '9h 6h', 'Ah 7h 8h Kd Qc', 'Стрит-флеш до девятки'],
    ['holdem', 'Ah Kh', 'Qh Jh Th 2c 3d', 'Роял-флеш'],
    ['omaha', 'Ac Ad Ah As', 'Kc 7d 2h 9s 3c', 'Пара тузов'],
  ] as const)('%s %s | %s → %s', (variant, hole, board, name) => {
    expect(handName(evaluateHand(variant, cards(hole), cards(board)))).toBe(name);
  });
});

const OMAHA_PREFLOP = {
  hero: cards('As Ah Ks Kh'),
  villains: [cards('Jc Tc 9d 8d')],
  dead: cards('2c 2d 2h 2s 3c 3d 3h 3s 4c 4d 4h 4s 5c 5d 5h 5s 6c 6d 6h 6s 7c 7d 7h 7s 8c 8h 8s 9c'),
};

describe('equity against brute force', () => {
  it.each([
    ['omaha', 'preflop, heads-up, sixteen cards left', OMAHA_PREFLOP],
    ['omaha', 'flop, heads-up', { hero: cards('As Ah Ks Kh'), villains: [cards('Jc Tc 9d 8d')], board: cards('Qc 7d 2s') }],
    [
      'omaha',
      'turn, three-way',
      { hero: cards('Ah Kh 7c 2s'), villains: [cards('Qs Qd Jc Tc'), cards('9h 8h 6d 6s')], board: cards('Qh Jh 9c 3h') },
    ],
    [
      'omaha',
      'river vs a random hand, small deck',
      { hero: cards('Ah Kh 7c 2s'), randomOpponents: 1, board: cards('Qh Jh 9c 3h 4c'), dead: cards('2c 2d 2h 3c 3d 3s 4d 4h 4s 5c 5d 5h 5s 6c 6d 6h 6s 7d 7h 7s 8c 8d 8h 8s 9d 9h 9s Tc Td Th') },
    ],
    [
      'omaha',
      'turn vs a random hand, small deck',
      { hero: cards('As Ks 7c 2s'), randomOpponents: 1, board: cards('Qs Js 9c 3h'), dead: cards('2c 2d 2h 3c 3d 3s 4d 4h 4s 4c 5c 5d 5h 5s 6c 6d 6h 6s 7d 7h 7s 8c 8d 8h 8s 9d 9h 9s Tc Td Th') },
    ],
    ['shortdeck', 'flop, heads-up', { hero: cards('As Ah'), villains: [cards('Kd Kc')], board: cards('Qh 7c 6d') }],
    ['shortdeck', 'flop, wheel draw vs a pair', { hero: cards('As 6h'), villains: [cards('Kd Kc')], board: cards('7h 8h Jd') }],
    ['shortdeck', 'turn vs a random hand', { hero: cards('Jh Th'), randomOpponents: 1, board: cards('9h 8c Ad 6h') }],
  ] as const)('%s, %s', (variant, _, spot) => {
    const r = variantEquity(variant, spot);
    expect(r.exact).toBe(true);
    expect(r.equity).toBeCloseTo(bruteForce(variant, spot), 12);
  });

  it('short deck: a made flush against a full house on the river is a lock', () => {
    const spot = { hero: cards('Jh 6h'), villains: [cards('Ks Ac')], board: cards('Ah 8h 7h Kc Kd') };
    expect(variantEquity('shortdeck', spot).equity).toBe(1);
    expect(variantEquity('holdem', spot).equity).toBe(0);
  });
});

describe('Monte Carlo', () => {
  it.each([
    ['omaha', OMAHA_PREFLOP],
    ['omaha', { hero: cards('As Ah Ks Kh'), villains: [cards('Jc Tc 9d 8d')], board: cards('Qc 7d 2s') }],
    ['shortdeck', { hero: cards('As Ah'), villains: [cards('Kd Kc')] }],
    ['shortdeck', { hero: cards('Jh Th'), randomOpponents: 1, board: cards('9h 8c Ad') }],
  ] as const)('%s agrees with exact enumeration', (variant, spot) => {
    const exact = variantEquity(variant, spot);
    const mc = variantEquity(variant, spot, { exactLimit: 0, iterations: 50_000 });
    expect(exact.exact).toBe(true);
    expect(mc.exact).toBe(false);
    expect(Math.abs(mc.equity - exact.equity)).toBeLessThan(4 * mc.stdError);
  });

  it('Omaha preflop multiway is sampled and repeats with the seed', () => {
    const spot = { hero: cards('As Ah Ks Kh'), randomOpponents: 5 };
    const a = variantEquity('omaha', spot, { iterations: 20_000, seed: 3 });
    expect(a.exact).toBe(false);
    expect(a.samples).toBe(20_000);
    expect(variantEquity('omaha', spot, { iterations: 20_000, seed: 3 })).toEqual(a);
    expect(variantEquity('omaha', spot, { iterations: 20_000, seed: 4 })).not.toEqual(a);
  });
});

describe('Hold\'em is untouched', () => {
  it('goes through calculateEquity with the same numbers', () => {
    const spot = { hero: cards('Ah Kd'), randomOpponents: 3, board: cards('Qh 7h 2c') };
    expect(variantEquity('holdem', spot, { iterations: 20_000 })).toEqual(calculateEquity(spot, { iterations: 20_000 }));
  });
});
