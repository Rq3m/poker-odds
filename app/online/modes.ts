import { fromCode } from '../../src/engine/cards.ts';
import { categoryOf } from '../../src/engine/evaluator.ts';
import { handName } from '../../src/engine/names.ts';
import { evaluateHand, VARIANTS, type Variant } from '../../src/engine/variants.ts';
import { esc } from './draw.ts';
import { handLabel } from './label.ts';
import type { ClientFrame, TableView } from './protocol.ts';
import { chipsText } from './state.ts';

export interface VariantInfo {
  name: string;
  /** Badge next to the table title; none for plain Hold'em. */
  badge: string;
  /** Printed on the felt. */
  felt: string;
  hint: string;
}

export const VARIANT_INFO: Record<Variant, VariantInfo> = {
  holdem: { name: 'Холдем', badge: '', felt: '', hint: 'Две карты на руках, пять на столе. Без лимита' },
  omaha: { name: 'Омаха', badge: 'Омаха', felt: 'Омаха · пот-лимит', hint: 'Четыре карты: играют ровно две свои и три общие. Рейз не больше банка' },
  shortdeck: { name: 'Короткая колода', badge: '36 карт', felt: 'Короткая колода', hint: 'От шестёрки до туза. Флеш старше фулл-хауса, тройка старше стрита' },
};

export const ORDER: readonly Variant[] = ['holdem', 'omaha', 'shortdeck'];

export const variantOf = (t: Pick<TableView, 'variant'> | null | undefined): Variant => t?.variant ?? 'holdem';
export const holeCount = (t: Pick<TableView, 'variant'> | null | undefined): number => VARIANTS[variantOf(t)].holeCards;
export const isVariant = (x: unknown): x is Variant => typeof x === 'string' && (ORDER as readonly string[]).includes(x);

export function variantPicker(selected: Variant): string {
  const buttons = ORDER.map((v) => {
    const on = v === selected;
    return `<button type="button" class="${on ? 'on' : ''}" aria-pressed="${on}" data-do="variant" data-v="${v}">${VARIANT_INFO[v].name}</button>`;
  }).join('');
  return `<div class="seg txt variants">${buttons}</div><p class="vhint">${VARIANT_INFO[selected].hint}</p>`;
}

export function variantBadge(t: TableView): string {
  const badge = VARIANT_INFO[variantOf(t)].badge;
  return badge ? ` <em class="mode">${badge}</em>` : '';
}

/** What my cards make, by the table's rules. Omaha says nothing of a hand before the flop: it needs the board. */
export function madeHand(variant: Variant, hole: readonly string[], board: readonly string[]): string {
  if (hole.length < 2) return '';
  if (variant === 'holdem') return handLabel([...hole, ...board]);
  if (variant === 'omaha' && board.length < 3) return 'Сыграют две твои и три общие';
  return handName(evaluateHand(variant, hole.map(fromCode), board.map(fromCode)));
}

/* ---------- hand rankings ---------- */

export interface RankRow {
  name: string;
  what: string;
  cards: string;
  /** How many of the example cards make the hand; the rest are kickers. */
  lead: number;
  /** Hold'em category of the row, 9 for a royal flush. */
  key: number;
}

const ROW: Record<number, Omit<RankRow, 'key'>> = {
  9: { name: 'Роял-флеш', what: 'от туза до десятки одной масти', cards: 'Ah Kh Qh Jh Th', lead: 5 },
  8: { name: 'Стрит-флеш', what: 'пять подряд одной масти', cards: '9s 8s 7s 6s 5s', lead: 5 },
  7: { name: 'Каре', what: 'четыре одного достоинства', cards: 'Qc Qd Qh Qs 4d', lead: 4 },
  6: { name: 'Фулл-хаус', what: 'тройка и пара', cards: 'Kd Ks Kc 7h 7s', lead: 5 },
  5: { name: 'Флеш', what: 'пять одной масти', cards: 'Ad Jd 8d 6d 2d', lead: 5 },
  4: { name: 'Стрит', what: 'пять подряд', cards: 'Tc 9d 8h 7s 6c', lead: 5 },
  3: { name: 'Тройка', what: 'три одного достоинства', cards: '8h 8d 8s Kc 2d', lead: 3 },
  2: { name: 'Две пары', what: 'две пары разных достоинств', cards: 'Jc Jh 4s 4d As', lead: 4 },
  1: { name: 'Пара', what: 'две одного достоинства', cards: 'Ts Th Ac 9d 3h', lead: 2 },
  0: { name: 'Старшая карта', what: 'ничего не собралось', cards: 'Ad Qs 9c 6h 3d', lead: 1 },
};

const SHORT: Partial<Record<number, Partial<Omit<RankRow, 'key'>>>> = {
  8: { cards: 'Ts 9s 8s 7s 6s' },
  7: { cards: 'Qc Qd Qh Qs 7d' },
  5: { what: 'пять одной масти — старше фулл-хауса', cards: 'Ad Jd 9d 7d 6d' },
  3: { what: 'три одного достоинства — старше стрита', cards: '8h 8d 8s Kc 6d' },
  4: { what: 'пять подряд, младший — туз, 6, 7, 8, 9', cards: '9c 8d 7h 6s Ac' },
  2: { cards: 'Jc Jh 7s 7d As' },
  1: { cards: 'Ts Th Ac 9d 7h' },
  0: { cards: 'Ad Qs 9c 7h 6d' },
};

