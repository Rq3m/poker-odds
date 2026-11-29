import { describe, expect, it } from 'vitest';
import {
  DRAW_WEIGHT,
  NARROWING,
  actionRanges,
  drawOuts,
  hitChance,
  narrowRange,
  strengths,
  strongest,
  type Actions,
  type Combo,
} from '../src/engine/actions.ts';
import { analyze, formatResult } from '../src/engine/analyze.ts';
import { fromCodes, type Card } from '../src/engine/cards.ts';
import { RangeExhaustedError, calculateEquity, type Live } from '../src/engine/equity.ts';
import { evaluate } from '../src/engine/evaluator.ts';
import { classOf, liveCombos } from '../src/engine/hands.ts';
import { nextCardEquities } from '../src/engine/nextcard.ts';
import { parseInput } from '../src/engine/parser.ts';
import { Sfc32 } from '../src/engine/random.ts';
import { STYLES, styleRange, type Style } from '../src/engine/ranges.ts';
import { villainHands } from '../src/engine/villain.ts';
import { bruteForce, range } from './range-helpers.ts';

const key = ([a, b]: readonly Card[]) => (a! < b! ? `${a}-${b}` : `${b}-${a}`);
const keys = (list: readonly Combo[]) => new Set(list.map(key));
const subset = (small: readonly Combo[], big: readonly Combo[]) => {
  const all = keys(big);
  return small.every((c) => all.has(key(c)));
};
const touches = (c: Combo, cards: readonly Card[]) => cards.includes(c[0]) || cards.includes(c[1]);
const base = (style: Style) => styleRange(style).combos;
const has = (list: readonly Combo[], codes: string) => keys(list).has(key(fromCodes(codes)));
const classes = (list: readonly Combo[]) => new Set(list.map(([a, b]) => classOf(a, b).name));

const query = (text: string) => {
  const parsed = parseInput(text);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.query;
};

const BOARDS = ['Ks 7d 2c', 'Kh 7h 2c', 'Td 9d 3c', '9h 8h 5c Kd', 'Ad Qc 4s 4h 9c', '6s 6d 2h Jc'];

describe('strength of a combo', () => {
  it('is deterministic, in [0, 1], and orders made hands by showdown value on the river', () => {
    const board = fromCodes('Ad Qc 4s 4h 9c');
    const r = liveCombos(base('loose'), board);
    const s = strengths(r, board);
    expect(Array.from(strengths(r, board))).toEqual(Array.from(s));
    const value = r.map(([a, b]) => evaluate([a, b, ...board]));
    for (let i = 0; i < r.length; i += 7) {
      for (let j = 0; j < r.length; j += 5) {
        expect(s[i]!).toBeGreaterThanOrEqual(0);
        expect(s[i]!).toBeLessThanOrEqual(1);
        if (value[i]! > value[j]!) expect(s[i]!).toBeGreaterThan(s[j]!);
        if (value[i]! === value[j]!) expect(s[i]!).toBe(s[j]!);
      }
    }
  });

  it('made part is the share of the range beaten, ties half', () => {
    const board = fromCodes('Ks 7d 2c');
    const r = liveCombos(range('AA KK QQ 54s'), board);
    const s = strengths(r, board);
    const at = (codes: string) => s[r.findIndex((c) => key(c) === key(fromCodes(codes)))]!;
    expect(r).toHaveLength(6 + 3 + 6 + 4);
    expect(at('Kh Kd')).toBeCloseTo((16 + 2 / 2) / 18, 14);
    expect(at('Ah Ad')).toBeCloseTo((4 + 6 + 5 / 2) / 18, 14);
    expect(at('Qh Qd')).toBeCloseTo((4 + 5 / 2) / 18, 14);
    expect(at('5h 4h')).toBeCloseTo(3 / 2 / 18, 14);
  });

  it('strong draws get credit, a lone gutshot does not', () => {
    const flop = fromCodes('Kh 7h 2c');
    expect(drawOuts(fromCodes('Ah 5h'), flop)).toBe(9);
    expect(drawOuts(fromCodes('9c 8d'), fromCodes('7h 6s 2c'))).toBe(8);
    expect(drawOuts(fromCodes('9h 8h'), fromCodes('7h 6h 2c'))).toBe(15);
    expect(drawOuts(fromCodes('9h 5h'), fromCodes('7h 6h 2c'))).toBe(12);
    expect(drawOuts(fromCodes('9c 8d'), fromCodes('Qh Jd 2s'))).toBe(0);
    expect(drawOuts(fromCodes('Ah 5h'), fromCodes('Kh 7h 2c 9s Td'))).toBe(0);
    expect(hitChance(9, 3)).toBeCloseTo(1 - (38 * 37) / (47 * 46), 14);
    expect(hitChance(9, 4)).toBeCloseTo(9 / 46, 14);
    expect(hitChance(9, 5)).toBe(0);

    const r = liveCombos(range('AA KK QQ 54s A5s'), flop);
    const s = strengths(r, flop);
    const i = r.findIndex((c) => key(c) === key(fromCodes('Ah 5h')));
    const j = r.findIndex((c) => key(c) === key(fromCodes('As 5s')));
    const made = s[j]!;
    expect(s[i]!).toBeCloseTo(made + (1 - made) * Math.min(1, DRAW_WEIGHT * hitChance(9, 3)), 14);
  });

  it('ignores hero and dead cards: it is a function of the range and the board only', () => {
    const board = fromCodes('Td 9d 3c');
    const r = liveCombos(base('normal'), board);
    const kept = strongest(r, board, 0.45);
    const via = actionRanges(base('normal'), board, { flop: 'bet' }, 'normal', 1, [...board]).ranges[0]!;
    expect(keys(via)).toEqual(keys(kept));
  });
});

