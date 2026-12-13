import { describe, expect, it } from 'vitest';
import { fromCodes } from '../src/engine/cards.ts';
import {
  ORDER,
  bombFrame,
  bombSettings,
  bombTag,
  holeCount,
  isVariant,
  madeHand,
  rankRowOf,
  rankRows,
  variantBadge,
  variantOf,
  variantPicker,
} from '../app/online/modes.ts';
import { variantOdds } from '../app/online/odds.ts';
import type { HandView, SeatView, TableView } from '../app/online/protocol.ts';
import { stepsBetween } from '../app/online/scene.ts';
import { raiseFrame, raiseOptions } from '../app/online/state.ts';

const seat = (userId: string, over: Partial<SeatView> = {}): SeatView => ({
  userId,
  name: `P${userId}`,
  photo: null,
  chips: 1000,
  online: true,
  sittingOut: false,
  inHand: true,
  folded: false,
  allIn: false,
  bet: 0,
  timeBank: 60_000,
  straddle: false,
  owesBlind: false,
  ...over,
});

const hand = (over: Partial<HandView> = {}): HandView => ({
  id: 4,
  street: 'preflop',
  button: 0,
  sbSeat: 1,
  bbSeat: 2,
  board: [],
  pot: 15,
  currentBet: 10,
  toActSeat: 0,
  deadline: 30_000,
  timeBank: false,
  pausedLeft: null,
  straddleSeat: null,
  runItTwice: null,
  actions: [
    { seat: 1, street: 'preflop', action: 'sb', to: 5 },
    { seat: 2, street: 'preflop', action: 'bb', to: 10 },
  ],
  ...over,
});

function omaha(over: Partial<TableView> = {}, chips = 1000): TableView {
  const seats: (SeatView | null)[] = Array(9).fill(null);
  seats[0] = seat('1', { chips });
  seats[1] = seat('2', { bet: 5, chips: 995 });
  seats[2] = seat('3', { bet: 10, chips: 990 });
  return {
    id: 'k3m9x2pq7a',
    mode: 'cash',
    creatorId: '1',
    smallBlind: 5,
    bigBlind: 10,
    helper: false,
    running: true,
    variant: 'omaha',
    limit: 'pot-limit',
    bomb: { every: null, blinds: 2, marked: false, handsLeft: null },
    seats,
    members: [],
    hand: hand(),
    lastHand: null,
    nextHandAt: null,
    issued: [],
    rules: { straddle: false, runItTwice: false },
    groupLink: null,
    tournament: null,
    you: {
      userId: '1',
      isCreator: true,
      seat: 0,
      chips,
      hole: ['Ah', 'Kh', 'Qd', 'Jd'],
      legal: { canCheck: false, toCall: 10, canRaise: true, minRaiseTo: 20, maxRaiseTo: Math.min(35, chips) },
      canRabbit: false,
      rabbit: null,
    },
    ...over,
  };
}

describe('variants', () => {
  it('an old server sends no variant: it is Hold’em', () => {
    expect(variantOf(null)).toBe('holdem');
    expect(variantOf({})).toBe('holdem');
    expect(holeCount({})).toBe(2);
    expect(holeCount({ variant: 'omaha' })).toBe(4);
    expect(holeCount({ variant: 'shortdeck' })).toBe(2);
    expect(ORDER.every(isVariant)).toBe(true);
    expect(isVariant('stud')).toBe(false);
  });

  it('the picker marks the chosen game and explains it in one line', () => {
    const html = variantPicker('shortdeck');
    expect(html.match(/data-do="variant"/g)).toHaveLength(3);
    expect(html).toContain('class="on" aria-pressed="true" data-do="variant" data-v="shortdeck"');
    expect(html).toContain('Флеш старше фулл-хауса');
  });

  it('a badge only off Hold’em', () => {
    expect(variantBadge(omaha())).toContain('Омаха');
    expect(variantBadge(omaha({ variant: 'shortdeck' }))).toContain('36 карт');
    expect(variantBadge(omaha({ variant: undefined }))).toBe('');
  });
});

