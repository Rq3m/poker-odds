import { avatar, esc } from './draw.ts';
import { morph } from './patch.ts';
import type { ChatLine, TableView, TalkFrame } from './protocol.ts';
import type { Kit } from './rules-view.ts';
import { screenOrder } from './state.ts';
import {
  CHAT_MAX,
  EMOJIS,
  ITEMS,
  PHRASES,
  bubbleText,
  canReact,
  freshLimiter,
  itemOf,
  lastId,
  mergeLines,
  readKey,
  refused,
  spend,
  targets,
  unreadCount,
  waitFor,
  type Item,
} from './talk.ts';

export interface TalkUi {
  /** A socket said welcome: the next chat frame is the history, not news. */
  joined(): void;
  frame(f: TalkFrame, t: TableView | null): void;
  sync(t: TableView | null): void;
  chatView(t: TableView): string;
  pickerView(t: TableView): string;
  /** A refusal that talk explains quietly; false for everything else. */
  error(code: string): boolean;
  reset(): void;
}

type Point = { x: number; y: number };

const calm = matchMedia('(prefers-reduced-motion: reduce)');
const fmtTime = (at: number) => new Date(at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

export function mountTalk(kit: Kit): TalkUi {
  const tray = document.createElement('div');
  tray.className = 'otray l';
  kit.felt.append(tray);
  const fx = document.createElement('div');
  fx.className = 'ofx talkfx';
  kit.root.append(fx);

  let last: TableView | null = null;
  let lines: ChatLine[] = [];
  let lastRead = 0;
  let history = false;
  let limiter = freshLimiter();
  let waitTimer: ReturnType<typeof setInterval> | null = null;
  let target: string | null = null;
  let draft = '';

  /* ---------- where things are ---------- */

  function centre(node: Element): Point {
    const r = node.getBoundingClientRect();
    const o = kit.root.getBoundingClientRect();
    return { x: r.left - o.left + r.width / 2, y: r.top - o.top + r.height / 2 };
  }

  function podOf(t: TableView, userId: string): HTMLElement | null {
    const seat = t.seats.findIndex((s) => s?.userId === userId);
    if (seat === -1) return null;
    const node = kit.felt.querySelectorAll<HTMLElement>('.seat')[screenOrder(t).indexOf(seat)];
    return node?.querySelector<HTMLElement>('.pod') ?? null;
  }

  const photoOf = (t: TableView | null, id: string) => t?.seats.find((s) => s?.userId === id)?.photo ?? null;

  /* ---------- the read mark ---------- */

  function markRead(): void {
    const id = lastId(lines);
    if (id <= lastRead) return;
    lastRead = id;
    if (last) kit.write(readKey(last.id), String(id));
  }

  const chatOpen = () => kit.sheet() === 'chat';

  /* ---------- effects ---------- */

  function layer(html: string, cls: string, at: Point): HTMLElement {
    const node = document.createElement('div');
    node.className = cls;
    node.innerHTML = html;
    node.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px)`;
    fx.append(node);
    return node;
  }

  const gone = (node: HTMLElement, a: Animation) =>
    a.finished.then(
      () => node.remove(),
      () => node.remove(),
    );

  function bubble(t: TableView, line: ChatLine): void {
    const pod = podOf(t, line.userId);
    if (!pod) return;
    const p = centre(pod);
    const width = kit.root.clientWidth;
    const x = Math.max(86, Math.min(width - 86, p.x));
    for (const old of fx.querySelectorAll<HTMLElement>(`.bubble[data-user="${CSS.escape(line.userId)}"]`)) old.remove();
    const node = layer(`<p>${esc(bubbleText(line.text))}</p>`, `bubble${line.phrase ? ' phrase' : ''}${p.y < 140 ? ' below' : ''}`, { x, y: p.y });
    node.dataset.user = line.userId;
    node.style.setProperty('--tail', `${(p.x - x).toFixed(1)}px`);
    const hold = Math.min(5200, 2600 + [...line.text].length * 45);
    gone(
      node,
      node.firstElementChild!.animate(
        [
          { opacity: 0, transform: 'translateY(6px) scale(0.7)' },
          { opacity: 1, transform: 'none', offset: 0.06 },
          { opacity: 1, transform: 'none', offset: 0.9 },
          { opacity: 0, transform: 'translateY(-6px)' },
        ],
        { duration: hold, easing: 'ease-out', fill: 'both' },
      ),
    );
  }

  function reaction(t: TableView, from: string, emoji: string): void {
    const pod = podOf(t, from);
    if (!pod) return;
    const p = centre(pod);
    const node = layer(`<span>${esc(emoji)}</span><i></i>`, 'react', p);
    const glyph = node.firstElementChild as HTMLElement;
    const ring = node.lastElementChild as HTMLElement;
    kit.sounds.pop();
    if (calm.matches) {
      gone(node, glyph.animate([{ opacity: 1 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }], { duration: 1600 }));
      return;
    }
    ring.animate([{ opacity: 0.8, transform: 'scale(0.4)' }, { opacity: 0, transform: 'scale(1.6)' }], { duration: 520, easing: 'ease-out', fill: 'both' });
    gone(
      node,
      glyph.animate(
        [
          { transform: 'translateY(0) scale(0.2)', opacity: 0 },
          { transform: 'translateY(-30px) scale(1.35)', opacity: 1, offset: 0.16 },
          { transform: 'translateY(-34px) scale(1)', opacity: 1, offset: 0.3 },
          { transform: 'translateY(-46px) scale(1)', opacity: 1, offset: 0.82 },
          { transform: 'translateY(-64px) scale(0.9)', opacity: 0 },
        ],
        { duration: 2100, easing: 'ease-out', fill: 'both' },
      ),
    );
  }

  function thrown(t: TableView, from: string, to: string, item: Item): void {
    const a = podOf(t, from);
    const b = podOf(t, to);
    if (!a || !b) return;
    const p = centre(a);
    const q = centre(b);
    const mineHit = to === t.you.userId;
    if (calm.matches) return splash(q, item, mineHit, 0);
    const dist = Math.hypot(q.x - p.x, q.y - p.y);
    const lift = Math.min(140, 50 + dist * 0.35);
    const duration = Math.round(520 + dist * 0.9);
    const steps = 10;
    const frames: Keyframe[] = [];
    for (let k = 0; k <= steps; k++) {
      const s = k / steps;
      const x = p.x + (q.x - p.x) * s;
      const y = p.y + (q.y - p.y) * s - 4 * lift * s * (1 - s);
      frames.push({ transform: `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${Math.round(s * 540)}deg) scale(${(0.8 + 0.4 * Math.sin(Math.PI * s)).toFixed(2)})` });
    }
    const node = layer(`<span>${item.glyph}</span>`, 'missile', { x: 0, y: 0 });
    node.style.transform = '';
    kit.sounds.whoosh();
    gone(node, node.animate(frames, { duration, easing: 'cubic-bezier(0.35, 0.1, 0.55, 1)', fill: 'both' }));
    splash(q, item, mineHit, duration - 40);
  }

  function splash(at: Point, item: Item, mineHit: boolean, delay: number): void {
    const node = layer(`<span>${item.glyph}</span>${'<i></i>'.repeat(10)}<b></b>`, `splash ${item.id}`, at);
    node.style.setProperty('--a', item.splash[0]);
    node.style.setProperty('--b', item.splash[1]);
    const glyph = node.querySelector('span')!;
    const stain = node.querySelector('b')!;
    setTimeout(() => {
      kit.sounds.splat();
      if (mineHit) kit.buzz.felt('heavy');
    }, delay);
    glyph.animate(
      [
        { opacity: 0, transform: 'scale(1)' },
        { opacity: 1, transform: 'scale(1.5, 0.7)', offset: 0.12 },
        { opacity: 1, transform: 'scale(0.95, 1.08)', offset: 0.3 },
        { opacity: 1, transform: 'scale(1)', offset: 0.7 },
        { opacity: 0, transform: 'translateY(14px) scale(0.9)' },
      ],
      { duration: 1300, delay, easing: 'ease-out', fill: 'both' },
    );
    node.querySelectorAll('i').forEach((drop, k) => {
      const angle = (k / 10) * Math.PI * 2 + Math.random() * 0.5;
      const r = 26 + Math.random() * 18;
      drop.animate(
        [
          { opacity: 1, transform: 'translate(0, 0) scale(1)' },
          { opacity: 1, transform: `translate(${(Math.cos(angle) * r).toFixed(1)}px, ${(Math.sin(angle) * r).toFixed(1)}px) scale(0.9)`, offset: 0.55 },
          { opacity: 0, transform: `translate(${(Math.cos(angle) * r * 1.15).toFixed(1)}px, ${(Math.sin(angle) * r + 16).toFixed(1)}px) scale(0.4)` },
        ],
        { duration: 640, delay, easing: 'cubic-bezier(0.2, 0.7, 0.4, 1)', fill: 'both' },
      );
    });
    gone(node, stain.animate([{ opacity: 0 }, { opacity: 0.85, offset: 0.08 }, { opacity: 0.85, offset: 0.6 }, { opacity: 0 }], { duration: 2400, delay, fill: 'both' }));
  }

  /* ---------- sending, inside the rate limit ---------- */

  function showWait(): void {
    const left = waitFor(limiter, Date.now());
    kit.root.classList.toggle('talkwait', left > 0);
    const text = left > 0 ? `Не так часто — ещё ${Math.ceil(left / 1000)} с` : '';
    for (const el of kit.root.querySelectorAll<HTMLElement>('[data-talk-wait]')) if (el.textContent !== text) el.textContent = text;
    if (left > 0 && !waitTimer) waitTimer = setInterval(showWait, 250);
    if (left <= 0 && waitTimer) {
      clearInterval(waitTimer);
      waitTimer = null;
    }
  }

  function talk(frame: Parameters<Kit['send']>[0]): boolean {
    const now = Date.now();
    if (waitFor(limiter, now) > 0) {
      kit.haptic.select();
      showWait();
      return false;
    }
    limiter = spend(limiter, now);
    kit.send(frame);
    showWait();
    return true;
  }

  /* ---------- incoming ---------- */

  function frame(f: TalkFrame, t: TableView | null): void {
    if (f.t === 'chat') {
      const old = history;
      history = false;
      const fresh = f.lines.filter((l) => l.id > lastId(lines));
      lines = mergeLines(lines, f.lines);
      if (chatOpen()) {
        markRead();
        patchLog();
      }
      if (!old && t) {
        for (const l of fresh) bubble(t, l);
        if (fresh.some((l) => l.userId !== t.you.userId)) kit.sounds.blip();
      }
      if (t) sync(t);
      return;
    }
    if (!t) return;
    if (f.t === 'reaction') return reaction(t, f.from, f.emoji);
    const item = itemOf(f.item);
    if (item) thrown(t, f.from, f.to, item);
  }

  /* ---------- drawing ---------- */

  function sync(t: TableView | null): void {
    if (t && t !== last) {
      if (last?.id !== t.id) {
        lastRead = Number(kit.read(readKey(t.id)) ?? 0) || 0;
      }
      last = t;
    }
    if (!t) {
      tray.innerHTML = '';
      tray.dataset.html = '';
      return;
    }
    const unread = chatOpen() ? 0 : unreadCount(lines, lastRead, t.you.userId);
    const badge = unread ? `<em>${unread > 9 ? '9+' : unread}</em>` : '';
    const call = t.groupLink
      ? `<button class="tbtn call" type="button" data-do="t-call" aria-label="Позвонить в группу"><svg><use href="#i-phone" /></svg></button>`
      : '';
    const html = `<button class="tbtn" type="button" data-do="t-chat" aria-label="Чат стола${unread ? `, новых: ${unread}` : ''}"><svg><use href="#i-chat" /></svg>${badge}</button>
      <button class="tbtn" type="button" data-do="t-picker" aria-label="Реакции и фразы"><svg><use href="#i-smile" /></svg></button>${call}`;
    if (tray.dataset.html !== html) {
      tray.dataset.html = html;
      tray.innerHTML = html;
    }
  }

  const head = (id: string, title: string, sub: string, extra = '') => `<i class="grab"></i>
    <div class="shh"><div><b id="${id}">${title}</b><span>${sub}</span></div>${extra}
      <button class="ib sm" type="button" data-do="close-sheet" aria-label="Закрыть"><svg><use href="#i-x" /></svg></button></div>`;

  function logHtml(t: TableView): string {
    if (!lines.length) return '<p class="note empty">Здесь пока тихо. Напиши первым или кинь фразу.</p>';
    let prev: ChatLine | null = null;
    const items = lines
      .map((l) => {
        const mine = l.userId === t.you.userId;
        const cont = prev?.userId === l.userId && l.at - prev.at < 120_000;
        prev = l;
        return `<li class="${mine ? 'me' : ''}${cont ? ' cont' : ''}${l.phrase ? ' phrase' : ''}">
          ${mine || cont ? '' : `<span class="ava xs">${avatar(l.userId, l.name, photoOf(t, l.userId))}</span>`}
          <div class="msg">${mine || cont ? '' : `<b>${esc(l.name)}</b>`}<p>${esc(l.text)}<small>${fmtTime(l.at)}</small></p></div>
        </li>`;
      })
      .join('');
    return `<ol>${items}</ol>`;
  }

  function patchLog(): void {
    const log = kit.root.querySelector<HTMLElement>('[data-chat-log]');
    if (log && last) morph(log, logHtml(last));
  }

  function chatView(t: TableView): string {
    markRead();
    const call = t.groupLink ? `<button class="cta sm plain call" type="button" data-do="t-call"><svg><use href="#i-phone" /></svg>Позвонить</button>` : '';
    const phrases = PHRASES.map(([id, text]) => `<button type="button" data-do="t-phrase" data-id="${id}">${text}</button>`).join('');
    return `<section class="sheet osheet tall ochat" role="dialog" aria-modal="true" aria-labelledby="chat-title">
      ${head('chat-title', 'Чат стола', t.groupLink ? 'Можно созвониться в группе' : 'Видят все за столом и зрители', call)}
      <div class="chatlog" data-chat-log>${logHtml(t)}</div>
      <div class="phrases strip">${phrases}</div>
      <div class="joinrow say">
        <label class="fld"><input data-talk-draft maxlength="${CHAT_MAX}" autocomplete="off" enterkeyhint="send" placeholder="Сообщение" value="${esc(draft)}" /></label>
        <button class="cta" type="button" data-do="t-send" aria-label="Отправить">Отправить</button>
      </div>
      <p class="note slow" data-talk-wait aria-live="polite"></p>
    </section>`;
  }

  function pickerView(t: TableView): string {
    const seated = canReact(t);
    const who = target ? t.seats.find((s) => s?.userId === target) : null;
    if (target && !who) target = null;
    const items = ITEMS.map((i) => `<button type="button" class="item" data-do="t-throw" data-item="${i.id}" aria-label="${i.name}"><span>${i.glyph}</span><small>${i.name}</small></button>`).join('');
    if (who) {
      return `<section class="sheet osheet otalk" role="dialog" aria-modal="true" aria-labelledby="talk-title">
        ${head('talk-title', 'Что бросить?', `Цель — ${esc(who.name)}. Долетит до места и забрызгает`)}
        <div class="items">${items}</div>
        <div class="arow"><button class="link" type="button" data-do="t-untarget">Реакции и фразы</button><button class="link" type="button" data-do="m-player" data-user="${esc(who.userId)}">Статистика</button></div>
        <p class="note slow" data-talk-wait aria-live="polite"></p>
      </section>`;
    }
    const emojis = EMOJIS.map((e) => `<button type="button" data-do="t-react" data-emoji="${e}" aria-label="Реакция ${e}">${e}</button>`).join('');
    const phrases = PHRASES.map(([id, text]) => `<button type="button" data-do="t-phrase" data-id="${id}">${text}</button>`).join('');
    const people = targets(t)
      .map((p) => `<button type="button" class="who" data-do="t-target" data-user="${esc(p.userId)}"><span class="ava sm">${avatar(p.userId, p.name, p.photo)}</span><small>${esc(p.name)}</small></button>`)
      .join('');
    const own = seated
      ? `<div class="sgroup"><p class="lbl">Эмоция над тобой</p><div class="emojis">${emojis}</div></div>`
      : '<p class="note">Эмоции и броски — у тех, кто сидит за столом. Фразы и чат доступны всем.</p>';
    const thrower = seated && people ? `<div class="sgroup"><p class="lbl">Бросить в игрока</p><div class="people">${people}</div></div>` : '';
    return `<section class="sheet osheet otalk" role="dialog" aria-modal="true" aria-labelledby="talk-title">
      ${head('talk-title', 'Реакции', 'Видят все за столом')}
      <div class="sbody">
        ${own}
        <div class="sgroup"><p class="lbl">Фраза</p><div class="phrases">${phrases}</div></div>
        ${thrower}
      </div>
      <p class="note slow" data-talk-wait aria-live="polite"></p>
    </section>`;
  }

  /* ---------- events ---------- */

  function onClick(event: MouseEvent): void {
    const el = (event.target as HTMLElement).closest<HTMLElement>('[data-do^="t-"]');
    const t = last;
    if (!t) return;
    if (!el) {
      const pod = (event.target as HTMLElement).closest('.seat:not(.empty) .pod');
      if (!pod || t.you.seat === null || kit.sheet()) return;
      const at = [...kit.felt.querySelectorAll('.seat')].indexOf(pod.closest('.seat')!);
      const s = t.seats[screenOrder(t)[at]!];
      if (!s || s.userId === t.you.userId) return;
      kit.haptic.select();
      target = s.userId;
      kit.openSheet('talk');
      return;
    }
    const d = el.dataset;
    switch (d.do) {
      case 't-chat':
        kit.haptic.select();
        kit.openSheet('chat');
        markRead();
        return sync(t);
      case 't-picker':
        kit.haptic.select();
        target = null;
        return kit.openSheet('talk');
      case 't-call': {
        const link = t.groupLink;
        if (!link) return;
        kit.haptic.tap();
        const tg = window.Telegram?.WebApp;
        if (tg?.openTelegramLink && tg.platform !== 'unknown') tg.openTelegramLink(link);
        else window.open(link, '_blank', 'noopener');
        return;
      }
      case 't-react':
        if (talk({ t: 'react', emoji: d.emoji! })) {
          kit.haptic.tap();
          kit.closeSheet();
        }
        return;
      case 't-phrase':
        if (talk({ t: 'phrase', id: d.id! })) {
          kit.haptic.tap();
          if (kit.sheet() === 'talk') kit.closeSheet();
        }
        return;
      case 't-target':
        kit.haptic.select();
        target = d.user!;
        return kit.redraw();
      case 't-untarget':
        kit.haptic.select();
        target = null;
        return kit.redraw();
      case 't-throw':
        if (target && talk({ t: 'throw', item: d.item!, to: target })) {
          kit.haptic.tap('medium');
          target = null;
          kit.closeSheet();
        }
        return;
      case 't-send': {
        const text = draft.replace(/\s+/g, ' ').trim();
        if (!text) return;
        if (talk({ t: 'chat', text })) {
          kit.haptic.tap();
          draft = '';
          const input = kit.root.querySelector<HTMLInputElement>('[data-talk-draft]');
          if (input) input.value = '';
        }
        return;
      }
    }
  }

  kit.root.addEventListener('click', onClick);
  kit.root.addEventListener('input', (event) => {
    const el = event.target as HTMLInputElement;
    if (el.dataset.talkDraft !== undefined) draft = el.value;
  });

  return {
    joined() {
      history = true;
    },
    frame,
    sync,
    chatView,
    pickerView,
    error(code) {
      if (code !== 'rate_limited') return false;
      limiter = refused(limiter, Date.now());
      showWait();
      kit.flash('Не так часто — подожди пару секунд');
      return true;
    },
    reset() {
      last = null;
      lines = [];
      lastRead = 0;
      history = false;
      target = null;
      draft = '';
      limiter = freshLimiter();
      if (waitTimer) clearInterval(waitTimer);
      waitTimer = null;
      kit.root.classList.remove('talkwait');
      fx.replaceChildren();
    },
  };
}