describe('narrowing is a pure function on combos', () => {
  for (const b of BOARDS) {
    for (const style of STYLES) {
      it(`${b} · ${style}: raise ⊆ bet ⊆ unnarrowed, callers ⊆ unnarrowed, no board cards`, () => {
        const board = fromCodes(b);
        const street = board.length === 3 ? 'flop' : board.length === 4 ? 'turn' : 'river';
        const all = liveCombos(base(style), board);
        const bet = narrowRange(base(style), board, { [street]: 'bet' }, style, 'aggressor');
        const raise = narrowRange(base(style), board, { [street]: 'raise' }, style, 'aggressor');
        const call = narrowRange(base(style), board, { [street]: 'bet' }, style, 'caller');
        const check = narrowRange(base(style), board, { [street]: 'check' }, style, 'aggressor');

        expect(narrowRange(base(style), board, { [street]: 'bet' }, style, 'aggressor')).toEqual(bet);
        expect(subset(raise, bet)).toBe(true);
        expect(subset(bet, all)).toBe(true);
        expect(subset(call, all)).toBe(true);
        expect(raise.length).toBeLessThan(bet.length);
        expect(bet.length).toBeLessThan(all.length);
        expect(raise.length).toBeGreaterThanOrEqual(Math.ceil(NARROWING[style].raise * all.length));
        expect(bet.length).toBeGreaterThanOrEqual(Math.ceil(NARROWING[style].bet * all.length));
        expect(call.length).toBeGreaterThanOrEqual(Math.ceil(NARROWING[style].call * all.length));
        expect(keys(check)).toEqual(keys(base(style)));
        for (const c of [...bet, ...raise, ...call]) expect(touches(c, board)).toBe(false);
      });
    }
  }

  it('street by street on the board as it was: the flop action ignores the turn and river cards', () => {
    const board = fromCodes('Kh 7h 2c 9s Td');
    const flopOnly = narrowRange(base('normal'), board.slice(0, 3), { flop: 'bet' }, 'normal', 'aggressor');
    const later = narrowRange(base('normal'), board, { flop: 'bet' }, 'normal', 'aggressor');
    expect(keys(later)).toEqual(keys(flopOnly));
    const turn = narrowRange(base('normal'), board, { flop: 'bet', turn: 'bet' }, 'normal', 'aggressor');
    const turnStep = strongest(liveCombos(flopOnly, board.slice(0, 4)), board.slice(0, 4), NARROWING.normal.bet);
    expect(keys(turn)).toEqual(keys(turnStep));
    expect(subset(turn, flopOnly)).toBe(true);
    const river = narrowRange(base('normal'), board, { flop: 'bet', turn: 'bet', river: 'raise' }, 'normal', 'aggressor');
    expect(subset(river, turn)).toBe(true);
  });

  it('checks are neutral', () => {
    const board = fromCodes('Kh 7h 2c 9s Td');
    const a = narrowRange(base('tight'), board, { flop: 'check', turn: 'bet', river: 'check' }, 'tight', 'aggressor');
    const b = narrowRange(base('tight'), board, { turn: 'bet' }, 'tight', 'aggressor');
    expect(a).toEqual(b);
  });

  it('actionRanges never contains hero, dead or board cards, and callers share one list', () => {
    const hero = fromCodes('Ah Qd');
    const board = fromCodes('Kh 7h 2c 9s');
    const dead = fromCodes('Ks 7c 9h');
    const r = actionRanges(base('loose'), board, { flop: 'bet', turn: 'raise' }, 'loose', 4, [...hero, ...board, ...dead]);
    expect(r.applied).toEqual(['flop', 'turn']);
    expect(r.note).toBeNull();
    expect(r.ranges).toHaveLength(4);
    expect(r.ranges[1]).toBe(r.ranges[2]);
    expect(r.ranges[2]).toBe(r.ranges[3]);
    for (const list of r.ranges) for (const c of list) expect(touches(c, [...hero, ...board, ...dead])).toBe(false);
    expect(subset(r.ranges[0]!, base('loose'))).toBe(true);
  });
});

