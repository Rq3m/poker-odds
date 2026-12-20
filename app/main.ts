import { STREET_CARDS, STREETS, type Action, type Actions, type Street } from '../src/engine/actions.ts';
import { card, rankLabel as engineRankLabel, rankOf, suitOf, type Card } from '../src/engine/cards.ts';
import { pct, type Analysis } from '../src/engine/analyze.ts';
import type { EquityResult } from '../src/engine/equity.ts';
import { NEXT_CARD_BAND, shiftOf, type NextCardResult } from '../src/engine/nextcard.ts';
import { findOuts, type OutsResult } from '../src/engine/outs.ts';
import { MAX_OPPONENTS, type Query } from '../src/engine/parser.ts';
import { DEFAULT_STYLE, styleLabel, type Style } from '../src/engine/ranges.ts';
import { FEATURE_LABELS, FLUSH_DRAW, GUTSHOT, OPEN_ENDED, type VillainHands } from '../src/engine/villain.ts';
import { Latest, emptyHand, nextHand } from './hand.ts';
import { movesLabel, shortWord, upsert, verdictOf, type Entry, type Tone } from './history.ts';
import {
  EVENING_GAP,
  STORE_KEY,
  allinsWord,
  chipsWon,
  countHand,
  eveningStats,
  findHand,
  handsWord,
  lastActivity,
  loadStore,
  luckLine,
  newEvening,
  setMark,
  type Evening,
  type Mark,
  type Move,
  type Outcome,
} from './stats.ts';
import { mountTrainer } from './trainer-view.ts';
import { setupFullscreen } from './fullscreen.ts';
import { launchTable } from './online/env.ts';
import type { OnlineApi } from './online/view.ts';
import type { Request, Response, Versus } from './worker.ts';

type Mode = 'random' | 'versus';
type Zone = 'hero' | 'villain' | 'board' | 'dead';
type Job = { kind: 'random'; query: Query } | { kind: 'versus'; spot: Versus };
type Insight = 'next' | 'villain';
type Pane = 'evening' | 'history' | 'trainer';
type Main = Extract<Response, { kind: 'random' | 'versus' | 'error' }>;
interface Target {
  zone: Zone;
  index: number;
}

const SUIT_CLASS = ['c', 'd', 'h', 's'];
const SUIT_GLYPH_PLAIN = ['♣', '♦', '♥', '♠'];

/** At the table an ace reads as «А»; the engine's text notation keeps «Т». */
const ACE = 12;
const rankLabel = (rank: number): string => (rank === ACE ? 'А' : engineRankLabel(rank));
const cardLabel = (c: Card): string => rankLabel(rankOf(c)) + SUIT_GLYPH_PLAIN[suitOf(c)]!;
const SUIT_GLYPH = ['♣︎', '♦︎', '♥︎', '♠︎'];
const SUIT_NAME = ['трефы', 'бубны', 'червы', 'пики'];
const PICKER_SUITS = [2, 1, 0, 3];
const STREET_NAMES = ['флоп', 'флоп', 'флоп', 'тёрн', 'ривер'];
const STREET_BY_COUNT = ['префлоп', '', '', 'флоп', 'тёрн', 'ривер'];
const STREET_WORD: Record<Street, string> = { flop: 'флоп', turn: 'тёрн', river: 'ривер' };
const MOVE_WORD: Record<Action, string> = { check: 'чек', bet: 'ставка', raise: 'рейз' };

const STYLE_KEY = 'poker-odds:style';
const OPPONENTS_KEY = 'poker-odds:opponents';
const SOUND_KEY = 'poker-odds:sound';

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {}
};

const savedStyle = (): Style => {
  const value = read(STYLE_KEY);
  return value === 'tight' || value === 'normal' || value === 'loose' ? value : DEFAULT_STYLE;
};
const savedOpponents = (): number => {
  const n = Number(read(OPPONENTS_KEY));
  return Number.isInteger(n) && n >= 1 && n <= MAX_OPPONENTS ? n : 1;
};

const tg = window.Telegram?.WebApp;
const inTelegram = !!tg && tg.platform !== 'unknown';
const tgAtLeast = (v: string) => inTelegram && (tg!.isVersionAtLeast?.(v) ?? false);
tg?.ready();
tg?.expand();
setupFullscreen(inTelegram ? tg : undefined);
tg?.disableVerticalSwipes?.();

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

let state = {
  ...emptyHand(),
  mode: 'random' as Mode,
  target: { zone: 'hero', index: 0 } as Target,
  opponents: savedOpponents(),
  style: savedStyle(),
};

let picking = false;
let online: OnlineApi | null = null;
let dealt: Target | null = null;
let handId = newId();
const store = loadStore(read);
const save = () => write(STORE_KEY, JSON.stringify(store));
let soundOn = read(SOUND_KEY) === '1';
let shown = { value: null as number | null, tone: '', strong: false };

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const appEl = document.querySelector<HTMLElement>('.app')!;
const tabsEl = $('tabs');
const tableEl = $('table');
const heroEl = $('hero');
const villainEl = $('villain');
const boardEl = $('board');
const boardLabelEl = $('board-label');
const deadEl = $('dead');
const resultEl = $('result');
const opponentsEl = $('opponents');
const styleEl = $('style');
const potEl = $<HTMLInputElement>('pot');
const betEl = $<HTMLInputElement>('bet');
const soundEl = $<HTMLButtonElement>('sound');
const pickerEl = $('picker');
const twoColumns = matchMedia('(min-width: 900px)');
function syncPickerLayout() {
  pickerEl.querySelector('.sheet')!.setAttribute('aria-modal', String(!twoColumns.matches));
}
syncPickerLayout();
twoColumns.addEventListener('change', syncPickerLayout);
const pickerTitleEl = $('picker-title');
const pickerNoteEl = $('picker-note');
const deadListEl = $('dead-list');
const ranksEl = $('ranks');
const suitsEl = $('suits');
const historyEl = $('history');
const historyListEl = $('history-list');
const insightEl = $('insight');
const insightTitleEl = $('insight-title');
const insightNoteEl = $('insight-note');
const insightBodyEl = $('insight-body');
const movesEl = $('moves');
const panesEl = $('panes');
const eveningEl = $('pane-evening');
const allinEl = $('allin');
const allinNoteEl = $('allin-note');
const allinPotEl = $<HTMLInputElement>('allin-pot');
const allinOutcomeEl = $('allin-outcome');
const allinShareEl = $('allin-share');
const allinLineEl = $('allin-line');
const streetsEl = $('streets');
const moveEl = $('move');

function newId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/* ---------- theme, haptics, sound ---------- */

function applyTheme(): void {
  if (!inTelegram) return;
  document.documentElement.dataset.theme = tg!.colorScheme;
  if (tgAtLeast('6.1')) {
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    tg!.setHeaderColor?.(bg);
    tg!.setBackgroundColor?.(bg);
  }
}
applyTheme();
tg?.onEvent?.('themeChanged', applyTheme);

const haptic = {
  select: () => tg?.HapticFeedback?.selectionChanged(),
  tap: (style: 'light' | 'medium' = 'light') => tg?.HapticFeedback?.impactOccurred(style),
  verdict: (tone: Tone) => {
    const kind = tone === 'go' ? 'success' : tone === 'edge' ? 'warning' : tone === 'no' ? 'error' : null;
    if (kind) tg?.HapticFeedback?.notificationOccurred?.(kind);
  },
};

let audio: AudioContext | null = null;

function beep(freq: number, delay = 0, length = 0.07, type: OscillatorType = 'triangle'): void {
  if (!soundOn) return;
  try {
    audio ??= new AudioContext();
    const t = audio.currentTime + delay;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.16, t + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
    osc.connect(gain).connect(audio.destination);
    osc.start(t);
    osc.stop(t + length + 0.02);
  } catch {}
}