const ORDER_KEYS: Record<Variant, number[]> = {
  holdem: [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
  omaha: [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
  shortdeck: [9, 8, 7, 5, 6, 3, 4, 2, 1, 0],
};

/** Hand rankings strongest first, in the variant's order. */
export function rankRows(variant: Variant): RankRow[] {
  return ORDER_KEYS[variant].map((key) => ({ ...ROW[key]!, ...(variant === 'shortdeck' ? SHORT[key] : {}), key }));
}

/** The row my hand is in now, -1 when it is not known yet. */
export function rankRowOf(variant: Variant, hole: readonly string[] | null | undefined, board: readonly string[]): number {
  if (!hole || hole.length < 2 || (variant === 'omaha' && board.length < 3)) return -1;
  const value = evaluateHand(variant, hole.map(fromCode), board.map(fromCode));
  const category = categoryOf(value);
  const key = category === 8 && ((value >> 16) & 15) === 12 ? 9 : category;
  return ORDER_KEYS[variant].indexOf(key);
}

export const RANKS_SUB: Record<Variant, string> = {
  holdem: 'Сверху самая сильная. Из 7 карт берутся лучшие 5',
  omaha: 'Сверху самая сильная. Ровно 2 карты с руки и 3 со стола',
  shortdeck: 'Короткая колода: порядок не как в холдеме',
};

export const RANKS_NOTE: Record<Variant, string> = {
  holdem: 'Если комбинации равны, выигрывает старшая карта в ней, потом кикер. Масти не старше друг друга.',
  omaha:
    'Четыре карты на руках, но в комбинацию идут ровно две. Одна карта масти на руках и четыре на столе — это не флеш. Стрит на столе сам по себе ничего не даёт.',
  shortdeck:
    'В колоде 36 карт, от шестёрки до туза. Флеш собрать труднее, поэтому он старше фулл-хауса; тройка старше стрита. Туз замыкает и младший стрит: туз, 6, 7, 8, 9.',
};

/* ---------- bomb pot ---------- */

const BOMB_BLINDS = [1, 2, 3, 5];
const BOMB_EVERY: (number | null)[] = [null, 5, 10, 20];

const handsIn = (n: number) => {
  const d = n % 10;
  const dd = n % 100;
  const word = d === 1 && dd !== 11 ? 'раздачу' : d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? 'раздачи' : 'раздач';
  return `через ${n} ${word}`;
};

const cashTable = (t: TableView) => t.mode !== 'tournament' && !!t.bomb;

/** A line on the felt: this hand is a bomb pot, or the next one will be. */
export function bombTag(t: TableView): string {
  if (t.hand?.bomb) return `Бомб-пот · по ${chipsText(t.hand.bomb)}`;
  if (!t.hand && cashTable(t) && t.bomb!.handsLeft === 0) return 'Следующая — бомб-пот';
  return '';
}

export function bombSettings(t: TableView): string {
  if (!t.you.isCreator || !cashTable(t)) return '';
  const b = t.bomb!;
  const amount = chipsText(b.blinds * t.bigBlind);
  const seg = (k: 'blinds' | 'every', values: (number | null)[], current: number | null, label: (v: number | null) => string) =>
    `<div class="seg txt">${values
      .map((v) => {
        const on = v === current;
        return `<button type="button" class="${on ? 'on' : ''}" aria-pressed="${on}" data-do="bomb" data-k="${k}" data-v="${v ?? ''}">${label(v)}</button>`;
      })
      .join('')}</div>`;
  const every =
    b.every === null ? 'только когда отметишь' : b.handsLeft === 0 ? `каждые ${b.every}, следующая — бомб-пот` : `каждые ${b.every}, ближайший ${handsIn(b.handsLeft!)}`;
  return `<div class="sgroup bombset">
    <p class="lbl">Бомб-пот</p>
    <div class="optrow">
      <span><b>Следующая раздача</b><small>все ставят по ${amount}, сразу флоп</small></span>
      <button type="button" class="switch" role="switch" aria-checked="${b.marked}" data-do="bomb" data-k="next" aria-label="Бомб-пот в следующей раздаче"><i></i></button>
    </div>
    <div class="optrow stack"><span><b>Взнос</b><small>в больших блайндах · ${amount}</small></span>${seg('blinds', BOMB_BLINDS, b.blinds, (v) => `${v} ББ`)}</div>
    <div class="optrow stack"><span><b>Регулярно</b><small>${esc(every)}</small></span>${seg('every', BOMB_EVERY, b.every, (v) => (v === null ? 'Нет' : `каждые ${v}`))}</div>
  </div>`;
}

/** The frame a bomb-pot control sends, from its `data-k` / `data-v`. */
export function bombFrame(d: { k?: string; v?: string }, t: TableView): ClientFrame | null {
  if (!t.bomb) return null;
  switch (d.k) {
    case 'next':
      return { t: 'bomb', next: !t.bomb.marked };
    case 'blinds':
      return { t: 'bomb', blinds: Number(d.v) };
    case 'every':
      return { t: 'bomb', every: d.v ? Number(d.v) : null };
    default:
      return null;
  }
}