describe('hand-picked boards', () => {
  it('a bet on К♠7♦2♣ keeps sets and top pair, drops unpaired aces, J♥9♥ and 5♥4♥ air', () => {
    const board = fromCodes('Ks 7d 2c');
    const bet = narrowRange(base('tight'), board, { flop: 'bet' }, 'tight', 'aggressor');
    const kept = classes(bet);
    for (const name of ['KK', '77', 'AKs', 'AKo', 'KQs', 'KQo', 'KJs', 'KJo', 'KTs', 'K9s', 'AA', 'QQ', 'JJ']) {
      expect(kept.has(name), name).toBe(true);
    }
    for (const name of ['AQo', 'AQs', 'AJo', 'A5s', 'QJs', '55']) expect(kept.has(name), name).toBe(false);
    const any = narrowRange(base('any'), board, { flop: 'bet' }, 'any', 'aggressor');
    expect(has(base('any'), '5h 4h')).toBe(true);
    expect(has(any, '5h 4h')).toBe(false);
    expect(has(any, 'Kh Qd')).toBe(true);
    for (const style of ['normal', 'loose'] as const) {
      const wider = narrowRange(base(style), board, { flop: 'bet' }, style, 'aggressor');
      expect(has(base(style), 'Jh 9h')).toBe(true);
      expect(has(wider, 'Jh 9h'), style).toBe(false);
      expect(has(wider, 'Kh Qd'), style).toBe(true);
    }
  });

  it('bets keep strong draws on К♥7♥2♣, raises keep only the best of them', () => {
    const board = fromCodes('Kh 7h 2c');
    const bet = narrowRange(base('tight'), board, { flop: 'bet' }, 'tight', 'aggressor');
    for (const fd of ['Ah Qh', 'Ah Jh', 'Ah Th', 'Ah 5h', 'Qh Jh']) expect(has(bet, fd), fd).toBe(true);
    expect(has(bet, 'As Qd')).toBe(false);
    const raise = narrowRange(base('normal'), board, { flop: 'raise' }, 'normal', 'aggressor');
    expect(has(raise, 'Ah Qh')).toBe(true);
    expect(has(raise, 'Jh Th')).toBe(false);
    expect(has(raise, 'Kd Ks')).toBe(true);
  });

  it('open-ender and combo draws survive a bet on 10♦9♦3♣', () => {
    const board = fromCodes('Td 9d 3c');
    const bet = narrowRange(base('normal'), board, { flop: 'bet' }, 'normal', 'aggressor');
    expect(has(bet, 'Qd Jd')).toBe(true);
    expect(has(bet, 'Qc Jh')).toBe(true);
    expect(has(bet, 'Ac 6h')).toBe(false);
  });

  it('callers drop pure air first', () => {
    const board = fromCodes('Ks 7d 2c');
    const call = narrowRange(base('normal'), board, { flop: 'bet' }, 'normal', 'caller');
    expect(has(call, 'Qh Jd')).toBe(false);
    expect(has(call, '5h 5d')).toBe(true);
    expect(has(call, 'Ah 7h')).toBe(true);
  });
});

