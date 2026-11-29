import { card, rankLabel, rankOf, suitOf, type Card } from '../src/engine/cards.ts';
import { pct, type Analysis } from '../src/engine/analyze.ts';
import type { EquityResult } from '../src/engine/equity.ts';
import { MAX_OPPONENTS, type Query } from '../src/engine/parser.ts';
import { DEFAULT_STYLE, styleLabel, type Style } from '../src/engine/ranges.ts';
import type { Request, Response, Versus } from './worker.ts';

type Mode = 'random' | 'versus';
type Zone = 'hero' | 'villain' | 'board' | 'dead';
type Job = { kind: 'random'; query: Query } | { kind: 'versus'; spot: Versus };
interface Target {
  zone: Zone;
  index: number;
}

const SUITS = ['♣', '♦', '♥', '♠'];
const SUIT_ROWS = [3, 2, 1, 0];
const STREET_NAMES = ['флоп', 'флоп', 'флоп', 'тёрн', 'ривер'];

const STYLE_KEY = 'poker-odds:style';

const savedStyle = (): Style => {
  try {
    const value = localStorage.getItem(STYLE_KEY);
    return value === 'tight' || value === 'normal' || value === 'loose' ? value : DEFAULT_STYLE;
  } catch {
    return DEFAULT_STYLE;
  }
};

const tg = window.Telegram?.WebApp;
tg?.ready();
tg?.expand();
tg?.disableVerticalSwipes?.();

