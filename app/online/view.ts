import { winningFives } from './winners.ts';
import { voicePanel } from './voice.ts';
import '../tern.css';
import { replayBody, replayFrames } from './replay.ts';
import { fromCode } from '../../src/engine/cards.ts';
import type { Query } from '../../src/engine/parser.ts';
import { DEFAULT_STYLE } from '../../src/engine/ranges.ts';
import type { Variant } from '../../src/engine/variants.ts';
import { Latest } from '../hand.ts';
import type { Request, Response } from '../worker.ts';
import { Connection, type SocketLike } from './connection.ts';
import { avatar, esc, face } from './draw.ts';
import { readEnv, startTable, type OnlineEnv } from './env.ts';
import { mountFelt, setCard } from './felt.ts';
import { BACKS, FELTS, FRAMES, LOOK_KEY, parseLook, type Look } from './look.ts';
import { userIdOf } from './memory.ts';
import { isMemorySheet, mountMemory, type MemorySheet } from './memory-view.ts';
import {
  RANKS_NOTE,
  RANKS_SUB,
  VARIANT_INFO,
  bombFrame,
  bombSettings,
  holeCount,
  isVariant,
  madeHand,
  rankRowOf,
  rankRows,
  variantBadge,
  variantOf,
  variantPicker,
} from './modes.ts';
import './modes.css';
import { morph } from './patch.ts';
import { PRE_LABEL, arm, armedFrame, canPreAct, stillArmed, type Armed, type PreAction } from './preact.ts';
import { watchPresence } from './visibility.ts';
import type { ClientFrame, TableInfo, TableView } from './protocol.ts';
import { clockOf, secondsOf } from './rules.ts';
import { mountRules } from './rules-view.ts';
import { stepsBetween } from './scene.ts';
import { makeSounds } from './sound.ts';
import { mountTalk } from './talk-view.ts';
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
  signed,
  snapRaise,
  statusLine,
  type OnlineEvent,
  type OnlineState,
  type RaiseOptions,
} from './state.ts';
import { addHand, eveningFor, parseEvening, standings, type Evening } from './summary.ts';
import { mountTournament } from './tournament-ui.ts';

export interface OnlineHost {
  root: HTMLElement;
  haptic: {
    select(): void;
    tap(style?: 'light' | 'medium'): void;
  };
  read(key: string): string | null;
  write(key: string, value: string): void;
  /** The section changed its sheets: the Telegram back button follows. */
  changed(): void;
  /** The «Шансы» tab: calculator, trainer and stats. */
  toCalc(): void;
}

export interface OnlineApi {
  open(tableId?: string | null): void;
  isOpen(): boolean;
  /** Something on screen the Telegram back button can close. */
  hasBack(): boolean;
  back(): void;
  hide(): void;
}

type Notice = 'access' | 'noServer' | 'noTelegram' | 'offline' | 'notFound' | 'unauthorized' | 'kicked';
type Sheet = 'replay' | 'invite' | 'table' | 'look' | 'ranks' | 'evening' | 'chat' | 'talk' | MemorySheet;

const LAST_KEY = 'poker-online:last-table';
const EVENING_KEY = 'poker-online:evening';
const BLIND_PRESETS: [number, number][] = [
  [1, 2],
  [5, 10],
  [10, 20],
  [25, 50],
];
const ISSUE_BB = [50, 100, 200];

const playersWord = (n: number) => {
  const d = n % 10;
  const dd = n % 100;
  if (d === 1 && dd !== 11) return 'игрок';
  if (d >= 2 && d <= 4 && (dd < 12 || dd > 14)) return 'игрока';
  return 'игроков';
};

const handsWord = (n: number) => {
  const d = n % 10;
  const dd = n % 100;
  if (d === 1 && dd !== 11) return 'раздача';
  if (d >= 2 && d <= 4 && (dd < 12 || dd > 14)) return 'раздачи';
  return 'раздач';
};

const fmtTime = (at: number) => new Date(at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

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
  tick: () => tg()?.HapticFeedback?.impactOccurred('light'),
  win: () => tg()?.HapticFeedback?.notificationOccurred?.('success'),
  error: () => tg()?.HapticFeedback?.notificationOccurred?.('error'),
  felt: (kind: 'soft' | 'heavy') => tg()?.HapticFeedback?.impactOccurred(kind),
};

