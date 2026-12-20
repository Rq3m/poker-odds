import { localProfile } from './profile.ts';
import { avatar, esc, face } from './draw.ts';
import {
  EMBLEM,
  STANDING_DEFAULT,
  awardBoard,
  cleanTitle,
  freshAwards,
  handsText,
  keepHand,
  memoryError,
  monthLabel,
  monthOf,
  placed,
  playStyle,
  readAwards,
  readList,
  readRating,
  readShare,
  shareRoute,
  shiftMonth,
  sortTables,
  statRows,
  whenText,
  type Awards,
  type Earned,
  type MyTable,
  type Person,
  type PlayedHand,
  type Rating,
  type Share,
  type Stats,
} from './memory.ts';
import './memory.css';
import { VARIANT_INFO } from './modes.ts';
import type { TableView } from './protocol.ts';
import { chipsText, signed } from './state.ts';

export type MemorySheet = 'rating' | 'awards' | 'player' | 'hands';

export const isMemorySheet = (s: string | null): s is MemorySheet => s === 'rating' || s === 'awards' || s === 'player' || s === 'hands';

export interface MemoryDeps {
  read(key: string): string | null;
  write(key: string, value: string): void;
  root: HTMLElement;
  server: string | null;
  /** The Authorization header value, null outside Telegram. */
  auth: () => string | null;
  me: () => string | null;
  haptic: { select(): void; tap(style?: 'light' | 'medium'): void };
  cheer(): void;
  flash(text: string): void;
  redraw(): void;
  sheet(): string | null;
  openSheet(name: MemorySheet): void;
  table(): TableView | null;
  join(id: string): void;
}

export interface Memory {
  lobby(): string;
  /** «Мои столы» has something to show, so the lobby can drop its plain «back to the table» button. */
  wins(): number;
  canCreate(): boolean;
  hasTables(): boolean;
  view(name: MemorySheet, t: TableView | null): string;
  needsTable(name: MemorySheet): boolean;
  /** Where closing this sheet leads: the sheet it was opened from, or nowhere. */
  back(name: MemorySheet): MemorySheet | null;
  state(t: TableView): void;
  /** Tiles for the table menu. */
  tiles(): string;
  shareButton(t: TableView): string;
  reset(): void;
}

type Load<T> = { status: 'idle' | 'loading' | 'error'; data: T | null; at: number } | { status: 'ok'; data: T; at: number };

const idle = <T>(): Load<T> => ({ status: 'idle', data: null, at: 0 });

const SHOWN_TABLES = 3;
const FRESH_MS = 30_000;
const AWARD_DELAY_MS = 2500;
const TOAST_MS = 4600;

const ICON = {
  cup: '<svg viewBox="0 0 24 24"><path d="M7.5 4.5h9v4.2a4.5 4.5 0 0 1-9 0z" /><path d="M7.5 6.5H4.6c0 2.6 1.3 4 3.4 4.2M16.5 6.5h2.9c0 2.6-1.3 4-3.4 4.2" /><path d="M12 13.2v3.3M8.6 19.5h6.8M9.6 19.5l.6-3h3.6l.6 3" /></svg>',
  medal: '<svg viewBox="0 0 24 24"><path d="M8 3.5l2.6 5.2M16 3.5l-2.6 5.2" /><circle cx="12" cy="14.6" r="5.4" /><path d="M12 12.2l.8 1.6 1.7.2-1.2 1.2.3 1.7-1.6-.8-1.6.8.3-1.7-1.2-1.2 1.7-.2z" /></svg>',
  share: '<svg viewBox="0 0 24 24"><path d="M12 4.5v10.5M7.8 8.6L12 4.5l4.2 4.1" /><path d="M5.5 12.5v5.2c0 1 .8 1.8 1.8 1.8h9.4c1 0 1.8-.8 1.8-1.8v-5.2" /></svg>',
  prev: '<svg viewBox="0 0 24 24"><path d="M14.5 5.5L8 12l6.5 6.5" /></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M9.5 5.5L16 12l-6.5 6.5" /></svg>',
};

const closeButton = `<button class="ib sm" type="button" data-do="close-sheet" aria-label="Закрыть"><svg><use href="#i-x" /></svg></button>`;

const head = (id: string, title: string, sub: string) => `<i class="grab"></i>
  <div class="shh"><div><b id="${id}">${title}</b><span>${sub}</span></div>${closeButton}</div>`;