const state = {
  mode: 'random' as Mode,
  hero: [null, null] as (Card | null)[],
  villain: [null, null] as (Card | null)[],
  board: [null, null, null, null, null] as (Card | null)[],
  dead: [] as Card[],
  target: { zone: 'hero', index: 0 } as Target,
  opponents: 1,
  style: savedStyle(),
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const appEl = document.querySelector<HTMLElement>('.app')!;
const tabsEl = $('tabs');
const heroEl = $('hero');
const villainEl = $('villain');
const boardEl = $('board');
const deadEl = $('dead');
const deckEl = $('deck');
const resultEl = $('result');
const opponentsEl = $('opponents');
const styleEl = $('style');
const potEl = $<HTMLInputElement>('pot');
const betEl = $<HTMLInputElement>('bet');

const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
let requestId = 0;
let busy = false;
let pending: Job | null = null;
let last: Response | null = null;

worker.onmessage = (event: MessageEvent<Response>) => {
  busy = false;
  if (event.data.id === requestId) {
    last = event.data;
    renderResult();
  }
  if (pending) {
    const next = pending;
    pending = null;
    send(next);
  }
};

function send(job: Job): void {
  if (busy) {
    pending = job;
    return;
  }
  busy = true;
  worker.postMessage({ id: ++requestId, ...job } satisfies Request);
}

const versus = () => state.mode === 'versus';

const used = (): Set<Card> =>
  new Set(
    [...state.hero, ...(versus() ? state.villain : []), ...state.board, ...state.dead].filter(
      (c): c is Card => c !== null,
    ),
  );

const cards = (list: (Card | null)[]): Card[] => list.filter((c): c is Card => c !== null);

const amount = (input: HTMLInputElement): number | null => {
  const value = Number(input.value.replace(',', '.').trim());
  return input.value.trim() && Number.isFinite(value) && value >= 0 ? value : null;
};

function problem(): string | null {
  if (state.hero.some((c) => c === null)) return 'Выбери свои две карты';
  if (versus() && state.villain.some((c) => c === null)) return 'Выбери две карты соперника';
  const filled = cards(state.board).length;
  const gap = state.board.indexOf(null);
  if (gap !== -1 && state.board.slice(gap).some((c) => c !== null)) return 'Заполняй стол по порядку';
  if (filled === 1 || filled === 2) return `Добавь ещё ${3 - filled} ${filled === 2 ? 'карту' : 'карты'} флопа`;
  if (versus()) return null;
  if (used().size + (5 - filled) + 2 * state.opponents > 52) return 'Слишком много вышедших карт';
  if (amount(betEl) === 0) return 'Колл должен быть больше нуля';
  return null;
}

function job(): Job {
  const board = cards(state.board);
  const dead = [...state.dead];
  if (versus()) return { kind: 'versus', spot: { hero: cards(state.hero), villain: cards(state.villain), board, dead } };

  const query: Query = {
    hero: [state.hero[0]!, state.hero[1]!],
    board,
    dead,
    opponents: state.opponents,
    style: state.style,
  };
  const pot = amount(potEl);
  const bet = amount(betEl);
  if (pot !== null && bet !== null && bet > 0) {
    query.pot = pot;
    query.bet = bet;
  }
  return { kind: 'random', query };
}

function recalc(): void {
  const issue = problem();
  if (issue) {
    requestId++;
    last = null;
    renderResult(issue);
    return;
  }
  resultEl.classList.add('pending');
  send(job());
}

function cardFace(c: Card): string {
  return `<span class="face s${suitOf(c)}"><b>${rankLabel(rankOf(c))}</b><i>${SUITS[suitOf(c)]}</i></span>`;
}

function slot(zone: Zone, index: number, c: Card | null, caption = ''): string {
  const active = state.target.zone === zone && state.target.index === index ? ' active' : '';
  const body = c === null ? `<span class="empty">${caption}</span>` : cardFace(c);
  return `<button class="slot${c === null ? '' : ' filled'}${active}" data-zone="${zone}" data-index="${index}">${body}</button>`;
}

function renderSlots(): void {
  heroEl.innerHTML = state.hero.map((c, i) => slot('hero', i, c)).join('');
  villainEl.innerHTML = state.villain.map((c, i) => slot('villain', i, c)).join('');
  boardEl.innerHTML = state.board.map((c, i) => slot('board', i, c, STREET_NAMES[i]!)).join('');
  deadEl.innerHTML =
    state.dead
      .map((c, i) => `<button class="slot filled mini" data-zone="dead" data-index="${i}">${cardFace(c)}</button>`)
      .join('') +
    `<button class="slot add${state.target.zone === 'dead' ? ' active' : ''}" data-zone="dead" data-index="-1" aria-label="Добавить вышедшую карту">+</button>`;
}

function renderDeck(): void {
  const taken = used();
  deckEl.innerHTML = SUIT_ROWS.map(
    (suit) =>
      `<div class="suit-row">${Array.from({ length: 13 }, (_, k) => {
        const c = card(12 - k, suit);
        const label = rankLabel(rankOf(c));
        return `<button class="pick s${suit}" data-card="${c}" ${taken.has(c) ? 'disabled' : ''} aria-label="${label}${SUITS[suit]}">${label}<i>${SUITS[suit]}</i></button>`;
      }).join('')}</div>`,
  ).join('');
  deckEl.classList.toggle('dead-mode', state.target.zone === 'dead');
}

function renderControls(): void {
  appEl.dataset.mode = state.mode;
  for (const tab of tabsEl.querySelectorAll<HTMLButtonElement>('button')) {
    tab.setAttribute('aria-selected', String(tab.dataset.mode === state.mode));
  }
  opponentsEl.innerHTML = Array.from({ length: MAX_OPPONENTS }, (_, i) => {
    const n = i + 1;
    return `<button class="${n === state.opponents ? 'on' : ''}" data-n="${n}">${n}</button>`;
  }).join('');
  for (const button of styleEl.querySelectorAll<HTMLButtonElement>('button')) {
    button.classList.toggle('on', button.dataset.style === state.style);
  }
}

function render(): void {
  renderControls();
  renderSlots();
  renderDeck();
}

function renderResult(message?: string): void {
  resultEl.classList.remove('pending');
  if (message) {
    resultEl.innerHTML = `<p class="placeholder">${message}</p>`;
    return;
  }
  if (!last) return;
  if (last.kind === 'error') {
    resultEl.innerHTML = `<p class="placeholder">${last.message}</p>`;
    return;
  }
  resultEl.innerHTML = last.kind === 'random' ? randomView(last.analysis, last.ms) : versusView(last.equity, last.ms);
}

const foot = (equity: EquityResult, ms: number) =>
  `<p class="foot">${equity.exact ? 'точный перебор' : `±${(equity.stdError * 100).toFixed(1)} п.п.`} · ${Math.max(1, Math.round(ms))} мс</p>`;

function randomView(a: Analysis, ms: number): string {
  const { equity, outs, potOdds: odds } = a;
  const value = equity.equity;
  const lines: string[] = [];

  if (outs) {
    const chance = (next: number, river: number) =>
      outs.street === 'flop' ? `тёрн ${pct(next)} · к риверу ${pct(river)}` : `ривер ${pct(next)}`;
    if (outs.count > 0) {
      const groups = outs.groups.map((g) => (outs.groups.length > 1 ? `${g.label} ${g.cards.length}` : g.label)).join(', ');
      lines.push(`<li><b>Ауты ${outs.count}</b> <span>${groups}</span><em>${chance(outs.nextCard, outs.byRiver)}</em></li>`);
    }
    if (outs.pair) {
      const groups = outs.pair.groups.map((g) => g.label).join(', ');
      lines.push(`<li><b>На пару ${outs.pair.count}</b> <span>${groups}</span><em>${chance(outs.pair.nextCard, outs.pair.byRiver)}</em></li>`);
    }
    if (outs.count === 0 && !outs.pair) lines.push('<li class="quiet">Аутов на усиление нет</li>');
  }

  const marker = odds ? `<span class="need" style="left:${(odds.required * 100).toFixed(1)}%"></span>` : '';
  const verdict = odds ? (Math.abs(odds.margin) < 0.02 ? 'edge' : odds.profitable ? 'good' : 'bad') : '';

  return `
    <div class="headline">
      <div class="equity"><span class="num">${(value * 100).toFixed(1)}</span><span class="unit">%</span></div>
      <div class="meta">
        <span>эквити против ${a.query.opponents} (${styleLabel(a.query.style, a.query.opponents)})</span>
        ${equity.tie >= 0.01 ? `<span>делёж ${pct(equity.tie, 0)}</span>` : ''}
      </div>
    </div>
    <div class="bar"><span class="fill" style="width:${(value * 100).toFixed(1)}%"></span>${marker}</div>
    ${lines.length ? `<ul class="outs">${lines.join('')}</ul>` : ''}
    ${odds ? `<p class="odds ${verdict}">Нужно ${pct(odds.required)} · ${a.hint[0]!.toLowerCase()}${a.hint.slice(1)}</p>` : `<p class="hint">${a.hint}</p>`}
    ${foot(equity, ms)}`;
}

function versusView(e: EquityResult, ms: number): string {
  const mine = e.equity;
  const theirs = 1 - mine;
  const lose = 1 - e.win - e.tie;
  return `
    <div class="duel">
      <div class="equity"><span class="num">${(mine * 100).toFixed(1)}</span><span class="unit">%</span><small>я</small></div>
      <div class="equity rival"><small>соперник</small><span class="num">${(theirs * 100).toFixed(1)}</span><span class="unit">%</span></div>
    </div>
    <div class="bar split"><span class="fill" style="width:${(mine * 100).toFixed(1)}%"></span></div>
    <p class="hint">Выигрыш ${pct(e.win)} · проигрыш ${pct(lose)}${e.tie >= 0.001 ? ` · делёж ${pct(e.tie)}` : ''}</p>
    ${foot(e, ms)}`;
}

function order(): Target[] {
  const zones: Zone[] = versus() ? ['hero', 'villain', 'board'] : ['hero', 'board'];
  return zones.flatMap((zone) => (zone === 'board' ? [0, 1, 2, 3, 4] : [0, 1]).map((index) => ({ zone, index })));
}

function nextEmpty(): Target {
  return order().find(({ zone, index }) => (state[zone] as (Card | null)[])[index] === null) ?? { zone: 'board', index: 4 };
}

function place(c: Card): void {
  const { zone, index } = state.target;
  if (zone === 'dead') state.dead.push(c);
  else {
    state[zone][index] = c;
    state.target = nextEmpty();
  }
  tg?.HapticFeedback?.selectionChanged();
}

function switchMode(mode: Mode): void {
  if (mode === state.mode) return;
  state.mode = mode;
  if (versus()) {
    const taken = new Set([...state.hero, ...state.board, ...state.dead]);
    state.villain = state.villain.map((c) => (c !== null && taken.has(c) ? null : c));
  }
  state.target = nextEmpty();
  tg?.HapticFeedback?.selectionChanged();
}

tabsEl.addEventListener('click', (event) => {
  const tab = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-mode]');
  if (!tab) return;
  switchMode(tab.dataset.mode as Mode);
  render();
  recalc();
});

