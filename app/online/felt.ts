import { winningFives } from './winners.ts';
import type { Sounds } from './sound.ts';
import { avatar, cardParts, esc, stack } from './draw.ts';
import { VARIANT_INFO, bombTag, holeCount, variantOf } from './modes.ts';
import { MAX_SEATS, type TableView } from './protocol.ts';
import { clockOf, rabbitCards, runLines, seatNote } from './rules.ts';
import { runoutGap, type Payout, type Step } from './scene.ts';
import { categoryName, chipsText, nameOf, resultLines, screenOrder, shownPots, signed, statusLine } from './state.ts';

export interface FeltDeps {
  /** The online screen: flying chips and cards are drawn over all of it. */
  root: HTMLElement;
  sounds: Sounds;
  buzz(kind: 'soft' | 'heavy'): void;
  /** My cards in the dock, where my deal lands. */
  hole(): HTMLElement[];
  /** Every player's share at each board, for a runout with all hands face up. */
  odds(hands: string[][], boards: string[][], dead?: string[]): Promise<number[][]>;
  /** A runout started, moved on or ended: the dock follows. */
  staged(): void;
}

export interface Stage {
  handId: number;
  first: string[] | null;
  board: string[];
  shown: number;
  /** Board cards that have landed: the odds follow these, not the card still in the air. */
  seen: number;
  hands: Map<number, string[]>;
  odds: Map<number, number[]> | null;
}

export interface Felt {
  sync(t: TableView, now: number, skew: number): void;
  play(steps: Step[], t: TableView): void;
  stage(): Stage | null;
  /** Nothing is moving on the felt and no runout is being staged. */
  idle(): boolean;
  reset(): void;
  tickStatus(text: string): void;
}

type Point = { x: number; y: number };

/** Seat, then bet spot, in % of the felt; slot 0 is the viewer at the bottom, then clockwise. */
const TALL: [number, number, number, number][] = [
  [50, 90, 50, 72], [12, 77, 27, 67], [8, 54, 23, 60], [11, 30, 25, 38], [31, 11, 37, 25],
  [69, 11, 63, 25], [89, 30, 75, 38], [92, 54, 77, 60], [88, 77, 73, 67],
];
// Leave the whole board row clear. Side bets sit below the suits, above the bottom bets.
const COMPACT: typeof TALL = [
  [50, 89, 50, 74], [12, 77, 32, 69], [8, 54, 26, 62], [11, 30, 30, 33], [31, 11, 37, 25],
  [69, 11, 63, 25], [89, 30, 70, 33], [92, 54, 74, 62], [88, 77, 68, 69],
];
const WIDE: [number, number, number, number][] = [
  [50, 87, 50, 69], [23, 84, 31, 66], [8, 59, 20, 56], [12, 24, 24, 36], [33, 10, 38, 29],
  [67, 10, 62, 29], [88, 24, 76, 36], [92, 59, 80, 56], [77, 84, 69, 66],
];

// On a short, narrow felt leave room for the chat and sit-out buttons in the corners.
const SHORT: typeof WIDE = [
  [50, 87, 50, 69], [27, 84, 31, 66], [8, 59, 20, 56], [12, 24, 24, 33], [33, 10, 41, 25],
  [67, 10, 59, 25], [88, 24, 76, 33], [92, 59, 80, 56], [73, 84, 69, 66],
];

const PACE = { deal: 460, dealGap: 115, chip: 480, collect: 560, board: 560, flip: 480, payout: 720, bomb: 1500 };
/** Slower turn and river, with pauses fitted to the actual deadline. */
const RUNOUT = { board: 650, flip: 620 };
/** Two boards and two payouts have to fit in the same pause. */
const TWICE = { board: 300, flip: 240, payout: 520 };
const EASE = 'cubic-bezier(0.25, 0.8, 0.3, 1)';
const RING = 2 * Math.PI * 30;
const GOLD = '#e2bd72';
const HURRY = '#ef5a4f';

const calm = matchMedia('(prefers-reduced-motion: reduce)');

const CARD = '<span class="cw"><span class="c3"><span class="pc blank"></span><i class="cb"></i></span></span>';

const BACK = '<span class="cw"><span class="c3"><i class="cb"></i></span></span>';

const SEAT = `
  <button class="sit" type="button" data-do="sit"><i>+</i><small>сесть</small></button>
  <div class="pod">
    <svg class="ring" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="30" /></svg>
    <span class="ava"></span>
    <span class="hold" data-n="2"><span class="tilt">${CARD}</span><span class="tilt">${CARD}</span></span>
    <b class="odds"></b>
  </div>
  <div class="tag"><b class="nm"></b><span class="ck"></span></div>
  <em class="note"></em>
  <strong class="delta"></strong>`;