describe('equity against narrowed ranges', () => {
  it.each([
    ['tight bet, flop', 'Qs Qh', 'Ks 7d 2c', 'tight', { flop: 'bet' }, ''],
    ['normal raise, flop, dead cards', 'Ah Kh', 'Qh 7h 2c', 'normal', { flop: 'raise' }, 'Js 3d'],
    ['loose bet-bet, turn', '9s 8s', '7d 6c 2h Kd', 'loose', { flop: 'bet', turn: 'bet' }, ''],
    ['any check-bet-raise, river', 'Ac Kd', 'As 9h 4c 2d Td', 'any', { flop: 'check', turn: 'bet', river: 'raise' }, ''],
  ] as const)('heads-up %s: exact equals brute force over the narrowed combos', (_, hero, board, style, actions, dead) => {
    const h = fromCodes(hero);
    const b = fromCodes(board);
    const d = fromCodes(dead);
    const narrowed = actionRanges(base(style), b, actions, style, 1, [...h, ...b, ...d]).ranges[0]!;
    const result = calculateEquity({ hero: h, board: b, randomOpponents: 1, opponentRanges: [narrowed], dead: d });
    expect(result.exact).toBe(true);
    expect(result.equity).toBeGreaterThan(0.1);
    expect(result.equity).toBeLessThan(0.9);
    expect(result.equity).toBeCloseTo(bruteForce(hero, narrowed, board, dead), 12);
    const a = analyze(query(`${hero} ${board} ${style === 'any' ? 'любые' : style}${dead ? ` нет ${dead}` : ''} ${actionWords(actions)}`));
    expect(a.equity.equity).toBeCloseTo(result.equity, 12);
    expect(a.ranges.aggressor).toBe(narrowed.length);
  });

  const medium: [string, string, string, Style][] = [
    ['middle pair', '7s 6s', 'Kd 7c 2h', 'normal'],
    ['second pair', 'Qd Jd', 'Ac Qs 5h', 'tight'],
    ['weak top pair', 'Kc 4c', 'Kd 8h 3s', 'loose'],
    ['pair and gutshot, turn', 'Th 9h', '9c 6d 2s Qh', 'normal'],
  ];
  for (const [name, hero, board, style] of medium) {
    it(`${name} (${hero} on ${board}, ${style}): raiser < bettor < no action, heads-up and vs 3`, () => {
      const street = fromCodes(board).length === 3 ? 'flop' : 'turn';
      for (const n of [1, 3]) {
        const at = (action?: 'bet' | 'raise') =>
          analyze(query(`${hero} ${board} ${style} против ${n}${action ? ` ${street === 'flop' ? 'флоп' : 'терн'} ${action === 'bet' ? 'бет' : 'рейз'}` : ''}`)).equity;
        const none = at();
        const bet = at('bet');
        const raise = at('raise');
        const gap = (x: typeof none, y: typeof none) => 4 * Math.hypot(x.stdError, y.stdError);
        expect(bet.equity, `vs ${n} bet`).toBeLessThan(none.equity - gap(bet, none));
        expect(raise.equity, `vs ${n} raise`).toBeLessThan(bet.equity - gap(raise, bet));
      }
    });
  }

  it('a check changes nothing', () => {
    const a = analyze(query('7s 6s Kd 7c 2h терн 9d флоп чек терн чек'));
    const b = analyze(query('7s 6s Kd 7c 2h 9d'));
    expect(a.equity).toEqual(b.equity);
    expect(a.ranges.applied).toEqual([]);
  });

  it.each([
    ['2 normal, flop bet', '9s 9h', 'Kd 7c 2s', 'normal', 2, { flop: 'bet' }],
    ['3 loose, flop bet, turn raise', 'Ah Qh', 'Kh 7h 2c 9s', 'loose', 3, { flop: 'bet', turn: 'raise' }],
    ['4 tight, flop raise', 'Js Jh', 'Ts 6d 2c', 'tight', 4, { flop: 'raise' }],
  ] as const)('multiway %s: within 4 SE of rejection sampling with one aggressor and callers', (_, hero, board, style, n, actions) => {
    const h = fromCodes(hero);
    const b = fromCodes(board);
    const r = actionRanges(base(style), b, actions, style, n, [...h, ...b]);
    expect(r.applied.length).toBeGreaterThan(0);
    const ours = calculateEquity({ hero: h, board: b, randomOpponents: n, opponentRanges: r.ranges });
    const rej = rejection(h, b, r.ranges, 100_000, 4242);
    expect(Math.abs(ours.equity - rej.equity)).toBeLessThan(4 * Math.hypot(ours.stdError, rej.stdError));
  });
});