deckEl.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-card]');
  if (!button || button.disabled) return;
  place(Number(button.dataset.card));
  render();
  recalc();
});

document.querySelector('.table')!.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-zone]');
  if (!button) return;
  const zone = button.dataset.zone as Zone;
  const index = Number(button.dataset.index);

  if (zone === 'dead') {
    if (index === -1) state.target = state.target.zone === 'dead' ? nextEmpty() : { zone: 'dead', index: -1 };
    else state.dead.splice(index, 1);
  } else {
    state[zone][index] = null;
    state.target = { zone, index };
  }
  tg?.HapticFeedback?.impactOccurred('light');
  render();
  recalc();
});

opponentsEl.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-n]');
  if (!button) return;
  state.opponents = Number(button.dataset.n);
  tg?.HapticFeedback?.selectionChanged();
  renderControls();
  recalc();
});

styleEl.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-style]');
  if (!button) return;
  state.style = button.dataset.style as Style;
  try {
    localStorage.setItem(STYLE_KEY, state.style);
  } catch {}
  tg?.HapticFeedback?.selectionChanged();
  renderControls();
  recalc();
});

for (const input of [potEl, betEl]) input.addEventListener('input', recalc);

$('reset').addEventListener('click', () => {
  state.hero = [null, null];
  state.villain = [null, null];
  state.board = [null, null, null, null, null];
  state.dead = [];
  state.target = { zone: 'hero', index: 0 };
  potEl.value = '';
  betEl.value = '';
  tg?.HapticFeedback?.impactOccurred('medium');
  render();
  recalc();
});

render();
recalc();