const sound = {
  card: () => beep(1100, 0, 0.045),
  verdict: (tone: Tone) => {
    if (tone === 'go') {
      beep(660);
      beep(990, 0.08);
    } else if (tone === 'edge') beep(560, 0, 0.12);
    else if (tone === 'no') {
      beep(330, 0, 0.1, 'sawtooth');
      beep(240, 0.09, 0.14, 'sawtooth');
    }
  },
  strong: () => [784, 988, 1175, 1568].forEach((f, i) => beep(f, i * 0.06, 0.09)),
};

function renderSound(): void {
  soundEl.setAttribute('aria-pressed', String(soundOn));
  soundEl.setAttribute('aria-label', soundOn ? 'Выключить звук' : 'Включить звук');
  soundEl.querySelector('use')!.setAttribute('href', soundOn ? '#i-sound' : '#i-mute');
}

/* ---------- worker ---------- */

const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
const jobs = new Latest<Job>();
let last: Main | null = null;

const post = (p: { id: number; job: Job } | null) => p && worker.postMessage({ id: p.id, ...p.job } satisfies Request);

worker.onmessage = (event: MessageEvent<Main>) => {
  const { fresh, next } = jobs.settle(event.data.id);
  if (fresh) {
    last = event.data;
    renderResult();
    remember();
  }
  post(next);
};

/* ---------- state helpers ---------- */

const versus = () => state.mode === 'versus';
const cards = (list: (Card | null)[]): Card[] => list.filter((c): c is Card => c !== null);

const used = (): Set<Card> =>
  new Set([...state.hero, ...(versus() ? state.villain : []), ...state.board, ...state.dead].filter((c): c is Card => c !== null));

const amount = (text: string): number | null => {
  const value = Number(text.replace(',', '.').trim());
  return text.trim() && Number.isFinite(value) && value >= 0 ? value : null;
};

const slotCard = (t: Target): Card | null => (t.zone === 'dead' ? null : state[t.zone][t.index]!);
const same = (a: Target | null, b: Target) => !!a && a.zone === b.zone && a.index === b.index;

const revealed = (): Street[] => STREETS.filter((st) => cards(state.board).length >= STREET_CARDS[st]);
const editing = (): Street | null => {
  const open = revealed();
  return state.street && open.includes(state.street) ? state.street : (open[open.length - 1] ?? null);
};

/** Actions of the streets on the board; a street taken off the board loses its action. */
function liveActions(): Actions {
  const open = revealed();
  for (const st of STREETS) if (!open.includes(st)) delete state.actions[st];
  return { ...state.actions };
}

function problem(): string | null {
  if (state.hero.some((c) => c === null)) return 'Выбери свои две карты';
  if (versus() && state.villain.some((c) => c === null)) return 'Выбери две карты соперника';
  const filled = cards(state.board).length;
  const gap = state.board.indexOf(null);
  if (gap !== -1 && state.board.slice(gap).some((c) => c !== null)) return 'Заполняй стол по порядку';
  if (filled === 1 || filled === 2) return `Добавь ещё ${3 - filled} ${filled === 2 ? 'карту' : 'карты'} флопа`;
  if (versus()) return null;
  if (used().size + (5 - filled) + 2 * state.opponents > 52) return 'Слишком много вышедших карт';
  if (amount(state.bet) === 0) return 'Колл должен быть больше нуля';
  return null;
}

function job(): Job {
  const board = cards(state.board);
  const dead = [...state.dead];
  if (versus()) return { kind: 'versus', spot: { hero: cards(state.hero), villain: cards(state.villain), board, dead } };
  const query: Query = { hero: [state.hero[0]!, state.hero[1]!], board, dead, opponents: state.opponents, style: state.style };
  const pot = amount(state.pot);
  const bet = amount(state.bet);
  if (pot !== null && bet !== null && bet > 0) {
    query.pot = pot;
    query.bet = bet;
  }
  const actions = liveActions();
  if (Object.keys(actions).length) query.actions = actions;
  return { kind: 'random', query };
}

function recalc(): void {
  const issue = problem();
  if (issue) {
    jobs.drop();
    last = null;
    renderResult(issue);
    return;
  }
  resultEl.classList.add('pending');
  post(jobs.submit(job()));
}

function order(): Target[] {
  const zones: Zone[] = versus() ? ['hero', 'villain', 'board'] : ['hero', 'board'];
  return zones.flatMap((zone) => (zone === 'board' ? [0, 1, 2, 3, 4] : [0, 1]).map((index) => ({ zone, index })));
}

const firstEmpty = (): Target | null => order().find((t) => slotCard(t) === null) ?? null;
const nextEmpty = (): Target => firstEmpty() ?? { zone: 'board', index: 4 };

const segment = (t: Target) => (t.zone === 'board' ? (t.index < 3 ? 'flop' : `b${t.index}`) : t.zone === 'villain' ? 'hero' : t.zone);

/* ---------- rendering ---------- */

const fmt = (x: number) => (x * 100).toFixed(1);

function chip(c: Card): string {
  return `<span class="k m ${SUIT_CLASS[suitOf(c)]}" data-r="${rankLabel(rankOf(c))}"></span>`;
}

const chips = (list: readonly Card[]) => [...list].sort((a, b) => b - a).map(chip).join('');

function slot(zone: Zone, index: number, c: Card | null, caption: string): string {
  const t = { zone, index };
  const on = same(state.target, t) && (c === null || picking) ? ' on' : '';
  if (c === null) {
    return `<button class="k e${on}" data-zone="${zone}" data-index="${index}" data-l="${caption}" aria-label="${caption}: выбрать карту"></button>`;
  }
  const deal = same(dealt, t) ? ' deal' : '';
  return `<button class="k ${SUIT_CLASS[suitOf(c)]}${on}${deal}" data-zone="${zone}" data-index="${index}" data-r="${rankLabel(rankOf(c))}" aria-label="${cardLabel(c)}: заменить"></button>`;
}

function renderSlots(): void {
  heroEl.innerHTML = state.hero.map((c, i) => slot('hero', i, c, 'карта')).join('');
  villainEl.innerHTML = state.villain.map((c, i) => slot('villain', i, c, 'карта')).join('');
  boardEl.innerHTML = state.board.map((c, i) => slot('board', i, c, STREET_NAMES[i]!)).join('');
  const filled = cards(state.board).length;
  boardLabelEl.textContent = `Стол · ${STREET_BY_COUNT[filled] || 'флоп'}`;
  const n = state.dead.length;
  const on = state.target.zone === 'dead' && picking ? ' on' : '';
  deadEl.innerHTML = n
    ? `<button class="k count${on}" data-zone="dead" data-index="-1" data-r="${n}" aria-label="Вышедшие карты: ${n}"></button>`
    : `<button class="k e add${on}" data-zone="dead" data-index="-1" data-l="+" aria-label="Добавить вышедшую карту"></button>`;
  dealt = null;
}

function renderControls(): void {
  appEl.dataset.mode = state.mode;
  appEl.classList.toggle('picking', picking);
  for (const tab of tabsEl.querySelectorAll<HTMLButtonElement>('button')) {
    tab.setAttribute('aria-selected', String(tab.dataset.mode === state.mode));
  }
  opponentsEl.innerHTML = Array.from({ length: MAX_OPPONENTS }, (_, i) => {
    const n = i + 1;
    return `<button class="${n === state.opponents ? 'on' : ''}" data-n="${n}" aria-pressed="${n === state.opponents}">${n}</button>`;
  }).join('');
  for (const button of styleEl.querySelectorAll<HTMLButtonElement>('button')) {
    const on = button.dataset.style === state.style;
    button.classList.toggle('on', on);
    button.setAttribute('aria-pressed', String(on));
  }
  if (potEl.value !== state.pot) potEl.value = state.pot;
  if (betEl.value !== state.bet) betEl.value = state.bet;
}

