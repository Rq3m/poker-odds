import { STREET_CARDS, STREETS, type Action, type Actions, type Street } from '../src/engine/actions.ts';
import { card, rankLabel as engineRankLabel, rankOf, suitOf, type Card } from '../src/engine/cards.ts';
import { pct, type Analysis } from '../src/engine/analyze.ts';
import type { EquityResult } from '../src/engine/equity.ts';
import { NEXT_CARD_BAND, shiftOf, type NextCardResult } from '../src/engine/nextcard.ts';
import { findOuts, type OutsResult } from '../src/engine/outs.ts';
import { MAX_OPPONENTS, type Query } from '../src/engine/parser.ts';
import { DEFAULT_STYLE, styleLabel, type Style } from '../src/engine/ranges.ts';
import { FEATURE_LABELS, FLUSH_DRAW, GUTSHOT, OPEN_ENDED, type VillainHands } from '../src/engine/villain.ts';
import { movesLabel, parseHistory, shortWord, upsert, verdictOf, type Entry, type Tone } from './history.ts';
import type { Request, Response, Versus } from './worker.ts';

type Mode = 'random' | 'versus';
type Zone = 'hero' | 'villain' | 'board' | 'dead';
type Job = { kind: 'random'; query: Query } | { kind: 'versus'; spot: Versus };
type Insight = 'next' | 'villain';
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
const HISTORY_KEY = 'poker-odds:history';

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
tg?.disableVerticalSwipes?.();

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

const state = {
  mode: 'random' as Mode,
  hero: [null, null] as (Card | null)[],
  villain: [null, null] as (Card | null)[],
  board: [null, null, null, null, null] as (Card | null)[],
  dead: [] as Card[],
  target: { zone: 'hero', index: 0 } as Target,
  opponents: savedOpponents(),
  style: savedStyle(),
  actions: {} as Actions,
  /** Street the action control edits; null follows the latest one on the board. */
  street: null as Street | null,
};

let picking = false;
let pickRank: number | null = null;
let dealt: Target | null = null;
let handId = newId();
let history = parseHistory(read(HISTORY_KEY));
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
let requestId = 0;
let busy = false;
let pending: Job | null = null;
let last: Main | null = null;

