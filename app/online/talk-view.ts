import { avatar, esc } from './draw.ts';
import { morph } from './patch.ts';
import type { ChatLine, TableView, TalkFrame } from './protocol.ts';
import type { Kit } from './rules-view.ts';
import { tableThrows } from './throws.ts';
import { myTurn, nameOf, screenOrder } from './state.ts';
import {
  CHAT_MAX,
  EMOJIS,
  ITEMS,
  GIFTS,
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
  let repeat: { item: Item; to: string } | null = null;
  const throws = tableThrows(kit, calm);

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

  const panel = kit.root.querySelector<HTMLElement>('.side-chat');
  const desktop = matchMedia('(min-width: 900px) and (min-height: 600px) and (orientation: landscape)');
  desktop.addEventListener('change', () => {
    if (desktop.matches && kit.sheet() === 'chat') return kit.closeSheet();
    kit.redraw();
  });
  const pinned = () => !!panel && !kit.root.classList.contains("immersive") && desktop.matches && kit.sheet() !== 'chat';
  const chatOpen = () => kit.sheet() === 'chat' || (pinned() && !kit.root.hidden && !kit.sheet());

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
      if (kit.sheet() === 'chat') {
        markRead();
        patchLog();
      }
      if (!old && t) {
        if (!pinned()) for (const l of fresh) bubble(t, l);
        if (fresh.some((l) => l.userId !== t.you.userId)) kit.sounds.blip();
      }
      if (t) sync(t);
      return;
    }
    if (!t) return;
    if (f.t === 'reaction') return reaction(t, f.from, f.emoji);
    const item = itemOf(f.item);
    const a = podOf(t, f.from);
    const b = podOf(t, f.to);
    // During a reveal keep the receipt in the chat corner, away from cards and equities.
    if (item?.gift && a && b && kit.felt.classList.contains('showdown')) {
      if (f.to === t.you.userId) {
        const receipt = document.createElement('span');
        receipt.className = 'gift-receipt';
        receipt.setAttribute('role', 'status');
        receipt.textContent = item.glyph + ' ' + item.name;
        receipt.title = nameOf(t, f.from);
        tray.querySelector('.gift-receipt')?.remove();
        tray.append(receipt);
        setTimeout(() => receipt.remove(), 3200);
      }
      return;
    }
    if (item && a && b) throws.play(f.from, f.to, a, b, item, f.at, f.to === t.you.userId, nameOf(t, f.from));
  }

  /* ---------- drawing ---------- */

  function sync(t: TableView | null): void {
    if (!t || last?.id !== t.id || last.you.userId !== t.you.userId) {
      throws.sync(new Set());
      target = null;
      repeat = null;
    }
    const seated = new Set(t?.seats.flatMap((s) => s ? [s.userId] : []));
    throws.sync(seated);
    if (!t || !canReact(t) || (target && !seated.has(target))) target = null;
    if (!t || !canReact(t) || (repeat && !seated.has(repeat.to))) repeat = null;
    if (t && t !== last) {
      if (last?.id !== t.id) {
        lastRead = Number(kit.read(readKey(t.id)) ?? 0) || 0;
      }
      last = t;
    }
    if (panel) {
      panel.hidden = !t || !pinned();
      if (panel.hidden) panel.replaceChildren();
      else if (t) {
        if (chatOpen()) markRead();
        if (!panel.firstChild) panel.innerHTML = `<b>Чат стола</b>${chatBody(t)}`;
        else if (panel.dataset.last !== String(lastId(lines))) patchLog();
        panel.dataset.last = String(lastId(lines));
      }
    }
    if (!t) {
      last = null;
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

  const head = (t: TableView, id: string, title: string, sub: string, extra = '') => `<i class="grab"></i>
    <header><div class="shh"><div><b id="${id}">${title}</b><span>${sub}</span></div>${extra}
      <button class="ib sm" type="button" data-do="close-sheet" aria-label="Закрыть"><svg><use href="#i-x" /></svg></button></div>
      ${myTurn(t) ? '<button class="cta turn-back" type="button" data-do="close-sheet">Твой ход · К столу</button>' : ''}</header>`;

  function logHtml(t: TableView): string {
    if (!lines.length) return '<p class="note empty">Здесь пока тихо. Напиши первым или кинь фразу.</p>';
    let prev: ChatLine | null = null;
    const items = lines
      .map((l) => {
        const mine = l.userId === t.you.userId;
        const cont = prev?.userId === l.userId && l.at - prev.at < 120_000;
        prev = l;
        return `<li class="${mine ? 'me' : ''}${cont ? ' cont' : ''}${l.phrase ? ' phrase' : ''}">
          ${mine || cont ? '' : `<span class="ava xs">${avatar(l.userId, l.name, photoOf(t, l.userId), t.seats.find(s=>s?.userId===l.userId)?.portrait)}</span>`}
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
    return `<section class="sheet osheet tall ochat" role="dialog" aria-modal="true" aria-labelledby="chat-title">
      ${head(t, 'chat-title', 'Чат стола', t.groupLink ? 'Можно созвониться в группе' : 'Видят все за столом и зрители', call)}
      ${chatBody(t)}
    </section>`;
  }

  function chatBody(t: TableView): string {
    const phrases = PHRASES.map(([id, text]) => `<button type="button" data-do="t-phrase" data-id="${id}">${text}</button>`).join('');
    return `<div class="chatlog" data-chat-log>${logHtml(t)}</div>
      <div class="phrases strip">${phrases}</div>
      <div class="joinrow say">
        <button type="button" data-do="voice" aria-label="Голосовые сообщения">◉</button><label class="fld"><input data-talk-draft maxlength="${CHAT_MAX}" autocomplete="off" enterkeyhint="send" placeholder="Сообщение" value="${esc(draft)}" /></label>
        <button class="cta" type="button" data-do="t-send" aria-label="Отправить">Отправить</button>
      </div>
      <p class="note slow" data-talk-wait aria-live="polite"></p>`;
  }

  function pickerView(t: TableView): string {
    const seated = canReact(t);
    const opponents = targets(t);
    const who = opponents.find((s) => s.userId === target);
    const again = opponents.find((s) => s.userId === repeat?.to);
    if (target && !who) target = null;
    if (who) {
      const items = (list: readonly Item[]) => list.map((i) => `<button type="button" class="item" data-do="t-throw" data-user="${esc(who.userId)}" data-item="${i.id}" aria-label="${i.name}"><span>${i.glyph}</span><small>${i.name}</small></button>`).join('');
      return `<section class="sheet osheet otalk" role="dialog" aria-modal="true" aria-labelledby="talk-title">
        ${head(t, 'talk-title', 'Броски и подарки', `Кому · ${esc(who.name)}`)}
        <div class="items">${items(ITEMS)}</div>
        <p class="lbl">Подарить бесплатно</p>
        <div class="items gifts">${items(GIFTS)}</div>
        <div class="arow"><button class="link" type="button" data-do="t-untarget">Реакции и фразы</button><button class="link" type="button" data-do="m-player" data-user="${esc(who.userId)}">Статистика</button></div>
        <p class="note slow" data-talk-wait aria-live="polite"></p>
      </section>`;
    }
    const emojis = EMOJIS.map((e) => `<button type="button" data-do="t-react" data-emoji="${e}" aria-label="Реакция ${e}">${e}</button>`).join('');
    const phrases = PHRASES.map(([id, text]) => `<button type="button" data-do="t-phrase" data-id="${id}">${text}</button>`).join('');
    const people = opponents
      .map((p) => `<button type="button" class="who" data-do="t-target" data-user="${esc(p.userId)}"><span class="ava sm">${avatar(p.userId, p.name, p.photo)}</span><small>${esc(p.name)}</small></button>`)
      .join('');
    const own = seated
      ? `<div class="sgroup"><p class="lbl">Эмоция над тобой</p><div class="emojis">${emojis}</div></div>`
      : '<p class="note">Эмоции и броски — у тех, кто сидит за столом. Фразы и чат доступны всем.</p>';
    const thrower = seated && people ? `<div class="sgroup"><p class="lbl">Бросок или подарок</p><div class="people">${people}</div></div>` : '';
    return `<section class="sheet osheet otalk" role="dialog" aria-modal="true" aria-labelledby="talk-title">
      ${head(t, 'talk-title', 'Реакции', 'Видят все за столом')}
      <div class="sbody">
        ${again && repeat ? `<button type="button" class="throw-again" data-do="t-repeat" data-user="${esc(again.userId)}" data-item="${repeat.item.id}">${repeat.item.glyph} Повторить · ${repeat.item.name} → ${esc(again.name)}</button>` : ''}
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
        if (pinned()) return panel!.querySelector<HTMLInputElement>('[data-talk-draft]')?.focus();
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
      case 't-repeat':
      case 't-throw': {
        const to = d.user;
        const item = itemOf(d.item ?? '');
        if (kit.sheet() !== 'talk' || !item || !to || !targets(t).some((s) => s.userId === to)) return;
        if (d.do === 't-repeat') {
          if (target || repeat?.to !== to || repeat.item !== item) return;
        } else if (target !== to) return;
        if (talk({ t: 'throw', item: item.id, to })) {
          repeat = { item, to };
          kit.haptic.tap('medium');
          target = null;
          kit.closeSheet();
        }
        return;
      }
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
      panel?.replaceChildren();
      throws.sync(new Set());
      repeat = null;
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