function renderMoves(): void {
  const open = revealed();
  const at = editing();
  const actions = liveActions();
  movesEl.hidden = at === null;
  streetsEl.innerHTML = open
    .map((st) => {
      const move = actions[st];
      const label = `${STREET_WORD[st]}: ${move ? MOVE_WORD[move] : 'не отмечено'}`;
      return `<button type="button" role="tab" data-street="${st}" aria-selected="${st === at}" aria-label="${label}">${STREET_WORD[st]}${move ? `<i class="${move}"></i>` : ''}</button>`;
    })
    .join('');
  for (const button of moveEl.querySelectorAll<HTMLButtonElement>('button')) {
    const on = at !== null && actions[at] === button.dataset.move;
    button.classList.toggle('on', on);
    button.setAttribute('aria-pressed', String(on));
  }
}

function render(): void {
  renderControls();
  renderSlots();
  renderMoves();
  if (picking) renderPicker();
}

const CONFETTI = [
  [-60, -30, -40, 2], [-20, -46, 30, 3], [30, -40, -20, 1], [80, -24, 50, 0],
  [110, 10, -60, 2], [-70, 20, 40, 3], [60, 36, 20, 1], [-30, 44, -30, 0],
]
  .map(([x, y, r, s]) => `<i style="--x:${x}px;--y:${y}px;--r:${r}deg">${SUIT_GLYPH[s!]}</i>`)
  .join('');

const accuracy = (e: EquityResult, ms: number) =>
  `${e.exact ? 'точно' : `±${(e.stdError * 100).toFixed(1)}`} · ${Math.max(1, Math.round(ms))} мс`;

function outsView(outs: OutsResult | null): string {
  if (!outs) return '';
  const chance = (next: number, river: number) =>
    outs.street === 'flop' ? `тёрн <b>${pct(next)}</b><br>ривер <b>${pct(river)}</b>` : `ривер <b>${pct(next)}</b>`;
  const row = (count: number, name: string, list: Card[], odds: string) =>
    `<li><div class="cnt"><b>${count}</b><em>${name}</em></div><span class="chips">${chips(list)}</span><small>${odds}</small></li>`;
  const rows: string[] = [];
  if (outs.count > 0) {
    const name = outs.groups.length === 1 ? outs.groups[0]!.label : 'ауты';
    rows.push(row(outs.count, name, outs.cards, chance(outs.nextCard, outs.byRiver)));
  }
  if (outs.pair) rows.push(row(outs.pair.count, 'пара', outs.pair.cards, chance(outs.pair.nextCard, outs.pair.byRiver)));
  if (!rows.length) rows.push('<li class="quiet">Аутов на усиление нет</li>');
  return `<ul class="outs">${rows.join('')}</ul>`;
}

function actionsView(q: Query): string {
  if (q.board.length < 3) return '';
  const next = q.board.length < 5 ? `<button type="button" data-insight="next">Следующая карта</button>` : '';
  return `<div class="acts">${next}<button type="button" data-insight="villain">Что у соперника</button></div>`;
}

function randomView(a: Analysis, ms: number): string {
  const { equity, potOdds: odds } = a;
  const v = verdictOf(a);
  const tie = equity.tie >= 0.01 ? `<span>делёж ${pct(equity.tie, 0)}</span>` : '';
  return `
    <p class="sr">Эквити ${fmt(equity.equity)}%. ${v.word}.</p>
    <div class="head" aria-hidden="true">
      <div class="eq"><span class="n">${fmt(equity.equity)}</span><span class="u">%</span></div>
      <div class="meta"><span>против <b>${a.query.opponents}</b></span><span>${styleLabel(a.query.style, a.query.opponents)}</span>${tie}<small>${accuracy(equity, ms)}</small></div>
    </div>
    <div class="plate ${v.tone}"><b>${v.word}</b><span>${v.lines.join('<br>')}</span></div>
    <div class="meter" aria-hidden="true"><i style="width:${fmt(equity.equity)}%"></i>${odds ? `<s style="left:${fmt(odds.required)}%"></s>` : ''}</div>
    ${a.ranges.note ? `<p class="rnote">${a.ranges.note}</p>` : ''}
    ${outsView(a.outs)}
    ${actionsView(a.query)}
    ${markView()}
    <div class="confetti" aria-hidden="true">${CONFETTI}</div>`;
}

function versusView(e: EquityResult, ms: number): string {
  return `
    <p class="sr">Моё эквити ${fmt(e.equity)}%.</p>
    <div class="duel" aria-hidden="true">
      <div><small>я</small><div class="eq"><span class="n">${fmt(e.equity)}</span><span class="u">%</span></div></div>
      <div class="rival"><small>соперник</small><div class="eq"><span>${fmt(1 - e.equity)}</span><span class="u">%</span></div></div>
    </div>
    <div class="meter" aria-hidden="true"><i style="width:${fmt(e.equity)}%"></i></div>
    <div class="plate nb"><b>${e.equity >= 0.5 ? 'Впереди' : 'Позади'}</b><span>выигрыш ${pct(e.win)}${e.tie >= 0.001 ? ` · делёж ${pct(e.tie)}` : ''}<br>${accuracy(e, ms)}</span></div>
    ${markView()}`;
}

let countToken = 0;

function countTo(el: HTMLElement, from: number | null, to: number): void {
  const token = ++countToken;
  if (from === null || reduceMotion.matches || Math.abs(from - to) < 0.0005) {
    el.textContent = fmt(to);
    return;
  }
  const start = performance.now();
  const step = (now: number) => {
    if (token !== countToken) return;
    const p = Math.min(1, (now - start) / 600);
    el.textContent = fmt(from + (to - from) * (1 - (1 - p) ** 3));
    if (p < 1) requestAnimationFrame(step);
  };
  el.textContent = fmt(from);
  requestAnimationFrame(step);
}

function renderResult(message?: string): void {
  resultEl.classList.remove('pending');
  if (message || !last || last.kind === 'error') {
    const text = message ?? (last?.kind === 'error' ? last.message : '');
    if (!text) return;
    resultEl.innerHTML = `<p class="placeholder">${text}</p>`;
    shown = { value: null, tone: '', strong: false };
    return;
  }

  const equity = last.kind === 'random' ? last.analysis.equity.equity : last.equity.equity;
  resultEl.innerHTML = last.kind === 'random' ? randomView(last.analysis, last.ms) : versusView(last.equity, last.ms);
  countTo(resultEl.querySelector<HTMLElement>('.eq .n')!, shown.value, equity);

  const v = last.kind === 'random' ? verdictOf(last.analysis) : null;
  const tone = v?.tone ?? 'nb';
  if (tone !== shown.tone) {
    resultEl.querySelector('.plate')?.classList.add('pop');
    if (shown.tone) {
      haptic.verdict(tone);
      sound.verdict(tone);
    }
  }
  const strong = v?.strong ?? false;
  if (strong && !shown.strong) {
    resultEl.classList.remove('burst');
    void resultEl.offsetWidth;
    resultEl.classList.add('burst');
    sound.strong();
  }
  shown = { value: equity, tone, strong };
}

/* ---------- history ---------- */