describe('fallback when the narrowed range is empty', () => {
  const tiny = range('AA 32o');
  const board = fromCodes('As 7d 2c');

  it('drops the action and says so in Russian', () => {
    const top = narrowRange(tiny, board, { flop: 'raise' }, 'tight', 'aggressor');
    expect(classes(top)).toEqual(new Set(['AA']));
    const hero = fromCodes('Ah Ad');
    const r = actionRanges(tiny, board, { flop: 'raise' }, 'tight', 1, [...hero, ...board]);
    expect(r.applied).toEqual([]);
    expect(r.note).toBe('Не учитываю на флопе рейз: после этого у соперников не остаётся рук, твои и вышедшие карты их блокируют');
    expect(r.ranges[0]!.length).toBeGreaterThan(0);
  });

  it('keeps the earlier streets and drops only the latest one', () => {
    const hero = fromCodes('Ah 3d');
    const turn = [...board, ...fromCodes('9s')];
    const r = actionRanges(range('AA KK 32o 72s'), turn, { flop: 'bet', turn: 'raise' }, 'tight', 1, [...hero, ...turn, ...fromCodes('Ac Ad')]);
    expect(r.applied).toEqual(['flop']);
    expect(r.note).toContain('на тёрне рейз');
  });

  it('analyze shows the note; nothing left at all is still RangeExhaustedError', () => {
    const narrowed = analyze(query('Тч Тб флоп Тп 7б 2т рейз тайт нет Тт'));
    expect(narrowed.ranges).toMatchObject({ applied: ['flop'], aggressor: 3, caller: null, note: null });
    expect(formatResult(narrowed).split('\n')[1]).toBe('Действия: на флопе рейз → у агрессора 3 руки');

    const blocked = analyze(query('Тч Тб флоп Тп 7б 2т рейз тайт нет Тт 7ч 7т'));
    const plain = analyze(query('Тч Тб флоп Тп 7б 2т тайт нет Тт 7ч 7т'));
    expect(blocked.ranges).toMatchObject({ applied: [], aggressor: null });
    expect(blocked.equity).toEqual(plain.equity);
    expect(formatResult(blocked).split('\n').slice(1, 3)).toEqual([
      'Действия: на флопе рейз',
      'Не учитываю на флопе рейз: после этого у соперников не остаётся рук, твои и вышедшие карты их блокируют',
    ]);
    expect(() =>
      calculateEquity({ hero: fromCodes('Ah Ad'), board, randomOpponents: 1, opponentRanges: [[fromCodes('Ac Ah') as unknown as Combo]] }),
    ).toThrow(RangeExhaustedError);
  });
});