describe('pot limit', () => {
  it('the top raise is the pot, sent as a raise, not an all-in', () => {
    const o = raiseOptions(omaha())!;
    expect(o).toMatchObject({ min: 20, max: 35, allIn: false, top: 'Пот' });
    expect(o.presets.map((p) => p.label)).toEqual(['⅓', '½', '¾', 'Пот']);
    expect(o.presets.at(-1)!.to).toBe(35);
    expect(raiseFrame(o, 35)).toEqual({ t: 'act', action: 'raise', amount: 35 });
    expect(raiseFrame(o, 80)).toEqual({ t: 'act', action: 'raise', amount: 35 });
  });

  it('a stack smaller than the pot goes all in', () => {
    const o = raiseOptions(omaha({}, 30))!;
    expect(o).toMatchObject({ max: 30, allIn: true, top: 'Олл-ин' });
    expect(raiseFrame(o, 30)).toEqual({ t: 'act', action: 'allin' });
  });

  it('no limit keeps the all-in button', () => {
    const t = omaha({ variant: 'holdem', limit: 'no-limit' });
    t.you.legal = { ...t.you.legal!, maxRaiseTo: 1000 };
    const o = raiseOptions(t)!;
    expect(o.top).toBe('Олл-ин');
    expect(raiseFrame(o, 1000)).toEqual({ t: 'act', action: 'allin' });
  });
});

describe('my hand by the table’s rules', () => {
  it('Omaha waits for the flop and then plays exactly two of mine', () => {
    expect(madeHand('omaha', ['Ah', 'Kh', 'Qd', 'Jd'], [])).toBe('Сыграют две твои и три общие');
    expect(madeHand('omaha', ['Jc', 'Qd', '4s', '5s'], ['Th', '9h', '8c', '2d'])).toBe('Стрит до дамы');
    expect(madeHand('omaha', ['Ah', 'Kd', 'Qc', '2s'], ['Th', '9h', '8h', '7h'])).toBe('Старшая карта, туз');
    expect(madeHand('omaha', ['Ah', 'Kh', 'Qd', 'Jd'], ['Th', '9h', '2h'])).toBe('Флеш, старший туз');
  });

  it('short deck and Hold’em', () => {
    expect(madeHand('shortdeck', ['Ah', '6d'], ['7c', '8s', '9h'])).toBe('Стрит до девятки');
    expect(madeHand('holdem', ['Ah', 'Ad'], [])).not.toBe('');
    expect(madeHand('holdem', [], [])).toBe('');
  });
});

describe('hand rankings', () => {
  it('short deck puts the flush over the full house and trips over the straight', () => {
    expect(rankRows('shortdeck').map((r) => r.name)).toEqual([
      'Роял-флеш',
      'Стрит-флеш',
      'Каре',
      'Флеш',
      'Фулл-хаус',
      'Тройка',
      'Стрит',
      'Две пары',
      'Пара',
      'Старшая карта',
    ]);
    expect(rankRows('holdem').map((r) => r.name).slice(3, 7)).toEqual(['Фулл-хаус', 'Флеш', 'Стрит', 'Тройка']);
  });

  it('short-deck examples use no card under a six', () => {
    for (const row of rankRows('shortdeck')) expect(row.cards).not.toMatch(/[2-5]/);
  });

  it('marks the row of my hand', () => {
    expect(rankRowOf('shortdeck', ['Ah', 'Jh'], ['9h', '7h', '6h', 'Ad', 'Ac'])).toBe(3);
    expect(rankRowOf('holdem', ['Ah', 'Kh'], ['Qh', 'Jh', 'Th'])).toBe(0);
    expect(rankRowOf('omaha', ['Ah', 'Kh', 'Qd', 'Jd'], [])).toBe(-1);
  });
});