function remember(): void {
  if (!last || last.kind === 'error') return;
  let equity: number;
  let tone: Tone = 'nb';
  let word: string;
  if (last.kind === 'random') {
    const v = verdictOf(last.analysis);
    equity = last.analysis.equity.equity;
    tone = v.tone;
    word = shortWord(v.word);
  } else {
    equity = last.equity.equity;
    word = equity >= 0.5 ? 'Впереди' : 'Позади';
  }
  const at = Date.now();
  store.history = upsert(store.history, {
    id: handId,
    at,
    mode: state.mode,
    hero: cards(state.hero),
    villain: versus() ? cards(state.villain) : [],
    board: cards(state.board),
    dead: [...state.dead],
    opponents: state.opponents,
    style: state.style,
    pot: state.pot.trim(),
    bet: state.bet.trim(),
    ...(versus() ? {} : { actions: liveActions() }),
    equity,
    tone,
    word,
  });
  store.evenings = countHand(store.evenings, { id: handId, at, tone });
  save();
  if (!historyEl.hidden && pane !== 'trainer') renderPane();
}

const time = (at: number) => new Date(at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

function renderHistory(): void {
  const history = store.history;
  if (!history.length) {
    historyListEl.innerHTML = '<li class="empty">Пока пусто. Раздачи появятся здесь, как только посчитается первая.</li>';
    return;
  }
  historyListEl.innerHTML = history
    .map((e) => {
      const who = e.mode === 'versus' ? 'рука против руки' : `×${e.opponents} ${styleLabel(e.style, e.opponents)}`;
      const money = e.mode === 'random' && e.pot && e.bet ? `${e.pot} / ${e.bet}` : STREET_BY_COUNT[e.board.length] || 'флоп';
      const moves = e.mode === 'random' && e.actions ? movesLabel(e.actions) : '';
      const mark = findHand(store.evenings, e.id)?.mark;
      const now = e.id === handId;
      const groups = [e.hero, e.villain, e.board].filter((g) => g.length).map((g) => chips(g));
      return `<li><button type="button" class="${now ? 'now' : ''}" data-id="${e.id}">
        <span class="chips">${groups.join('<i class="sep"></i>')}</span>
        <p class="hm">${now ? 'сейчас' : time(e.at)} · ${who} · ${money}${moves ? ` · ${moves}` : ''}${mark ? ` · <b>${MOVE_WORD_LOW[mark.move]}</b>` : ''}</p>
        <span class="he"><b>${fmt(e.equity)}%</b><span class="vd ${e.tone}">${e.word}</span></span>
      </button></li>`;
    })
    .join('');
}

function restore(entry: Entry): void {
  state.mode = entry.mode;
  state.hero = [entry.hero[0] ?? null, entry.hero[1] ?? null];
  state.villain = [entry.villain[0] ?? null, entry.villain[1] ?? null];
  state.board = [0, 1, 2, 3, 4].map((i) => entry.board[i] ?? null);
  state.dead = [...entry.dead];
  state.opponents = entry.opponents;
  if (entry.style !== 'any') state.style = entry.style;
  state.pot = entry.pot;
  state.bet = entry.bet;
  state.actions = { ...entry.actions };
  state.street = null;
  state.pickRank = null;
  handId = entry.id;
  state.target = nextEmpty();
  shown = { value: shown.value, tone: '', strong: true };
}

/* ---------- my decision, evening ---------- */

const MOVE_WORD_UP: Record<Move, string> = { fold: 'Фолд', call: 'Колл', allin: 'Ва-банк' };
const MOVE_WORD_LOW: Record<Move, string> = { fold: 'фолд', call: 'колл', allin: 'ва-банк' };
const OUTCOME_WORD: Record<Outcome, string> = { win: 'выиграл', lose: 'проиграл', split: 'делёж' };
const SHARE_GLYPH: Record<number, string> = { 2: '½', 3: '⅓', 4: '¼' };
const shareGlyph = (share = 1 / 2) => SHARE_GLYPH[Math.round(1 / share)] ?? `${Math.round(share * 100)}%`;
const chipsN = (x: number) => String(Math.round(x));
const signed = (x: number) => (Math.round(x) === 0 ? '±0' : `${x > 0 ? '+' : '−'}${Math.abs(Math.round(x))}`);

let pane: Pane = 'history';
/** Evening shown on the «Вечер» pane; null is the current one. */
let viewEvening: string | null = null;
/** Hand whose all-in sheet is open. */
let allinFor: string | null = null;

function allinSummary(m: Mark): string {
  if (m.outcome === undefined) return m.pot === undefined ? 'банк и итог?' : `банк ${chipsN(m.pot)} · итог?`;
  const word = m.outcome === 'split' ? `делёж ${shareGlyph(m.share)}` : OUTCOME_WORD[m.outcome];
  return m.pot === undefined ? `${word} · банк?` : `${word} ${chipsN(m.pot)}`;
}

function markView(): string {
  const m = findHand(store.evenings, handId)?.mark;
  const caption =
    m?.move === 'allin'
      ? `<button type="button" class="mcap edit" data-allin-edit>${allinSummary(m)}</button>`
      : '<span class="mcap">моё решение</span>';
  const buttons = (['fold', 'call', 'allin'] as Move[])
    .map((mv) => `<button type="button" class="${mv}${m?.move === mv ? ' on' : ''}" data-mark="${mv}" aria-pressed="${m?.move === mv}">${MOVE_WORD_UP[mv]}</button>`)
    .join('');
  return `<div class="mark">${caption}<div class="mk" role="group" aria-label="Моё решение">${buttons}</div></div>`;
}

function refreshMark(): void {
  const row = resultEl.querySelector('.mark');
  if (row) row.outerHTML = markView();
}

/** The verdict and equity on the screen right now, kept with a mark. */
function onScreen(): { tone: Tone; equity: number } | null {
  if (!last || last.kind === 'error') return null;
  return last.kind === 'random'
    ? { tone: verdictOf(last.analysis).tone, equity: last.analysis.equity.equity }
    : { tone: 'nb', equity: last.equity.equity };
}

function markHand(move: Move): void {
  const seen = onScreen();
  const hand = findHand(store.evenings, handId);
  if (!seen || !hand) return;
  const old = hand.mark;
  if (old?.move === move) {
    if (move === 'allin') return openAllin(handId);
    store.evenings = setMark(store.evenings, handId, null);
    haptic.select();
  } else {
    const mark: Mark = { move, at: Date.now(), ...seen };
    if (move === 'allin') {
      const pot = versus() ? null : amount(state.pot);
      if (pot !== null) mark.pot = pot + (amount(state.bet) ?? 0);
      mark.hero = cards(state.hero);
      mark.board = cards(state.board);
    }
    store.evenings = setMark(store.evenings, handId, mark);
    if (move === 'allin') haptic.tap('medium');
    else haptic.select();
  }
  save();
  refreshMark();
  if (move === 'allin' && old?.move !== 'allin') openAllin(handId);
}

function openAllin(id: string): void {
  const m = findHand(store.evenings, id)?.mark;
  if (m?.move !== 'allin') return;
  allinFor = id;
  allinPotEl.value = m.pot === undefined ? '' : String(m.pot);
  allinEl.hidden = false;
  renderAllin();
  syncBackButton();
}

function closeAllin(): void {
  if (!allinFor) return;
  allinFor = null;
  allinEl.hidden = true;
  allinPotEl.blur();
  syncBackButton();
}

function renderAllin(): void {
  const m = allinFor ? findHand(store.evenings, allinFor)?.mark : undefined;
  if (!m) return;
  allinNoteEl.textContent = `эквити ${pct(m.equity)} в момент отметки`;
  for (const b of allinOutcomeEl.querySelectorAll<HTMLButtonElement>('button')) {
    const on = b.dataset.outcome === m.outcome;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  }
  allinShareEl.hidden = m.outcome !== 'split';
  for (const b of allinShareEl.querySelectorAll<HTMLButtonElement>('button')) {
    const on = Number(b.dataset.share) === Math.round(1 / (m.share ?? 1 / 2));
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  }
  const won = chipsWon(m);
  allinLineEl.innerHTML =
    won === null
      ? `${m.pot === undefined ? 'Впиши банк и итог' : 'Отметь итог'}, и раздача попадёт в «Везение»`
      : `пришло <b>${chipsN(won)}</b>, по эквити <b>${chipsN(m.equity * m.pot!)}</b> → <b class="${won - m.equity * m.pot! >= 0 ? 'up' : 'down'}">${signed(won - m.equity * m.pot!)}</b>`;
}

function updateAllin(change: (m: Mark) => Mark): void {
  const m = allinFor ? findHand(store.evenings, allinFor)?.mark : undefined;
  if (!m) return;
  store.evenings = setMark(store.evenings, allinFor!, change(m));
  save();
  renderAllin();
  refreshMark();
  if (!historyEl.hidden) renderPane();
}

const without = <K extends keyof Mark>(m: Mark, key: K): Mark => {
  const copy = { ...m };
  delete copy[key];
  return copy;
};

allinPotEl.addEventListener('input', () => {
  const pot = amount(allinPotEl.value);
  updateAllin((m) => (pot === null ? without(m, 'pot') : { ...m, pot }));
});

allinOutcomeEl.addEventListener('click', (event) => {
  const b = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-outcome]');
  if (!b) return;
  const outcome = b.dataset.outcome as Outcome;
  haptic.select();
  updateAllin((m) => (m.outcome === outcome ? without(without(m, 'outcome'), 'share') : { ...without(m, 'share'), outcome }));
});