worker.onmessage = (event: MessageEvent<Main>) => {
  busy = false;
  if (event.data.id === requestId) {
    last = event.data;
    renderResult();
    remember();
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

/* ---------- state helpers ---------- */

const versus = () => state.mode === 'versus';
const cards = (list: (Card | null)[]): Card[] => list.filter((c): c is Card => c !== null);

const used = (): Set<Card> =>
  new Set([...state.hero, ...(versus() ? state.villain : []), ...state.board, ...state.dead].filter((c): c is Card => c !== null));

const amount = (input: HTMLInputElement): number | null => {
  const value = Number(input.value.replace(',', '.').trim());
  return input.value.trim() && Number.isFinite(value) && value >= 0 ? value : null;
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
  if (amount(betEl) === 0) return 'Колл должен быть больше нуля';
  return null;
}

function job(): Job {
  const board = cards(state.board);
  const dead = [...state.dead];
  if (versus()) return { kind: 'versus', spot: { hero: cards(state.hero), villain: cards(state.villain), board, dead } };
  const query: Query = { hero: [state.hero[0]!, state.hero[1]!], board, dead, opponents: state.opponents, style: state.style };
  const pot = amount(potEl);
  const bet = amount(betEl);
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
    requestId++;
    last = null;
    renderResult(issue);
    return;
  }
  resultEl.classList.add('pending');
  send(job());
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
    <div class="plate nb"><b>${e.equity >= 0.5 ? 'Впереди' : 'Позади'}</b><span>выигрыш ${pct(e.win)}${e.tie >= 0.001 ? ` · делёж ${pct(e.tie)}` : ''}<br>${accuracy(e, ms)}</span></div>`;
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
  history = upsert(history, {
    id: handId,
    at: Date.now(),
    mode: state.mode,
    hero: cards(state.hero),
    villain: versus() ? cards(state.villain) : [],
    board: cards(state.board),
    dead: [...state.dead],
    opponents: state.opponents,
    style: state.style,
    pot: potEl.value.trim(),
    bet: betEl.value.trim(),
    ...(versus() ? {} : { actions: liveActions() }),
    equity,
    tone,
    word,
  });
  write(HISTORY_KEY, JSON.stringify(history));
  if (!historyEl.hidden) renderHistory();
}

const time = (at: number) => new Date(at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

function renderHistory(): void {
  if (!history.length) {
    historyListEl.innerHTML = '<li class="empty">Пока пусто. Раздачи появятся здесь, как только посчитается первая.</li>';
    return;
  }
  historyListEl.innerHTML = history
    .map((e) => {
      const who = e.mode === 'versus' ? 'рука против руки' : `×${e.opponents} ${styleLabel(e.style, e.opponents)}`;
      const money = e.mode === 'random' && e.pot && e.bet ? `${e.pot} / ${e.bet}` : STREET_BY_COUNT[e.board.length] || 'флоп';
      const moves = e.mode === 'random' && e.actions ? movesLabel(e.actions) : '';
      const now = e.id === handId;
      const groups = [e.hero, e.villain, e.board].filter((g) => g.length).map((g) => chips(g));
      return `<li><button type="button" class="${now ? 'now' : ''}" data-id="${e.id}">
        <span class="chips">${groups.join('<i class="sep"></i>')}</span>
        <p class="hm">${now ? 'сейчас' : time(e.at)} · ${who} · ${money}${moves ? ` · ${moves}` : ''}</p>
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
  potEl.value = entry.pot;
  betEl.value = entry.bet;
  state.actions = { ...entry.actions };
  state.street = null;
  handId = entry.id;
  state.target = nextEmpty();
  shown = { value: shown.value, tone: '', strong: true };
}

/* ---------- overlays ---------- */

function syncBackButton(): void {
  if (!tgAtLeast('6.1')) return;
  if (picking || insightKind || !historyEl.hidden) tg!.BackButton?.show();
  else tg!.BackButton?.hide();
}

function openPicker(target: Target): void {
  if (target.zone === 'board' && slotCard(target) === null) {
    const gap = state.board.indexOf(null);
    if (gap !== -1 && gap < target.index) target = { zone: 'board', index: gap };
  }
  state.target = target;
  picking = true;
  pickRank = null;
  pickerEl.hidden = false;
  render();
  syncBackButton();
}

function closePicker(): void {
  if (!picking) return;
  picking = false;
  pickRank = null;
  pickerEl.hidden = true;
  state.target = nextEmpty();
  render();
  syncBackButton();
}

function openHistory(): void {
  if (picking) closePicker();
  renderHistory();
  historyEl.hidden = false;
  historyEl.scrollTop = 0;
  syncBackButton();
}

function closeHistory(): void {
  historyEl.hidden = true;
  syncBackButton();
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
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-insight]');
  if (!button || swiped) return;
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
    const cls = [hasOut ? 'o' : '', pickRank === r ? 'on' : ''].join(' ').trim();
    return `<button type="button" class="${cls}" data-rank="${r}" ${free.length ? '' : 'disabled'} aria-pressed="${pickRank === r}">${rankLabel(r)}</button>`;
  });
  const wide =
    t.zone !== 'dead' && own !== null
      ? '<button type="button" class="wide" data-act="clear">Убрать карту</button>'
      : '<button type="button" class="wide" data-act="done">Готово</button>';
  ranksEl.innerHTML = rankButtons.join('') + wide;

  suitsEl.innerHTML = PICKER_SUITS.map((s) => {
    const c = pickRank === null ? null : card(pickRank, s);
    const disabled = c === null || taken.has(c);
    const out = c !== null && !disabled ? outs.get(c) : undefined;
    const cls = [s === 1 || s === 2 ? 'red' : '', out ? 'o' : ''].join(' ').trim();
    return `<button type="button" class="${cls}" data-suit="${s}" ${disabled ? 'disabled' : ''} aria-label="${SUIT_NAME[s]}">${SUIT_GLYPH[s]}${out ? `<em>${out}</em>` : ''}</button>`;
  }).join('');
}

function place(c: Card): void {
  const t = state.target;
  pickRank = null;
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
    pickRank = null;
    haptic.tap();
    render();
    recalc();
    return;
  }
  pickRank = Number(button.dataset.rank);
  haptic.select();
  renderPicker();
});

suitsEl.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-suit]');
  if (!button || button.disabled || pickRank === null) return;
  place(card(pickRank, Number(button.dataset.suit)));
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
  state.hero = [null, null];
  state.villain = [null, null];
  state.board = [null, null, null, null, null];
  state.dead = [];
  state.actions = {};
  state.street = null;
  potEl.value = '';
  betEl.value = '';
  handId = newId();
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

for (const input of [potEl, betEl]) input.addEventListener('input', recalc);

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
  history = [];
  write(HISTORY_KEY, '[]');
  haptic.tap();
  renderHistory();
});

historyListEl.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-id]');
  const entry = button && history.find((e) => e.id === button.dataset.id);
  if (!entry) return;
  haptic.tap();
  restore(entry);
  closeHistory();
  render();
  recalc();
});

if (tgAtLeast('6.1')) tg!.BackButton?.onClick(() => (insightKind ? closeInsight() : picking ? closePicker() : closeHistory()));

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => {});
  });
}

renderSound();
render();
recalc();
openPicker(nextEmpty());
