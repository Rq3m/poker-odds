import { describe, expect, it } from 'vitest';
import { cardsLabel, fromCodes } from '../src/engine/cards.ts';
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

describe('no outs preflop or on the river', () => {
  it('returns null', () => {
    expect(findOuts(fromCodes('Ah Kh'), [])).toBeNull();
    expect(findOuts(fromCodes('Ah Kh'), fromCodes('Qh 7h 2c 3d 9s'))).toBeNull();
  });
});