describe('next card and villain hands use the narrowed ranges', () => {
  it('heads-up grid: every card equals the exact equity vs the narrowed range with that card on the board', () => {
    const hero = fromCodes('Qs Qh');
    const board = fromCodes('Ks 7d 2c');
    const narrowed = actionRanges(base('tight'), board, { flop: 'bet' }, 'tight', 1, [...hero, ...board]).ranges;
    const grid = nextCardEquities({ hero, board, opponents: 1, opponentRanges: narrowed });
    expect(grid.exact).toBe(true);
    for (const c of grid.cards.filter((_, i) => i % 6 === 0)) {
      const direct = calculateEquity({ hero, board: [...board, c.card], randomOpponents: 1, opponentRanges: narrowed });
      if (c.equity === null) continue;
      expect(c.equity).toBeCloseTo(direct.equity, 12);
    }
    const now = calculateEquity({ hero, board, randomOpponents: 1, opponentRanges: narrowed });
    expect(grid.current).toBeCloseTo(now.equity, 12);
  });

  it('multiway grid: Σ weight × equity is within 4 SE of the equity now', () => {
    const hero = fromCodes('Ah Kh');
    const board = fromCodes('Qh 7h 2c');
    const r = actionRanges(base('normal'), board, { flop: 'bet' }, 'normal', 3, [...hero, ...board]).ranges;
    const grid = nextCardEquities({ hero, board, opponents: 3, opponentRanges: r });
    const now = calculateEquity({ hero, board, randomOpponents: 3, opponentRanges: r }, { iterations: 400_000 });
    expect(Math.abs(grid.current - now.equity)).toBeLessThan(0.006);
  });

  it('villain hands: the first opponent is the aggressor, exact over his combos', () => {
    const hero = fromCodes('Qs Qh');
    const board = fromCodes('Kh 7h 2c');
    const r = actionRanges(base('normal'), board, { flop: 'bet' }, 'normal', 2, [...hero, ...board]).ranges;
    const v = villainHands({ hero, board, opponents: 2, opponentRanges: r });
    expect(v.combos).toBe(r[0]!.length);
    const pairs = r[0]!.filter(([a, b]) => evaluate([a, b, ...board]) >> 20 >= 1).length;
    expect(1 - v.chance[0]!).toBeCloseTo(pairs / r[0]!.length, 14);
    const plain = villainHands({ hero, board, opponents: 2, opponentRange: base('normal') });
    expect(v.chance[0]!).toBeLessThan(plain.chance[0]!);
    expect(v.atLeastOne!.chance[0]!).toBeLessThan(plain.atLeastOne!.chance[0]!);
  });
});

function actionWords(actions: Actions): string {
  const words = { check: 'чек', bet: 'бет', raise: 'рейз' };
  const streets = { flop: 'флоп', turn: 'терн', river: 'ривер' };
  return Object.entries(actions)
    .map(([s, a]) => `${streets[s as keyof typeof streets]} ${words[a]}`)
    .join(' ');
}

/** Each opponent uniform from his own live combos, redealt on any shared card: uniform over valid deals. */
function rejection(hero: Card[], board: Card[], ranges: readonly Live[], deals: number, seed: number) {
  const rng = new Sfc32(seed);
  let sum = 0;
  let sumSq = 0;
  for (let d = 0; d < deals; d++) {
    let villains: (readonly Card[])[];
    do villains = ranges.map((r) => r[rng.below(r.length)]!);
    while (new Set(villains.flat()).size !== 2 * ranges.length);
    const taken = new Set([...hero, ...board, ...villains.flat()]);
    const deck = Array.from({ length: 52 }, (_, i) => i).filter((c) => !taken.has(c));
    const runout = [...board];
    while (runout.length < 5) runout.push(deck.splice(rng.below(deck.length), 1)[0]!);
    const mine = evaluate([...hero, ...runout]);
    const theirs = villains.map((v) => evaluate([...v, ...runout]));
    const best = Math.max(...theirs);
    const x = mine > best ? 1 : mine === best ? 1 / (1 + theirs.filter((t) => t === best).length) : 0;
    sum += x;
    sumSq += x * x;
  }
  const equity = sum / deals;
  return { equity, stdError: Math.sqrt((sumSq / deals - equity * equity) / deals) };
}
