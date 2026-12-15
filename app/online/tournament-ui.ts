import type { Variant } from '../../src/engine/variants.ts';
import { avatar, esc } from './draw.ts';
import { variantOf, variantPicker } from './modes.ts';
import type { ClientFrame, StandingView, TableView, TournamentView } from './protocol.ts';
import { morph } from './patch.ts';
import type { Sounds } from './sound.ts';
import { chipsText, nameOf, screenOrder } from './state.ts';
import {
  DEFAULT_DRAFT,
  STACKS,
  STRUCTURES,
  anteText,
  blindsText,
  chipPlace,
  clockText,
  draftLevels,
  finishedNow,
  holdBusted,
  levelClock,
  levelRise,
  newBusts,
  nextLevel,
  placeText,
  podium,
  rematchBody,
  standingRows,
  tournamentBody,
  withStacks,
  type Draft,
  type Rise,
  type TournamentBody,
} from './tournament.ts';

export interface TournamentDeps {
  root: HTMLElement;
  felt: HTMLElement;
  sounds: Sounds;
  haptic: { select(): void; tap(style?: 'light' | 'medium'): void };
  buzz: { impact(kind: 'light' | 'medium' | 'heavy' | 'soft'): void; notify(kind: 'success' | 'warning' | 'error'): void };
  skew(): number;
  /** The felt has finished playing the last hand. */
  idle(): boolean;
  /** Makes a table on the server; null when it failed and the user was told why. */
  create(body: { variant: Variant; tournament: TournamentBody }): Promise<string | null>;
  /** The game picked in the lobby, shared with the table form. */
  variant(): Variant;
  /** Opens a table and takes a free seat. */
  enter(tableId: string): void;
  lobby(): void;
  send(frame: ClientFrame): void;
  flash(text: string): void;
  render(): void;
}

export interface TournamentUi {
  lobbySwitch(): string;
  /** The create form when the lobby is on «Турнир», else null. */
  lobbyCard(): string | null;
  /** The table as the felt should draw it now. */
  display(t: TableView | null): TableView | null;
  onState(prev: TableView | null, t: TableView): void;
  sync(t: TableView | null): void;
  title(t: TableView): string;
  acts(t: TableView): string | null;
  sheet(t: TableView): string;
  ticking(t: TableView): boolean;
  tick(now: number): void;
  hasBack(): boolean;
  back(): void;
  reset(): void;
}

interface Hold {
  ids: string[];
  prev: TableView;
  handId: number | null;
  finish: boolean;
}

const CROWN = '<svg class="crown" viewBox="0 0 32 22" aria-hidden="true"><path d="M2 7l7 6 7-11 7 11 7-6-3 14H5z" /></svg>';
const CONFETTI = ['#e2bd72', '#f3eee3', '#57c58d', '#ef5a4f', '#7fb2ff', '#f0d293'];

const calm = matchMedia('(prefers-reduced-motion: reduce)');

const plural = (n: number, one: string, few: string, many: string) => {
  const d = n % 10;
  const dd = n % 100;
  if (d === 1 && dd !== 11) return one;
  if (d >= 2 && d <= 4 && (dd < 12 || dd > 14)) return few;
  return many;
};

const hands = (n: number) => `${n} ${plural(n, 'раздача', 'раздачи', 'раздач')}`;
const players = (n: number) => `${n} ${plural(n, 'игрок', 'игрока', 'игроков')}`;

function spent(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  return m < 60 ? `${m} мин` : `${Math.floor(m / 60)} ч ${m % 60} мин`;
}

const quiet = (text: string, button = '') => `<div class="quietrow"><p>${text}</p>${button}</div>`;