const netClass = (n: number) => (n > 0 ? 'up' : n < 0 ? 'down' : '');

const tg = () => window.Telegram?.WebApp;

export function mountMemory(d: MemoryDeps): Memory {
  const profile = localProfile(d);
  let canCreate = false;
  let generation = 0;
  let tables: Load<MyTable[]> = idle();
  let rating: Load<Rating> = idle();
  let mine: Load<Awards> = idle();
  let month: string | null = null;
  let tab: 'all' | 'month' = 'all';
  let showAll = false;
  let naming: string | null = null;
  let title = STANDING_DEFAULT;
  let busy: string | null = null;

  const people = new Map<string, Person>();
  let player: Person | null = null;
  let playerFrom: MemorySheet | null = null;
  const stats = new Map<string, Load<Stats>>();
  const awardsOf = new Map<string, Load<Awards>>();

  let known: Set<string> | null = null;
  let knownFor: string | null = null;
  let tableId: string | null = null;
  let lastHand = -1;
  let awardTimer: ReturnType<typeof setTimeout> | null = null;

  let hands: PlayedHand[] = [];
  let openHand: number | null = null;
  const shares = new Map<string, Load<Share>>();

  const toastEl = document.createElement('button');
  toastEl.type = 'button';
  toastEl.className = 'maward';
  toastEl.dataset.do = 'm-awards';
  toastEl.setAttribute('aria-live', 'polite');
  d.root.append(toastEl);
  const queue: Earned[] = [];
  let toastTimer: ReturnType<typeof setTimeout> | null = null;

  /* ---------- server ---------- */

  type Answer = { ok: true; body: unknown } | { ok: false; code: string };

  async function call(path: string, init?: RequestInit): Promise<Answer> {
    const auth = d.auth();
    if (!d.server || !auth) return { ok: false, code: 'unauthorized' };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 7000);
    try {
      if (tableId && !path.startsWith('/memory/tables')) path += (path.includes('?') ? '&' : '?') + 'table=' + tableId;
      const res = await fetch(`${d.server}${path}`, {
        ...init,
        headers: { Authorization: auth, ...(init?.body ? { 'Content-Type': 'application/json' } : {}) },
        signal: ctrl.signal, redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
      });
      const body: unknown = await res.json().catch(() => null);
      if (res.ok) return { ok: true, body };
      const code = body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string' ? (body as { error: string }).error : 'server';
      return { ok: false, code };
    } catch {
      return { ok: false, code: 'offline' };
    } finally {
      clearTimeout(timer);
    }
  }

  async function load<T>(get: () => Load<T>, set: (l: Load<T>) => void, path: string, read: (body: unknown) => T | null): Promise<void> {
    const epoch = generation;
    const before = get();
    set({ status: 'loading', data: before.data, at: before.at } as Load<T>);
    d.redraw();
    const a = await call(path);
    if (generation !== epoch) return;
    const data = a.ok ? read(a.body) : null;
    set(data !== null ? { status: 'ok', data, at: Date.now() } : { status: 'error', data: get().data, at: Date.now() });
    d.redraw();
  }

  const loadTables = () =>
    load(
      () => tables,
      (l) => {
        tables = l;
        for (const t of l.data ?? []) for (const p of t.players) remember(p);
      },
      '/memory/tables',
      (b) => {
        canCreate = (b as { canCreate?: boolean } | null)?.canCreate === true;
        return readList<MyTable>(b, 'tables');
      },
    );

  const loadRating = () =>
    load(
      () => rating,
      (l) => {
        rating = l;
        if (l.data) for (const r of [...l.data.allTime, ...l.data.monthly]) remember(r);
      },
      `/memory/rating${month ? `?month=${month}` : ''}`,
      readRating,
    );

  const loadMine = () =>
    load(
      () => mine,
      (l) => (mine = l),
      '/memory/achievements',
      readAwards,
    );

  function loadPlayer(id: string): void {
    const s = stats.get(id);
    if (!s || (s.status !== 'loading' && Date.now() - s.at > FRESH_MS)) {
      void load(
        () => stats.get(id) ?? idle<Stats>(),
        (l) => stats.set(id, l),
        `/memory/stats?users=${encodeURIComponent(id)}`,
        (b) => readList<Stats>(b, 'players')?.[0] ?? null,
      );
    }
    const a = awardsOf.get(id);
    if (!a || (a.status !== 'loading' && Date.now() - a.at > FRESH_MS)) {
      void load(
        () => awardsOf.get(id) ?? idle<Awards>(),
        (l) => awardsOf.set(id, l),
        `/memory/achievements?user=${encodeURIComponent(id)}`,
        readAwards,
      );
    }
  }

  function remember(p: Person): void {
    const had = people.get(p.id);
    people.set(p.id, { id: p.id, name: p.name || had?.name || 'Игрок', photo: p.photo ?? had?.photo ?? null });
  }

  const stale = (l: Load<unknown>) => l.status === 'idle' || (l.status !== 'loading' && Date.now() - l.at > FRESH_MS);

  /** Fetch after this render, once, if what is shown is old; a failure waits for «Ещё раз» or the next half minute. */
  const refresh = (get: () => Load<unknown>, fetch: () => Promise<void>) => {
    if (stale(get())) queueMicrotask(() => void (stale(get()) && fetch()));
  };

  /* ---------- my tables, in the lobby ---------- */

  function lobby(): string {
    if (!d.server || !d.auth()) return '';
    refresh(() => tables, loadTables);
    const nav = `<div class="mnav">
      <button type="button" data-do="m-rating">${ICON.cup}<span><b>Рейтинг</b><small>всё время и месяц</small></span></button>
      <button type="button" data-do="m-awards">${ICON.medal}<span><b>Ачивки</b><small>${awardsLine()}</small></span></button>
    </div>`;
    return `${tablesCard()}${nav}`;
  }

  function awardsLine(): string {
    refresh(() => mine, loadMine);
    const a = mine.data;
    return a ? `открыто ${a.achievements.length} из ${a.catalogue.length}` : 'редкие руки, серии, блеф';
  }

  function tablesCard(): string {
    const list = tables.data ? sortTables(tables.data) : null;
    if (!list) {
      const body =
        tables.status === 'error'
          ? `<p class="note">Список столов не загрузился. <button class="link" type="button" data-do="m-retry-tables">Ещё раз</button></p>`
          : '<div class="mskel"><i></i><i></i></div>';
      return `<section class="ocard mtables"><p class="lbl">Мои столы</p>${body}</section>`;
    }
    if (!list.length) return '';
    const shown = showAll ? list : list.slice(0, SHOWN_TABLES);
    const more =
      list.length > SHOWN_TABLES
        ? `<button class="link mmore" type="button" data-do="m-all-tables">${showAll ? 'Свернуть' : `Все столы · ${list.length}`}</button>`
        : '';
    return `<section class="ocard mtables">
      <p class="lbl">Мои столы</p>
      <ul class="mlist">${shown.map(tableRow).join('')}</ul>
      ${more}
    </section>`;
  }

  function tableRow(t: MyTable): string {
    const me = d.table()?.you.userId ?? d.me();
    const creator = t.creatorId === me;
    const faces = t.players
      .slice(0, 3)
      .map((p) => `<span class="ava sm">${avatar(p.id, p.name, p.photo)}</span>`)
      .join('');
    const extra = t.players.length > 3 ? `<span class="ava sm more">+${t.players.length - 3}</span>` : '';
    const kind = t.mode === 'tournament' ? 'турнир' : VARIANT_INFO[t.variant]?.name.toLowerCase() ?? 'холдем';
    const meta = [`${kind} ${chipsText(t.smallBlind)}/${chipsText(t.bigBlind)}`, t.hands ? handsText(t.hands) : 'ещё не играли', whenText(t.lastActivity, Date.now())];
    const working = busy === t.id;
    let tools = '';
    if (creator && naming === t.id) {
      tools = `<div class="joinrow mname-row">
          <label class="fld"><input data-mtitle maxlength="32" autocomplete="off" aria-label="Название постоянного стола" value="${esc(title)}" /></label>
          <button class="cta" type="button" data-do="m-stand" data-id="${t.id}" ${working ? 'disabled' : ''}>Готово</button>
        </div>`;
    } else if (creator && t.standing && t.mode === 'cash') {
      tools = `<div class="mtools">
          <button class="link" type="button" data-do="m-reopen" data-id="${t.id}" ${working ? 'disabled' : ''}>${working ? 'Открываю…' : 'Новый вечер'}</button>
          <button class="link" type="button" data-do="m-unstand" data-id="${t.id}" ${working ? 'disabled' : ''}>Убрать из постоянных</button>
        </div>`;
    } else if (creator && t.mode === 'cash') {
      tools = `<div class="mtools"><button class="link" type="button" data-do="m-name" data-id="${t.id}">Сделать постоянным</button></div>`;
    }
    return `<li class="mt${t.standing ? ' standing' : ''}">
      <div class="mtrow">
        <span class="mfaces">${faces}${extra}</span>
        <span class="mtname">${t.standing ? '<em>постоянный</em>' : ''}<b>${esc(t.name)}</b><small>${meta.map(esc).join(' · ')}</small></span>
        <button class="cta sm${t.standing ? '' : ' plain'}" type="button" data-do="rejoin" data-id="${t.id}">Сесть</button>
      </div>
      ${tools}
    </li>`;
  }


  async function setStanding(id: string, name: string | null): Promise<void> {
    busy = id;
    d.redraw();
    const a = await call(`/memory/tables/${id}/standing`, { method: 'POST', body: JSON.stringify({ title: name }) });
    busy = null;
    if (!a.ok) {
      d.flash(memoryError(a.code));
      return d.redraw();
    }
    naming = null;
    if (tables.data) tables = { ...tables, data: tables.data.map((t) => (t.id === id ? { ...t, standing: name !== null, name: name ?? t.name } : t)) } as Load<MyTable[]>;
    d.flash(name ? `«${name}» теперь постоянный стол` : 'Стол больше не постоянный');
    d.redraw();
    void loadTables();
  }

  async function reopen(id: string): Promise<void> {
    busy = id;
    d.redraw();
    const a = await call(`/memory/tables/${id}/reopen`, { method: 'POST' });
    busy = null;
    const next = a.ok && a.body && typeof a.body === 'object' ? (a.body as { id?: unknown }).id : null;
    if (typeof next !== 'string') {
      d.flash(memoryError(a.ok ? 'server' : a.code));
      return d.redraw();
    }
    tables = { ...tables, at: 0 } as Load<MyTable[]>;
    d.cheer();
    d.join(next);
  }

  /* ---------- rating ---------- */

  function ratingView(): string {
    refresh(() => rating, loadRating);
    const r = rating.data;
    const shownMonth = r?.month ?? month ?? monthOf(Date.now());
    const now = monthOf(Date.now());
    const tabs = `<div class="seg txt mtabs" role="tablist">
      <button type="button" role="tab" class="${tab === 'all' ? 'on' : ''}" aria-selected="${tab === 'all'}" data-do="m-tab" data-tab="all">Всё время</button>
      <button type="button" role="tab" class="${tab === 'month' ? 'on' : ''}" aria-selected="${tab === 'month'}" data-do="m-tab" data-tab="month">Месяц</button>
    </div>`;
    const months =
      tab === 'month'
        ? `<div class="mmonth">
            <button class="ib sm" type="button" data-do="m-month" data-by="-1" aria-label="Прошлый месяц">${ICON.prev}</button>
            <b>${monthLabel(shownMonth)}</b>
            <button class="ib sm" type="button" data-do="m-month" data-by="1" aria-label="Следующий месяц" ${shownMonth >= now ? 'disabled' : ''}>${ICON.next}</button>
          </div>`
        : '';
    let body: string;
    if (!r) body = rating.status === 'error' ? retry('m-retry-rating') : '<div class="mskel rows"><i></i><i></i><i></i></div>';
    else {
      const rows = tab === 'all' ? r.allTime : r.monthly;
      const me = d.table()?.you.userId ?? d.me();
      body = rows.length
        ? `<ol class="mrate${rating.status === 'loading' ? ' wait' : ''}">${placed(rows, me)
            .map(
              (p) => `<li class="${p.me ? 'me' : ''}">
                <button type="button" data-do="m-player" data-user="${esc(p.id)}" data-from="rating">
                  <span class="place">${p.place}</span>
                  <span class="ava sm">${avatar(p.id, p.name, p.photo)}</span>
                  <span class="who"><b>${esc(p.name)}${p.me ? ' <em>ты</em>' : ''}</b><small>${handsText(p.hands)}</small></span>
                  <b class="net ${netClass(p.net)}">${signed(p.net)}</b>
                </button>
              </li>`,
            )
            .join('')}</ol>`
        : `<p class="note mempty">${tab === 'all' ? 'Пока никто не сыграл ни одной раздачи.' : 'В этом месяце ещё не играли.'}</p>`;
    }
    return `<section class="sheet osheet tall msheet" role="dialog" aria-modal="true" aria-labelledby="rating-title">
      ${head('rating-title', 'Рейтинг', 'Фишки за кэш-столами: выиграл минус проиграл')}
      <div class="mfixed">${tabs}${months}</div>
      <div class="sbody">
        ${body}
        <p class="note">Здесь ты и те, с кем ты сидел за одним столом. Турнирные фишки не считаются.</p>
      </div>
    </section>`;
  }

  const retry = (action: string) =>
    `<div class="mfail"><p>Не загрузилось</p><button class="cta plain sm" type="button" data-do="${action}">Ещё раз</button></div>`;

  /* ---------- achievements ---------- */

  function medal(code: string, on: boolean, big = false): string {
    return `<span class="medal${on ? ' on' : ''}${big ? ' big' : ''}" aria-hidden="true"><i>${esc(EMBLEM[code] ?? '★')}</i></span>`;
  }

  const dayText = (at: number) => whenText(at, Date.now()).replace(/^(сегодня|вчера) .*$/, '$1');

  function awardsView(): string {
    refresh(() => mine, loadMine);
    const a = mine.data;
    if (!a) {
      return `<section class="sheet osheet tall msheet" role="dialog" aria-modal="true" aria-labelledby="awards-title">
        ${head('awards-title', 'Ачивки', 'Загружаю…')}
        <div class="sbody">${mine.status === 'error' ? retry('m-retry-awards') : '<div class="mskel grid"><i></i><i></i><i></i><i></i></div>'}</div>
      </section>`;
    }
    const groups = awardBoard(a)
      .map(
        (g) => `<div class="sgroup"><p class="lbl">${esc(g.title)}</p><ul class="mawards">${g.cards
          .map(
            (c) => `<li class="${c.earned ? 'got' : ''}">
              ${medal(c.code, !!c.earned)}
              <span><b>${esc(c.title)}</b><small>${esc(c.description)}</small>${c.earned ? `<em>${dayText(c.earned.at)}</em>` : ''}</span>
            </li>`,
          )
          .join('')}</ul></div>`,
      )
      .join('');
    return `<section class="sheet osheet tall msheet" role="dialog" aria-modal="true" aria-labelledby="awards-title">
      ${head('awards-title', 'Ачивки', `Открыто ${a.achievements.length} из ${a.catalogue.length}`)}
      <div class="sbody">
        ${groups}
        <p class="note">Руки засчитываются, только когда карты показаны: по сброшенным картам ачивок нет.</p>
      </div>
    </section>`;
  }

  function showToast(): void {
    if (toastTimer || !queue.length) return;
    const e = queue.shift()!;
    toastEl.innerHTML = `${medal(e.code, true, true)}<span><small>Новая ачивка</small><b>${esc(e.title)}</b><em>${esc(e.description)}</em></span>`;
    toastEl.classList.remove('on');
    void toastEl.offsetWidth;
    toastEl.classList.add('on');
    d.cheer();
    toastTimer = setTimeout(() => {
      toastEl.classList.remove('on');
      toastTimer = setTimeout(() => {
        toastTimer = null;
        showToast();
      }, 400);
    }, TOAST_MS);
  }

  function hideToast(): void {
    queue.length = 0;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = null;
    toastEl.classList.remove('on');
  }

  async function checkAwards(me: string): Promise<void> {
    awardTimer = null;
    const epoch = generation;
    const a = await call('/memory/achievements');
    if (epoch !== generation) return;
    const got = a.ok ? readAwards(a.body) : null;
    if (!got || got.userId !== me) return;
    if (knownFor !== me) {
      known = null;
      knownFor = me;
    }
    const fresh = freshAwards(known, got.achievements);
    known = new Set(got.achievements.map((e) => e.code));
    mine = { status: 'ok', data: got, at: Date.now() };
    awardsOf.set(me, mine);
    queue.push(...fresh);
    showToast();
    if (fresh.length && isMemorySheet(d.sheet())) d.redraw();
  }

  /* ---------- player ---------- */

  function playerView(): string {
    const p = player;
    if (!p) return '';
    const s = stats.get(p.id);
    const a = awardsOf.get(p.id);
    const me = p.id === (d.table()?.you.userId ?? d.me());
    const st = s?.data ?? null;
    const style = st ? playStyle(st) : null;
    const lead = playerFrom ? `<button class="ib sm mback" type="button" data-do="close-sheet" aria-label="Назад">${ICON.prev}</button>` : '';
    let body: string;
    if (!st) body = s?.status === 'error' ? retry('m-retry-player') : '<div class="mskel grid"><i></i><i></i><i></i><i></i></div>';
    else if (st.hands === 0) body = '<p class="note mempty">Раздач пока не было.</p>';
    else {
      body = `<div class="mbig">
          <span><small>Самый крупный банк</small><b>${chipsText(st.biggestPot)}</b></span>
          ${style ? `<span class="mstyle"><small>Стиль</small><b>${esc(style)}</b></span>` : `<span class="mstyle"><small>Стиль</small><b class="dim">виден после 30 раздач</b></span>`}
        </div>
        <ul class="mstats">${statRows(st)
          .map((r) => `<li><b>${r.value}</b><span>${esc(r.label)}</span><small>${esc(r.hint)}</small></li>`)
          .join('')}</ul>`;
    }
    const earned = a?.data?.achievements ?? [];
    const medals = earned.length
      ? `<div class="sgroup"><p class="lbl">Ачивки · ${earned.length}</p><ul class="mrow-medals">${earned
          .map((e) => `<li title="${esc(e.description)}">${medal(e.code, true)}<span>${esc(e.title)}</span></li>`)
          .join('')}</ul></div>`
      : '';
    return `<section class="sheet osheet tall msheet mplayer" data-key="player-${esc(p.id)}" role="dialog" aria-modal="true" aria-labelledby="player-title">
      <i class="grab"></i>
      <div class="shh">${lead}
        <span class="ava mhero">${avatar(p.id, p.name, p.photo)}</span>
        <div><b id="player-title">${esc(p.name)}${me ? ' <em>ты</em>' : ''}</b><span>${st ? `${handsText(st.hands)} за всеми столами` : 'статистика'}</span></div>
        ${closeButton}
      </div>
      <div class="sbody">
        ${body}
        ${medals}
        <p class="note">Статистику видят все. Карты, которые не показывали, нигде не учитываются.</p>
      </div>
    </section>`;
  }

  /** A tap on someone else's avatar while seated aims a throw; the name opens the card. */
  function throwsAt(id: string): boolean {
    const t = d.table();
    return !!t && t.you.seat !== null && t.you.userId !== id;
  }

  function openPlayer(id: string, from: MemorySheet | null): void {
    const t = d.table();
    const seat = t?.seats.find((s) => s?.userId === id);
    if (seat) remember({ id, name: seat.name, photo: seat.photo });
    const member = t?.members.find((m) => m.userId === id);
    if (!people.has(id) && member) remember({ id, name: member.name, photo: null });
    player = people.get(id) ?? { id, name: 'Игрок', photo: null };
    playerFrom = from;
    loadPlayer(id);
    d.openSheet('player');
  }

  /* ---------- hands and sharing ---------- */

  const shareKey = (h: PlayedHand) => `${h.tableId}:${h.id}`;

  function handsView(t: TableView | null): string {
    const list = t ? hands.filter((h) => h.tableId === t.id) : [];
    const names = new Map((t?.members ?? []).map((m) => [m.userId, m.name]));
    const rows = list
      .map((h) => {
        const open = openHand === h.id;
        const share = shares.get(shareKey(h));
        const who = h.winners.map((id) => names.get(id) ?? 'Игрок').join(', ');
        const board = h.board.length ? h.board.map((c) => face(c)).join('') : '<span class="mnob">без флопа</span>';
        let detail = '';
        if (open) {
          detail =
            share?.status === 'ok'
              ? `<pre class="mtext">${esc(share.data.text)}</pre>
                 <div class="arow">
                   <button class="link" type="button" data-do="m-copy" data-hand="${h.id}">Скопировать</button>
                   <button class="cta" type="button" data-do="m-send" data-hand="${h.id}">Отправить в чат</button>
                 </div>`
              : share?.status === 'error'
                ? retry('m-share')
                : '<div class="mskel text"><i></i><i></i><i></i></div>';
        }
        return `<li class="${open ? 'open' : ''}">
          <button class="mhrow" type="button" data-do="m-share" data-hand="${h.id}" aria-expanded="${open}">
            <span class="mno">№${h.id}</span>
            <span class="mboard">${board}</span>
            <span class="mwho"><small>банк ${chipsText(h.pot)}${who ? ` · ${esc(who)}` : ''}</small>${h.net !== null ? `<b class="${netClass(h.net)}">${signed(h.net)}</b>` : ''}</span>
          </button>
          ${detail}
        </li>`;
      })
      .join('');
    return `<section class="sheet osheet tall msheet" role="dialog" aria-modal="true" aria-labelledby="hands-title">
      ${head('hands-title', 'Раздачи и профиль', 'Последние раздачи за этим столом')}
      <div class="sbody">
        ${profile.view(t?.variant === 'omaha')}
        ${rows ? `<ul class="mhands">${rows}</ul>` : '<p class="note mempty">Когда раздача закончится, её можно будет отправить в чат.</p>'}
        <p class="note">В текст попадают только показанные карты. Ты сам выбираешь, в какой чат отправить.</p>
      </div>
    </section>`;
  }

  async function fetchShare(h: PlayedHand, again = true): Promise<void> {
    const epoch = generation;
    const key = shareKey(h);
    shares.set(key, { status: 'loading', data: null, at: 0 });
    d.redraw();
    const a = await call(`/memory/tables/${h.tableId}/hands/${h.id}/share`);
    if (epoch !== generation) return;
    const s = a.ok ? readShare(a.body) : null;
    if (!s && again && !a.ok && a.code === 'not_found') {
      setTimeout(() => { if (epoch === generation) void fetchShare(h, false); }, 1500);
      return;
    }
    shares.set(key, s ? { status: 'ok', data: s, at: Date.now() } : { status: 'error', data: null, at: Date.now() });
    if (!s) d.flash(memoryError(a.ok ? 'server' : a.code));
    d.redraw();
  }

  function send(s: Share): void {
    const app = tg();
    const route = shareRoute(s, { telegram: !!app?.openTelegramLink && app.platform !== 'unknown', native: !!navigator.share });
    if (route.kind === 'link') app!.openTelegramLink!(route.url);
    else if (route.kind === 'native') navigator.share({ text: route.text }).catch(() => {});
    else copy(route.text);
  }

  function copy(text: string): void {
    const done = () => d.flash('Текст раздачи скопирован');
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, () => copyByHand(text));
    else copyByHand(text);
  }

  function copyByHand(text: string): void {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    Object.assign(area.style, { position: 'fixed', opacity: '0' });
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    d.flash(ok ? 'Текст раздачи скопирован' : 'Не получилось скопировать');
  }

  const handOf = (id: string | undefined) => {
    const t = d.table();
    return t ? hands.find((h) => h.tableId === t.id && h.id === Number(id)) : undefined;
  };

  /* ---------- events ---------- */

  d.root.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    const seat = target.closest<HTMLElement>('.ofelt .seat[data-user]');
    if (seat && (target.closest('.tag') || (target.closest('.pod') && !throwsAt(seat.dataset.user!)))) {
      d.haptic.select();
      return openPlayer(seat.dataset.user!, null);
    }
    const el = target.closest<HTMLElement>('[data-do^="m-"]');
    if (!el || (el as HTMLButtonElement).disabled) return;
    const v = el.dataset;
    switch (v.do) {
      case 'm-rating':
        d.haptic.select();
        if (stale(rating)) void loadRating();
        return d.openSheet('rating');
      case 'm-awards':
        d.haptic.select();
        hideToast();
        if (stale(mine)) void loadMine();
        return d.openSheet('awards');
      case 'm-hands': {
        d.haptic.select();
        const t = d.table();
        const latest = t ? hands.find((h) => h.tableId === t.id) : undefined;
        openHand = v.latest !== undefined && latest ? latest.id : null;
        if (latest && openHand !== null && shares.get(shareKey(latest))?.status !== 'ok') void fetchShare(latest);
        return d.openSheet('hands');
      }
      case 'm-player':
        d.haptic.select();
        return openPlayer(v.user!, isMemorySheet(v.from ?? null) ? (v.from as MemorySheet) : null);
      case 'm-tab':
        d.haptic.select();
        tab = v.tab === 'month' ? 'month' : 'all';
        return d.redraw();
      case 'm-month': {
        d.haptic.select();
        const base = rating.data?.month ?? month ?? monthOf(Date.now());
        const next = shiftMonth(base, Number(v.by));
        if (next > monthOf(Date.now())) return;
        month = next;
        return void loadRating();
      }
      case 'm-retry-rating':
        return void loadRating();
      case 'm-retry-awards':
        return void loadMine();
      case 'm-retry-tables':
        return void loadTables();
      case 'm-retry-player':
        if (player) {
          stats.delete(player.id);
          awardsOf.delete(player.id);
          loadPlayer(player.id);
        }
        return;
      case 'm-all-tables':
        d.haptic.select();
        showAll = !showAll;
        return d.redraw();
      case 'm-name':
        d.haptic.select();
        naming = naming === v.id ? null : v.id!;
        title = STANDING_DEFAULT;
        d.redraw();
        return void d.root.querySelector<HTMLInputElement>('[data-mtitle]')?.focus();
      case 'm-stand': {
        const name = cleanTitle(title);
        if (!name) return d.flash(memoryError('bad_title'));
        d.haptic.tap();
        return void setStanding(v.id!, name);
      }
      case 'm-unstand':
        d.haptic.tap();
        return void setStanding(v.id!, null);
      case 'm-reopen':
        d.haptic.tap('medium');
        return void reopen(v.id!);
      case 'm-share': {
        const h = handOf(v.hand) ?? (openHand !== null ? handOf(String(openHand)) : undefined);
        if (!h) return;
        d.haptic.select();
        if (v.hand !== undefined && openHand === h.id) {
          openHand = null;
          return d.redraw();
        }
        openHand = h.id;
        if (shares.get(shareKey(h))?.status !== 'ok') return void fetchShare(h);
        return d.redraw();
      }
      case 'm-send':
      case 'm-copy': {
        const h = handOf(v.hand);
        const s = h && shares.get(shareKey(h));
        if (!s || s.status !== 'ok') return;
        d.haptic.tap();
        return v.do === 'm-send' ? send(s.data) : copy(s.data.text);
      }
    }
  });

  d.root.addEventListener('input', (event) => {
    const el = event.target as HTMLInputElement;
    if (el.dataset.mtitle !== undefined) title = el.value;
  });

  return {
    lobby,
    wins: () => profile.wins(),
    canCreate: () => canCreate && tables.status === 'ok',
    hasTables: () => !!tables.data?.length,
    view(name, t) {
      if (name === 'rating') return ratingView();
      if (name === 'awards') return awardsView();
      if (name === 'player') return playerView();
      return handsView(t);
    },
    needsTable: (name) => name === 'hands',
    back(name) {
      if (name !== 'player' || !playerFrom) return null;
      const from = playerFrom;
      playerFrom = null;
      return from;
    },
    state(t) {
      profile.observe(t);
      const me = t.you.userId;
      if (tableId !== t.id) {
        tableId = t.id;
        lastHand = -1;
      }
      const id = t.lastHand?.id ?? 0;
      if (id === lastHand) return;
      const first = lastHand === -1;
      lastHand = id;
      if (t.lastHand) hands = keepHand(hands, t.id, t.lastHand, me, Date.now());
      if (first && knownFor === me) return;
      if (awardTimer) clearTimeout(awardTimer);
      awardTimer = setTimeout(() => void checkAwards(me), first ? 0 : AWARD_DELAY_MS);
    },
    tiles: () => `
      <button type="button" data-do="m-hands">${ICON.share}Раздачи и профиль</button>
      <button type="button" data-do="m-rating">${ICON.cup}Рейтинг</button>
      <button type="button" data-do="m-awards">${ICON.medal}Ачивки</button>`,
    shareButton(t) {
      if (t.hand || !t.lastHand) return '';
      return `<button class="mquick" type="button" data-do="m-hands" data-latest>${ICON.share}<span>Поделиться</span></button>`;
    },
    reset() {
      if (awardTimer) clearTimeout(awardTimer);
      awardTimer = null;
      tableId = null;
      lastHand = -1;
      openHand = null;
      hideToast();
      generation++;
      tables = idle();
      rating = idle();
      mine = idle();
      people.clear();
      stats.clear();
      awardsOf.clear();
      shares.clear();
      player = null;
      hands = [];
      queue.length = 0;
    },
  };
}