allinShareEl.addEventListener('click', (event) => {
  const b = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-share]');
  if (!b) return;
  haptic.select();
  updateAllin((m) => ({ ...m, share: 1 / Number(b.dataset.share) }));
});

$('allin-clear').addEventListener('click', () => {
  if (!allinFor) return;
  store.evenings = setMark(store.evenings, allinFor, null);
  save();
  haptic.tap();
  closeAllin();
  refreshMark();
  if (!historyEl.hidden) renderPane();
});

allinEl.addEventListener('click', (event) => {
  if ((event.target as HTMLElement).closest('[data-close]')) closeAllin();
});

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

function dayWord(at: number, now: number): string {
  const day = new Date(at);
  const today = new Date(now);
  if (sameDay(day, today)) return 'сегодня';
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (sameDay(day, yesterday)) return 'вчера';
  return day.toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric', month: 'short' });
}

const upper = (s: string) => s[0]!.toUpperCase() + s.slice(1);

function eveningTitle(e: Evening, now: number): string {
  const end = lastActivity(e);
  const live = e === store.evenings[0] && now - end < EVENING_GAP;
  return upper(`${dayWord(e.start, now)}, ${live ? `с ${time(e.start)}` : `${time(e.start)}–${time(end)}`}`);
}

function luckView(luck: ReturnType<typeof eveningStats>['luck']): string {
  const missing = luck.allins - luck.counted;
  const skip = missing ? `<br>${allinsWord(missing)} без банка или итога не в счёте` : '';
  if (!luck.counted) {
    return `<div class="tile wide luck"><small>Везение</small><b>—</b><span>${luck.allins ? 'нет ва-банков с банком и итогом' : 'ва-банков не было'}</span><p>Отметь «Ва-банк» на карточке раздачи и впиши банк и итог${skip}</p></div>`;
  }
  const n = Math.round(luck.diff);
  const [head, ...rest] = luckLine(luck.diff).split(' ');
  const big = n === 0 ? '±0' : head;
  const words = n === 0 ? 'ровно по ожиданию' : rest.join(' ');
  return `<div class="tile wide luck ${n > 0 ? 'go' : n < 0 ? 'no' : ''}">
    <small>Везение</small><b>${big}</b><span>${words}</span>
    <p>${upper(allinsWord(luck.counted))}: пришло ${chipsN(luck.won)}, по эквити ожидалось ${chipsN(luck.expected)} (эквити × банк)${skip}</p>
  </div>`;
}

function allinRow(id: string, m: Mark): string {
  const won = chipsWon(m);
  const groups = [m.hero ?? [], m.board ?? []].filter((g) => g.length).map((g) => chips(g));
  const diff = won === null ? '' : `<b class="${won - m.equity * m.pot! >= 0 ? 'up' : 'down'}">${signed(won - m.equity * m.pot!)}</b>`;
  return `<li><button type="button" data-allin-id="${id}">
    <span class="chips">${groups.join('<i class="sep"></i>')}</span>
    <p class="hm">${time(m.at)} · эквити ${pct(m.equity)} · ${allinSummary(m)}</p>
    <span class="he">${diff || '<span class="vd nb">итог?</span>'}</span>
  </button></li>`;
}

function renderEvening(): void {
  const now = Date.now();
  const current = store.evenings[0];
  const e = (viewEvening && store.evenings.find((x) => x.id === viewEvening)) || current;
  if (!e) {
    eveningEl.innerHTML = `<div class="eh"><div><b>Вечер</b><span>ещё ни одной раздачи</span></div><button class="pill" type="button" disabled>Новый вечер</button></div>
      <p class="hl-empty">Вечер начнётся сам с первой раздачи. Если между раздачами пройдёт 6 часов, начнётся новый.</p>`;
    return;
  }
  const s = eveningStats(e);
  const isCurrent = e === current;
  const action = isCurrent
    ? `<button class="pill" type="button" data-new-evening ${e.hands.length ? '' : 'disabled'}>Новый вечер</button>`
    : '<button class="pill" type="button" data-evening="">К текущему</button>';
  const follow = s.followable
    ? `<b>${s.followed}<i> из ${s.followable}</i></b><span class="bar"><i style="width:${((s.followed / s.followable) * 100).toFixed(0)}%"></i></span>`
    : '<b>—</b>';
  const allins = e.hands.filter((h) => h.mark?.move === 'allin');
  const others = store.evenings.filter((x) => x !== e && x.hands.length);
  eveningEl.innerHTML = `
    <div class="eh"><div><b>${eveningTitle(e, now)}</b><span>${isCurrent ? (now - lastActivity(e) < EVENING_GAP ? 'идёт сейчас' : `последняя раздача в ${time(lastActivity(e))}`) : 'прошлый вечер'}</span></div>${action}</div>
    <div class="tiles">
      <div class="tile"><small>Раздачи</small><b>${s.hands}</b><span>отмечено ${s.marked}</span></div>
      <div class="tile"><small>Решения</small><p class="pair"><b>${s.calls + s.allins}</b><span>колл и ва-банк</span><b>${s.folds}</b><span>фолд</span></p></div>
      <div class="tile wide follow"><small>По подсказке</small>${follow}<span>колл на «Колл», фолд на «Фолд»; другие подсказки не в счёте</span></div>
      ${luckView(s.luck)}
    </div>
    ${allins.length ? `<p class="lbl">Ва-банки · нажми, чтобы вписать итог</p><ul class="hl">${allins.map((h) => allinRow(h.id, h.mark!)).join('')}</ul>` : ''}
    ${others.length ? `<p class="lbl">${isCurrent ? 'Прошлые вечера' : 'Другие вечера'}</p><ul class="el">${others
      .map((x) => {
        const st = eveningStats(x);
        const luck = st.luck.counted ? `<em class="${Math.round(st.luck.diff) > 0 ? 'up' : Math.round(st.luck.diff) < 0 ? 'down' : ''}">${signed(st.luck.diff)}</em>` : '';
        return `<li><button type="button" data-evening="${x.id}"><b>${eveningTitle(x, now)}</b><span>${handsWord(st.hands)}</span>${luck}</button></li>`;
      })
      .join('')}</ul>` : ''}
    <p class="foot">Новый вечер начнётся сам после 6 часов без раздач.<br>Последние 30 вечеров хранятся только на этом телефоне.</p>`;
}

