import { fromCode, rankLabel as engineRankLabel, rankOf, suitOf } from '../../src/engine/cards.ts';
import type { Query } from '../../src/engine/parser.ts';
import { DEFAULT_STYLE } from '../../src/engine/ranges.ts';
import { Latest } from '../hand.ts';
import type { Request, Response } from '../worker.ts';
import { Connection, type SocketLike } from './connection.ts';
import { readEnv, type OnlineEnv } from './env.ts';
import type { ClientFrame, TableInfo, TableView } from './protocol.ts';
import {
  categoryName,
  chipsText,
  errorText,
  initial,
  inviteLink,
  liveOpponents,
  myTurn,
  nameOf,
  parseCode,
  passiveMove,
  raiseFrame,
  raiseOptions,
  readyPlayers,
  reduce,
  resultLines,
  screenOrder,
  shownPots,
  signed,
  snapRaise,
  statusLine,
  timeLeft,
  type OnlineEvent,
  type OnlineState,
  type RaiseOptions,
} from './state.ts';

export interface OnlineHost {
  root: HTMLElement;
  haptic: {
    select(): void;
    tap(style?: 'light' | 'medium'): void;
  };
  read(key: string): string | null;
  write(key: string, value: string): void;
  /** The section opened, closed or changed its sheets: the Telegram back button follows. */
  changed(): void;
}

export interface OnlineApi {
  open(tableId?: string | null): void;
  isOpen(): boolean;
  /** Telegram back button: closes the top sheet, then the section. */
  back(): void;
}

type Notice = 'noServer' | 'noTelegram' | 'offline' | 'notFound' | 'unauthorized';
type Sheet = 'invite' | 'table';

const LAST_KEY = 'poker-online:last-table';
const BLIND_PRESETS: [number, number][] = [
  [1, 2],
  [5, 10],
  [10, 20],
  [25, 50],
];
const ISSUE_BB = [50, 100, 200];
const SEAT_POS: [number, number][] = [
  [50, 88], [15, 76], [10, 55], [12, 31], [31, 11], [69, 11], [88, 31], [90, 55], [85, 76],
];
const BET_POS: [number, number][] = [
  [50, 72], [28, 68], [25, 62], [34, 31], [37, 23], [63, 23], [66, 31], [75, 62], [72, 68],
];
const HUES = ['#7b5bff', '#ffd33d', '#24ba70', '#ff5757', '#4cc3ff', '#ff8ad8', '#ff9f43', '#9be15d', '#c9a7ff'];
const SUIT_CLASS = ['c', 'd', 'h', 's'];
const SUIT_GLYPH = ['♣', '♦', '♥', '♠'];

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const rankLabel = (r: number) => (r === 12 ? 'А' : engineRankLabel(r));

function face(code: string, size: string, extra = ''): string {
  const c = fromCode(code);
  const label = rankLabel(rankOf(c)) + SUIT_GLYPH[suitOf(c)];
  return `<span class="k ${size} ${SUIT_CLASS[suitOf(c)]}${extra}" data-r="${rankLabel(rankOf(c))}" role="img" aria-label="${label}"></span>`;
}

const hueOf = (id: string) => {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return HUES[h % HUES.length]!;
};

const initialOf = (name: string) => (name.trim()[0] ?? '?').toUpperCase();