describe('all-in odds by the variant', () => {
  it('Omaha with the board out: the made hand wins', () => {
    const hands = [fromCodes('Ah Kh 2c 3d'), fromCodes('Qs Qd 4c 5d')];
    expect(variantOdds('omaha', hands, fromCodes('Th 9h 8h 7s Qc'))).toEqual([1, 0]);
  });

  it('short deck counts a flush over a full house', () => {
    const flush = fromCodes('Ah Kh');
    const boat = fromCodes('7s 7d');
    expect(variantOdds('shortdeck', [flush, boat], fromCodes('7h 9h Th 6c 6d'))).toEqual([1, 0]);
  });

  it('shares add up to one with cards to come', () => {
    const odds = variantOdds('omaha', [fromCodes('Ah Ad Ks Kc'), fromCodes('9h 8h 7d 6d')], fromCodes('2c 3d 4h'));
    expect(odds[0]! + odds[1]!).toBeCloseTo(1, 9);
    expect(odds[0]).toBeGreaterThan(0.2);
    expect(odds[1]).toBeGreaterThan(0.2);
  });
});

describe('bomb pot', () => {
  const after = (amount: number) =>
    omaha({
      seats: omaha().seats.map((s) => s && { ...s, bet: 0, chips: s.chips - amount }),
      hand: hand({ id: 5, street: 'flop', board: ['Ah', 'Td', '4c'], pot: 60, currentBet: 0, toActSeat: 1, bomb: amount, actions: [] }),
    });

  it('a new bomb hand: chips fly in, cards are dealt, the flop comes', () => {
    const before = omaha({ hand: null });
    expect(stepsBetween(before, after(20))).toEqual([
      { kind: 'bomb', seats: [1, 2, 0], amount: 20 },
      { kind: 'deal', seats: [1, 2, 0] },
      { kind: 'board', from: 0, cards: ['Ah', 'Td', '4c'] },
    ]);
  });

  it('the felt says when it is on', () => {
    expect(bombTag(after(20))).toBe('Бомб-пот');
    expect(bombTag(omaha({ hand: null, bomb: { every: 10, blinds: 2, marked: false, handsLeft: 0 } }))).toBe('Следующая — бомб-пот');
    expect(bombTag(omaha({ hand: null, bomb: { every: 10, blinds: 2, marked: false, handsLeft: 4 } }))).toBe('');
    expect(bombTag(omaha({ hand: null, mode: 'tournament' }))).toBe('');
  });

  it('settings only for the creator of a cash table', () => {
    const t = omaha({ hand: null, bomb: { every: 5, blinds: 3, marked: true, handsLeft: 2 } });
    const html = bombSettings(t);
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain('по 30');
    expect(html).toContain('через 2 раздачи');
    expect(html).toContain('class="on" aria-pressed="true" data-do="bomb" data-k="blinds" data-v="3"');
    expect(bombSettings({ ...t, you: { ...t.you, isCreator: false } })).toBe('');
    expect(bombSettings({ ...t, mode: 'tournament' })).toBe('');
    expect(bombSettings({ ...t, bomb: undefined })).toBe('');
  });

  it('controls send the creator’s frame', () => {
    const t = omaha({ bomb: { every: null, blinds: 2, marked: false, handsLeft: null } });
    expect(bombFrame({ k: 'next' }, t)).toEqual({ t: 'bomb', next: true });
    expect(bombFrame({ k: 'blinds', v: '5' }, t)).toEqual({ t: 'bomb', blinds: 5 });
    expect(bombFrame({ k: 'every', v: '10' }, t)).toEqual({ t: 'bomb', every: 10 });
    expect(bombFrame({ k: 'every', v: '' }, t)).toEqual({ t: 'bomb', every: null });
    expect(bombFrame({ k: 'other' }, t)).toBeNull();
    expect(bombFrame({ k: 'next' }, { ...t, bomb: undefined })).toBeNull();
  });
});