eveningEl.addEventListener('click', (event) => {
  const el = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
  if (!el || el.disabled) return;
  if (el.hasAttribute('data-new-evening')) {
    store.evenings = newEvening(store.evenings, Date.now());
    save();
    viewEvening = null;
    haptic.tap('medium');
    renderEvening();
  } else if (el.dataset.evening !== undefined) {
    viewEvening = el.dataset.evening || null;
    haptic.select();
    renderEvening();
    historyEl.scrollTop = 0;
  } else if (el.dataset.allinId) {
    haptic.select();
    openAllin(el.dataset.allinId);
  }
});

panesEl.addEventListener('click', (event) => {
  const tab = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-pane]');
  if (!tab || tab.dataset.pane === pane) return;
  haptic.select();
  viewEvening = null;
  showPane(tab.dataset.pane as Pane);
});

const face = (c: Card | null, caption: string): string =>
  c === null
    ? `<span class="k e" data-l="${caption}"></span>`
    : `<span class="k ${SUIT_CLASS[suitOf(c)]}" data-r="${rankLabel(rankOf(c))}" role="img" aria-label="${cardLabel(c)}"></span>`;

const trainer = mountTrainer({ root: $('pane-trainer'), card: face, chip, haptic, read, write });

/* ---------- overlays ---------- */

function syncBackButton(): void {
  if (!tgAtLeast('6.1')) return;
  if (online?.isOpen() ? online.hasBack() : picking || insightKind || allinFor || !historyEl.hidden) tg!.BackButton?.show();
  else tg!.BackButton?.hide();
}

function openPicker(target: Target): void {
  if (target.zone === 'board' && slotCard(target) === null) {
    const gap = state.board.indexOf(null);
    if (gap !== -1 && gap < target.index) target = { zone: 'board', index: gap };
  }
  state.target = target;
  picking = true;
  state.pickRank = null;
  pickerEl.hidden = false;
  render();
  syncBackButton();
}

function closePicker(): void {
  if (!picking) return;
  picking = false;
  state.pickRank = null;
  pickerEl.hidden = true;
  state.target = nextEmpty();
  render();
  syncBackButton();
}

function openHistory(): void {
  if (picking) closePicker();
  historyEl.hidden = false;
  showPane(pane);
  syncBackButton();
}

function closeHistory(): void {
  historyEl.hidden = true;
  trainer.hide();
  viewEvening = null;
  syncBackButton();
}

function showPane(next: Pane): void {
  pane = next;
  for (const tab of panesEl.querySelectorAll<HTMLButtonElement>('button')) {
    tab.setAttribute('aria-selected', String(tab.dataset.pane === pane));
  }
  for (const p of ['evening', 'history', 'trainer'] as Pane[]) $(`pane-${p}`).hidden = p !== pane;
  historyEl.scrollTop = 0;
  if (pane === 'trainer') trainer.show();
  else {
    trainer.hide();
    renderPane();
  }
}

function renderPane(): void {
  if (pane === 'evening') renderEvening();
  else if (pane === 'history') renderHistory();
}

/* ---------- next card, villain hands ---------- */

const insightWorker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
const insightCache = new Map<string, Response>();
const inFlight = new Map<number, string>();
let insightKind: Insight | null = null;
let insightQuery: Query | null = null;
let insightId = 0;
let insightKey = '';
let gridPick: Card | null = null;
/** «Что у соперника» describes the one who bet or raised. */
let aggressorView = false;

const keyOf = (kind: Insight, q: Query) => JSON.stringify([kind, q.hero, q.board, q.dead, q.opponents, q.style, q.actions ?? {}]);

insightWorker.onmessage = (event: MessageEvent<Response>) => {
  const response = event.data;
  const key = inFlight.get(response.id)!;
  inFlight.delete(response.id);
  if (insightCache.size > 24) insightCache.clear();
  insightCache.set(key, response);
  if (insightKind && key === insightKey) renderInsight(response);
};

function openInsight(kind: Insight): void {
  if (!last || last.kind !== 'random') return;
  const query = last.analysis.query;
  insightKind = kind;
  insightQuery = query;
  insightKey = keyOf(kind, query);
  gridPick = null;
  insightEl.hidden = false;
  insightTitleEl.textContent = kind === 'next' ? 'Следующая карта' : 'Что у соперника';
  const narrowed = last.analysis.ranges.applied.length > 0;
  insightNoteEl.textContent =
    kind === 'next'
      ? `${query.board.length === 3 ? 'тёрн' : 'ривер'} · против ${query.opponents} · ${styleLabel(query.style, query.opponents)}${narrowed ? ' · с учётом ставок' : ''}`
      : `${STREET_BY_COUNT[query.board.length]} · диапазон: ${styleLabel(query.style, 1)}${narrowed ? ', сужен ставками' : ''}`;
  aggressorView = narrowed;
  const cached = insightCache.get(insightKey);
  if (cached) renderInsight(cached);
  else {
    insightBodyEl.innerHTML = '<p class="wait">Считаю…</p>';
    if (![...inFlight.values()].includes(insightKey)) {
      inFlight.set(++insightId, insightKey);
      insightWorker.postMessage({ id: insightId, kind, query } satisfies Request);
    }
  }
  syncBackButton();
}

function closeInsight(): void {
  if (!insightKind) return;
  insightKind = null;
  insightEl.hidden = true;
  syncBackButton();
}

function renderInsight(response: Response): void {
  if (response.kind === 'error') insightBodyEl.innerHTML = `<p class="wait">${response.message}</p>`;
  else if (response.kind === 'next') insightBodyEl.innerHTML = gridView(response.grid, response.ms);
  else if (response.kind === 'villain') insightBodyEl.innerHTML = villainView(response.villain, response.ms);
}

