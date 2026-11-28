import { describe, expect, it } from 'vitest';
import { cardLabel, cardsLabel, fromCodes } from '../src/engine/cards.ts';
import { findOuts } from '../src/engine/outs.ts';

const outs = (hero: string, board: string) => findOuts(fromCodes(hero), fromCodes(board))!;
const labels = (r: ReturnType<typeof outs>) => Object.fromEntries(r.groups.map((g) => [g.label, g.cards.length]));
const pct = (x: number) => Math.round(x * 10000) / 100;

describe('outs on the flop', () => {
  it('flush draw: 9 outs, 19.15% on the turn, 34.97% by the river', () => {
    const r = outs('Ah Kh', 'Qh 7h 2c');
    expect(r.count).toBe(9);
    expect(labels(r)).toEqual({ флеш: 9 });
    expect(pct(r.nextCard)).toBe(19.15);
    expect(pct(r.byRiver)).toBe(34.97);
  });

  it('open-ended straight draw: 8 outs', () => {
    const r = outs('9s 8s', '7d 6c 2h');
    expect(r.count).toBe(8);
    expect(labels(r)).toEqual({ стрит: 8 });
    expect(pct(r.nextCard)).toBe(17.02);
    expect(pct(r.byRiver)).toBe(31.45);
  });

  it('gutshot: 4 outs', () => {
    const r = outs('9s 8c', 'Jd 7h 2c');
    expect(r.count).toBe(4);
    expect(cardsLabel(r.cards)).toBe('10♠ 10♥ 10♦ 10♣');
    expect(pct(r.byRiver)).toBe(16.47);
  });

  it('combo draw: flush + open-ender = 15 outs, straight flush cards counted once', () => {
    const r = outs('Jh Th', '9h 8h 2c');
    expect(r.count).toBe(15);
    expect(labels(r)).toEqual({ флеш: 7, стрит: 6, 'стрит-флеш': 2 });
    expect(pct(r.byRiver)).toBe(54.12);
  });

  it('set on the flop: 7 outs to a full house or quads', () => {
    const r = outs('9s 9h', '9c 6d 2h');
    expect(r.count).toBe(7);
    expect(labels(r)).toEqual({ 'фулл-хаус': 6, каре: 1 });
  });

  it('pocket pair: 2 outs to a set', () => {
    const r = outs('7c 7d', 'Ac Qs 2h');
    expect(labels(r)).toEqual({ сет: 2 });
  });

  it('top pair: kicker pairs to two pair, board ace makes trips', () => {
    const r = outs('Ah Kd', 'Ac 7s 2h');
    expect(labels(r)).toEqual({ 'две пары': 3, трипс: 2 });
  });

  it('a card that only pairs the board is not an out', () => {
    const r = outs('Ah 7d', '7c Ks 2h');
    expect(r.cards.map((c) => c >> 2)).not.toContain(11);
    expect(r.cards.map((c) => c >> 2)).not.toContain(0);
    expect(labels(r)).toEqual({ 'две пары': 3, трипс: 2 });
  });

  it('trips made by the board with only a kicker in hand do not count', () => {
    const r = outs('Ah Qd', '7c 7s Kh');
    expect(r.cards.map((c) => c >> 2)).not.toContain(5);
    expect(labels(r)).toEqual({ 'две пары': 6 });
  });

  it('no draw, no outs', () => {
    expect(outs('Ac 3h', 'Qs Jd 2c').count).toBe(0);
  });
});

describe('outs on the turn', () => {
  it('flush draw: 9 of 46', () => {
    const r = outs('Ah Kh', 'Qh 7h 2c 3d');
    expect(r.street).toBe('turn');
    expect(r.count).toBe(9);
    expect(r.unseen).toBe(46);
    expect(r.byRiver).toBe(r.nextCard);
    expect(pct(r.nextCard)).toBe(19.57);
  });

  it('a straight on the board needs a hole card to count', () => {
    const r = outs('Th 2c', '5d 6s 7c 8h');
    expect(cardsLabel(r.cards)).toBe('9♠ 9♥ 9♦ 9♣');
    const plain = outs('Kc 2c', '5d 6s 7c 8h');
    expect(plain.count).toBe(0);
  });
});