export function mountTournament(deps: TournamentDeps): TournamentUi {
  const { root, felt } = deps;
  const hud = document.createElement('div');
  hud.className = 'otour';
  hud.hidden = true;
  felt.before(hud);
  const layer = document.createElement('div');
  layer.className = 'otlayer';
  layer.hidden = true;
  root.append(layer);
  const fx = document.createElement('div');
  fx.className = 'otfx';
  root.append(fx);

  let mode: 'cash' | 'tour' = 'cash';
  const draft: Draft = { ...DEFAULT_DRAFT };
  let creating = false;
  let hold: Hold | null = null;
  let waitTimer: ReturnType<typeof setTimeout> | null = null;
  let waitedSince = 0;
  let overlay: 'bust' | 'podium' | null = null;
  let celebrate = false;
  let myOut: StandingView | null = null;
  let lookout: { table: string; seat: number } | null = null;
  let wantNext = false;
  let last: TableView | null = null;
  const painted = new Map<HTMLElement, string>();
  const paint = (el: HTMLElement, html: string) => {
    if (painted.get(el) === html) return;
    painted.set(el, html);
    morph(el, html);
  };

  /* ---------- lobby ---------- */

  function lobbySwitch(): string {
    const b = (id: typeof mode, label: string) =>
      `<button type="button" class="${mode === id ? 'on' : ''}" aria-pressed="${mode === id}" data-t="mode" data-mode="${id}">${label}</button>`;
    return `<div class="seg txt omode">${b('cash', 'Стол')}${b('tour', 'Турнир')}</div>`;
  }

  function preview(): string {
    const levels = draftLevels(draft);
    if (!levels.length) return 'Стек — целое число фишек';
    const custom = draft.structure === 'custom';
    const minutes = STRUCTURES.find((s) => s.id === draft.structure)?.minutes;
    const pace = custom
      ? draft.unit === 'min'
        ? `уровень ${draft.length || '…'} мин`
        : `уровень ${draft.length || '…'} ${plural(Number(draft.length) || 0, 'раздача', 'раздачи', 'раздач')}`
      : `уровень ${minutes} мин`;
    return `Блайнды ${levels.slice(0, 3).map(blindsText).join(' → ')} … · ${pace}`;
  }

  function lobbyCard(): string | null {
    if (mode !== 'tour') return null;
    const stacks = STACKS.map((n) => {
      const on = draft.stack === String(n);
      return `<button type="button" class="${on ? 'on' : ''}" aria-pressed="${on}" data-t="stack" data-n="${n}">${chipsText(n)}</button>`;
    }).join('');
    const kinds = [...STRUCTURES.map((s) => [s.id, s.name, `${s.minutes} мин`]), ['custom', 'Свой', 'уровень']]
      .map(([id, name, sub]) => {
        const on = draft.structure === id;
        return `<button type="button" class="${on ? 'on' : ''}" aria-pressed="${on}" data-t="structure" data-id="${id}">${name}<small>${sub}</small></button>`;
      })
      .join('');
    const unit = (id: Draft['unit'], label: string) =>
      `<button type="button" class="${draft.unit === id ? 'on' : ''}" aria-pressed="${draft.unit === id}" data-t="unit" data-unit="${id}">${label}</button>`;
    const custom =
      draft.structure === 'custom'
        ? `<div class="tcustom">
            <label class="fld"><span>Уровень</span><input data-tdraft="length" inputmode="numeric" autocomplete="off" value="${esc(draft.length)}" /></label>
            <div class="seg txt">${unit('min', 'минут')}${unit('hands', 'раздач')}</div>
          </div>`
        : '';
    return `<section class="ocard tcard">
      <p class="lbl">Новый турнир</p>
      <p class="tlead">Всем одинаковый стек, блайнды растут, играем до последнего</p>
      ${variantPicker(deps.variant())}
      <div class="seg txt">${stacks}</div>
      <label class="fld"><span>Стартовый стек</span><input data-tdraft="stack" inputmode="numeric" autocomplete="off" value="${esc(draft.stack)}" /></label>
      <div class="seg txt tkinds">${kinds}</div>
      ${custom}
      <p class="tpreview" data-tour="preview">${esc(preview())}</p>
      <button class="cta wide" type="button" data-t="create" ${creating ? 'disabled' : ''}>${creating ? 'Создаю…' : 'Создать турнир'}</button>
    </section>`;
  }

  async function create(): Promise<void> {
    if (creating) return;
    const r = tournamentBody(draft);
    if ('error' in r) {
      deps.buzz.notify('error');
      return deps.flash(r.error);
    }
    creating = true;
    deps.render();
    const id = await deps.create({ variant: deps.variant(), tournament: r.body });
    creating = false;
    if (id) deps.enter(id);
    else deps.render();
  }

  /* ---------- the state stream ---------- */

  function onState(prev: TableView | null, t: TableView): void {
    last = t;
    const tv = t.tournament;
    if (!tv) return;
    if (hold && (prev?.id !== t.id || (t.hand && t.hand.id !== hold.handId))) release(false);

    const rise = levelRise(prev, t);
    if (rise) band(rise, !!t.hand);

    const busts = newBusts(prev, t);
    const finish = finishedNow(prev, t);
    if ((busts.length || finish) && prev) {
      const mine = busts.find((x) => x.userId === t.you.userId);
      if (mine) {
        myOut = mine;
        const seat = prev.seats.findIndex((s) => s?.userId === mine.userId);
        if (seat >= 0) lookout = { table: t.id, seat };
      }
      hold = hold
        ? { ...hold, ids: [...hold.ids, ...busts.map((x) => x.userId)], finish: hold.finish || finish }
        : { ids: busts.map((x) => x.userId), prev, handId: t.lastHand?.id ?? null, finish };
      wait();
    }
    if (!prev && tv.status === 'finished' && !overlay) overlay = 'podium';

    const next = tv.next;
    if (next && !prev?.tournament?.next) {
      if (wantNext || (prev && next.by === t.you.userId)) {
        wantNext = false;
        deps.buzz.notify('success');
        return deps.enter(next.table);
      }
      if (prev) {
        deps.buzz.notify('success');
        deps.flash(`${nameOf(t, next.by)} собирает новый турнир`);
      }
    }
  }

  function wait(): void {
    if (waitTimer) return;
    waitedSince = performance.now();
    const check = () => {
      waitTimer = null;
      if (!hold) return;
      if (deps.idle() || performance.now() - waitedSince > 15_000) release(true);
      else waitTimer = setTimeout(check, 180);
    };
    waitTimer = setTimeout(check, 180);
  }

  function release(animate: boolean): void {
    if (!hold) return;
    if (waitTimer) clearTimeout(waitTimer);
    waitTimer = null;
    const h = hold;
    const shown = last && last.id === h.prev.id ? holdBusted(h.prev, last, h.ids) : null;
    const ghosts = animate && shown ? h.ids.flatMap((id) => ghostOf(shown, id)) : [];
    hold = null;
    deps.render();
    if (ghosts.length) {
      for (const g of ghosts) g();
      deps.sounds.bust();
      deps.buzz.impact(h.ids.includes(last?.you.userId ?? '') ? 'heavy' : 'medium');
    }
    const after = ghosts.length ? 1100 : 0;
    const tv = last?.tournament;
    if (h.finish && tv?.status === 'finished') {
      setTimeout(() => {
        if (last?.id !== h.prev.id) return;
        overlay = 'podium';
        celebrate = true;
        deps.render();
      }, after);
    } else if (myOut && h.ids.includes(myOut.userId)) {
      setTimeout(() => {
        if (last?.id !== h.prev.id) return;
        overlay = 'bust';
        deps.buzz.notify('error');
        deps.render();
      }, after);
    }
  }

  /* ---------- motion ---------- */

  function rel(r: DOMRect): { x: number; y: number } {
    const o = root.getBoundingClientRect();
    return { x: r.left - o.left + r.width / 2, y: r.top - o.top + r.height / 2 };
  }

  /** A seat that is about to empty: its avatar greys out and sinks, its place floats up. */
  function ghostOf(t: TableView, userId: string): (() => void)[] {
    const seat = t.seats.findIndex((s) => s?.userId === userId);
    if (seat < 0) return [];
    const s = t.seats[seat]!;
    const node = felt.querySelectorAll<HTMLElement>('.seat')[screenOrder(t).indexOf(seat)];
    const pod = node?.querySelector('.pod');
    if (!pod) return [];
    const at = rel(pod.getBoundingClientRect());
    const place = last?.tournament?.standings.find((x) => x.userId === userId)?.place;
    const g = document.createElement('div');
    g.className = 'tghost';
    g.style.cssText = `left:${at.x.toFixed(1)}px;top:${at.y.toFixed(1)}px`;
    g.innerHTML = `<i class="shock"></i><span class="ava">${avatar(s.userId, s.name, s.photo)}</span>${place ? `<b>${placeText(place)}</b>` : ''}`;
    return [
      () => {
        fx.append(g);
        const done = () => g.remove();
        if (calm.matches) return void setTimeout(done, 900);
        g.querySelector('.ava')!.animate(
          [
            { transform: 'scale(1)', filter: 'none', opacity: 1 },
            { transform: 'scale(1.14)', filter: 'grayscale(1) brightness(1.15)', opacity: 1, offset: 0.18 },
            { transform: 'scale(0.96)', filter: 'grayscale(1) brightness(0.6)', opacity: 1, offset: 0.55 },
            { transform: 'scale(0.3) translateY(14px)', filter: 'grayscale(1) brightness(0.4)', opacity: 0 },
          ],
          { duration: 1300, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', fill: 'forwards' },
        );
        g.querySelector('.shock')!.animate(
          [
            { transform: 'scale(0.8)', opacity: 0.9 },
            { transform: 'scale(2.3)', opacity: 0 },
          ],
          { duration: 750, easing: 'ease-out', fill: 'forwards' },
        );
        g.querySelector('b')
          ?.animate(
            [
              { transform: 'translate(-50%, 8px)', opacity: 0 },
              { transform: 'translate(-50%, -16px)', opacity: 1, offset: 0.25 },
              { transform: 'translate(-50%, -20px)', opacity: 1, offset: 0.8 },
              { transform: 'translate(-50%, -30px)', opacity: 0 },
            ],
            { duration: 2000, easing: 'ease-out', fill: 'forwards' },
          )
          .finished.then(done, done);
      },
    ];
  }

  function band(rise: Rise, midHand: boolean): void {
    felt.querySelector('.tband')?.remove();
    const el = document.createElement('div');
    el.className = 'tband';
    const ante = anteText(rise.level);
    const sub = [ante, rise.kind === 'level' && midHand ? 'со следующей раздачи' : ''].filter(Boolean).join(' · ');
    el.innerHTML = `<i class="shine"></i><small>${rise.kind === 'start' ? 'Турнир начался' : 'Блайнды растут'}</small><b>${blindsText(rise.level)}</b>${sub ? `<span>${sub}</span>` : ''}`;
    el.setAttribute('role', 'status');
    felt.append(el);
    deps.sounds.level();
    deps.buzz.impact('medium');
    setTimeout(() => deps.buzz.impact('light'), 140);
    const life = 3000;
    if (calm.matches) return void setTimeout(() => el.remove(), life);
    el.animate(
      [
        { opacity: 0, transform: 'translate(-50%, -50%) scale(0.82)' },
        { opacity: 1, transform: 'translate(-50%, -50%) scale(1.03)', offset: 0.1 },
        { opacity: 1, transform: 'translate(-50%, -50%) scale(1)', offset: 0.16 },
        { opacity: 1, transform: 'translate(-50%, -50%) scale(1)', offset: 0.86 },
        { opacity: 0, transform: 'translate(-50%, -54%) scale(0.98)' },
      ],
      { duration: life, easing: 'cubic-bezier(0.25, 0.8, 0.3, 1)', fill: 'forwards' },
    ).finished.then(
      () => el.remove(),
      () => el.remove(),
    );
    el.querySelector('.shine')!.animate([{ transform: 'translateX(-120%) skewX(-20deg)' }, { transform: 'translateX(220%) skewX(-20deg)' }], {
      duration: 1100,
      delay: 320,
      easing: 'ease-in-out',
      fill: 'both',
    });
  }

  function confetti(from: HTMLElement): void {
    if (calm.matches) return;
    const c = rel(from.getBoundingClientRect());
    for (let i = 0; i < 64; i++) {
      const p = document.createElement('i');
      p.className = 'confetto';
      p.style.cssText = `left:${c.x}px;top:${c.y}px;background:${CONFETTI[i % CONFETTI.length]}`;
      fx.append(p);
      const angle = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.15;
      const dist = 110 + Math.random() * 170;
      const x = Math.cos(angle) * dist;
      const y = Math.sin(angle) * dist;
      const spin = (Math.random() - 0.5) * 900;
      const a = p.animate(
        [
          { transform: 'translate(-50%, -50%) rotate(0deg) scale(0.6)', opacity: 1 },
          { transform: `translate(calc(-50% + ${x.toFixed(0)}px), calc(-50% + ${y.toFixed(0)}px)) rotate(${(spin / 2).toFixed(0)}deg) scale(1)`, opacity: 1, offset: 0.4 },
          { transform: `translate(calc(-50% + ${(x * 1.25).toFixed(0)}px), calc(-50% + ${(y + 260).toFixed(0)}px)) rotate(${spin.toFixed(0)}deg) scale(0.9)`, opacity: 0 },
        ],
        { duration: 1700 + Math.random() * 900, delay: Math.random() * 180, easing: 'cubic-bezier(0.2, 0.7, 0.4, 1)', fill: 'both' },
      );
      a.finished.then(
        () => p.remove(),
        () => p.remove(),
      );
    }
  }

  /* ---------- drawing ---------- */

  function hudView(t: TableView, tv: TournamentView): string {
    if (tv.status === 'registering') {
      const seated = t.seats.filter(Boolean).length;
      const pace = tv.levelMinutes !== null ? `по ${tv.levelMinutes} мин` : `по ${hands(tv.levelHands!)}`;
      return `<div class="tcell"><small>Регистрация</small><b>${chipsText(tv.startingStack)}</b><i>стартовый стек</i></div>
        <div class="tcell tmid"><small>Уровни</small><b>${pace}</b><i>старт ${blindsText(tv.levels[0]!)}</i></div>
        <div class="tcell tend"><small>За столом</small><b>${seated}</b><i>${plural(seated, 'игрок', 'игрока', 'игроков')}</i></div>`;
    }
    const level = tv.levels[tv.level]!;
    const place = chipPlace(t);
    const who = place ? `ты ${place.place}-й` : t.you.seat === null ? 'смотришь' : '';
    return `<div class="tcell"><small>Уровень ${tv.level + 1}</small><b>${blindsText(level)}</b><i>${anteText(level) || 'без анте'}</i></div>
      <div class="tcell tmid"><small data-tour="clock-label"></small><b class="tclock" data-tour="clock"></b><span class="tbar"><i data-tour="bar"></i></span></div>
      <div class="tcell tend"><small>Игроков</small><b>${tv.playersLeft}<span>/${tv.entrants}</span></b><i>${who}</i></div>`;
  }

  function tick(now: number): void {
    const tv = last?.tournament;
    if (!tv || hud.hidden) return;
    const clock = hud.querySelector<HTMLElement>('[data-tour="clock"]');
    if (!clock) return;
    const c = levelClock(tv, deps.skew(), now);
    const up = nextLevel(tv);
    const label = hud.querySelector<HTMLElement>('[data-tour="clock-label"]')!;
    const bar = hud.querySelector<HTMLElement>('[data-tour="bar"]')!;
    let text = '';
    let note = up ? `до ${blindsText(up)}` : '';
    let p = 1;
    if (c.kind === 'time' || c.kind === 'paused') {
      text = clockText(c.left);
      p = 1 - c.left / c.total;
      if (c.kind === 'paused') note = 'пауза';
    } else if (c.kind === 'hands') {
      text = `${c.left} разд.`;
      p = 1 - c.left / c.total;
    } else {
      text = 'финал';
      note = 'последний уровень';
    }
    if (clock.textContent !== text) clock.textContent = text;
    if (label.textContent !== note) label.textContent = note;
    hud.classList.toggle('hurry', c.kind === 'time' && c.left <= 30_000);
    bar.style.transform = `scaleX(${Math.max(0, Math.min(1, p)).toFixed(4)})`;
  }

  function bustView(t: TableView, x: StandingView): string {
    const me = t.members.find((m) => m.userId === x.userId);
    const of = t.tournament!.entrants;
    return `<div class="tscrim"></div>
      <section class="tbust" role="dialog" aria-modal="true" aria-labelledby="tbust-title">
        <span class="ava">${avatar(x.userId, me?.name ?? x.name, x.photo)}</span>
        <p class="tbig"><b>${x.place}</b><small>место</small></p>
        <h3 id="tbust-title">Ты занял ${x.place} место</h3>
        <p>из ${players(of)} · ${hands(x.hands)} в игре</p>
        <button class="cta wide" type="button" data-t="watch">Смотреть дальше</button>
        <button class="link" type="button" data-t="lobby">В лобби</button>
      </section>`;
  }

  function podiumView(t: TableView, tv: TournamentView): string {
    const me = t.you.userId;
    const winner = tv.standings[0];
    const title = !winner ? 'Турнир окончен' : winner.userId === me ? 'Ты победитель!' : `Победитель — ${esc(winner.name)}`;
    const total = t.lastHand?.id ?? 0;
    const meta = [players(tv.entrants), total ? hands(total) : '', tv.startedAt && tv.finishedAt ? spent(tv.finishedAt - tv.startedAt) : '']
      .filter(Boolean)
      .join(' · ');
    const steps = podium(tv.standings)
      .map(
        (x) => `<div class="step p${Math.min(3, x.place)}${x.userId === me ? ' me' : ''}">
          ${x.place === 1 ? CROWN : ''}
          <span class="ava">${avatar(x.userId, x.name, x.photo)}</span>
          <b>${esc(x.name)}</b>
          <span class="block"><i>${x.place}</i></span>
        </div>`,
      )
      .join('');
    const list = tv.standings
      .map((x) => {
        const how = x.bustedAt === null ? `победитель · ${hands(x.hands)}` : `вылет на ${x.handId}-й раздаче`;
        return `<li class="${x.userId === me ? 'me' : ''}"><span class="place">${x.place}</span><span class="ava sm">${avatar(x.userId, x.name, x.photo)}</span><span class="who"><b>${esc(x.name)}${x.userId === me ? ' <em>ты</em>' : ''}</b><small>${how}</small></span></li>`;
      })
      .join('');
    const played = tv.standings.some((x) => x.userId === me);
    const next = tv.next;
    const lead = next && next.by !== me ? `<p class="note">${esc(nameOf(t, next.by))} собирает новый турнир — с теми же блайндами и стеком</p>` : '';
    const again = (played && t.you.isCreator) || next ? `<button class="cta wide" type="button" data-t="again" ${wantNext ? 'disabled' : ''}>${wantNext ? 'Создаю…' : 'Ещё турнир'}</button>` : '';
    return `<div class="tscrim"></div>
      <section class="tpod" role="dialog" aria-modal="true" aria-labelledby="tpod-title">
        <header><small>Турнир окончен</small><h3 id="tpod-title">${title}</h3><p>${meta}</p></header>
        <div class="steps">${steps}</div>
        <ol class="tlist">${list}</ol>
        <div class="tfoot">${lead}${again}
          <div class="arow"><button class="link" type="button" data-t="close">К столу</button><button class="link" type="button" data-t="lobby">В лобби</button></div>
        </div>
      </section>`;
  }

  function sync(t: TableView | null): void {
    const tv = t?.tournament ?? null;
    root.dataset.tour = tv ? (tv.registrationOpen ? 'open' : 'closed') : '';
    hud.hidden = !tv || tv.status === 'finished';
    if (tv && !hud.hidden) paint(hud, hudView(t!, tv));
    if (!hud.hidden) tick(Date.now());
    const view = !t || !tv || hold ? '' : overlay === 'podium' && tv.status === 'finished' ? podiumView(t, tv) : overlay === 'bust' && myOut ? bustView(t, myOut) : '';
    layer.hidden = !view;
    const fresh = painted.get(layer) !== view;
    paint(layer, view);
    if (fresh && view && celebrate && overlay === 'podium') {
      celebrate = false;
      const winner = tv!.standings[0];
      deps.buzz.notify(winner?.userId === t!.you.userId ? 'success' : 'warning');
      if (winner?.userId === t!.you.userId) deps.sounds.fanfare();
      else deps.sounds.win();
      const crown = layer.querySelector<HTMLElement>('.step.p1 .ava');
      if (crown) requestAnimationFrame(() => confetti(crown));
    }
  }

  function title(t: TableView): string {
    const tv = t.tournament!;
    const badge = { registering: 'регистрация', running: t.running ? '' : 'пауза', paused: 'пауза', finished: 'окончен' }[tv.status];
    return `Турнир${badge ? ` <em>${badge}</em>` : ''}`;
  }

  function acts(t: TableView): string | null {
    const tv = t.tournament;
    if (!tv) return null;
    const me = t.you.seat !== null ? t.seats[t.you.seat] : null;
    const seated = t.seats.filter(Boolean).length;
    if (tv.status === 'finished') return quiet('Турнир окончен', `<button class="cta" type="button" data-t="results">Итоги</button>`);
    if (tv.status === 'registering') {
      if (t.you.isCreator) {
        const hint = seated >= 2 ? `За столом ${players(seated)}. Можно начинать` : 'Нужны хотя бы двое за столом';
        return quiet(hint, `<button class="cta" type="button" data-t="start" ${seated >= 2 ? '' : 'disabled'}>Начать турнир</button>`);
      }
      return quiet(me ? 'Ты в турнире. Ждём старта' : 'Садись на свободное место, чтобы играть');
    }
    if (!t.running && !t.hand) {
      return t.you.isCreator ? quiet('Турнир на паузе', `<button class="cta" type="button" data-t="start">Продолжить</button>`) : quiet('Турнир на паузе');
    }
    if (!me) {
      const out = tv.standings.find((x) => x.userId === t.you.userId);
      return quiet(out ? `${placeText(out.place)} · смотришь турнир` : 'Смотришь турнир');
    }
    if (me.sittingOut && !t.you.legal) return quiet('Ты отошёл — ходы делаются сами', `<button class="cta" type="button" data-t="sitin">Вернуться</button>`);
    return null;
  }

  function sheet(t: TableView): string {
    const tv = t.tournament!;
    const control =
      t.you.isCreator && tv.status !== 'finished' && tv.status !== 'registering'
        ? `<div class="optrow">
            <span><b>${t.running ? 'Идёт турнир' : 'Турнир на паузе'}</b><small>${t.running ? 'часы уровня встанут' : 'часы уровня пойдут дальше'}</small></span>
            ${t.running ? '<button class="cta plain sm" type="button" data-t="pause">Пауза</button>' : '<button class="cta sm" type="button" data-t="start">Продолжить</button>'}
          </div>`
        : '';
    const pace = tv.levelMinutes !== null ? `по ${tv.levelMinutes} мин` : `по ${hands(tv.levelHands!)}`;
    const levels = tv.levels
      .map((l, i) => {
        const cls = i === tv.level && tv.status !== 'registering' ? 'on' : i < tv.level ? 'done' : '';
        return `<li class="${cls}"><span>${i + 1}</span><b>${blindsText(l)}</b><small>${anteText(l)}</small></li>`;
      })
      .join('');
    const rows = standingRows(t)
      .map(
        (r) => `<li class="${r.userId === t.you.userId ? 'me' : ''}${r.out ? ' out' : ''}"><span class="place">${r.place}</span><span class="ava sm">${avatar(r.userId, r.name, r.photo)}</span><span class="who"><b>${esc(r.name)}</b><small>${r.out ? `вылет на ${r.out.handId}-й раздаче` : 'в игре'}</small></span><span class="mchips">${r.chips === null ? '' : chipsText(r.chips)}</span></li>`,
      )
      .join('');
    return `<div class="sgroup"><p class="lbl">Турнир · стек ${chipsText(tv.startingStack)} · уровни ${pace}</p>${control}<ol class="tlevels">${levels}</ol></div>
      ${tv.status === 'registering' ? '' : `<div class="sgroup"><p class="lbl">Места · в игре ${tv.playersLeft} из ${tv.entrants}</p><ol class="tlist">${rows}</ol></div>`}`;
  }

  /* ---------- input ---------- */

  async function again(): Promise<void> {
    const t = last;
    const tv = t?.tournament;
    if (!t || !tv || wantNext) return;
    if (tv.next) return deps.enter(tv.next.table);
    wantNext = true;
    deps.render();
    const id = await deps.create({ variant: variantOf(t), tournament: rematchBody(tv) });
    if (!id) {
      wantNext = false;
      return deps.render();
    }
    deps.send({ t: 'rematch', table: id });
  }

  root.addEventListener('click', (event) => {
    const el = (event.target as HTMLElement).closest<HTMLElement>('[data-t]');
    if (!el || (el as HTMLButtonElement).disabled) return;
    const d = el.dataset;
    switch (d.t) {
      case 'mode':
        deps.haptic.select();
        mode = d.mode as typeof mode;
        return deps.render();
      case 'stack':
        deps.haptic.select();
        draft.stack = d.n!;
        return deps.render();
      case 'structure':
        deps.haptic.select();
        draft.structure = d.id as Draft['structure'];
        return deps.render();
      case 'unit':
        deps.haptic.select();
        draft.unit = d.unit as Draft['unit'];
        return deps.render();
      case 'create':
        deps.haptic.tap('medium');
        return void create();
      case 'start':
        deps.haptic.tap('medium');
        return deps.send({ t: 'start' });
      case 'pause':
        deps.haptic.tap();
        return deps.send({ t: 'pause' });
      case 'sitin':
        deps.haptic.tap();
        return deps.send({ t: 'sitIn' });
      case 'watch':
      case 'close':
        deps.haptic.select();
        overlay = null;
        return deps.render();
      case 'results':
        deps.haptic.select();
        overlay = 'podium';
        return deps.render();
      case 'again':
        deps.haptic.tap('medium');
        return void again();
      case 'lobby':
        deps.haptic.select();
        return deps.lobby();
    }
  });

  root.addEventListener('input', (event) => {
    const el = event.target as HTMLInputElement;
    const key = el.dataset.tdraft as 'stack' | 'length' | undefined;
    if (!key) return;
    draft[key] = el.value;
    const p = root.querySelector('[data-tour="preview"]');
    if (p) p.textContent = preview();
    if (key === 'stack') {
      for (const b of root.querySelectorAll<HTMLButtonElement>('[data-t="stack"]')) {
        const on = b.dataset.n === draft.stack;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
      }
    }
  });

  return {
    lobbySwitch,
    lobbyCard,
    display(t) {
      if (!t?.tournament) return t;
      if (hold && t.id === hold.prev.id) return holdBusted(hold.prev, t, hold.ids);
      if (t.tournament.status === 'registering') return withStacks(t);
      return lookout?.table === t.id && t.you.seat === null ? { ...t, you: { ...t.you, lookout: lookout.seat } } : t;
    },
    onState,
    sync,
    title,
    acts,
    sheet,
    ticking: (t) => !!t.tournament && t.tournament.levelEndsAt !== null,
    tick,
    hasBack: () => overlay !== null && !layer.hidden,
    back() {
      overlay = null;
      deps.render();
    },
    reset() {
      if (waitTimer) clearTimeout(waitTimer);
      waitTimer = null;
      hold = null;
      overlay = null;
      celebrate = false;
      myOut = null;
      lookout = null;
      wantNext = false;
      last = null;
      fx.replaceChildren();
      felt.querySelector('.tband')?.remove();
      painted.clear();
    },
  };
}