const plural = (n: number, one: string, few: string, many: string) => {
  const t = n % 100;
  const u = n % 10;
  return t >= 11 && t <= 14 ? many : u === 1 ? one : u >= 2 && u <= 4 ? few : many;
};
const cardsWord = (n: number) => `${n} ${plural(n, 'карта', 'карты', 'карт')}`;
const pp = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(1)} п.п.`;

/** The equity on the result card: the grid is read against what the player sees. */
const equityNow = (): number => (last?.kind === 'random' ? last.analysis.equity.equity : 0);

function gridView(grid: NextCardResult, ms: number): string {
  const q = insightQuery!;
  const now = equityNow();
  const byCard = new Map(grid.cards.map((c) => [c.card, c]));
  const where = new Map<Card, string>();
  for (const c of q.hero) where.set(c, 'моя');
  for (const c of q.board) where.set(c, 'на столе');
  for (const c of q.dead) where.set(c, 'вышла');
  const counts = { up: 0, same: 0, down: 0 };
  for (const c of grid.cards) if (c.equity !== null) counts[shiftOf(c.equity, now)]++;

  const head = `<i></i>${Array.from({ length: 13 }, (_, k) => `<b>${rankLabel(12 - k)}</b>`).join('')}`;
  const rows = PICKER_SUITS.map((s) => {
    const cells = Array.from({ length: 13 }, (_, k) => {
      const c = card(12 - k, s);
      const known = where.get(c);
      if (known) return `<span class="cell x" aria-label="${cardLabel(c)}: ${known}"></span>`;
      const e = byCard.get(c)!;
      if (e.equity === null) return `<button type="button" class="cell" data-card="${c}" aria-label="${cardLabel(c)}"></button>`;
      const shift = shiftOf(e.equity, now);
      const big = Math.abs(e.equity - now) >= 0.1 ? ' big' : '';
      const on = gridPick === c ? ' on' : '';
      return `<button type="button" class="cell ${shift}${big}${on}" data-card="${c}" aria-label="${cardLabel(c)}: ${fmt(e.equity)}%"></button>`;
    }).join('');
    return `<i class="${s === 1 || s === 2 ? 'red' : ''}">${SUIT_GLYPH[s]}</i>${cells}`;
  }).join('');

  const pick = gridPick === null ? null : byCard.get(gridPick);
  const street = grid.street === 'turn' ? 'на тёрне' : 'на ривере';
  const detail = pick
    ? pick.equity === null
      ? `${chip(pick.card)}<span>у соперника не остаётся рук из диапазона</span>`
      : `${chip(pick.card)}<span>${street} <b>${fmt(pick.equity)}%</b>${grid.exact ? '' : ` <small>±${(pick.stdError * 100).toFixed(1)}</small>`}</span><em class="${shiftOf(pick.equity, now)}">${pp(pick.equity - now)}</em>`
    : '<span class="hint">Нажми на карту, покажу точное эквити</span>';
  const accuracyLine = grid.exact ? 'точно' : `каждая карта ±${(grid.maxStdError * 100).toFixed(1)} п.п. или точнее`;

  return `
    <p class="sum"><span class="up">Хорошо: ${cardsWord(counts.up)}</span><span class="down">Плохо: ${counts.down}</span><span class="same">Так же: ${counts.same}</span></p>
    <p class="now">сейчас <b>${fmt(now)}%</b> · «так же» значит ±${Math.round(NEXT_CARD_BAND * 100)} п.п.</p>
    <div class="grid">${head}${rows}</div>
    <div class="pick">${detail}</div>
    <p class="acc">${accuracyLine} · ${Math.max(1, Math.round(ms))} мс</p>`;
}

const share = (p: number) => (p > 0 && p < 0.001 ? '<0.1%' : `${(p * 100).toFixed(1)}%`);

function villainView(v: VillainHands, ms: number): string {
  const multi = v.atLeastOne;
  const row = (f: number) => {
    const p = v.chance[f]!;
    const any = multi ? multi.chance[f]! : p;
    return `<li><span class="nm">${FEATURE_LABELS[f]}</span><span class="bar"><i style="width:${(any * 100).toFixed(1)}%"></i>${multi ? `<s style="width:${(p * 100).toFixed(1)}%"></s>` : ''}</span><b>${share(p)}</b>${multi ? `<b class="any">${share(any)}</b>` : ''}</li>`;
  };
  const sorted = (features: number[]) =>
    features.filter((f) => v.chance[f]! > 0 || (multi?.chance[f] ?? 0) > 0).sort((a, b) => v.chance[b]! - v.chance[a]! || a - b);
  const made = sorted([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  const draws = v.draws ? sorted([FLUSH_DRAW, OPEN_ENDED, GUTSHOT]) : [];
  const list = multi ? 'vh multi' : 'vh';
  const one = aggressorView ? 'у агрессора' : 'у одного';
  const cols = multi
    ? `<p class="cols"><span>${one}</span><span>хотя бы у одного из ${v.opponents}</span></p>`
    : aggressorView
      ? `<p class="cols one"><span>${one}</span></p>`
      : '';
  const drawBlock = v.draws
    ? `<p class="lbl">Дро</p>${draws.length ? `<ul class="${list}">${draws.map(row).join('')}</ul>` : '<p class="quiet">Дро нет ни у одной руки</p>'}`
    : '';
  const se = multi ? Math.max(...multi.stdError) : 0;
  const foot = `точно по ${v.combos} ${plural(v.combos, 'руке', 'рукам', 'рукам')}${multi ? ` · «хотя бы у одного»: Монте-Карло, ±${(se * 100).toFixed(1)} п.п.` : ''} · ${Math.max(1, Math.round(ms))} мс`;
  return `${cols}<p class="lbl">Готовые руки</p><ul class="${list}">${made.map(row).join('')}</ul>${drawBlock}<p class="acc">${foot}</p>`;
}

insightBodyEl.addEventListener('click', (event) => {
  const cell = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-card]');
  if (!cell) return;
  const c = Number(cell.dataset.card);
  gridPick = gridPick === c ? null : c;
  haptic.select();
  const cached = insightCache.get(insightKey);
  if (cached) renderInsight(cached);
});

insightEl.addEventListener('click', (event) => {
  if ((event.target as HTMLElement).closest('[data-close]')) closeInsight();
});

resultEl.addEventListener('click', (event) => {
  if (swiped) return;
  const target = event.target as HTMLElement;
  const move = target.closest<HTMLButtonElement>('button[data-mark]');
  if (move) return markHand(move.dataset.mark as Move);
  if (target.closest('[data-allin-edit]')) return openAllin(handId);
  const button = target.closest<HTMLButtonElement>('button[data-insight]');
  if (!button) return;
  haptic.tap();
  openInsight(button.dataset.insight as Insight);
});

/* ---------- picker ---------- */

/** Out cards for the next board card, with the name of the hand each one makes. */
function pickerOuts(): Map<Card, string> {
  const map = new Map<Card, string>();
  const { zone, index } = state.target;
  const board = cards(state.board);
  if (zone !== 'board' || (index !== 3 && index !== 4) || board.length !== index) return map;
  if (state.hero.some((c) => c === null)) return map;
  const removed = [...state.dead, ...(versus() ? cards(state.villain) : [])];
  const outs = findOuts(cards(state.hero), board, removed);
  if (!outs) return map;
  for (const g of outs.groups) for (const c of g.cards) map.set(c, g.label);
  for (const c of outs.pair?.cards ?? []) if (!map.has(c)) map.set(c, 'пара');
  return map;
}

function pickerTitle(t: Target): string {
  if (t.zone === 'dead') return 'Вышли';
  if (t.zone === 'board') return STREET_NAMES[t.index]![0]!.toUpperCase() + STREET_NAMES[t.index]!.slice(1);
  return `${t.zone === 'hero' ? 'Моя' : 'Соперника'} · ${t.index + 1}-я карта`;
}

function renderPicker(): void {
  const t = state.target;
  const own = slotCard(t);
  const taken = used();
  if (own !== null) taken.delete(own);
  const outs = pickerOuts();

  pickerTitleEl.textContent = pickerTitle(t);
  pickerNoteEl.innerHTML =
    t.zone === 'dead'
      ? 'карты, которых точно нет в колоде'
      : outs.size
        ? '<i></i>есть ауты · масть с аутом жёлтая'
        : 'сначала ранг, потом масть';

  deadListEl.innerHTML =
    t.zone === 'dead'
      ? state.dead.map((c) => `<button type="button" data-remove="${c}" aria-label="Вернуть ${cardLabel(c)} в колоду">${chip(c)}✕</button>`).join('')
      : '';

  const rankButtons = Array.from({ length: 13 }, (_, k) => {
    const r = 12 - k;
    const free = [0, 1, 2, 3].filter((s) => !taken.has(card(r, s)));
    const hasOut = free.some((s) => outs.has(card(r, s)));
    const cls = [hasOut ? 'o' : '', state.pickRank === r ? 'on' : ''].join(' ').trim();
    return `<button type="button" class="${cls}" data-rank="${r}" ${free.length ? '' : 'disabled'} aria-pressed="${state.pickRank === r}">${rankLabel(r)}</button>`;
  });
  const wide =
    t.zone !== 'dead' && own !== null
      ? '<button type="button" class="wide" data-act="clear">Убрать карту</button>'
      : '<button type="button" class="wide" data-act="done">Готово</button>';
  ranksEl.innerHTML = rankButtons.join('') + wide;

  suitsEl.innerHTML = PICKER_SUITS.map((s) => {
    const c = state.pickRank === null ? null : card(state.pickRank, s);
    const disabled = c === null || taken.has(c);
    const out = c !== null && !disabled ? outs.get(c) : undefined;
    const cls = [s === 1 || s === 2 ? 'red' : '', out ? 'o' : ''].join(' ').trim();
    return `<button type="button" class="${cls}" data-suit="${s}" ${disabled ? 'disabled' : ''} aria-label="${SUIT_NAME[s]}">${SUIT_GLYPH[s]}${out ? `<em>${out}</em>` : ''}</button>`;
  }).join('');
}

function place(c: Card): void {
  const t = state.target;
  state.pickRank = null;
  haptic.tap();
  sound.card();
  if (t.zone === 'dead') {
    state.dead.push(c);
    render();
    recalc();
    return;
  }
  const wasEmpty = state[t.zone][t.index] === null;
  state[t.zone][t.index] = c;
  if (t.zone === 'board') state.street = null;
  dealt = { ...t };
  const next = firstEmpty();
  if (!wasEmpty || !next || segment(next) !== segment(t)) {
    picking = false;
    pickerEl.hidden = true;
    state.target = next ?? { zone: 'board', index: 4 };
    syncBackButton();
  } else {
    state.target = next;
  }
  render();
  recalc();
}

ranksEl.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
  if (!button || button.disabled) return;
  if (button.dataset.act === 'done') return closePicker();
  if (button.dataset.act === 'clear') {
    const t = state.target;
    if (t.zone !== 'dead') state[t.zone][t.index] = null;
    state.pickRank = null;
    haptic.tap();
    render();
    recalc();
    return;
  }
  state.pickRank = Number(button.dataset.rank);
  haptic.select();
  renderPicker();
});

suitsEl.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-suit]');
  if (!button || button.disabled || state.pickRank === null) return;
  place(card(state.pickRank, Number(button.dataset.suit)));
});

deadListEl.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-remove]');
  if (!button) return;
  const c = Number(button.dataset.remove);
  state.dead = state.dead.filter((d) => d !== c);
  haptic.tap();
  render();
  recalc();
});

pickerEl.addEventListener('click', (event) => {
  if ((event.target as HTMLElement).closest('[data-close]')) closePicker();
});

/* ---------- table, swipe, new hand ---------- */

let swiped = false;
let swipeStart: { x: number; y: number; id: number } | null = null;

function newHand(): void {
  if (picking) closePicker();
  closeInsight();
  closeAllin();
  potEl.blur();
  betEl.blur();
  if (!reduceMotion.matches) {
    const rect = tableEl.getBoundingClientRect();
    const ghost = tableEl.cloneNode(true) as HTMLElement;
    ghost.removeAttribute('id');
    ghost.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
    ghost.classList.add('ghost');
    Object.assign(ghost.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px` });
    document.body.append(ghost);
    ghost.addEventListener('animationend', () => ghost.remove());
    setTimeout(() => ghost.remove(), 600);
  }
  state = nextHand(state);
  handId = newId();
  jobs.drop();
  haptic.tap('medium');
  recalc();
  openPicker({ zone: 'hero', index: 0 });
}