describe('top-pair outs, counted apart', () => {
  it('ace-high with no draw: 3 aces, nothing strong', () => {
    const r = outs('Ac 3h', 'Qs Jd 2c');
    expect(r.count).toBe(0);
    expect(r.pair!.count).toBe(3);
    expect(r.pair!.groups.map((g) => g.label)).toEqual(['тузы']);
    expect(cardsLabel(r.pair!.cards)).toBe('Т♠ Т♥ Т♦');
    expect(pct(r.pair!.nextCard)).toBe(6.38);
    expect(pct(r.pair!.byRiver)).toBe(12.49);
  });

  it('flush draw with two overcards: 9 strong, 6 to top pair', () => {
    const r = outs('Ah Kh', 'Qh 7h 2c');
    expect(r.count).toBe(9);
    expect(r.pair!.count).toBe(6);
    expect(cardsLabel(r.pair!.cards)).toBe('Т♠ Т♦ Т♣ К♠ К♦ К♣');
    expect(pct(r.byRiver)).toBe(34.97);
    expect(pct(r.pair!.byRiver)).toBe(24.14);
  });

  it('a card that is already a strong out is not counted again', () => {
    const r = outs('Ah Kc', 'Qc 7c 2c');
    expect(r.cards.map(cardLabel)).toContain('Т♣');
    expect(cardsLabel(r.pair!.cards)).toBe('Т♠ Т♦ К♠ К♥ К♦');
  });

  it('only hole cards above the whole board count', () => {
    expect(outs('Kc 9h', 'Qs Td 2c').pair!.groups.map((g) => g.label)).toEqual(['короли']);
    expect(outs('Jc 9h', 'Qs Td 2c').pair).toBeNull();
  });

  it('no pair group once the hero has a pair', () => {
    expect(outs('7c 7d', 'Ac Qs 2h').pair).toBeNull();
    expect(outs('Ah Kd', 'Ac 7s 2h').pair).toBeNull();
    expect(outs('Ah Kd', '7c 7s 2h').pair).toBeNull();
  });

  it('on the turn: 6 of 46', () => {
    const r = outs('Ah Kd', 'Qs 7h 2c 3d');
    expect(r.count).toBe(0);
    expect(r.pair!.count).toBe(6);
    expect(r.pair!.byRiver).toBe(r.pair!.nextCard);
    expect(pct(r.pair!.nextCard)).toBe(13.04);
  });
});

describe('dead cards and outs', () => {
  it('flush draw with two dead hearts: 7 of 45', () => {
    const r = findOuts(fromCodes('Ah Kh'), fromCodes('Qh 7h 2c'), fromCodes('9h 3h'))!;
    expect(r.count).toBe(7);
    expect(r.unseen).toBe(45);
    expect(pct(r.nextCard)).toBe(15.56);
    expect(pct(r.byRiver)).toBe(28.99);
    expect(r.cards.map(cardLabel)).not.toContain('9♥');
  });

  it('dead cards leave the pair group and shrink its denominator', () => {
    const r = findOuts(fromCodes('Ac 3h'), fromCodes('Qs Jd 2c'), fromCodes('As 9d'))!;
    expect(cardsLabel(r.pair!.cards)).toBe('Т♥ Т♦');
    expect(r.unseen).toBe(45);
    expect(pct(r.pair!.nextCard)).toBe(4.44);
  });

  it('on the turn: 46 minus dead', () => {
    const r = findOuts(fromCodes('Ah Kh'), fromCodes('Qh 7h 2c 3d'), fromCodes('9h'))!;
    expect(r.count).toBe(8);
    expect(r.unseen).toBe(45);
    expect(pct(r.nextCard)).toBe(17.78);
  });
});

describe('no outs preflop or on the river', () => {
  it('returns null', () => {
    expect(findOuts(fromCodes('Ah Kh'), [])).toBeNull();
    expect(findOuts(fromCodes('Ah Kh'), fromCodes('Qh 7h 2c 3d 9s'))).toBeNull();
  });
});