/** Puts a card in a flippable slot, touching the DOM only for what changed. */
export function setCard(c3: HTMLElement, code: string | null, up: boolean): void {
  const pc = c3.firstElementChild as HTMLElement;
  const key = code ?? '';
  const fresh = c3.dataset.code !== key;
  if (fresh) {
    c3.dataset.code = key;
    if (code) {
      const p = cardParts(code);
      pc.className = `pc ${p.suit}`;
      pc.dataset.r = p.rank;
      pc.dataset.s = p.glyph;
      pc.setAttribute('aria-label', p.label);
      pc.setAttribute('role', 'img');
    } else {
      pc.className = 'pc blank';
      delete pc.dataset.r;
      delete pc.dataset.s;
      pc.removeAttribute('aria-label');
      pc.removeAttribute('role');
    }
  }
  const face = up && !!code;
  if (fresh && c3.classList.contains('up') !== face) {
    c3.style.transition = 'none';
    c3.classList.toggle('up', face);
    void c3.offsetWidth;
    c3.style.transition = '';
  } else c3.classList.toggle('up', face);
}

export function mountFelt(el: HTMLElement, deps: FeltDeps): Felt {
  el.innerHTML = `
    <div class="oval" aria-hidden="true"><i class="inlay"></i><b class="brand"></b></div>
    <div class="dim" aria-hidden="true"></div>
    <div class="mid">
      <b class="rare"></b>
      <p class="btag"></p>
      <div class="pot"><span class="stack"></span><span class="potnum"></span></div>
      <div class="board" data-run="1">${'<span class="slot"><span class="c3"><span class="pc blank"></span><i class="cb"></i></span></span>'.repeat(5)}</div>
      <div class="board b2" data-run="2">${'<span class="slot"><span class="c3"><span class="pc blank"></span><i class="cb"></i></span></span>'.repeat(5)}</div>
      <p class="status" aria-live="polite"></p>
      <ul class="wins"></ul>
    </div>
    <i class="deck" aria-hidden="true"></i>
    ${'<div class="bet"><span class="bw"><span class="stack"></span><b></b></span></div>'.repeat(MAX_SEATS)}
    ${`<div class="seat">${SEAT}</div>`.repeat(MAX_SEATS)}
    <i class="dealer" aria-label="дилер">D</i>`;

  const q = <T extends HTMLElement = HTMLElement>(sel: string, from: ParentNode = el) => from.querySelector<T>(sel)!;
  const fx = document.createElement('div');
  fx.className = 'ofx';
  deps.root.append(fx);

  const seats = [...el.querySelectorAll<HTMLElement>('.seat')];
  const bets = [...el.querySelectorAll<HTMLElement>('.bet')];
  const midEl = q('.mid');
  const slots = [...el.querySelectorAll<HTMLElement>('.board:not(.b2) .slot')];
  const slots2 = [...el.querySelectorAll<HTMLElement>('.board.b2 .slot')];
  const potEl = q('.pot');
  const potStack = q('.pot .stack');
  const potNum = q('.potnum');
  const statusEl = q('.status');
  const winsEl = q('.wins');
  const deckEl = q('.deck');
  const dealerEl = q('.dealer');
  const brandEl = q('.brand');
  const btagEl = q('.btag');

  const cache = new WeakMap<Element, string>();
  const put = (node: Element, html: string) => {
    if (cache.get(node) === html) return;
    cache.set(node, html);
    node.innerHTML = html;
  };
  const text = (node: Element, s: string) => {
    if (node.textContent !== s) node.textContent = s;
  };
  const show = (node: HTMLElement, on: boolean) => {
    if (node.hidden === on) node.hidden = !on;
  };
  const classes = (node: Element, value: string) => {
    if (node.className !== value) node.className = value;
  };

  let positions: typeof TALL | undefined;
  let order: number[] = [];
  let last: TableView | null = null;
  let lastSkew = 0;
  let turnKey = '';
  let ring: Animation | null = null;
  let busyUntil = 0;
  let stage: Stage | null = null;
  let stageTimers: ReturnType<typeof setTimeout>[] = [];
  const running = new Set<Animation>();
  const later = new Set<ReturnType<typeof setTimeout>>();

  /* ---------- layout ---------- */

  function layout(): void {
    const w = el.clientWidth;
    const h = el.clientHeight;
    // The raise panel shortens the felt without adding space beside the board.
    const wide = w > h * 1.15;
    const next = w <= 520 ? (wide ? SHORT : COMPACT) : (wide ? WIDE : TALL);
    el.classList.toggle('tight-bets', next === WIDE && w < 740);
    if (next === positions) return placeDealer();
    positions = next;
    el.dataset.shape = wide ? 'wide' : 'tall';
    el.classList.toggle('compact', w <= 520);
    positions.forEach(([sx, sy, bx, by], at) => {
      seats[at]!.style.cssText = `--x:${sx}%;--y:${sy}%`;
      seats[at]!.dataset.side = sx > 55 ? 'r' : 'l';
      bets[at]!.style.cssText = `--x:${bx}%;--y:${by}%`;
    });
    placeDealer();
  }

  let buttonPoint: Point | null = null;
  function placeDealer(): void {
    const button = last?.hand?.button ?? -1;
    const at = order.indexOf(button);
    if (at < 0) {
      buttonPoint = null;
      dealerEl.classList.remove('on');
      return;
    }
    const [sx, sy] = positions![at]!;
    const w = el.clientWidth;
    const h = el.clientHeight;
    const x = sx * w / 100 + (sx <= 50 ? 1 : -1) * (positions === COMPACT ? 32 : 43);
    const y = sy * h / 100 - (positions === COMPACT ? 37 : 44);
    // Use the destination, even while the button is sliding from its previous seat.
    const origin = centre(el);
    buttonPoint = { x: origin.x - w / 2 + x, y: origin.y - h / 2 + y };
    dealerEl.style.transition = dealerEl.classList.contains('on') ? '' : 'opacity 0.3s';
    dealerEl.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    dealerEl.classList.add('on');
  }

  new ResizeObserver(() => layout()).observe(el);

  /* ---------- drawing the state ---------- */

  function sync(t: TableView, now: number, skew: number): void {
    last = t;
    lastSkew = skew;
    order = screenOrder(t);
    if (!positions) layout();
    const h = t.hand;
    const lastHand = t.lastHand;
    if (stage && (h || lastHand?.id !== stage.handId)) {
      stageTimers.forEach(clearTimeout);
      stageTimers = [];
      stage = null;
    }
    const staged = stage && lastHand?.id === stage.handId ? stage : null;
    const result = h === null && lastHand !== null && !staged;
    const fives = result ? winningFives(lastHand!, variantOf(t)) : [];
    const handName = (id: string, category: number, run = 0) =>
      fives.some(f => f.userId === id && f.run === run && f.effect === 'royal') ? 'роял-флеш' : categoryName(category);
    const mark = (node: HTMLElement, code: string | null, owner?: string, run?: number) => {
      const five = code && fives.find(f => (owner === undefined || owner === f.userId) && (run === undefined || f.run === run) && f.cards.includes(code));
      node.classList.toggle('winning', !!five);
      node.dataset.effect = five ? five.effect : '';
    };
    const seatedMe = t.you.seat !== null;
    const cards = holeCount(t);
    el.dataset.variant = variantOf(t);
    text(brandEl, VARIANT_INFO[variantOf(t)].felt);
    text(btagEl, bombTag(t));

    order.forEach((seat, at) => {
      const node = seats[at]!;
      const s = t.seats[seat];
      const sit = q<HTMLButtonElement>('.sit', node);
      if (!s) {
        delete node.dataset.user;
        classes(node, `seat empty${seatedMe ? ' quiet' : ''}`);
        sit.dataset.seat = String(seat);
        sit.setAttribute('aria-label', `Сесть на место ${seat + 1}`);
        sit.tabIndex = seatedMe ? -1 : 0;
        return;
      }
      node.dataset.user = s.userId;
      const me = seat === t.you.seat;
      const shownCards = (staged ? staged.hands.get(seat) : undefined) ?? (result || staged ? lastHand?.shown[s.userId]?.cards : undefined);
      const won = result && lastHand!.pots.some((p) => p.winners.includes(s.userId));
      const turn = !!h && h.toActSeat === seat;
      classes(
        node,
        [
          'seat',
          me && 'me',
          turn && 'turn',
          turn && h.timeBank && 'bank',
          s.inHand && s.folded && !result && 'folded',
          (s.sittingOut || !s.online) && 'away',
          won && 'won',
          staged?.hands.has(seat) && 'inv',
          (at === 4 || at === 5) && 'top-row',
          shownCards && 'shown',
        ]
          .filter(Boolean)
          .join(' '),
      );
      put(q('.ava', node), avatar(s.userId, s.name, s.photo, s.portrait));
      const hold = q('.hold', node);
      if (hold.childElementCount !== cards) {
        hold.innerHTML = `<span class="tilt">${CARD}</span>`.repeat(cards);
        hold.dataset.n = String(cards);
      }
      const holding = !me && ((!!h && s.inHand && !s.folded) || !!shownCards);
      show(hold, holding);
      hold.querySelectorAll<HTMLElement>('.c3').forEach((c3, k) => {
        setCard(c3, shownCards?.[k] ?? null, !!shownCards);
        mark(c3, holding ? shownCards?.[k] ?? null : null, s.userId);
      });
      text(q('.nm', node), s.name);
      text(q('.ck', node), (s.allIn && h) || staged?.hands.has(seat) ? 'олл-ин' : chipsText(s.chips));
      const shown = result ? lastHand!.shown[s.userId] : undefined;
      const winning = fives.find(f => f.userId === s.userId);
      const note = winning ? handName(s.userId, winning.category, winning.run)
        : shown && shown.category !== null && !lastHand?.runs ? categoryName(shown.category)
        : s.inHand && s.folded && h ? 'пас' : seatNote(t, seat);
      text(q('.note', node), note);
      const odds = staged?.odds?.get(staged.seen)?.[[...staged.hands.keys()].indexOf(seat)];
      const oddsEl = q('.odds', node);
      const values = staged?.odds?.get(staged.seen);
      oddsEl.classList.toggle('leader', odds !== undefined && !!values && odds === Math.max(...values));
      oddsEl.style.setProperty('--chance', (odds ?? 0) * 100 + '%');
      text(oddsEl, staged?.hands.has(seat) ? (odds === undefined ? '··' : `${Math.round(odds * 100)}%`) : '');
      const delta = result ? (lastHand!.delta[s.userId] ?? 0) : 0;
      const deltaEl = q('.delta', node);
      text(deltaEl, delta ? signed(delta) : '');
      classes(deltaEl, `delta${delta > 0 ? ' up' : delta < 0 ? ' down' : ''}`);
    });

    order.forEach((seat, at) => {
      const node = bets[at]!;
      const s = t.seats[seat];
      const amount = h && s ? s.bet : 0;
      node.classList.toggle('on', amount > 0);
      if (amount > 0) {
        put(q('.stack', node), stack(amount));
        text(q('b', node), chipsText(amount));
      }
    });

    const board = staged ? staged.board.slice(0, staged.shown) : (h?.board ?? lastHand?.board ?? []);
    const runs = result ? lastHand!.runs : null;
    const rabbit = result ? rabbitCards(t) : null;
    const lay = (row: HTMLElement[], cards: string[], ghost: string[] | null) =>
      row.forEach((slot, i) => {
        const code = cards[i] ?? ghost?.[i - cards.length] ?? null;
        slot.classList.toggle('on', !!code);
        slot.classList.toggle('rabbit', !!code && i >= cards.length);
        const c3 = slot.firstElementChild as HTMLElement;
        setCard(c3, code, true);
        mark(c3, code, undefined, row === slots ? 0 : 1);
      });
    lay(slots, staged?.first ?? (runs ? runs[0]!.board : board), rabbit);
    lay(slots2, staged?.first ? board : runs?.[1]?.board ?? [], null);
    midEl.classList.toggle('twice', !!runs || !!staged?.first);

    if (h) {
      const bet = t.seats.reduce((sum, s) => sum + (s?.bet ?? 0), 0);
      put(potStack, stack(h.pot - bet));
      const side = shownPots(h, t.seats);
      put(
        potNum,
        side.length
          ? side.map((p, i) => `<span${i ? ' class="side"' : ''}><small>${i ? 'побочный' : 'банк'}</small>${chipsText(p.amount)}</span>`).join('')
          : `<span><small>банк</small>${chipsText(h.pot)}</span>`,
      );
    } else if (staged) {
      const total = lastHand!.pots.reduce((sum, p) => sum + p.amount, 0);
      put(potStack, stack(total));
      put(potNum, `<span><small>банк</small>${chipsText(total)}</span>`);
    } else {
      put(potStack, '');
      put(potNum, '');
    }
    potEl.classList.toggle('on', (!!h && h.pot > 0) || !!staged);

    put(
      winsEl,
      runs
        ? runLines(lastHand)
            .map((r) => {
              const who = r.winners.map((id) => esc(id === t.you.userId ? 'Ты' : nameOf(t, id)));
              const verb = who.length > 1 ? 'делят' : who[0] === 'Ты' ? 'забираешь' : 'забирает';
              return `<li><i>${r.run + 1}</i><b>${who.join(' и ')}</b> ${verb} ${chipsText(r.amount)}</li>`;
            })
            .join('')
        : result
        ? resultLines(t)
            .map((r) => {
              const who = r.winners.map((id) => esc(id === t.you.userId ? 'Ты' : nameOf(t, id)));
              const names = who.length > 1 ? `${who.slice(0, -1).join(', ')} и ${who.at(-1)}` : who[0];
              const verb = who.length > 1 ? 'делят' : who[0] === 'Ты' ? 'забираешь' : 'забирает';
              const what = r.category !== null ? ` · ${handName(r.winners[0]!, r.category)}` : '';
              return `<li${r.main ? '' : ' class="side"'}><b>${names}</b> ${verb} ${r.main ? '' : 'побочный '}${chipsText(r.amount)}${what}</li>`;
            })
            .join('')
        : '',
    );
    const rare = fives.find(f => f.effect === 'royal') ?? fives.find(f => f.effect);
    const names = { quads: '◆ ◆ ◆ ◆   КАРЕ', 'straight-flush': '✦ СТРИТ-ФЛЕШ ✦', royal: '♛ РОЯЛ-ФЛЕШ ♛' };
    const banner = q('.rare');
    banner.dataset.effect = rare?.effect ?? '';
    text(banner, rare?.effect ? names[rare.effect] : '');
    const allInTitle = lastHand?.runs ? 'ОЛЛ-ИН · доска ' + (staged?.first ? 2 : 1) : 'ОЛЛ-ИН · доля при вскрытии';
    text(statusEl, staged ? allInTitle : statusLine(t, now, skew));

    el.classList.toggle('showdown', !!staged || (result && !!Object.keys(lastHand!.shown).length));
    el.classList.toggle('live', !!h);
    el.classList.toggle('allin', !!staged);
    deps.root.classList.toggle('allin', !!staged);
    placeDealer();
    syncRing(t, now, skew);
  }

  /** The 30 s ring runs gold into red; the time bank after it is a second ring, gold all the way. */
  function syncRing(t: TableView, now: number, skew: number): void {
    const h = t.hand;
    const clock = clockOf(t, skew, now);
    const key = h && clock && clock.phase !== 'vote' ? `${h.id}:${h.toActSeat}:${h.deadline}:${clock.phase}:${order.indexOf(h.toActSeat!)}` : '';
    if (key === turnKey) return;
    turnKey = key;
    ring?.cancel();
    ring = null;
    if (!key) return;
    const at = order.indexOf(h!.toActSeat!);
    const circle = q('.ring circle', seats[at]!) as unknown as SVGCircleElement;
    circle.style.strokeDasharray = `${RING}`;
    const frames =
      clock!.phase === 'bank'
        ? [
            { strokeDashoffset: 0, stroke: GOLD },
            { strokeDashoffset: -RING, stroke: GOLD },
          ]
        : [
            { strokeDashoffset: 0, stroke: GOLD, offset: 0 },
            { stroke: GOLD, offset: 0.72 },
            { stroke: HURRY, offset: 0.8 },
            { strokeDashoffset: -RING, stroke: HURRY, offset: 1 },
          ];
    ring = circle.animate(frames, { duration: clock!.total, fill: 'forwards', easing: 'linear' });
    ring.currentTime = clock!.total - clock!.left;
  }

  /* ---------- motion ---------- */

  function centre(node: Element): Point {
    const r = node.getBoundingClientRect();
    const o = deps.root.getBoundingClientRect();
    return { x: r.left - o.left + r.width / 2, y: r.top - o.top + r.height / 2 };
  }

  function track(a: Animation): Animation {
    running.add(a);
    a.finished.then(
      () => running.delete(a),
      () => running.delete(a),
    );
    return a;
  }

  function after(ms: number, fn: () => void): void {
    const id = setTimeout(() => {
      later.delete(id);
      fn();
    }, Math.max(0, ms));
    later.add(id);
  }

  /** Moves a node that already stands in its place in from `from`, as if it had flown there. */
  function flyIn(node: HTMLElement, from: Point, delay: number, duration: number, o: { rotate?: number; scale?: number; fade?: boolean } = {}): void {
    const to = centre(node);
    const start = `translate(${(from.x - to.x).toFixed(1)}px, ${(from.y - to.y).toFixed(1)}px) rotate(${o.rotate ?? 0}deg) scale(${o.scale ?? 1})`;
    track(
      node.animate(
        [
          { transform: start, opacity: o.fade ? 0 : 1 },
          { transform: 'none', opacity: 1 },
        ],
        { duration, delay, easing: EASE, fill: 'backwards' },
      ),
    );
  }

  /** A short-lived picture that flies from one point to another and is gone. */
  function sprite(html: string, cls: string, from: Point, to: Point, delay: number, duration: number, o: { fadeOut?: boolean; rotate?: number } = {}): void {
    const s = document.createElement('div');
    s.className = `sprite ${cls}`;
    s.innerHTML = html;
    fx.append(s);
    const at = (p: Point, r = 0) => `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) translate(-50%, -50%) rotate(${r}deg)`;
    const a = track(
      s.animate(
        [
          { transform: at(from), opacity: 1 },
          { transform: at(to, o.rotate ?? 0), opacity: 1, offset: 0.8 },
          { transform: at(to, o.rotate ?? 0), opacity: o.fadeOut ? 0 : 1 },
        ],
        { duration, delay, easing: EASE, fill: 'both' },
      ),
    );
    a.finished.then(
      () => s.remove(),
      () => s.remove(),
    );
  }

  function flip(c3: HTMLElement, delay: number, duration = PACE.flip): void {
    track(c3.animate([{ transform: 'rotateY(180deg)' }, { transform: 'rotateY(0deg)' }], { duration, delay, easing: EASE, fill: 'backwards' }));
  }

  function pulse(node: HTMLElement, delay: number): void {
    track(node.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.12)' }, { transform: 'scale(1)' }], { duration: 420, delay, easing: 'ease-out' }));
  }

  function rise(node: HTMLElement, delay: number): void {
    track(
      node.animate(
        [
          { opacity: 0, transform: 'translateY(10px) scale(0.7)' },
          { opacity: 1, transform: 'none' },
        ],
        { duration: 520, delay, easing: EASE, fill: 'backwards' },
      ),
    );
  }

  /** «Бомб-пот» flares over the pot while everyone's chips fly in. */
  function bombBanner(at: number): void {
    const b = document.createElement('div');
    b.className = 'sprite boom';
    b.innerHTML = '<b>Бомб-пот</b><small>сразу флоп</small>';
    fx.append(b);
    const { x, y } = centre(potEl);
    const place = (scale: number) => `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%) scale(${scale})`;
    const a = track(
      b.animate(
        [
          { transform: place(0.6), opacity: 0 },
          { transform: place(1.08), opacity: 1, offset: 0.18 },
          { transform: place(1), opacity: 1, offset: 0.7 },
          { transform: place(1.04), opacity: 0 },
        ],
        { duration: PACE.bomb, delay: at, easing: 'ease-out', fill: 'both' },
      ),
    );
    a.finished.then(
      () => b.remove(),
      () => b.remove(),
    );
  }

  const seatNode = (seat: number) => seats[order.indexOf(seat)];
  const podOf = (seat: number) => q('.pod', seatNode(seat)!);
  const betOf = (seat: number) => bets[order.indexOf(seat)]!;

  function play(steps: Step[], t: TableView): void {
    if (!steps.length) return;
    if (steps.some((s) => s.kind === 'deal')) finishStage();
    if (calm.matches) {
      for (const s of steps) if (s.kind === 'runout' || s.kind === 'twice') runout(s, t, [], 0);
      return;
    }
    const now = performance.now();
    const base = Math.min(Math.max(now, busyUntil), now + 700) - now;
    let at = base;
    const deck = centre(deckEl);
    const pot = centre(potEl);
    const mine = t.you.seat;
    let rest: Step[] = [];

    for (let i = 0; i < steps.length; i++) {
      const s = steps[i]!;
      switch (s.kind) {
        case 'bomb': {
          s.seats.forEach((seat, k) => {
            const node = seatNode(seat);
            if (node) sprite(stack(s.amount, 2), 'chips', centre(q('.pod', node)), pot, at + 260 + k * 45, PACE.collect, { fadeOut: true });
          });
          const land = at + 260 + PACE.collect * 0.8 + s.seats.length * 45;
          bombBanner(at);
          after(at, () => deps.buzz('heavy'));
          after(land, deps.sounds.chip);
          rise(potEl, land);
          pulse(potEl, land + 520);
          at += PACE.bomb;
          break;
        }
        case 'deal': {
          const n = s.seats.length;
          const rounds = holeCount(t);
          const gap = rounds > 2 ? 72 : PACE.dealGap;
          const tilt = (round: number) => 14 - (28 * round) / (rounds - 1);
          for (let round = 0; round < rounds; round++) {
            s.seats.forEach((seat, k) => {
              const delay = at + (round * n + k) * gap;
              const target = seat === mine ? deps.hole()[round] : seatNode(seat)?.querySelectorAll<HTMLElement>('.cw')[round];
              if (!target) return;
              flyIn(target, buttonPoint ?? deck, delay, PACE.deal, { fade: true, rotate: tilt(round), scale: seat === mine ? 0.55 : 0.9 });
              after(delay, deps.sounds.deal);
            });
          }
          at += (rounds * n - 1) * gap + PACE.deal;
          break;
        }
        case 'bet': {
          const node = betOf(s.seat);
          const from = centre(podOf(s.seat));
          const fresh = !last || (last.seats[s.seat]?.bet ?? 0) === s.amount;
          if (fresh) flyIn(q('.bw', node), from, at, PACE.chip, { scale: 0.6 });
          else sprite(stack(s.amount, 2), 'chips', from, centre(node), at, PACE.chip, { fadeOut: true });
          after(at + PACE.chip * 0.8, () => {
            deps.sounds.chip();
            if (s.seat === mine) deps.buzz('soft');
          });
          at += 110;
          if (steps[i + 1]?.kind !== 'bet') at += PACE.chip - 110;
          break;
        }
        case 'fold': {
          const pod = podOf(s.seat);
          sprite(BACK.repeat(holeCount(t)), 'muck', centre(pod), deck, at, 520, { fadeOut: true, rotate: 40 });
          break;
        }
        case 'collect': {
          s.bets.forEach((b, k) => {
            const from = centre(betOf(b.seat));
            sprite(stack(b.amount, 2), 'chips', from, pot, at + k * 50, PACE.collect, { fadeOut: true });
          });
          after(at + PACE.collect * 0.8, deps.sounds.chip);
          pulse(potEl, at + PACE.collect * 0.85);
          at += PACE.collect + s.bets.length * 50;
          break;
        }
        case 'board': {
          at = dealBoard(s.from, s.cards.length, deck, at);
          break;
        }
        case 'reveal': {
          for (const seat of s.seats) {
            if (seat === mine) continue;
            seatNode(seat)
              ?.querySelectorAll<HTMLElement>('.c3')
              .forEach((c3) => flip(c3, at));
          }
          after(at, deps.sounds.flip);
          at += PACE.flip;
          break;
        }
        case 'twice':
        case 'runout': {
          rest = steps.slice(i + 1);
          runout(s, t, rest, Math.min(at, 500));
          i = steps.length;
          break;
        }
        case 'payout':
          at = payout(s.pots, t, pot, at);
          break;
      }
    }
    busyUntil = now + at;
  }

  function dealBoard(from: number, count: number, deck: Point, at: number, pace: { board: number; flip: number } = PACE, row = slots): number {
    if (from === 0 && count >= 3) {
      [-10, 0, 10].forEach((rotate, k) => flyIn(row[k]!, { x: deck.x + (k - 1) * 8, y: deck.y }, at, pace.board, { rotate, fade: true }));
      after(at, deps.sounds.deal);
      at += pace.board + 140;
      from = 3;
      count -= 3;
    }
    for (let k = 0; k < count; k++) {
      const slot = row[from + k]!;
      flyIn(slot, deck, at, pace.board, { fade: true });
      flip(slot.firstElementChild as HTMLElement, at + pace.board * 0.7, pace.flip);
      after(at, deps.sounds.deal);
      after(at + pace.board * 0.7, deps.sounds.flip);
      at += pace.board + pace.flip;
    }
    return at;
  }

  function payout(pots: Payout[][], t: TableView, pot: Point, at: number, o: { pace?: number; last?: boolean } = {}): number {
    const pace = o.pace ?? PACE.payout;
    const mine = t.you.seat;
    let mineWon = false;
    pots.forEach((p) => {
      p.forEach((w) => {
        const node = seatNode(w.seat);
        if (!node) return;
        sprite(stack(w.amount, 2), 'chips', pot, centre(q('.pod', node)), at, pace, { fadeOut: true });
        if (w.seat === mine) mineWon = true;
      });
      at += 260;
    });
    const land = at + pace - 260;
    after(land - 120, deps.sounds.chip);
    if (o.last === false) return land;
    if (mineWon) after(land, deps.sounds.win);
    for (const node of seats) if (node.querySelector('.delta')!.textContent) rise(q('.delta', node), land);
    rise(winsEl, land - 200);
    return land;
  }

  /* ---------- all in ---------- */

  function runout(s: Extract<Step, { kind: 'runout' | 'twice' }>, t: TableView, rest: Step[], at: number): void {
    finishStage();
    const result = t.lastHand!;
    const hands = s.kind === 'runout' ? s.hands : t.seats.flatMap((p, seat) => {
      const shown = p && result.shown[p.userId];
      return shown ? [{ seat, cards: shown.cards }] : [];
    });
    if (hands.length < 2 || hands.length !== Object.keys(result.shown).length || hands.some(h => h.cards.length !== holeCount(t))) return;
    const runs = s.kind === 'twice' ? s.runs : [{ board: s.board, pots: rest.find(step => step.kind === 'payout')?.pots ?? [] }];
    const pace = s.kind === 'twice' ? TWICE : { ...RUNOUT, payout: PACE.payout };
    const streets: { from: number; next: number; duration: number }[] = [];
    for (let from = s.from; from < 5;) {
      const next = from === 0 ? 3 : from + 1;
      streets.push({ from, next, duration: pace.board + (from === 0 ? 140 : pace.flip) });
      from = next;
    }
    const dealing = streets.reduce((sum, street) => sum + street.duration, 0);
    const payments = runs.map(run => pace.payout + Math.max(0, run.pots.length - 1) * 260);
    const remaining = t.nextHandAt === null ? 10000 : t.nextHandAt + lastSkew - Date.now();
    const gap = runoutGap(remaining - at, dealing * runs.length, (streets.length + 1) * runs.length - 1,
      payments.reduce((sum, ms) => sum + ms, 0));
    if (gap === null) return;

    const redraw = () => {
      if (last) sync(last, Date.now(), lastSkew);
      deps.staged();
    };
    const cue = (ms: number, fn: () => void) => stageTimers.push(setTimeout(fn, ms));
    const staged: Stage = { handId: result.id, first: null, board: runs[0]!.board, shown: s.from, seen: s.from,
      hands: new Map(hands.map(h => [h.seat, h.cards])), odds: null };
    stage = staged;
    cue(at, () => {
      if (calm.matches) return;
      deps.buzz('heavy');
      for (const seat of staged.hands.keys()) pulse(q('.ava', seatNode(seat)!), 0);
    });

    let when = at;
    runs.forEach((run, index) => {
      const row = index === 0 ? slots : slots2;
      const lengths = [s.from, ...streets.map(street => street.next)];
      // The first run's non-shared cards are dead only for the second run.
      const dead = index === 0 ? [] : runs[0]!.board.slice(s.from);
      let odds: Stage['odds'] = null;
      void deps.odds(hands.map(h => h.cards), lengths.map(n => run.board.slice(0, n)), dead).then(all => {
        odds = new Map(all.map((o, k) => [lengths[k]!, o]));
        if (stage !== staged || staged.board !== run.board) return;
        staged.odds = odds;
        redraw();
      });
      if (index === 0) redraw();
      else cue(when, () => {
        staged.first = runs[0]!.board;
        staged.board = run.board;
        staged.seen = staged.shown = s.from;
        staged.odds = odds;
        redraw();
        if (!calm.matches) for (let k = 0; k < s.from; k++) flyIn(row[k]!, centre(slots[k]!), 0, 240, { fade: true });
      });
      when += gap;
      for (const { from, next, duration } of streets) {
        cue(when, () => {
          staged.shown = next;
          redraw();
          const landed = calm.matches ? 0 : dealBoard(from, next - from, centre(deckEl), 0, pace, row);
          cue(landed, () => {
            staged.seen = next;
            redraw();
          });
        });
        when += gap + duration;
      }
      cue(when, () => {
        const final = index === runs.length - 1;
        if (final) {
          if (!calm.matches) busyUntil = performance.now() + payments[index]!;
          finishStage();
        }
        if (!calm.matches && last && run.pots.length) payout(run.pots, last, centre(potEl), 0, { pace: pace.payout, last: final });
      });
      when += payments[index]!;
    });
  }

  function finishStage(): void {
    for (const id of stageTimers) clearTimeout(id);
    stageTimers = [];
    if (!stage) return;
    stage = null;
    if (last) sync(last, Date.now(), lastSkew);
    deps.staged();
  }

  return {
    sync,
    play,
    stage: () => stage,
    idle: () => !stage && performance.now() >= busyUntil,
    reset() {
      for (const a of running) a.cancel();
      running.clear();
      for (const id of later) clearTimeout(id);
      later.clear();
      for (const id of stageTimers) clearTimeout(id);
      stageTimers = [];
      stage = null;
      ring?.cancel();
      ring = null;
      turnKey = '';
      busyUntil = 0;
      last = null;
      fx.replaceChildren();
    },
    tickStatus(s) {
      if (!stage) text(statusEl, s);
    },
  };
}