for (const area of [tableEl, resultEl]) {
  area.addEventListener('pointerdown', (event) => {
    swipeStart = { x: event.clientX, y: event.clientY, id: event.pointerId };
  });
  area.addEventListener('pointerup', (event) => {
    if (!swipeStart || swipeStart.id !== event.pointerId) return;
    const dx = event.clientX - swipeStart.x;
    const dy = event.clientY - swipeStart.y;
    swipeStart = null;
    if (dx < -70 && Math.abs(dy) < Math.abs(dx) / 2) {
      swiped = true;
      setTimeout(() => (swiped = false), 0);
      newHand();
    }
  });
  area.addEventListener('pointercancel', () => (swipeStart = null));
}

tableEl.addEventListener(
  'click',
  (event) => {
    if (swiped) {
      event.stopPropagation();
      return;
    }
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-zone]');
    if (!button) return;
    haptic.select();
    openPicker({ zone: button.dataset.zone as Zone, index: Number(button.dataset.index) });
  },
  true,
);

tabsEl.addEventListener('click', (event) => {
  const tab = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-mode]');
  if (!tab || tab.dataset.mode === state.mode) return;
  if (picking) closePicker();
  state.mode = tab.dataset.mode as Mode;
  if (versus()) {
    const taken = new Set([...state.hero, ...state.board, ...state.dead]);
    state.villain = state.villain.map((c) => (c !== null && taken.has(c) ? null : c));
  }
  state.target = nextEmpty();
  haptic.select();
  render();
  recalc();
});

opponentsEl.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-n]');
  if (!button) return;
  state.opponents = Number(button.dataset.n);
  write(OPPONENTS_KEY, String(state.opponents));
  haptic.select();
  renderControls();
  recalc();
});

styleEl.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-style]');
  if (!button) return;
  state.style = button.dataset.style as Style;
  write(STYLE_KEY, state.style);
  haptic.select();
  renderControls();
  recalc();
});

streetsEl.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-street]');
  if (!button) return;
  state.street = button.dataset.street as Street;
  haptic.select();
  renderMoves();
});

moveEl.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-move]');
  const at = editing();
  if (!button || !at) return;
  const move = button.dataset.move as Action;
  if (state.actions[at] === move) delete state.actions[at];
  else state.actions[at] = move;
  haptic.select();
  renderMoves();
  recalc();
});

potEl.addEventListener('input', () => {
  state.pot = potEl.value;
  recalc();
});
betEl.addEventListener('input', () => {
  state.bet = betEl.value;
  recalc();
});

$('reset').addEventListener('click', newHand);

soundEl.addEventListener('click', () => {
  soundOn = !soundOn;
  write(SOUND_KEY, soundOn ? '1' : '0');
  haptic.select();
  renderSound();
  sound.card();
});

$('open-history').addEventListener('click', () => {
  haptic.select();
  openHistory();
});
$('close-history').addEventListener('click', closeHistory);
$('clear-history').addEventListener('click', () => {
  store.history = [];
  save();
  haptic.tap();
  renderHistory();
});

historyListEl.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-id]');
  const entry = button && store.history.find((e) => e.id === button.dataset.id);
  if (!entry) return;
  haptic.tap();
  jobs.drop();
  restore(entry);
  closeHistory();
  render();
  recalc();
});

if (tgAtLeast('6.1')) {
  tg!.BackButton?.onClick(() =>
    online?.isOpen() ? online.back() : allinFor ? closeAllin() : insightKind ? closeInsight() : picking ? closePicker() : closeHistory(),
  );
}

/* ---------- online play ---------- */

let calcSeen = false;

function openCalc(): void {
  online?.hide();
  if (calcSeen) return;
  calcSeen = true;
  openPicker(nextEmpty());
}

async function openOnline(tableId: string | null = null): Promise<void> {
  if (!online) {
    const { mountOnline } = await import('./online/view.ts');
    online ??= mountOnline({ root: $('online'), haptic, read, write, changed: syncBackButton, toCalc: openCalc });
  }
  online.open(tableId);
}

$('open-online').addEventListener('click', () => {
  haptic.select();
  if (picking) closePicker();
  void openOnline();
});

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => {});
  });
}

renderSound();
render();
recalc();
const invitation = launchTable();
// The SDK has already read the signed launch data. Preserve its own session
// cache for reloads. Only remove invitation-bearing fields from the visible URL.
if (invitation?.invited) {
  const url = new URL(window.location.href);
  const hash = new URLSearchParams(url.hash.slice(1));
  for (const key of ['tgWebAppStartParam', 'startapp', 'tgWebAppData']) {
    hash.delete(key);
    url.searchParams.delete(key);
  }
  url.hash = hash.toString();
  window.history.replaceState(window.history.state, '', url);
}
const browserOnly = !import.meta.env.DEV && !tg?.initData;
if (browserOnly) {
  calcSeen = true;
  $('open-online').classList.add('telegram');
  $('open-online').setAttribute('aria-label', 'Игра с друзьями в Telegram');
}
if (!browserOnly || invitation) void openOnline(invitation?.id);