export function mountOnline(host: OnlineHost): OnlineApi {
  const env: OnlineEnv = readEnv();
  const root = host.root;
  const CARD = '<span class="cw"><span class="c3"><span class="pc blank"></span><i class="cb"></i></span></span>';
  const fullscreen = root.querySelector('[data-fullscreen]');
  root.innerHTML = `
    <div class="obar"><div class="bar-content" data-region="bar"></div></div>
    <div class="obody" data-region="body"></div>
    <div class="ofelt felt" data-region="felt"></div>
    <div class="odock" data-region="dock">
      <aside class="ochat side-chat" aria-label="Чат стола" hidden></aside>
      <div class="mine" hidden>
        <button class="hole" type="button" data-do="peek" aria-label="Открыть свои карты">${CARD}${CARD}</button>
        <div class="minfo" data-region="minfo"></div>
      </div>
      <div class="oacts" data-region="acts"></div>
    </div>
    <div class="otoast" data-region="toast" aria-live="polite"></div>
    <div class="layer" data-region="sheet" hidden></div>`;
  const region = (name: string) => root.querySelector<HTMLElement>(`[data-region="${name}"]`)!;
  const barEl = region('bar');
  if (fullscreen) barEl.after(fullscreen);
  const bodyEl = region('body');
  const feltEl = region('felt');
  const dockEl = region('dock');
  const mineEl = dockEl.querySelector<HTMLElement>('.mine')!;
  const holeEl = dockEl.querySelector<HTMLButtonElement>('.hole')!;
  let holeCards = [...holeEl.querySelectorAll<HTMLElement>('.cw')];
  const minfoEl = region('minfo');
  const actsEl = region('acts');
  const toastEl = region('toast');
  const sheetEl = region('sheet');
  const painted = new Map<HTMLElement, string>();
  const paint = (el: HTMLElement, html: string, fresh = el !== bodyEl && el !== sheetEl) => {
    if (painted.get(el) === html) return;
    painted.set(el, html);
    if (fresh) el.innerHTML = html;
    else morph(el, html);
  };

  let look: Look = parseLook(host.read(LOOK_KEY));
  const sounds = makeSounds(() => look.sound);
  const applyLook = () => {
    root.dataset.frame = look.frame;
    root.dataset.felt = look.felt;
    root.dataset.back = look.back;
  };
  applyLook();

  let opened = false;
  let notice: Notice | null = null;
  let retryNotice: (() => void) | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let conn: Connection | null = null;
  let os: OnlineState | null = null;
  let seen: TableView | null = null;
  let sheet: Sheet | null = null;
  let parentMenu: { id: string; scroll: number } | null = null;
  let raising = false;
  let replayId = 0;
  let replayStep = 0;
  let raiseTo = 0;
  let issueFor: string | null = null;
  let busy = false;
  let setup: { helper?: boolean } | null = null;
  let wasMyTurn = false;
  let armed: Armed | null = null;
  let peek = { hand: -1, up: false };
  let lastTick = 0;
  let seenWin = -1;
  let evening: Evening | null = parseEvening(host.read(EVENING_KEY));
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  let clock: ReturnType<typeof setInterval> | null = null;
  const drafts = {
    small: '5',
    big: '10',
    helper: true,
    variant: 'holdem' as Variant,
    code: '',
    blindsSmall: '',
    blindsBig: '',
    issue: '',
  };

  /* ---------- worker: helper and all-in odds ---------- */

  let worker: Worker | null = null;
  const jobs = new Latest<Query>();
  const waiting = new Map<number, (odds: number[][]) => void>();
  let oddsId = 0;
  let equity: { key: string; value: number | null; vs: number } = { key: '', value: null, vs: 0 };
  let variantJob = 0;

  function getWorker(): Worker {
    if (worker) return worker;
    worker = new Worker(new URL('../worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<Response>) => {
      const r = event.data;
      if (r.kind === 'odds') {
        waiting.get(r.id)?.(r.odds);
        waiting.delete(r.id);
        return;
      }
      if (r.kind === 'variant') {
        if (r.id !== variantJob) return;
        equity = { ...equity, value: r.equity };
        return renderDock();
      }
      const { fresh, next } = jobs.settle(r.id);
      if (next) worker!.postMessage({ id: next.id, kind: 'random', query: next.job } satisfies Request);
      if (!fresh || r.kind !== 'random') return;
      equity = { ...equity, value: r.analysis.equity.equity };
      renderDock();
    };
    return worker;
  }

  const felt = mountFelt(feltEl, {
    root,
    sounds,
    buzz: buzz.felt,
    hole: () => holeCards,
    odds: (hands, boards, dead) =>
      new Promise((resolve) => {
        const id = --oddsId;
        waiting.set(id, resolve);
        getWorker().postMessage({
          id,
          kind: 'odds',
          variant: variantOf(os?.table),
          hands: hands.map((h) => h.map(fromCode)),
          dead: dead?.map(fromCode),
          boards: boards.map((b) => b.map(fromCode)),
        } satisfies Request);
      }),
    staged: () => renderDock(),
  });

  const kit = {
    root,
    felt: feltEl,
    sounds,
    haptic: host.haptic,
    buzz,
    send: (frame: ClientFrame) => send(frame),
    flash: (text: string) => flash(text),
    redraw: () => render(),
    sheet: () => sheet,
    openSheet: (name: Sheet) => openSheet(name),
    closeSheet: () => closeSheet(),
    read: host.read,
    write: host.write,
  };
  const rules = mountRules(kit);
  const talk = mountTalk(kit);
  const presence = watchPresence((on) => conn?.send({ t: 'visible', on }));
  const tour = mountTournament({
    root,
    felt: feltEl,
    sounds,
    haptic: host.haptic,
    buzz: { impact: (kind) => tg()?.HapticFeedback?.impactOccurred(kind), notify: (kind) => tg()?.HapticFeedback?.notificationOccurred?.(kind) },
    skew: () => os?.skew ?? 0,
    idle: () => felt.idle(),
    create: post,
    variant: () => drafts.variant,
    enter(id) {
      setup = {};
      void join(id);
    },
    lobby: toLobby,
    send,
    flash,
    render,
  });
  const shown = () => (notice ? null : tour.display(os?.table ?? null));
  const memory = mountMemory({
    read: host.read,
    write: host.write,
    root,
    server: env.server,
    auth: () => (env.initData ? `tma ${headerSafe(env.initData)}` : null),
    me: () => os?.me?.userId ?? userIdOf(env.initData),
    haptic: host.haptic,
    cheer: () => {
      buzz.win();
      sounds.win();
    },
    flash: (text) => flash(text),
    redraw: () => render(),
    sheet: () => sheet,
    openSheet: (name) => openSheet(name),
    table: () => (notice ? null : (os?.table ?? null)),
    join: (id) => void join(id),
  });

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
    if (!env.initData) return showNotice('noTelegram'), false;
    if (!env.server) return showNotice('noServer'), false;
    return true;
  }

  let pendingTable = '';
  let accessBusy = false;
  let accessEpoch = 0;
  let passes: { ref: string; expires: number; used: boolean }[] = [];
  const secret = document.createElement('dialog');
  secret.className = 'private-pass';
  secret.innerHTML = '<p>Одноразовый код на 6 часов. Показывается один раз. Передай лично.</p><strong></strong><button class="cta" type="button">Скрыть</button>';
  root.append(secret);
  function invalidateSecret() {
    accessEpoch++;
    hideSecret();
  }
  function hideSecret() {
    secret.querySelector('strong')!.textContent = '';
    secret.close();
    const input = root.querySelector<HTMLInputElement>('[data-pass]');
    if (input) input.value = '';
  }
  secret.querySelector('button')!.onclick = hideSecret;
  secret.oncancel = hideSecret;
  document.addEventListener('visibilitychange', () => { if (document.hidden) invalidateSecret(); });
  addEventListener('pagehide', invalidateSecret);
  tg()?.onEvent?.('deactivated', invalidateSecret);

  function requirePass(id: string) {
    disconnect();
    setup = null;
    pendingTable = id;
    showNotice('access');
    host.changed();
  }

  async function access(action: 'issue' | 'list' | 'revoke' | 'redeem', ref?: string) {
    const id = action === 'redeem' ? pendingTable : os?.tableId;
    if (!id || accessBusy || !preflight()) return;
    const input = root.querySelector<HTMLInputElement>('[data-pass]');
    const code = input?.value.trim().toLowerCase();
    if (input) input.value = '';
    if (action === 'redeem' && (!code || !/^[a-f0-9]{32}$/.test(code))) return flash('Введи 32 символа кода доступа');
    const epoch = accessEpoch;
    accessBusy = true;
    try {
      const res = await api('/tables/' + id + '/access', {
        method: 'POST', cache: 'no-store', redirect: 'error',
        headers: { Authorization: 'tma ' + headerSafe(env.initData!), 'Content-Type': 'application/json' },
        body: JSON.stringify(action === 'redeem' ? { action, code } : { action, ref }),
      });
      const data = await res.json().catch(() => ({}));
      if (epoch !== accessEpoch) return;
      if (res.status === 401) { disconnect(); return showNotice('unauthorized'); }
      if (res.status === 429) return flash('Много попыток. Подожди минуту');
      if (!res.ok) return flash(action === 'redeem' ? 'Код не принят. Запроси новый у владельца' : 'Не удалось изменить доступ');
      if (action === 'redeem') return void join(id);
      passes = data.passes;
      render();
      if (data.code && opened && presence.visible && !document.hidden && sheet === 'invite') {
        secret.querySelector('p')!.textContent = 'Код №' + data.ref + ' на 6 часов. Показывается один раз. Передай лично.';
        secret.querySelector('strong')!.textContent = data.code;
        secret.showModal();
      }
    } catch {
      if (epoch === accessEpoch) flash('Проверь связь и обнови список доступа');
    } finally { accessBusy = false; }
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
      const res = await api(`/tables/${id}`, {
        headers: { Authorization: 'tma ' + headerSafe(env.initData!) }, cache: 'no-store',
      });
      if (res.status === 403 || res.status === 401) {
        busy = false;
        if (res.status === 403) return requirePass(id);
        disconnect();
        return showNotice('unauthorized');
      }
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

  /** Makes a table; null when it did not work out and the user has been told why. */
  async function post(body: object): Promise<string | null> {
    if (!preflight()) return null;
    try {
      const res = await api('/tables', {
        method: 'POST',
        headers: { Authorization: `tma ${headerSafe(env.initData!)}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (res.status === 403) return flash('Создание доступно только владельцу'), null;
      if (res.status === 401) return showNotice('unauthorized'), null;
      if (!res.ok) return flash(errorText(((await res.json().catch(() => ({}))) as { error?: string }).error ?? '')), null;
      return ((await res.json()) as { id: string }).id;
    } catch {
      flash('Сервер не отвечает, попробуй ещё раз');
      return null;
    }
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
    const id = await post({ smallBlind: small, bigBlind: big, variant: drafts.variant });
    busy = false;
    if (!id) return render();
    setup = { helper: drafts.helper };
    await join(id);
  }

  root.classList.toggle('night',host.read('tern-night')==='1');
  let replayTimer = 0;
  function pauseReplay() {
    clearInterval(replayTimer);
    replayTimer = 0;
  }
  const voice = voicePanel(root, frame => !!os?.table && os.table.id===os.tableId && os.table.you.seat!==null && os.phase==='open' && !!conn?.send(frame), flash);
  tg()?.onEvent?.('deactivated', voice.reset);
  window.addEventListener('pagehide', voice.reset);
  function disconnect(): void {
    voice.reset();
    pauseReplay();
    root.classList.remove('immersive');
    invalidateSecret();
    passes = [];
    pendingTable = '';
    conn?.stop();
    conn = null;
    os = null;
    seen = null;
    parentMenu = null;
    sheet = null;
    raising = false;
    wasMyTurn = false;
    armed = null;
    felt.reset();
    memory.reset();
    rules.reset();
    talk.reset();
    tour.reset();
  }

  function toLobby(): void {
    disconnect();
    host.write(LAST_KEY, '');
    notice = null;
    render();
    host.changed();
  }

  function send(frame: ClientFrame): void {
    if (!conn?.send(frame)) flash('Нет связи с сервером, переподключаюсь');
  }

  function dispatch(e: OnlineEvent): void {
    if (!os) return;
    if (e.type === 'closed' && e.code === 4004) return requirePass(os.tableId);
    if (e.type === 'closed') voice.reset();
    if (e.type === 'frame' && e.frame.t === 'voice') {
      const clip = e.frame;
      const sender = os.table?.members.find(m=>m.userId===clip.from);
      if (sender && opened && os.phase==='open') voice.receive(sender.name,clip.data);
      return;
    }
    const before = os;
    os = reduce(os, e);
    if ((os.phase === 'unauthorized' || os.phase === 'kicked') && before.phase !== os.phase) {
      const why = os.phase;
      if (why === 'kicked') host.write(LAST_KEY, '');
      disconnect();
      buzz.error();
      return showNotice(why);
    }
    if (os.error && os.error !== before.error && !talk.error(os.error.code)) {
      buzz.error();
      flash(errorText(os.error.code));
    }
    if (e.type === 'frame' && e.frame.t === 'welcome') {
      talk.joined();
      const on = presence.reconnected();
      if (on !== null) send({ t: 'visible', on });
    }
    if (e.type === 'frame' && (e.frame.t === 'chat' || e.frame.t === 'reaction' || e.frame.t === 'throw')) return talk.frame(e.frame, os.table);
    const t = os.table;
    if (!t || e.type !== 'frame' || e.frame.t !== 'state') return render();
    const steps = seen && seen.id === t.id && before.phase === 'open' && !document.hidden ? stepsBetween(seen, t) : [];
    const prev = seen;
    if (prev && (prev.id !== t.id || prev.you.userId !== t.you.userId || prev.you.seat !== t.you.seat)) voice.reset();
    seen = t;
    onState(t);
    tour.onState(prev, t);
    if (os?.table !== t) return;
    render();
    felt.play(steps, shown() ?? t);
  }

  function onState(t: TableView): void {
    if (parentMenu && parentMenu.id !== t.id) parentMenu = null;
    if (sheet === 'replay' && (myTurn(t) || !t.lastHand || t.lastHand.id !== replayId)) {
      sheet = null;
      parentMenu = null;
      host.changed();
    }
    memory.state(t);
    rules.state(t);
    if (setup) {
      if (setup.helper !== undefined && t.you.isCreator && t.helper !== setup.helper) send({ t: 'helper', on: setup.helper });
      if (t.you.seat === null && (!t.tournament || t.tournament.registrationOpen)) {
        const free = t.seats.findIndex((s) => s === null);
        if (free !== -1) send({ t: 'sit', seat: free });
      }
      setup = null;
      if (t.you.isCreator) {
        sheet = 'invite';
        host.changed();
      }
    }
    if (t.hand && peek.hand !== t.hand.id) peek = { hand: t.hand.id, up: false };
    const mine = myTurn(t);
    armed = stillArmed(armed, t);
    if (mine && !wasMyTurn) {
      raiseTo = raiseOptions(t)?.min ?? 0;
      const auto = armed && armedFrame(armed, t);
      armed = null;
      if (auto) send(auto);
      else {
        buzz.turn();
        sounds.turn();
      }
    }
    if (!mine) raising = false;
    wasMyTurn = mine;
    lastTick = 0;
    const last = t.lastHand;
    if (last) {
      const names: Record<string, string> = {};
      for (const m of t.members) names[m.userId] = m.name;
      const now = Date.now();
      const next = addHand(eveningFor(evening, t.id, now), last, names, now);
      if (next !== evening) {
        evening = next;
        host.write(EVENING_KEY, JSON.stringify(evening));
      }
      if (t.hand === null && last.id !== seenWin && seenWin !== -1 && (last.delta[t.you.userId] ?? 0) > 0) buzz.win();
      seenWin = Math.max(seenWin, last.id);
    } else if (seenWin === -1) seenWin = 0;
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
    const t = shown();
    if (sheet !== 'replay') pauseReplay();
    const wins = t ? memory.wins() : 0;
    root.dataset.reward = wins >= 5 ? 'star' : wins ? 'first' : '';
    feltEl.style.display = t ? '' : 'none';
    root.dataset.screen = notice ? 'notice' : os ? (t ? 'table' : 'loading') : 'lobby';
    root.dataset.link = os?.phase ?? 'none';
    paint(barEl, barView(t));
    paint(bodyEl, t ? '' : notice ? noticeView(notice) : os ? loadingView() : lobbyView());
    if (t) felt.sync(t, Date.now(), os!.skew);
    rules.sync(t);
    talk.sync(t);
    tour.sync(t);
    renderDock();
    renderSheet();
    tickClock();
    syncEquity();
  }

  let sheetShown: Sheet | null = null;

  function renderSheet(): void {
    const t = os?.table ?? null;
    const needsTable = isMemorySheet(sheet) ? memory.needsTable(sheet) : sheet !== 'look' && sheet !== 'ranks';
    const show = !!sheet && (!needsTable || (!!t && !notice));
    sheetEl.hidden = !show;
    if (!show) {
      paint(sheetEl, '');
      sheetShown = null;
      return;
    }
    const views: Record<Exclude<Sheet, MemorySheet>, () => string> = {
      replay: () => `<section class="sheet osheet" role="dialog" aria-modal="true">
        ${sheetHead('replay-title', 'Повтор №' + replayId, 'Только открытые карты')}
        <button class="link" data-do="playback">${replayTimer?'Пауза':'▶ Смотреть'}</button>
        ${replayBody(t!, replayStep)}</section>`,
      invite: () => inviteView(t!),
      table: () => tableSheetView(t!),
      chat: () => talk.chatView(t!),
      talk: () => talk.pickerView(t!),
      look: lookView,
      ranks: () => ranksView(t),
      evening: () => eveningView(t),
    };
    const body = isMemorySheet(sheet) ? memory.view(sheet, t) : views[sheet!]();
    const still = sheetShown === sheet;
    sheetEl.classList.toggle('still', still);
    sheetShown = sheet;
    paint(sheetEl, `<div class="scrim" data-do="close-sheet"></div>${body}`, !still);
    const seek = sheetEl.querySelector<HTMLInputElement>('[data-seek]');
    if (seek) seek.value = String(replayStep);
  }

  function barView(t: TableView | null): string {
    const calc = `<button class="ib tabbtn" type="button" data-do="calc" aria-label="Шансы: калькулятор, тренажёр и статистика"><svg><use href="#i-calc" /></svg><span>Шансы</span></button>`;
    const sound = `<button class="ib" type="button" data-do="sound" aria-pressed="${look.sound}" aria-label="${look.sound ? 'Выключить звук' : 'Включить звук'}"><svg><use href="#i-${look.sound ? 'sound' : 'mute'}" /></svg></button>`;
    if (!t) {
      const dev = env.devName ? `<span class="devme">dev: ${esc(env.devName)}</span>` : '';
      return `${calc}<h2>ТЁРН</h2><button class="ib" data-do="night" aria-label="Ночная тема">◐</button>${dev}${sound}`;
    }
    const seated = t.seats.filter(Boolean).length;
    const who = variantBadge(t) || `${seated} ${playersWord(seated)} · `;
    const link = os!.phase === 'open' ? `${who}${chipsText(t.smallBlind)}/${chipsText(t.bigBlind)}` : '<i class="spin"></i>переподключаюсь…';
    return `${calc}
      <div class="otitle"><b>${t.tournament ? tour.title(t) : `Стол${t.running ? '' : ' <em>пауза</em>'}`}${t.you.seat === null ? ' <em class="spect">зритель</em>' : ''}</b><span>${link}</span></div>
      ${sound}
      <button class="ib" type="button" data-do="invite" aria-label="Позвать друзей"><svg><use href="#i-invite" /></svg></button>
      <button class="ib" type="button" data-do="menu" aria-label="Стол, игроки и настройки"><svg><use href="#i-menu" /></svg></button>`;
  }

  function loadingView(): string {
    return `<div class="notice"><i class="spin big"></i><p>Подключаюсь к столу…</p></div>`;
  }

  function noticeView(n: Notice): string {
    if (n === 'access') return `<div class="notice">
      <h3>Приватный стол</h3><p>Для стола ${esc(pendingTable)} нужен личный код владельца. Если доступ закончился, попроси новый.</p>
      <label class="fld"><input type="password" data-pass autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Код доступа" aria-label="Код доступа"></label>
      <button type="button" class="cta" data-do="redeem">Войти за стол</button>
      <button type="button" class="link" data-do="lobby">Ко входу</button></div>`;
    const url = n === 'noTelegram' ? inviteLink(env.bot, env.app, startTable() ?? '') : null;
    if (url) {
      return `<div class="notice">
        <h3>Игра с друзьями</h3>
        <p>Открой мини-приложение в Telegram, чтобы сесть за стол. Шансы можно считать здесь без входа.</p>
        <a class="cta" href="${esc(url)}" target="_blank" rel="noopener">Открыть в Telegram</a>
        <button class="link" type="button" data-do="calc">Вернуться к шансам</button>
      </div>`;
    }
    const v = {
      noServer: ['Сервер ещё не подключён', 'Игра с друзьями заработает, когда запустим сервер. Калькулятор шансов — во вкладке «Шансы».', 'calc', 'Открыть «Шансы»'],
      noTelegram: ['Открой в Telegram', 'Играть можно из мини-приложения бота: так стол знает, кто за ним сидит.', 'calc', 'Открыть «Шансы»'],
      offline: ['Сервер не отвечает', 'Проверь интернет или попробуй чуть позже.', 'retry', 'Попробовать ещё'],
      notFound: ['Такого стола нет', 'Проверь номер стола или попроси новую ссылку.', 'lobby', 'Ко входу'],
      unauthorized: ['Не получилось войти', 'Telegram не подтвердил вход. Закрой мини-приложение и открой снова.', 'calc', 'Открыть «Шансы»'],
      kicked: ['Тебя убрали из-за стола', 'Так решил создатель стола. По ссылке-приглашению можно вернуться и смотреть игру.', 'lobby', 'Ко входу'],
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
        <div class="fan" aria-hidden="true">${face('Ah', ' t1')}${face('Ks', ' t2')}</div>
        <h3>Приватный покер</h3>
        <p>До девяти за столом. Фишки ненастоящие, их раздаёт тот, кто создал стол.</p>
      </section>
      <div class="tern-nav"><button data-do="look">Вид стола</button><button data-do="ranks">Комбинации</button></div>
      ${memory.hasTables() ? '' : back}
      ${memory.lobby()}
      ${memory.canCreate() ? `<div class="create-table">
      ${tour.lobbySwitch()}
      ${
        tour.lobbyCard() ??
        `<section class="ocard">
        <p class="lbl">Новый стол · только для владельца</p>
        ${variantPicker(drafts.variant)}
        <p class="lbl">Блайнды</p>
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
      </section>`
      }
      </div>` : ''}
      <section class="ocard">
        <p class="lbl">Стол друга</p>
        <div class="joinrow">
          <label class="fld"><input data-draft="code" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="номер стола или ссылка" value="${esc(drafts.code)}" /></label>
          <button class="cta" type="button" data-do="join">Войти</button>
        </div>
      </section>

    </div>`;
  }

  /* ----- dock ----- */

  /** My cards are face up when I turned them, or when everyone sees them anyway. */
  function holeUp(t: TableView): boolean {
    const stage = felt.stage();
    if (stage && t.you.seat !== null && stage.hands.has(t.you.seat)) return true;
    if (!t.hand && t.lastHand?.shown[t.you.userId]) return true;
    return !!t.hand && peek.hand === t.hand.id && peek.up;
  }

  function renderDock(): void {
    const t = shown();
    const me = t && t.you.seat !== null ? t.seats[t.you.seat] : null;
    mineEl.hidden = !me;
    if (!t) return paint(actsEl, '');
    if (me) {
      const stage = felt.stage();
      const shown = !t.hand ? t.lastHand?.shown[t.you.userId] : undefined;
      const hole = t.you.hole ?? shown?.cards ?? null;
      const up = !!hole && holeUp(t);
      fitHole(holeCount(t));
      const mine = shown && !stage ? winningFives(t.lastHand!, variantOf(t)).filter(f => f.userId === t.you.userId) : [];
      holeCards.forEach((cw, k) => {
        const c3 = cw.firstElementChild as HTMLElement;
        setCard(c3, hole?.[k] ?? null, up);
        const five = mine.find(f => f.cards.includes(hole?.[k] ?? ''));
        c3.classList.toggle('winning', !!five);
        c3.dataset.effect = five?.effect ?? '';
      });
      holeEl.classList.toggle('none', !hole);
      holeEl.classList.toggle('dim', !!t.hand && me.folded);
      holeEl.disabled = !t.you.hole || !!stage;
      holeEl.setAttribute('aria-label', up ? 'Спрятать свои карты' : 'Открыть свои карты');
      paint(minfoEl, mineInfo(t, hole, up));
    }
    paint(actsEl, actsView(t));
  }

  function fitHole(n: number): void {
    if (holeCards.length === n) return;
    holeEl.innerHTML = CARD.repeat(n);
    holeEl.dataset.n = String(n);
    holeCards = [...holeEl.querySelectorAll<HTMLElement>('.cw')];
  }

  function mineInfo(t: TableView, hole: string[] | null, up: boolean): string {
    const me = t.seats[t.you.seat!]!;
    const stage = felt.stage();
    const board = stage ? stage.board.slice(0, stage.seen) : (t.hand?.board ?? t.lastHand?.board ?? []);
    let label = '';
    if (hole && up && !(t.hand && me.folded)) label = madeHand(variantOf(t), hole, board);
    else if (hole && !up && t.you.hole) label = 'Нажми, чтобы посмотреть';
    const eq =
      t.helper && t.hand && t.you.hole && up && !me.folded && equity.vs > 0 && !stage
        ? `<span class="oeq${equity.value === null ? ' pending' : ''}" aria-label="Шансы на победу"><b>${equity.value === null ? '··' : (equity.value * 100).toFixed(0)}</b>%<small>против ${equity.vs}</small></span>`
        : '';
    const state = t.hand && me.folded ? 'пас' : me.allIn && t.hand ? 'олл-ин' : '';
    const chips = stage?.hands.has(t.you.seat!) ? 'олл-ин' : `${chipsText(me.chips)}${state ? ` · ${state}` : ''}`;
    return `<p class="made${up ? '' : ' hint'}">${esc(label)}</p>
      <div class="mrow2">${eq}<span class="whoami">${avatar(me.userId, me.name, me.photo, me.portrait)}<span><b>${esc(me.name)}</b><small>${chips}</small></span></span></div>`;
  }

  function actsView(t: TableView): string {
    const me = t.you.seat !== null ? t.seats[t.you.seat] : null;
    const l = t.you.legal;
    if (l && myTurn(t) && me) {
      const o = raiseOptions(t);
      if (raising && o) return raiseView(o);
      const move = passiveMove(l, me.chips);
      const passive =
        move.action === 'check'
          ? `<button class="act go" type="button" data-do="check"><b>Чек</b></button>`
          : `<button class="act go" type="button" data-do="call"><b>${move.label}</b><span>${chipsText(move.amount)}</span></button>`;
      const raise = o
        ? `<button class="act up" type="button" data-do="raise-open"><b>${o.bet ? 'Ставка' : 'Рейз'}</b><span>от ${chipsText(o.min)}</span></button>`
        : '';
      return `<div class="btns">
        <button class="act no" type="button" data-do="fold"><b>Фолд</b></button>
        ${passive}${raise}
      </div>`;
    }
    const tq = tour.acts(t);
    if (tq !== null) return tq;
    const ruled = rules.dock(t);
    if (ruled) return ruled;
    const quiet = (text: string, button = '') => `<div class="quietrow"><p>${text}</p>${button}</div>`;
    if (t.you.isCreator && !t.running && !t.hand) {
      const ready = readyPlayers(t);
      const hint = ready >= 2 ? `С фишками за столом: ${ready}. Можно начинать` : 'Нужны двое с фишками — выдай их в меню стола';
      return quiet(hint, `<button class="cta" type="button" data-do="start" ${ready >= 2 ? '' : 'disabled'}>Начать игру</button>`);
    }
    if (!me) return quiet('Выбери свободное место за столом');
    if (me.sittingOut) return quiet('Ты отошёл, раздачи идут без тебя', `<button class="cta" type="button" data-do="sitin">Вернуться</button>`);
    if (me.chips === 0 && !me.inHand) {
      return t.you.isCreator
        ? quiet('У тебя нет фишек', `<button class="cta" type="button" data-do="menu">Выдать</button>`)
        : quiet('Фишек нет. Попроси создателя стола выдать');
    }
    if (canPreAct(t)) {
      const pre = (Object.keys(PRE_LABEL) as PreAction[])
        .map((k) => {
          const on = armed?.kind === k;
          return `<button type="button" class="pre${on ? ' on' : ''}" aria-pressed="${on}" data-do="pre" data-pre="${k}"><i></i>${PRE_LABEL[k]}</button>`;
        })
        .join('');
      return `<div class="prerow">${pre}</div>`;
    }
    if (t.hand && me.inHand && !me.folded) return quiet(me.allIn ? 'Ты олл-ин, ждём вскрытия' : 'Ждём свой ход');
    if (t.hand) return quiet('Ждём следующую раздачу');
    return `<div class="quietrow"><p data-clock="status">${esc(statusLine(t, Date.now(), os!.skew))}</p>${memory.shareButton(t)}</div>`;
  }

  function raiseView(o: RaiseOptions): string {
    const to = Math.max(o.min, Math.min(o.max, raiseTo || o.min));
    const presets = o.presets
      .map((p) => `<button type="button" class="${p.to === to ? 'on' : ''}" data-do="raise-preset" data-to="${p.to}">${p.label}<small>${chipsText(p.to)}</small></button>`)
      .join('');
    const verb = to >= o.max ? o.top : o.bet ? 'Ставка' : 'Рейз до';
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

  /* ----- sheets ----- */

  const sheetHead = (id: string, title: string, sub: string) => `<i class="grab"></i>
      <div class="shh"><div><b id="${id}">${title}</b><span>${sub}</span></div>
        <button class="ib sm" type="button" data-do="close-sheet" aria-label="Закрыть"><svg><use href="#i-x" /></svg></button></div>`;

  function inviteView(t: TableView): string {
    const link = inviteLink(env.bot, env.app, t.id);
    const code = `${t.id.slice(0, 4)} ${t.id.slice(4, 8)} ${t.id.slice(8)}`;
    const body = link
      ? `<div class="linkbox"><span>${esc(link)}</span></div>
         <div class="arow">
           <button class="link" type="button" data-do="copy" data-text="${esc(link)}">Скопировать</button>
           <button class="cta" type="button" data-do="share" data-text="${esc(link)}">Отправить другу</button>
         </div>`
      : `<div class="codebox"><small>номер стола</small><b>${code}</b></div>
         <p class="note">Ссылка-приглашение появится, когда у бота настроят мини-приложение. Пока друг открывает игру и вводит этот номер.</p>
         <div class="arow">
           ${import.meta.env.DEV ? `<button class="link" type="button" data-do="copy" data-text="${esc(`${location.origin}${location.pathname}?table=${t.id}`)}">Ссылка для браузера</button>` : '<span></span>'}
           <button class="cta" type="button" data-do="copy" data-text="${t.id}">Скопировать номер</button>
         </div>`;
    return `<section class="sheet osheet" role="dialog" aria-modal="true" aria-labelledby="invite-title">
      ${sheetHead('invite-title', t.tournament ? 'Позвать в турнир' : 'Позвать за стол', `${VARIANT_INFO[variantOf(t)].name} · ${t.tournament ? `стек ${chipsText(t.tournament.startingStack)}` : `блайнды ${chipsText(t.smallBlind)}/${chipsText(t.bigBlind)}`} · до 9 игроков`)}
      <div class="sbody">
      ${body}
      <p class="note">Ссылка и номер стола не дают доступа. Для каждого гостя нужен отдельный код.</p>
      ${t.you.isCreator ? `<button type="button" class="cta wide" data-do="pass-issue">Выдать код на 6 часов</button>
        <button type="button" class="link" data-do="pass-list">Обновить список доступа</button>
        ${passes.map(p => `<div class="arow"><span>№${esc(p.ref)} · ${p.used ? 'вход выполнен' : 'ожидает'} · до ${new Date(p.expires).toLocaleTimeString('ru-RU')}</span>
        <button type="button" class="link" data-do="pass-revoke" data-ref="${esc(p.ref)}">Отозвать</button></div>`).join('')}` : ''}
      </div>
    </section>`;
  }

  function tableSheetView(t: TableView): string {
    const creator = t.you.isCreator && !t.tournament;
    const me = t.you.seat !== null ? t.seats[t.you.seat] : null;
    const members = [...t.members].sort((a, b) => (a.seat ?? 99) - (b.seat ?? 99));
    const photoOf = (id: string) => t.seats.find((s) => s?.userId === id)?.photo ?? null;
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
            <span class="ava sm${m.online ? '' : ' off'}">${avatar(m.userId, m.name, photoOf(m.userId), t.seats.find(s=>s?.userId===m.userId)?.portrait)}</span>
            <span class="mname"><b>${esc(m.name)}${m.userId === t.you.userId ? ' <em>ты</em>' : ''}${m.userId === t.creatorId ? ' <em>создатель</em>' : ''}</b><small>${where}</small></span>
            <span class="mchips">${chipsText(m.chips)}</span>
            ${plus}
          </div>
          ${issueRow}${open ? rules.manage(t, m) : ''}
        </li>`;
      })
      .join('');
    const game = t.tournament
      ? tour.sheet(t)
      : creator
      ? `<div class="sgroup">
          <p class="lbl">Игра</p>
          <div class="optrow">
            <span><b>${t.running ? 'Идёт игра' : 'Игра на паузе'}</b><small>${t.running ? 'пауза остановит и текущую раздачу' : `за столом с фишками: ${readyPlayers(t)}`}</small></span>
            ${t.running ? '<button class="cta plain" type="button" data-do="pause">Пауза</button>' : `<button class="cta" type="button" data-do="start" ${readyPlayers(t) >= 2 ? '' : 'disabled'}>${t.lastHand ? 'Продолжить' : 'Начать'}</button>`}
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
            <span><b>Подсказка шансов</b><small>каждый видит только свои шансы</small></span>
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
      ${sheetHead('table-title', 'Стол', `${VARIANT_INFO[variantOf(t)].name} · номер ${t.id} · блайнды ${chipsText(t.smallBlind)}/${chipsText(t.bigBlind)}${t.helper ? ' · подсказка включена' : ''}`)}
      <div class="sbody">
        <div class="otiles">
          <button type="button" data-do="ranks"><svg><use href="#i-ranks" /></svg>Комбинации</button>
          <button data-do="focus">${root.classList.contains('immersive')?'Вернуть чат':'Погружение'}</button>
          <button data-do="night">${root.classList.contains('night')?'Дневная тема':'Ночная тема'}</button>
          <button type="button" data-do="evening" ><svg><use href="#i-hist" /></svg>Итоги вечера</button>
          <button type="button" data-do="look"><svg><use href="#i-felt" /></svg>Вид стола</button>
          ${t.lastHand && !myTurn(t) && !felt.stage() ? '<button type="button" data-do="replay"><svg><use href="#i-hist" /></svg>Повтор №' + t.lastHand.id + '</button>' : ''}
          ${memory.tiles()}
        </div>
        ${game}
        ${bombSettings(t)}
        ${rules.settings(t)}
        <div class="sgroup"><p class="lbl">Игроки · ${t.members.length}</p><ul class="members">${rows}</ul></div>
        ${seat}
        ${t.tournament ? '' : `<div class="sgroup"><p class="lbl">Выдано фишек</p>${log}</div>`}
        <button class="link other" type="button" data-do="lobby">Другой стол</button>
      </div>
    </section>`;
  }

  function lookView(): string {
    const frames = FRAMES.map(f => `<button type="button" class="swatch${look.frame === f.id ? ' on' : ''}" aria-pressed="${look.frame === f.id}" data-do="frame" data-id="${f.id}"><i data-frame="${f.id}">♠</i>${f.name}</button>`).join('');
    const felts = FELTS.map(
      (f) => `<button type="button" class="swatch felt-${f.id}${look.felt === f.id ? ' on' : ''}" aria-pressed="${look.felt === f.id}" data-do="felt" data-id="${f.id}"><i></i><span>${f.name}</span></button>`,
    ).join('');
    const backs = BACKS.map(
      (b) => `<button type="button" class="swatch back-${b.id}${look.back === b.id ? ' on' : ''}" aria-pressed="${look.back === b.id}" data-do="back" data-id="${b.id}"><i class="cb"></i><span>${b.name}</span></button>`,
    ).join('');
    return `<section class="sheet osheet" role="dialog" aria-modal="true" aria-labelledby="look-title">
      ${sheetHead('look-title', 'Вид стола', 'Аватар виден за столом, оформление — только тебе')}
      <div class="sbody">
      ${os?.table ? `<div class="sgroup"><p class="lbl">Аватар за этим столом</p><div class="portraits">${Array.from({length:30},(_,i)=>`<button data-do="portrait" data-index="${i}" aria-label="Портрет ${i+1}" aria-pressed="${os?.table?.seats.find(s=>s?.userId===os?.table?.you.userId)?.portrait===i}">${avatar('','',null,i)}</button>`).join('')}</div></div>
      <p class="note">Побед в профиле за этим столом · ${memory.wins()}. В режиме «Обычная» за одну победу появляется бронзовая рамка, за пять — звёздная. Видишь только ты. Учитываются последние 200 раздач на этом устройстве.</p>` : ''}
      <div class="sgroup"><p class="lbl">Моя рамка</p><div class="swatches frames">${frames}</div></div>
      <div class="sgroup"><p class="lbl">Сукно</p><div class="swatches felts">${felts}</div></div>
      <div class="sgroup"><p class="lbl">Рубашка карт</p><div class="swatches backs">${backs}</div></div>
      <div class="optrow">
        <span><b>Звуки</b><small>раздача, фишки, твой ход, выигрыш</small></span>
        <button type="button" class="switch" role="switch" aria-checked="${look.sound}" data-do="sound" aria-label="Звуки"><i></i></button>
      </div></div>
    </section>`;
  }

  function ranksView(t: TableView | null): string {
    const variant = t ? variantOf(t) : 'holdem';
    const seen = t?.hand && peek.hand === t.hand.id && peek.up;
    const row = seen ? rankRowOf(variant, t.you.hole, t.hand!.board) : -1;
    const rows = rankRows(variant)
      .map(({ name, what, cards, lead }, i) => {
        const faces = cards
          .split(' ')
          .map((c, k) => face(c, k < lead ? '' : ' off'))
          .join('');
        return `<li class="${i === row ? 'on' : ''}"><span class="rn"><b>${name}</b><small>${i === row ? 'у тебя сейчас' : what}</small></span><span class="rc">${faces}</span></li>`;
      })
      .join('');
    return `<section class="sheet osheet tall" role="dialog" aria-modal="true" aria-labelledby="ranks-title">
      ${sheetHead('ranks-title', variant === 'holdem' ? 'Комбинации' : `Комбинации · ${VARIANT_INFO[variant].name}`, RANKS_SUB[variant])}
      <div class="sbody"><ol class="oranks">${rows}</ol>
        <p class="note">${RANKS_NOTE[variant]}</p></div>
    </section>`;
  }

  function eveningView(t: TableView | null): string {
    const e = t && evening?.tableId === t.id ? evening : null;
    const roles = ['Душа компании', 'Талисман стола', 'Искра вечера', 'Звезда Тёрна',
      'Сердце колоды', 'Капитан улыбок', 'Солнце стола', 'Маэстро фишек', 'Друг удачи'];
    let role = 0;
    const rows = e
      ? standings(e)
          .map((r, i) => {
            const me = r.userId === (t?.you.userId ?? os?.me?.userId);
            return `<li class="${me ? 'me' : ''}"><span class="place">${i + 1}</span><span class="who">${esc(r.name)}${me ? ' <em>ты</em>' : ''}</span><b class="${r.net > 0 ? 'up' : r.net < 0 ? 'down' : ''}">${signed(r.net)}</b></li>`;
          })
          .join('')
      : '';
    const big = e?.biggest
      ? `<div class="bigpot"><small>Самый крупный банк</small><b>${chipsText(e.biggest.amount)}</b><span>${e.biggest.winners.map((id) => esc(e.names[id] ?? 'Игрок')).join(' и ')}${e.biggest.category !== null ? ` · ${categoryName(e.biggest.category)}` : ''}</span></div>`
      : '';
    const sub = e && e.hands ? `${e.hands} ${handsWord(e.hands)} с ${fmtTime(e.startedAt)}` : 'Раздач ещё не было';
    return `<section class="sheet osheet tall" role="dialog" aria-modal="true" aria-labelledby="evening-title">
      ${sheetHead('evening-title', 'Итоги вечера', sub)}
      <div class="sbody">
        ${e && rows ? `<p class="note">Шуточные титулы вечера</p><div class="honours">${standings(e).map(x=>{
          const title = e.biggest?.winners.length === 1 && e.biggest.winners[0] === x.userId
            ? 'Гроза банка' : roles[role] ?? ('Звезда вечера №' + (role+1));
          if (title !== 'Гроза банка') role++;
          return `<article><small>${title}</small><b>${esc(x.name)}</b><strong>${signed(x.net)}</strong></article>`;
        }).join('')}</div>` : ''}
        ${big}
        ${rows ? `<ol class="standings">${rows}</ol>` : '<p class="note">Когда сыграете первую раздачу, здесь появится, кто сколько выиграл.</p>'}
        <p class="note">Считаются раздачи, которые застал этот телефон. Новый вечер начинается после шести часов без игры.</p>
      </div>
    </section>`;
  }

  /* ---------- clock ---------- */

  function tickClock(): void {
    const t = os?.table;
    const now = Date.now();
    const c = t ? clockOf(t, os!.skew, now) : null;
    if (t) {
      const line = statusLine(t, now, os!.skew) + (c ? ` · ${c.phase === 'bank' ? 'банк ' : ''}${secondsOf(c)} с` : '');
      felt.tickStatus(line);
      for (const el of root.querySelectorAll<HTMLElement>('[data-clock="status"]')) el.textContent = statusLine(t, now, os!.skew);
      rules.tick(t, now, os!.skew);
      tour.tick(now);
      if (c && c.phase !== 'vote' && myTurn(t)) {
        const s = secondsOf(c);
        if (s <= 5 && s >= 1 && s !== lastTick) {
          lastTick = s;
          buzz.tick();
        }
      }
    }
    const want = opened && !!t && (c !== null || t.nextHandAt !== null || tour.ticking(t));
    if (want && !clock) clock = setInterval(tickClock, 250);
    if (!want && clock) {
      clearInterval(clock);
      clock = null;
    }
  }

  /* ---------- equity helper ---------- */

  function syncEquity(): void {
    const t = os?.table;
    const me = t && t.you.seat !== null ? t.seats[t.you.seat] : null;
    const hole = t?.you.hole;
    if (!t || !t.helper || !t.hand || !hole || !me || me.folded) {
      if (equity.key) {
        equity = { key: '', value: null, vs: 0 };
        variantJob = 0;
        jobs.drop();
      }
      return;
    }
    const vs = Math.min(8, liveOpponents(t));
    const key = `${t.hand.id}|${hole.join('')}|${t.hand.board.join('')}|${vs}`;
    if (key === equity.key) return;
    jobs.drop();
    variantJob = 0;
    equity = { key, value: null, vs };
    if (vs === 0) return;
    const variant = variantOf(t);
    if (variant !== 'holdem') {
      variantJob = --oddsId;
      const frame: Request = { id: variantJob, kind: 'variant', variant, hero: hole.map(fromCode), board: t.hand.board.map(fromCode), opponents: vs };
      getWorker().postMessage(frame);
      return;
    }
    const query: Query = { hero: [fromCode(hole[0]!), fromCode(hole[1]!)], board: t.hand.board.map(fromCode), dead: [], opponents: vs, style: DEFAULT_STYLE };
    const post = jobs.submit(query);
    if (post) getWorker().postMessage({ id: post.id, kind: 'random', query: post.job } satisfies Request);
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
    const verb = raiseTo >= o.max ? o.top : o.bet ? 'Ставка' : 'Рейз до';
    const range = actsEl.querySelector<HTMLInputElement>('[data-raise]');
    if (range && Number(range.value) !== raiseTo) range.value = String(raiseTo);
    actsEl.querySelector('[data-raise-verb]')!.textContent = verb;
    actsEl.querySelector('[data-raise-to]')!.textContent = chipsText(raiseTo);
    for (const b of actsEl.querySelectorAll<HTMLButtonElement>('[data-do="raise-preset"]')) b.classList.toggle('on', Number(b.dataset.to) === raiseTo);
    painted.delete(actsEl);
  }

  function openSheet(next: Sheet): void {
    if (sheet === 'invite' && next !== sheet) invalidateSecret();
    if (next === 'table') parentMenu = null;
    else if (sheet === 'table' && os?.table) {
      parentMenu = { id: os.table.id, scroll: sheetEl.querySelector('.sbody')?.scrollTop ?? 0 };
    }
    sheet = next;
    issueFor = null;
    render();
    host.changed();
  }

  function closeSheet(): void {
    if (sheet === 'invite') invalidateSecret();
    const previous = isMemorySheet(sheet) ? memory.back(sheet) : null;
    const menu = !previous && parentMenu?.id === shown()?.id ? parentMenu : null;
    if (!previous) parentMenu = null;
    sheet = previous ?? (menu ? 'table' : null);
    issueFor = null;
    (document.activeElement as HTMLElement | null)?.blur?.();
    render();
    if (menu) sheetEl.querySelector('.sbody')?.scrollTo(0, menu.scroll);
    host.changed();
  }

  function saveLook(next: Partial<Look>): void {
    look = { ...look, ...next };
    host.write(LOOK_KEY, JSON.stringify(look));
    applyLook();
    render();
  }

  function act(frame: ClientFrame): void {
    host.haptic.tap('medium');
    armed = null;
    send(frame);
  }

  root.addEventListener('pointerdown', () => sounds.unlock(), { passive: true });

  root.addEventListener(
    'error',
    (event) => {
      const img = event.target;
      if (img instanceof HTMLImageElement && img.closest('.face')) img.remove();
    },
    true,
  );

  root.addEventListener('click', (event) => {
    const el = (event.target as HTMLElement).closest<HTMLElement>('[data-do]');
    if (!el || (el as HTMLButtonElement).disabled) return;
    const t = os?.table ?? null;
    const d = el.dataset;
    switch (d.do) {
      case 'portrait':
        if (t) send({t:'portrait',index:Number(d.index)});
        return;
      case 'voice':
        if (t && os?.phase==='open') voice.open(t.you.seat!==null);
        return;
      case 'night':
        host.write('tern-night',root.classList.toggle('night')?'1':'0');
        return render();
      case 'focus':
        root.classList.toggle('immersive');
        return closeSheet();
      case 'playback': {
        if (!t?.lastHand || sheet!=='replay') return;
        if (replayTimer) { pauseReplay(); return render(); }
        const end = replayFrames(t.lastHand).length-1;
        if (!end) return flash('Доступен только итог');
        if (replayStep>=end) replayStep=0;
        replayTimer=window.setInterval(()=>{
          if (sheet!=='replay' || replayStep>=end) return pauseReplay();
          if (++replayStep>=end) pauseReplay();
          renderSheet();
        },1100);
        return renderSheet();
      }
      case 'redeem': return void access('redeem');
      case 'pass-list': return void access('list');
      case 'pass-issue': return void access('issue');
      case 'pass-revoke': return void access('revoke', d.ref);
      case 'calc':
        host.haptic.select();
        return host.toCalc();
      case 'retry':
        host.haptic.select();
        return retryNow();
      case 'lobby':
        host.haptic.select();
        return toLobby();
      case 'blinds-preset':
        host.haptic.select();
        drafts.small = d.s!;
        drafts.big = d.b!;
        return render();
      case 'variant':
        if (isVariant(d.v)) drafts.variant = d.v;
        return render();
      case 'bomb': {
        const frame = t && bombFrame(d, t);
        if (frame) send(frame);
        return;
      }
      case 'toggle-helper-draft':
        host.haptic.select();
        drafts.helper = !drafts.helper;
        return render();
      case 'create':
        host.haptic.tap('medium');
        return void create();
      case 'join': {
        const id = parseCode(drafts.code);
        if (!id) return flash('Сначала введи номер стола из 10 символов или ссылку');
        host.haptic.tap();
        return void join(id);
      }
      case 'rejoin':
        host.haptic.tap();
        return void join(d.id!);
      case 'replay':
        if (!t?.lastHand || myTurn(t) || felt.stage()) return;
        replayId = t.lastHand.id;
        replayStep = 0;
        return openSheet('replay');
      case 'seek':
        pauseReplay();
        replayStep = Number(d.step);
        return render();
      case 'invite':
      case 'menu':
      case 'look':
      case 'ranks':
      case 'evening':
        host.haptic.select();
        return openSheet(d.do === 'menu' ? 'table' : (d.do as Sheet));
      case 'close-sheet':
        return closeSheet();
      case 'sound':
        host.haptic.select();
        saveLook({ sound: !look.sound });
        if (look.sound) {
          sounds.unlock();
          sounds.chip();
        }
        return;
      case 'frame':
        return saveLook({ frame: d.id as Look['frame'] });
      case 'felt':
        host.haptic.select();
        return saveLook({ felt: d.id as Look['felt'] });
      case 'back':
        host.haptic.select();
        return saveLook({ back: d.id as Look['back'] });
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
        closeSheet();
        if (t && evening?.tableId === t.id && evening.hands) openSheet('evening');
        return;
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
      case 'peek': {
        if (!t?.hand || !t.you.hole) return;
        host.haptic.select();
        peek = { hand: t.hand.id, up: !(peek.hand === t.hand.id && peek.up) };
        sounds.flip();
        return renderDock();
      }
      case 'pre': {
        if (!t) return;
        host.haptic.select();
        const kind = d.pre as PreAction;
        armed = armed?.kind === kind ? null : arm(kind, t);
        return renderDock();
      }
      case 'fold':
        return act({ t: 'act', action: 'fold' });
      case 'check':
        return act({ t: 'act', action: 'check' });
      case 'call':
        return act({ t: 'act', action: 'call' });
      case 'raise-open': {
        if (!t) return;
        const o = raiseOptions(t);
        if (!o) return;
        host.haptic.select();
        raising = true;
        raiseTo = Math.max(o.min, Math.min(o.max, raiseTo || o.min));
        return renderDock();
      }
      case 'raise-close':
        host.haptic.select();
        raising = false;
        return renderDock();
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
        raising = false;
        return act(raiseFrame(o, snapRaise(raiseTo, o)));
      }
    }
  });

  root.addEventListener('input', (event) => {
    const el = event.target as HTMLInputElement;
    if (el.dataset.seek !== undefined) {
      pauseReplay();
      replayStep = Number(el.value);
      return render();
    }
    if (el.dataset.raise !== undefined) {
      const o = os?.table && raiseOptions(os.table);
      if (o) setRaise(Number(el.value), o);
      return;
    }
    const key = el.dataset.draft as keyof typeof drafts | undefined;
    if (!key || key === 'helper' || key === 'variant') return;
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
    if (event.isComposing || event.key !== 'Enter' || !(el instanceof HTMLInputElement)) return;
    const next = el.closest('.joinrow, .money, .ocard')?.querySelector<HTMLButtonElement>('.cta');
    if (!el.closest('.side-chat')) el.blur();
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
    hasBack: () => opened && (raising || !!sheet || tour.hasBack()),
    back() {
      if (root.querySelector(".voice-box[open]")) return voice.reset();
      if (secret.open) return hideSecret();
      if (raising) {
        raising = false;
        return renderDock();
      }
      if (sheet) return closeSheet();
      tour.back();
    },
    hide() {
      voice.reset();
      pauseReplay();
      invalidateSecret();
      opened = false;
      root.hidden = true;
      if (clock) clearInterval(clock);
      clock = null;
      host.changed();
    },
  };
}