const fmtTime = (at: number) => new Date(at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

const playersWord = (n: number) => {
  const d = n % 10;
  const dd = n % 100;
  if (d === 1 && dd !== 11) return 'игрок';
  if (d >= 2 && d <= 4 && (dd < 12 || dd > 14)) return 'игрока';
  return 'игроков';
};

/**
 * Telegram initData is URL-encoded ASCII. A dev login may carry a Cyrillic name, which a header cannot;
 * the server takes the name again from the socket hello, so the header gets a Latin stand-in.
 */
const headerSafe = (initData: string) => (/^[\x20-\x7e]*$/.test(initData) ? initData : initData.replace(/^(dev:[^:]+:).*$/, '$1player'));

const tg = () => window.Telegram?.WebApp;
const buzz = {
  turn: () => {
    tg()?.HapticFeedback?.impactOccurred('heavy');
    setTimeout(() => tg()?.HapticFeedback?.impactOccurred('medium'), 120);
  },
  win: () => tg()?.HapticFeedback?.notificationOccurred?.('success'),
  error: () => tg()?.HapticFeedback?.notificationOccurred?.('error'),
};

export function mountOnline(host: OnlineHost): OnlineApi {
  const env: OnlineEnv = readEnv();
  const root = host.root;
  root.innerHTML = `
    <div class="obar" data-region="bar"></div>
    <div class="obody" data-region="body"></div>
    <div class="odock" data-region="dock"></div>
    <div class="otoast" data-region="toast" aria-live="polite"></div>
    <div class="layer" data-region="sheet" hidden></div>`;
  const region = (name: string) => root.querySelector<HTMLElement>(`[data-region="${name}"]`)!;
  const barEl = region('bar');
  const bodyEl = region('body');
  const dockEl = region('dock');
  const toastEl = region('toast');
  const sheetEl = region('sheet');
  const painted = new Map<HTMLElement, string>();
  const paint = (el: HTMLElement, html: string) => {
    if (painted.get(el) === html) return;
    painted.set(el, html);
    el.innerHTML = html;
  };

  let opened = false;
  let notice: Notice | null = null;
  let retryNotice: (() => void) | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let conn: Connection | null = null;
  let os: OnlineState | null = null;
  let sheet: Sheet | null = null;
  let raising = false;
  let raiseTo = 0;
  let issueFor: string | null = null;
  let busy = false;
  let setup: { helper: boolean } | null = null;
  let wasMyTurn = false;
  let seenBoard = '';
  let seenResult = -1;
  let seenResultPainted = -1;
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  let clock: ReturnType<typeof setInterval> | null = null;
  const drafts = {
    small: '5',
    big: '10',
    helper: true,
    code: '',
    blindsSmall: '',
    blindsBig: '',
    issue: '',
  };

  /* ---------- server ---------- */

  async function api(path: string, init?: RequestInit): Promise<globalThis.Response> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 7000);
    try {
      return await fetch(`${env.server}${path}`, { ...init, signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  function showNotice(n: Notice, retry: (() => void) | null = null): void {
    notice = n;
    retryNotice = retry;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = retry ? setTimeout(retryNow, 5000) : null;
    render();
  }

  /** The «server is not answering» screen tries again by itself, quietly. */
  function retryNow(): void {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    if (notice !== 'offline' || !retryNotice || !opened) return;
    const again = retryNotice;
    retryNotice = null;
    again();
  }

  function preflight(): boolean {
    if (!env.server) return showNotice('noServer'), false;
    if (!env.initData) return showNotice('noTelegram'), false;
    return true;
  }

  async function join(id: string): Promise<void> {
    if (!preflight()) return;
    if (os?.tableId === id && conn) {
      notice = null;
      render();
      return;
    }
    busy = true;
    render();
    let info: TableInfo | null = null;
    try {
      const res = await api(`/tables/${id}`);
      if (res.status === 404) {
        busy = false;
        host.write(LAST_KEY, '');
        return showNotice('notFound');
      }
      if (!res.ok) throw new Error(String(res.status));
      info = (await res.json()) as TableInfo;
    } catch {
      busy = false;
      return showNotice('offline', () => void join(id));
    }
    busy = false;
    notice = null;
    disconnect();
    host.write(LAST_KEY, info.id);
    os = initial(info.id);
    conn = new Connection({
      url: `${env.server!.replace(/^http/, 'ws')}/tables/${info.id}/ws`,
      initData: env.initData!,
      open: (url) => new WebSocket(url) as unknown as SocketLike,
      onEvent: dispatch,
    });
    conn.start();
    render();
  }

  async function create(): Promise<void> {
    if (!preflight() || busy) return;
    const small = Number(drafts.small);
    const big = Number(drafts.big);
    if (!Number.isInteger(small) || !Number.isInteger(big) || small < 1 || small > big || big > 1_000_000) {
      return flash(errorText('bad_blinds'));
    }
    busy = true;
    render();
    try {
      const res = await api('/tables', {
        method: 'POST',
        headers: { Authorization: `tma ${headerSafe(env.initData!)}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ smallBlind: small, bigBlind: big }),
      });
      busy = false;
      if (res.status === 401) return showNotice('unauthorized');
      if (!res.ok) return flash(errorText(((await res.json().catch(() => ({}))) as { error?: string }).error ?? ''));
      const { id } = (await res.json()) as { id: string };
      setup = { helper: drafts.helper };
      await join(id);
    } catch {
      busy = false;
      render();
      flash('Сервер не отвечает, попробуй ещё раз');
    }
  }

  function disconnect(): void {
    conn?.stop();
    conn = null;
    os = null;
    sheet = null;
    raising = false;
    wasMyTurn = false;
    seenBoard = '';
  }

  function send(frame: ClientFrame): void {
    if (!conn?.send(frame)) flash('Нет связи с сервером, переподключаюсь');
  }

  function dispatch(e: OnlineEvent): void {
    if (!os) return;
    const before = os;
    os = reduce(os, e);
    if (os.phase === 'unauthorized' && before.phase !== 'unauthorized') {
      disconnect();
      return showNotice('unauthorized');
    }
    if (os.error && os.error !== before.error) {
      buzz.error();
      flash(errorText(os.error.code));
    }
    const t = os.table;
    if (t && e.type === 'frame' && e.frame.t === 'state') onState(t);
    render();
  }

  function onState(t: TableView): void {
    if (setup && t.you.isCreator) {
      if (t.helper !== setup.helper) send({ t: 'helper', on: setup.helper });
      if (t.you.seat === null) {
        const free = t.seats.findIndex((s) => s === null);
        if (free !== -1) send({ t: 'sit', seat: free });
      }
      setup = null;
      sheet = 'invite';
      host.changed();
    }
    const mine = myTurn(t);
    if (mine && !wasMyTurn) {
      buzz.turn();
      raiseTo = raiseOptions(t)?.min ?? 0;
    }
    if (!mine) raising = false;
    wasMyTurn = mine;
    const last = t.lastHand;
    if (last && t.hand === null && last.id !== seenResult && seenResult !== -1 && (last.delta[t.you.userId] ?? 0) > 0) buzz.win();
    if (last) seenResult = Math.max(seenResult, last.id);
    else if (seenResult === -1) seenResult = 0;
    if (!drafts.blindsSmall || sheet !== 'table') {
      drafts.blindsSmall = String(t.smallBlind);
      drafts.blindsBig = String(t.bigBlind);
    }
  }

  /* ---------- toast ---------- */

  function flash(text: string): void {
    toastEl.innerHTML = `<p>${esc(text)}</p>`;
    toastEl.classList.add('on');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('on'), 2800);
  }

  /* ---------- rendering ---------- */

  function render(): void {
    if (!opened) return;
    const t = notice ? null : (os?.table ?? null);
    root.dataset.screen = notice ? 'notice' : os ? 'table' : 'lobby';
    root.dataset.link = os?.phase ?? 'none';
    paint(barEl, barView(t));
    paint(bodyEl, notice ? noticeView(notice) : os ? (t ? feltView(t) : loadingView()) : lobbyView());
    paint(dockEl, t ? dockView(t) : '');
    renderSheet();
    tickClock();
    syncEquity();
  }

  function renderSheet(): void {
    const t = os?.table;
    const show = !!sheet && !!t && !notice;
    sheetEl.hidden = !show;
    if (!show) {
      paint(sheetEl, '');
      return;
    }
    const active = document.activeElement;
    if (active instanceof HTMLInputElement && sheetEl.contains(active)) return;
    paint(sheetEl, `<div class="scrim" data-do="close-sheet"></div>${sheet === 'invite' ? inviteView(t!) : tableSheetView(t!)}`);
  }

  function barView(t: TableView | null): string {
    const back = `<button class="ib" type="button" data-do="back" aria-label="К калькулятору"><svg><use href="#i-back" /></svg></button>`;
    if (!t) {
      const dev = env.devName ? `<span class="devme">dev: ${esc(env.devName)}</span>` : '';
      return `${back}<h2>Играть онлайн</h2>${dev}`;
    }
    const seated = t.seats.filter(Boolean).length;
    const link =
      os!.phase === 'open'
        ? `${seated} ${playersWord(seated)} · блайнды ${chipsText(t.smallBlind)}/${chipsText(t.bigBlind)}`
        : '<i class="spin"></i>переподключаюсь…';
    return `${back}
      <div class="otitle"><b>Стол ${t.running ? '' : '<em>пауза</em>'}</b><span>${link}</span></div>
      <button class="ib" type="button" data-do="invite" aria-label="Позвать друзей"><svg><use href="#i-invite" /></svg></button>
      <button class="ib" type="button" data-do="menu" aria-label="Игроки и настройки стола"><svg><use href="#i-people" /></svg></button>`;
  }

  function loadingView(): string {
    return `<div class="notice"><i class="spin big"></i><p>Подключаюсь к столу…</p></div>`;
  }

  function noticeView(n: Notice): string {
    const v = {
      noServer: ['Сервер ещё не подключён', 'Игра с друзьями заработает, когда запустим сервер. Калькулятор шансов работает как обычно.', 'back', 'К калькулятору'],
      noTelegram: ['Открой в Telegram', 'Играть можно из мини-приложения бота: так стол знает, кто за ним сидит.', 'back', 'К калькулятору'],
      offline: ['Сервер не отвечает', 'Проверь интернет или попробуй чуть позже.', 'retry', 'Попробовать ещё'],
      notFound: ['Такого стола нет', 'Проверь код или попроси у друга новую ссылку.', 'lobby', 'Ко входу'],
      unauthorized: ['Не получилось войти', 'Telegram не подтвердил вход. Закрой мини-приложение и открой снова.', 'back', 'К калькулятору'],
    }[n];
    return `<div class="notice">
      <span class="nico"><svg><use href="#i-${n === 'noServer' ? 'plug' : n === 'offline' ? 'cloud' : 'table'}" /></svg></span>
      <h3>${v[0]}</h3><p>${v[1]}</p>
      <button class="cta" type="button" data-do="${v[2]}">${v[3]}</button>
    </div>`;
  }

  function lobbyView(): string {
    const preset = BLIND_PRESETS.map(([s, b]) => {
      const on = drafts.small === String(s) && drafts.big === String(b);
      return `<button type="button" class="${on ? 'on' : ''}" aria-pressed="${on}" data-do="blinds-preset" data-s="${s}" data-b="${b}">${s}/${b}</button>`;
    }).join('');
    const last = host.read(LAST_KEY);
    const back = last
      ? `<button class="again" type="button" data-do="rejoin" data-id="${esc(last)}"><span><b>Вернуться за стол</b><small>${esc(last)}</small></span><svg><use href="#i-back" /></svg></button>`
      : '';
    return `<div class="lobby">
      <section class="ocard intro">
        <div class="fan" aria-hidden="true">${face('Ah', 'mid', ' t1')}${face('Ks', 'mid', ' t2')}</div>
        <h3>Покер со своими</h3>
        <p>До девяти за столом. Фишки ненастоящие, их раздаёт тот, кто создал стол.</p>
      </section>
      ${back}
      <section class="ocard">
        <p class="lbl">Новый стол · блайнды</p>
        <div class="seg txt">${preset}</div>
        <div class="money">
          <label class="fld"><span>Малый</span><input data-draft="small" inputmode="numeric" autocomplete="off" value="${esc(drafts.small)}" /></label>
          <label class="fld"><span>Большой</span><input data-draft="big" inputmode="numeric" autocomplete="off" value="${esc(drafts.big)}" /></label>
        </div>
        <div class="optrow">
          <span><b>Подсказка шансов</b><small>каждый видит свои шансы на победу</small></span>
          <button type="button" class="switch" role="switch" aria-checked="${drafts.helper}" data-do="toggle-helper-draft" aria-label="Подсказка шансов"><i></i></button>
        </div>
        <button class="cta wide" type="button" data-do="create" ${busy ? 'disabled' : ''}>${busy ? 'Создаю…' : 'Создать стол'}</button>
      </section>
      <section class="ocard">
        <p class="lbl">Стол друга</p>
        <div class="joinrow">
          <label class="fld"><input data-draft="code" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="код или ссылка" value="${esc(drafts.code)}" /></label>
          <button class="cta" type="button" data-do="join">Войти</button>
        </div>
      </section>
    </div>`;
  }

  /* ----- felt ----- */

  function seatView(t: TableView, seat: number, at: number): string {
    const s = t.seats[seat];
    const [x, y] = SEAT_POS[at]!;
    const pos = `style="--x:${x}%;--y:${y}%"`;
    if (!s) {
      if (t.you.seat !== null) return `<div class="seat empty quiet" ${pos} aria-hidden="true"></div>`;
      return `<button class="seat empty" type="button" ${pos} data-do="sit" data-seat="${seat}" aria-label="Сесть на место ${seat + 1}"><i>+</i><small>сесть</small></button>`;
    }
    const h = t.hand;
    const last = t.lastHand;
    const result = h === null && last !== null;
    const me = seat === t.you.seat;
    const shown = result ? last.shown[s.userId] : undefined;
    const delta = result ? (last.delta[s.userId] ?? 0) : 0;
    const won = result && last.pots.some((p) => p.winners.includes(s.userId));
    const turn = h !== null && h.toActSeat === seat;
    const cls = [
      'seat',
      me && 'me',
      turn && 'turn',
      s.inHand && s.folded && 'folded',
      (s.sittingOut || !s.online) && 'away',
      won && 'won',
      shown && !me && 'shown',
    ]
      .filter(Boolean)
      .join(' ');
    let top: string;
    if (shown && !me) top = `<div class="pair">${shown.cards.map((c) => face(c, 'sm')).join('')}</div>`;
    else {
      const backs = h && s.inHand && !s.folded && !me ? '<span class="backs"><i></i><i></i></span>' : '';
      top = `<div class="ava" style="--hue:${hueOf(s.userId)}"><b>${esc(initialOf(s.name))}</b>${turn ? '<i class="ring" data-clock="ring"></i>' : ''}${backs}</div>`;
    }
    const note = shown
      ? categoryName(shown.category)
      : s.allIn
        ? 'ва-банк'
        : s.inHand && s.folded
          ? 'пас'
          : !s.online
            ? 'не в сети'
            : s.sittingOut
              ? 'отошёл'
              : '';
    const dealer = h !== null && h.button === seat;
    return `<div class="${cls}" ${pos}>
      ${top}
      <div class="tag"><b>${esc(s.name)}</b><span>${chipsText(s.chips)}</span></div>
      ${note ? `<em class="note">${note}</em>` : ''}
      ${dealer ? '<i class="dealer" aria-label="дилер">D</i>' : ''}
      ${result && delta !== 0 ? `<strong class="delta ${delta > 0 ? 'up' : 'down'}${last.id !== seenResultPainted ? ' pop' : ''}">${signed(delta)}</strong>` : ''}
    </div>`;
  }

  function betsView(t: TableView, order: number[]): string {
    const h = t.hand;
    if (!h) return '';
    return order
      .map((seat, at) => {
        const s = t.seats[seat];
        if (!s || s.bet <= 0) return '';
        const [x, y] = BET_POS[at]!;
        const blind = h.street === 'preflop' && (seat === h.sbSeat || seat === h.bbSeat) && !h.actions.some((a) => a.seat === seat && a.street === 'preflop' && a.action !== 'sb' && a.action !== 'bb');
        return `<span class="bet${blind ? ' blind' : ''}" style="--x:${x}%;--y:${y}%"><i></i>${chipsText(s.bet)}</span>`;
      })
      .join('');
  }

  function boardView(cards: string[], handId: number, animate: boolean): string {
    const key = `${handId}:${cards.length}`;
    const prev = seenBoard.startsWith(`${handId}:`) ? Number(seenBoard.split(':')[1]) : 0;
    if (animate) seenBoard = key;
    const slots = Array.from({ length: 5 }, (_, i) => {
      const c = cards[i];
      if (!c) return '<span class="k mid e" data-l=""></span>';
      const fresh = animate && i >= prev ? ` deal" style="--i:${i - prev}` : '';
      return face(c, 'mid', fresh);
    });
    return `<div class="board">${slots.join('')}</div>`;
  }

  function middleView(t: TableView): string {
    const h = t.hand;
    if (h) {
      const pots = shownPots(h, t.seats);
      const potLine = pots.length
        ? pots.map((p, i) => `<span class="pot${i ? ' side' : ''}"><small>${i ? 'побочный' : 'банк'}</small>${chipsText(p.amount)}</span>`).join('')
        : `<span class="pot"><small>банк</small>${chipsText(h.pot)}</span>`;
      return `<div class="pile">
        <div class="pots">${potLine}</div>
        ${boardView(h.board, h.id, true)}
        <p class="status" data-clock="status">${esc(statusLine(t, Date.now(), os!.skew))}</p>
      </div>`;
    }
    const last = t.lastHand;
    if (last) {
      const lines = resultLines(t)
        .map((r) => {
          const who = r.winners.map((id) => esc(id === t.you.userId ? 'Ты' : nameOf(t, id)));
          const names = who.length > 1 ? `${who.slice(0, -1).join(', ')} и ${who.at(-1)}` : who[0];
          const verb = who.length > 1 ? 'делят' : who[0] === 'Ты' ? 'забираешь' : 'забирает';
          const what = r.category !== null ? ` · ${categoryName(r.category)}` : '';
          return `<li${r.main ? '' : ' class="side"'}><b>${names}</b> ${verb} ${r.main ? '' : 'побочный '}${chipsText(r.amount)}${what}</li>`;
        })
        .join('');
      return `<div class="pile">
        ${boardView(last.board, last.id, false)}
        <ul class="wins">${lines}</ul>
        <p class="status" data-clock="status">${esc(statusLine(t, Date.now(), os!.skew))}</p>
      </div>`;
    }
    return `<div class="pile">
      ${boardView([], 0, false)}
      <p class="status" data-clock="status">${esc(statusLine(t, Date.now(), os!.skew))}</p>
    </div>`;
  }

  function feltView(t: TableView): string {
    const order = screenOrder(t);
    const html = `<div class="felt${t.hand ? ' live' : ''}">
      <div class="rail" aria-hidden="true"></div>
      ${middleView(t)}
      ${betsView(t, order)}
      ${order.map((seat, at) => seatView(t, seat, at)).join('')}
    </div>`;
    if (t.lastHand && t.hand === null) seenResultPainted = t.lastHand.id;
    return html;
  }

  /* ----- dock ----- */

  let equity: { key: string; value: number | null; vs: number } = { key: '', value: null, vs: 0 };

  function mineView(t: TableView): string {
    const me = t.you.seat !== null ? t.seats[t.you.seat] : null;
    if (!me) return '';
    const last = t.lastHand;
    const shownMine = t.hand === null && last ? last.shown[t.you.userId] : undefined;
    const hole = t.you.hole ?? shownMine?.cards ?? null;
    const cards = hole
      ? hole.map((c) => face(c, '', me.folded && t.hand ? ' dim' : '')).join('')
      : '<span class="k e" data-l=""></span><span class="k e" data-l=""></span>';
    const sub = shownMine ? categoryName(shownMine.category) : me.folded && t.hand ? 'пас' : me.allIn ? 'ва-банк' : '';
    const eq =
      t.helper && t.hand && t.you.hole && !me.folded && equity.vs > 0
        ? `<div class="eqbox${equity.value === null ? ' pending' : ''}" aria-label="Шансы на победу">
            <span class="eq"><span class="n">${equity.value === null ? '··' : (equity.value * 100).toFixed(0)}</span><span class="u">%</span></span>
            <small>против ${equity.vs}</small>
          </div>`
        : '';
    return `<div class="mine">
      <div class="hole">${cards}</div>
      <div class="who"><b>${esc(me.name)}</b><span>${chipsText(me.chips)} фишек</span>${sub ? `<em>${sub}</em>` : ''}</div>
      ${eq}
    </div>`;
  }

  function actsView(t: TableView): string {
    const me = t.you.seat !== null ? t.seats[t.you.seat] : null;
    const l = t.you.legal;
    if (l && myTurn(t) && me) {
      const o = raiseOptions(t);
      const clockBar = '<i class="clockbar" data-clock="bar"></i>';
      if (raising && o) return clockBar + raiseView(o);
      const move = passiveMove(l, me.chips);
      const passive =
        move.action === 'check'
          ? `<button class="act go" type="button" data-do="check"><b>Чек</b></button>`
          : `<button class="act go" type="button" data-do="call"><b>${move.label}</b><span>${chipsText(move.amount)}</span></button>`;
      const raise = o
        ? `<button class="act up" type="button" data-do="raise-open"><b>${o.bet ? 'Ставка' : 'Рейз'}</b><span>от ${chipsText(o.min)}</span></button>`
        : '';
      return `${clockBar}<div class="btns">
        <button class="act no" type="button" data-do="fold"><b>Фолд</b></button>
        ${passive}${raise}
      </div>`;
    }
    const quiet = (text: string, button = '') => `<div class="quietrow"><p>${text}</p>${button}</div>`;
    if (t.you.isCreator && !t.running && !t.hand) {
      const ready = readyPlayers(t);
      const hint = ready >= 2 ? `С фишками за столом: ${ready}. Можно начинать` : 'Нужны двое с фишками — выдай их в «Игроках»';
      return quiet(hint, `<button class="cta" type="button" data-do="start" ${ready >= 2 ? '' : 'disabled'}>Начать игру</button>`);
    }
    if (!me) return quiet('Выбери свободное место за столом');
    if (me.sittingOut) return quiet('Ты отошёл, раздачи идут без тебя', `<button class="cta" type="button" data-do="sitin">Вернуться</button>`);
    if (me.chips === 0 && !me.inHand) {
      return t.you.isCreator
        ? quiet('У тебя нет фишек', `<button class="cta" type="button" data-do="menu">Выдать</button>`)
        : quiet('Фишек нет. Попроси создателя стола выдать');
    }
    if (t.hand && me.inHand && !me.folded) return quiet(me.allIn ? 'Ты ва-банк, ждём вскрытия' : 'Ждём свой ход');
    if (t.hand) return quiet('Ждём следующую раздачу');
    return `<div class="quietrow"><p data-clock="status">${esc(statusLine(t, Date.now(), os!.skew))}</p></div>`;
  }

  function raiseView(o: RaiseOptions): string {
    const to = Math.max(o.min, Math.min(o.max, raiseTo || o.min));
    const presets = o.presets
      .map((p) => `<button type="button" class="${p.to === to ? 'on' : ''}" data-do="raise-preset" data-to="${p.to}">${p.label}<small>${chipsText(p.to)}</small></button>`)
      .join('');
    const verb = to >= o.max ? 'Ва-банк' : o.bet ? 'Ставка' : 'Рейз до';
    return `<div class="raise">
      <div class="seg txt presets">${presets}</div>
      <div class="slide">
        <button class="ib sm" type="button" data-do="raise-step" data-dir="-1" aria-label="Меньше">−</button>
        <input type="range" data-raise min="${o.min}" max="${o.max}" step="1" value="${to}" aria-label="Сумма" />
        <button class="ib sm" type="button" data-do="raise-step" data-dir="1" aria-label="Больше">+</button>
      </div>
      <div class="btns">
        <button class="act back" type="button" data-do="raise-close"><b>Назад</b></button>
        <button class="act up wide" type="button" data-do="raise-send"><b data-raise-verb>${verb}</b><span data-raise-to>${chipsText(to)}</span></button>
      </div>
    </div>`;
  }

  function dockView(t: TableView): string {
    return `${mineView(t)}${actsView(t)}`;
  }

  /* ----- sheets ----- */

  function inviteView(t: TableView): string {
    const link = inviteLink(env.bot, env.app, t.id);
    const code = `${t.id.slice(0, 4)} ${t.id.slice(4, 8)} ${t.id.slice(8)}`;
    const body = link
      ? `<div class="linkbox"><span>${esc(link)}</span></div>
         <div class="arow">
           <button class="link" type="button" data-do="copy" data-text="${esc(link)}">Скопировать</button>
           <button class="cta" type="button" data-do="share" data-text="${esc(link)}">Отправить другу</button>
         </div>`
      : `<div class="codebox"><small>код стола</small><b>${code}</b></div>
         <p class="note">Ссылка-приглашение появится, когда у бота настроят мини-приложение. Пока друг открывает «Играть онлайн» и вводит этот код.</p>
         <div class="arow">
           ${import.meta.env.DEV ? `<button class="link" type="button" data-do="copy" data-text="${esc(`${location.origin}${location.pathname}?table=${t.id}`)}">Ссылка для браузера</button>` : '<span></span>'}
           <button class="cta" type="button" data-do="copy" data-text="${t.id}">Скопировать код</button>
         </div>`;
    return `<section class="sheet osheet" role="dialog" aria-modal="true" aria-labelledby="invite-title">
      <i class="grab"></i>
      <div class="shh"><div><b id="invite-title">Позвать за стол</b><span>Блайнды ${chipsText(t.smallBlind)}/${chipsText(t.bigBlind)} · до 9 игроков</span></div>
        <button class="ib sm" type="button" data-do="close-sheet" aria-label="Закрыть"><svg><use href="#i-x" /></svg></button></div>
      ${body}
    </section>`;
  }

  function tableSheetView(t: TableView): string {
    const creator = t.you.isCreator;
    const me = t.you.seat !== null ? t.seats[t.you.seat] : null;
    const members = [...t.members].sort((a, b) => (a.seat ?? 99) - (b.seat ?? 99));
    const rows = members
      .map((m) => {
        const busyInHand = !!t.hand && m.seat !== null && !!t.seats[m.seat]?.inHand;
        const open = creator && issueFor === m.userId;
        const presets = ISSUE_BB.map((k) => {
          const amount = k * t.bigBlind;
          return `<button type="button" data-do="issue" data-user="${esc(m.userId)}" data-amount="${amount}">${chipsText(amount)}</button>`;
        }).join('');
        const issueRow = open
          ? `<div class="issue">
              <div class="seg txt">${presets}</div>
              <div class="joinrow">
                <label class="fld"><span>Своя сумма</span><input data-draft="issue" inputmode="numeric" autocomplete="off" value="${esc(drafts.issue)}" /></label>
                <button class="cta" type="button" data-do="issue" data-user="${esc(m.userId)}">Выдать</button>
              </div>
              ${busyInHand ? '<p class="note">Сейчас в раздаче — выдать можно, когда она закончится</p>' : ''}
            </div>`
          : '';
        const plus = creator
          ? `<button class="give${open ? ' on' : ''}" type="button" data-do="issue-open" data-user="${esc(m.userId)}" aria-expanded="${open}">+ фишки</button>`
          : '';
        const where = m.seat !== null ? `место ${m.seat + 1}` : 'смотрит';
        return `<li class="${open ? 'open' : ''}">
          <div class="mrow">
            <span class="ava sm" style="--hue:${hueOf(m.userId)}"><b>${esc(initialOf(m.name))}</b>${m.online ? '' : '<i class="off"></i>'}</span>
            <span class="mname"><b>${esc(m.name)}${m.userId === t.you.userId ? ' <em>ты</em>' : ''}${m.userId === t.creatorId ? ' <em>создатель</em>' : ''}</b><small>${where}</small></span>
            <span class="mchips">${chipsText(m.chips)}</span>
            ${plus}
          </div>
          ${issueRow}
        </li>`;
      })
      .join('');
    const game = creator
      ? `<div class="sgroup">
          <p class="lbl">Игра</p>
          <div class="optrow">
            <span><b>${t.running ? 'Идёт игра' : 'Игра на паузе'}</b><small>${t.running ? 'пауза — после текущей раздачи' : `за столом с фишками: ${readyPlayers(t)}`}</small></span>
            ${t.running ? '<button class="cta plain" type="button" data-do="pause">Пауза</button>' : `<button class="cta" type="button" data-do="start" ${readyPlayers(t) >= 2 ? '' : 'disabled'}>Начать</button>`}
          </div>
          <div class="optrow">
            <span><b>Блайнды</b><small>новые — со следующей раздачи</small></span>
            <button class="cta plain sm" type="button" data-do="set-blinds">Сменить</button>
          </div>
          <div class="money">
            <label class="fld"><span>Малый</span><input data-draft="blindsSmall" inputmode="numeric" autocomplete="off" value="${esc(drafts.blindsSmall)}" /></label>
            <label class="fld"><span>Большой</span><input data-draft="blindsBig" inputmode="numeric" autocomplete="off" value="${esc(drafts.blindsBig)}" /></label>
          </div>
          <div class="optrow">
            <span><b>Подсказка шансов</b><small>для всех за столом</small></span>
            <button type="button" class="switch" role="switch" aria-checked="${t.helper}" data-do="toggle-helper" aria-label="Подсказка шансов"><i></i></button>
          </div>
        </div>`
      : '';
    const seat = me
      ? `<div class="sgroup">
          <p class="lbl">Моё место</p>
          <div class="arow">
            <button class="link" type="button" data-do="leave">Встать из-за стола</button>
            ${me.sittingOut ? '<button class="cta" type="button" data-do="sitin">Вернуться</button>' : '<button class="cta plain" type="button" data-do="sitout">Отойти</button>'}
          </div>
        </div>`
      : '';
    const log = t.issued.length
      ? `<ul class="log">${[...t.issued]
          .reverse()
          .map((i) => `<li><span>${esc(nameOf(t, i.to))}</span><b>${signed(i.amount)}</b><small>${fmtTime(i.at)}</small></li>`)
          .join('')}</ul>`
      : '<p class="note">Фишки ещё никому не выдавали</p>';
    return `<section class="sheet osheet tall" role="dialog" aria-modal="true" aria-labelledby="table-title">
      <i class="grab"></i>
      <div class="shh"><div><b id="table-title">Стол</b><span>код ${t.id} · блайнды ${chipsText(t.smallBlind)}/${chipsText(t.bigBlind)}${t.helper ? ' · подсказка включена' : ''}</span></div>
        <button class="ib sm" type="button" data-do="close-sheet" aria-label="Закрыть"><svg><use href="#i-x" /></svg></button></div>
      <div class="sbody">
        ${game}
        <div class="sgroup"><p class="lbl">Игроки · ${t.members.length}</p><ul class="members">${rows}</ul></div>
        ${seat}
        <div class="sgroup"><p class="lbl">Выдано фишек</p>${log}</div>
        <button class="link other" type="button" data-do="lobby">Другой стол</button>
      </div>
    </section>`;
  }

  /* ---------- clock ---------- */

  function tickClock(): void {
    const t = os?.table;
    const left = t ? timeLeft(t, os!.skew, Date.now()) : null;
    const share = left === null ? 0 : left / 30_000;
    for (const el of root.querySelectorAll<HTMLElement>('[data-clock]')) {
      if (el.dataset.clock === 'status') {
        if (t) el.textContent = statusLine(t, Date.now(), os!.skew) + (left !== null && t.hand?.toActSeat !== null ? ` · ${Math.ceil(left / 1000)} с` : '');
      } else {
        el.style.setProperty('--left', share.toFixed(3));
        el.classList.toggle('hurry', left !== null && left < 8000);
      }
    }
    const want = opened && !!t && (left !== null || t.nextHandAt !== null);
    if (want && !clock) clock = setInterval(tickClock, 250);
    if (!want && clock) {
      clearInterval(clock);
      clock = null;
    }
  }

  /* ---------- equity helper ---------- */

  let worker: Worker | null = null;
  const jobs = new Latest<Query>();

  function syncEquity(): void {
    const t = os?.table;
    const me = t && t.you.seat !== null ? t.seats[t.you.seat] : null;
    const hole = t?.you.hole;
    if (!t || !t.helper || !t.hand || !hole || !me || me.folded) {
      if (equity.key) {
        equity = { key: '', value: null, vs: 0 };
        jobs.drop();
      }
      return;
    }
    const vs = Math.min(8, liveOpponents(t));
    const key = `${t.hand.id}|${hole.join('')}|${t.hand.board.join('')}|${vs}`;
    if (key === equity.key) return;
    jobs.drop();
    equity = { key, value: null, vs };
    if (vs === 0) return;
    const query: Query = { hero: [fromCode(hole[0]!), fromCode(hole[1]!)], board: t.hand.board.map(fromCode), dead: [], opponents: vs, style: DEFAULT_STYLE };
    if (!worker) {
      worker = new Worker(new URL('../worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event: MessageEvent<Response>) => {
        const r = event.data;
        const { fresh, next } = jobs.settle(r.id);
        if (next) worker!.postMessage({ id: next.id, kind: 'random', query: next.job } satisfies Request);
        if (!fresh || r.kind !== 'random') return;
        equity = { ...equity, value: r.analysis.equity.equity };
        if (os?.table) paint(dockEl, dockView(os.table));
      };
    }
    const post = jobs.submit(query);
    if (post) worker.postMessage({ id: post.id, kind: 'random', query: post.job } satisfies Request);
  }

  /* ---------- events ---------- */

  function share(link: string): void {
    const text = 'Садись за покерный стол';
    if (tg()?.openTelegramLink && tg()!.platform !== 'unknown') {
      tg()!.openTelegramLink!(`https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`);
    } else if (navigator.share) {
      navigator.share({ url: link, text }).catch(() => {});
    } else copy(link);
  }

  function copy(text: string): void {
    const done = () => flash('Скопировано');
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text));
    else fallbackCopy(text);
  }

  function fallbackCopy(text: string): void {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    Object.assign(area.style, { position: 'fixed', opacity: '0' });
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    flash(ok ? 'Скопировано' : text);
  }

  function setRaise(value: number, o: RaiseOptions): void {
    raiseTo = snapRaise(value, o);
    const verb = raiseTo >= o.max ? 'Ва-банк' : o.bet ? 'Ставка' : 'Рейз до';
    const range = dockEl.querySelector<HTMLInputElement>('[data-raise]');
    if (range && Number(range.value) !== raiseTo) range.value = String(raiseTo);
    dockEl.querySelector('[data-raise-verb]')!.textContent = verb;
    dockEl.querySelector('[data-raise-to]')!.textContent = chipsText(raiseTo);
    for (const b of dockEl.querySelectorAll<HTMLButtonElement>('[data-do="raise-preset"]')) b.classList.toggle('on', Number(b.dataset.to) === raiseTo);
    painted.delete(dockEl);
  }

  function closeSheet(): void {
    sheet = null;
    issueFor = null;
    (document.activeElement as HTMLElement | null)?.blur?.();
    render();
    host.changed();
  }

  function closeSection(): void {
    opened = false;
    root.hidden = true;
    if (clock) clearInterval(clock);
    clock = null;
    host.changed();
  }

  root.addEventListener('click', (event) => {
    const el = (event.target as HTMLElement).closest<HTMLElement>('[data-do]');
    if (!el || (el as HTMLButtonElement).disabled) return;
    const t = os?.table ?? null;
    const d = el.dataset;
    switch (d.do) {
      case 'back':
        host.haptic.select();
        return closeSection();
      case 'retry':
        host.haptic.select();
        return retryNow();
      case 'lobby':
        host.haptic.select();
        disconnect();
        host.write(LAST_KEY, '');
        notice = null;
        render();
        return host.changed();
      case 'blinds-preset':
        host.haptic.select();
        drafts.small = d.s!;
        drafts.big = d.b!;
        return render();
      case 'toggle-helper-draft':
        host.haptic.select();
        drafts.helper = !drafts.helper;
        return render();
      case 'create':
        host.haptic.tap('medium');
        return void create();
      case 'join': {
        const id = parseCode(drafts.code);
        if (!id) return flash('Код из 10 букв и цифр, например k3m9x2pq7a');
        host.haptic.tap();
        return void join(id);
      }
      case 'rejoin':
        host.haptic.tap();
        return void join(d.id!);
      case 'invite':
      case 'menu':
        host.haptic.select();
        sheet = d.do === 'invite' ? 'invite' : 'table';
        issueFor = null;
        render();
        return host.changed();
      case 'close-sheet':
        return closeSheet();
      case 'copy':
        host.haptic.tap();
        return copy(d.text!);
      case 'share':
        host.haptic.tap();
        return share(d.text!);
      case 'sit':
        host.haptic.tap();
        return send({ t: 'sit', seat: Number(d.seat) });
      case 'start':
        host.haptic.tap('medium');
        return send({ t: 'start' });
      case 'pause':
        host.haptic.tap();
        return send({ t: 'pause' });
      case 'sitout':
        host.haptic.tap();
        return send({ t: 'sitOut' });
      case 'sitin':
        host.haptic.tap();
        return send({ t: 'sitIn' });
      case 'leave':
        host.haptic.tap();
        send({ t: 'leave' });
        return closeSheet();
      case 'toggle-helper':
        host.haptic.select();
        if (t) send({ t: 'helper', on: !t.helper });
        return;
      case 'set-blinds': {
        const small = Number(drafts.blindsSmall);
        const big = Number(drafts.blindsBig);
        if (!Number.isInteger(small) || !Number.isInteger(big) || small < 1 || small > big || big > 1_000_000) return flash(errorText('bad_blinds'));
        host.haptic.tap();
        send({ t: 'blinds', small, big });
        return flash(`Блайнды ${chipsText(small)}/${chipsText(big)} — со следующей раздачи`);
      }
      case 'issue-open':
        host.haptic.select();
        issueFor = issueFor === d.user ? null : d.user!;
        drafts.issue = '';
        (document.activeElement as HTMLElement | null)?.blur?.();
        return render();
      case 'issue': {
        const amount = Number(d.amount ?? drafts.issue);
        if (!Number.isInteger(amount) || amount < 1 || amount > 1_000_000_000) return flash('Сумма от 1 до 1 000 000 000');
        host.haptic.tap('medium');
        send({ t: 'issue', userId: d.user!, amount });
        issueFor = null;
        drafts.issue = '';
        (document.activeElement as HTMLElement | null)?.blur?.();
        return render();
      }
      case 'fold':
        host.haptic.tap('medium');
        return send({ t: 'act', action: 'fold' });
      case 'check':
        host.haptic.tap('medium');
        return send({ t: 'act', action: 'check' });
      case 'call':
        host.haptic.tap('medium');
        return send({ t: 'act', action: 'call' });
      case 'raise-open': {
        if (!t) return;
        const o = raiseOptions(t);
        if (!o) return;
        host.haptic.select();
        raising = true;
        raiseTo = Math.max(o.min, Math.min(o.max, raiseTo || o.min));
        return render();
      }
      case 'raise-close':
        host.haptic.select();
        raising = false;
        return render();
      case 'raise-preset':
      case 'raise-step': {
        const o = t && raiseOptions(t);
        if (!o) return;
        host.haptic.select();
        const value = d.do === 'raise-preset' ? Number(d.to) : raiseTo + Number(d.dir) * t.bigBlind;
        return setRaise(Math.max(o.min, Math.min(o.max, value)), o);
      }
      case 'raise-send': {
        const o = t && raiseOptions(t);
        if (!o) return;
        host.haptic.tap('medium');
        raising = false;
        return send(raiseFrame(o, snapRaise(raiseTo, o)));
      }
    }
  });

  root.addEventListener('input', (event) => {
    const el = event.target as HTMLInputElement;
    if (el.dataset.raise !== undefined) {
      const o = os?.table && raiseOptions(os.table);
      if (o) setRaise(Number(el.value), o);
      return;
    }
    const key = el.dataset.draft as keyof typeof drafts | undefined;
    if (!key || key === 'helper') return;
    drafts[key] = el.value;
    if (key === 'small' || key === 'big') {
      for (const b of root.querySelectorAll<HTMLButtonElement>('[data-do="blinds-preset"]')) {
        const on = b.dataset.s === drafts.small && b.dataset.b === drafts.big;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
      }
      painted.delete(bodyEl);
    }
  });

  root.addEventListener('keydown', (event) => {
    const el = event.target as HTMLElement;
    if (event.key !== 'Enter' || !(el instanceof HTMLInputElement)) return;
    const next = el.closest('.joinrow, .money, .ocard')?.querySelector<HTMLButtonElement>('.cta');
    el.blur();
    next?.click();
  });

  root.addEventListener('focusout', () => {
    setTimeout(() => {
      const a = document.activeElement;
      if (!(a instanceof HTMLInputElement && root.contains(a))) renderSheet();
    }, 0);
  });

  const wake = () => {
    if (document.visibilityState !== 'visible') return;
    conn?.wake();
    retryNow();
  };
  document.addEventListener('visibilitychange', wake);
  addEventListener('online', wake);
  addEventListener('pageshow', wake);

  return {
    open(tableId) {
      const first = !opened;
      opened = true;
      root.hidden = false;
      if (first) painted.clear();
      host.changed();
      if (tableId && preflight()) void join(tableId);
      else if (!os) {
        if (preflight()) {
          notice = null;
          render();
        }
      } else render();
    },
    isOpen: () => opened,
    back() {
      if (raising) {
        raising = false;
        return render();
      }
      if (sheet) return closeSheet();
      closeSection();
    },
  };
}

