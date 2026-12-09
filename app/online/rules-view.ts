import { esc, face } from './draw.ts';
import type { ClientFrame, MemberView, TableView } from './protocol.ts';
import {
  canAskRabbit,
  clockOf,
  freeSeats,
  groupLink,
  inPlay,
  isPaused,
  rabbitCards,
  rememberHole,
  secondsOf,
  showChoice,
  straddleOffer,
  voteOf,
  waitsForNext,
  type Held,
} from './rules.ts';
import type { Sounds } from './sound.ts';
import { chipsText, screenOrder } from './state.ts';

/** What the table screen lends to the parts mounted on it. */
export interface Kit {
  root: HTMLElement;
  felt: HTMLElement;
  sounds: Sounds;
  haptic: { select(): void; tap(style?: 'light' | 'medium'): void };
  buzz: { turn(): void; error(): void; felt(kind: 'soft' | 'heavy'): void };
  send(frame: ClientFrame): void;
  flash(text: string): void;
  /** Local state changed: the dock and the open sheet are drawn again. */
  redraw(): void;
  sheet(): string | null;
  openSheet(name: 'chat' | 'talk'): void;
  closeSheet(): void;
  read(key: string): string | null;
  write(key: string, value: string): void;
}

export interface RulesUi {
  /** After every state from the server. */
  state(t: TableView): void;
  /** After the felt is drawn: overlays and seat marks. */
  sync(t: TableView | null): void;
  tick(t: TableView, now: number, skew: number): void;
  /** The dock while it is not my turn to bet; empty when the usual rows apply. */
  dock(t: TableView): string;
  settings(t: TableView): string;
  manage(t: TableView, m: MemberView): string;
  reset(): void;
}

const quiet = (text: string, button = '') => `<div class="quietrow"><p>${text}</p>${button}</div>`;

export function mountRules(kit: Kit): RulesUi {
  const pause = document.createElement('div');
  pause.className = 'opause';
  pause.hidden = true;
  kit.felt.append(pause);

  const tray = document.createElement('div');
  tray.className = 'otray r';
  kit.felt.append(tray);

  let last: TableView | null = null;
  let held: Held | null = null;
  let dismissed: number | null = null;
  let picking = false;
  let askedFor = -1;
  let wasPaused: boolean | null = null;
  let kickAsk: string | null = null;
  let voteKey = '';
  const drafts = { group: '', take: '' };

  const seatNodes = () => [...kit.felt.querySelectorAll<HTMLElement>('.seat')];

  function state(t: TableView): void {
    last = t;
    held = rememberHole(held, t);
    if (t.lastHand && dismissed !== null && dismissed !== t.lastHand.id) dismissed = null;
    if (t.hand) picking = false;
    const vote = voteOf(t);
    if (vote?.asked && vote.mine === null && askedFor !== t.hand!.id) {
      askedFor = t.hand!.id;
      kit.sounds.ask();
      kit.buzz.turn();
    }
    const paused = isPaused(t);
    if (wasPaused !== null && paused !== wasPaused) {
      kit.sounds.pause();
      kit.buzz.felt('soft');
    }
    wasPaused = paused;
  }

  function sync(t: TableView | null): void {
    const paused = !!t && isPaused(t);
    pause.hidden = !paused;
    kit.felt.classList.toggle('paused', paused);
    kit.felt.classList.toggle('spectating', !!t && t.you.seat === null);
    if (paused) {
      const html = `<div class="pcard">
          <i class="picon" aria-hidden="true"></i>
          <b>Пауза</b>
          <p>${t!.hand ? 'Создатель остановил игру. Время хода стоит, никто не теряет ни секунды.' : 'Раздачи не идут, пока создатель не продолжит.'}</p>
          ${t!.you.isCreator ? `<button class="cta" type="button" data-do="start">Продолжить</button>` : ''}
        </div>`;
      if (pause.dataset.html !== html) {
        pause.dataset.html = html;
        pause.innerHTML = html;
      }
    }

    const me = t && t.you.seat !== null ? t.seats[t.you.seat] : null;
    const away = `<button class="tbtn away${me?.sittingOut ? ' on' : ''}" type="button" data-do="r-away" aria-pressed="${!!me?.sittingOut}"><svg><use href="#i-cup" /></svg><span>Отошёл</span></button>`;
    const html = me ? away : '';
    if (tray.dataset.html !== html) {
      tray.dataset.html = html;
      tray.innerHTML = html;
    }

    const vote = t ? voteOf(t) : null;
    const order = t ? screenOrder(t) : [];
    seatNodes().forEach((node, at) => {
      const s = t?.seats[order[at]!];
      const v = vote && s && (vote.agreed.includes(s.userId) ? 'yes' : vote.waiting.includes(s.userId) ? 'wait' : '');
      if (v) node.dataset.vote = v;
      else delete node.dataset.vote;
    });
  }

  function tick(t: TableView, now: number, skew: number): void {
    const clock = clockOf(t, skew, now);
    const order = screenOrder(t);
    seatNodes().forEach((node, at) => {
      const banking = clock?.phase === 'bank' && t.hand!.toActSeat === order[at];
      let badge = node.querySelector<HTMLElement>('.banks');
      if (!banking) {
        if (badge) badge.hidden = true;
        return;
      }
      if (!badge) {
        badge = document.createElement('b');
        badge.className = 'banks';
        node.querySelector('.pod')!.append(badge);
      }
      badge.hidden = false;
      const text = `${secondsOf(clock!)}`;
      if (badge.textContent !== text) badge.textContent = text;
    });

    const vote = kit.root.querySelector<HTMLElement>('[data-vote-left]');
    if (vote && clock?.phase === 'vote') {
      const text = `${secondsOf(clock)} с`;
      if (vote.textContent !== text) vote.textContent = text;
      const key = `${t.hand!.id}`;
      const bar = kit.root.querySelector<HTMLElement>('[data-vote-bar]');
      if (bar && (voteKey !== key || !bar.getAnimations().length)) {
        voteKey = key;
        bar.getAnimations().forEach((a) => a.cancel());
        const a = bar.animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], { duration: clock.total, fill: 'forwards', easing: 'linear' });
        a.currentTime = clock.total - clock.left;
      }
    }
  }

  /* ---------- dock ---------- */

  function voteRow(t: TableView): string {
    const v = voteOf(t)!;
    if (!v.asked) return quiet('Игроки решают, раздать ли борд дважды');
    if (v.mine === null) {
      return `<div class="vote">
        <div class="vhead"><span><b>Раздать дважды?</b><small>Банк делится пополам, борд докладывается два раза</small></span><em data-vote-left></em></div>
        <i class="vbar"><i data-vote-bar></i></i>
        <div class="btns">
          <button class="act back" type="button" data-do="r-vote" data-agree="0"><b>Один раз</b></button>
          <button class="act up wide" type="button" data-do="r-vote" data-agree="1"><b>Раздать дважды</b></button>
        </div>
      </div>`;
    }
    const total = v.agreed.length + v.waiting.length;
    return quiet(`Ты за. Ждём остальных · <b class="gold">${v.agreed.length} из ${total}</b>`);
  }

  function showRow(t: TableView): string {
    const choice = showChoice(t, held, dismissed);
    const rabbit = canAskRabbit(t);
    const ghost = rabbitCards(t);
    let row = '';
    if (choice && picking) {
      const cards = choice.cards
        .map((c, i) => (choice.shown[i] ? '' : `<button class="showcard" type="button" data-do="r-show-one" data-i="${i}" aria-label="Показать эту карту">${face(c)}</button>`))
        .join('');
      row = `<div class="after"><p>Какую показать?</p><div class="picks">${cards}</div><button class="link" type="button" data-do="r-show-cancel">Отмена</button></div>`;
    } else if (choice) {
      const one = choice.shown.some(Boolean);
      const title = choice.won ? 'Ты забрал банк. Показать карты?' : 'Показать свои карты?';
      const buttons = one
        ? `<button class="cta sm" type="button" data-do="r-show-both">Показать вторую</button>`
        : `<button class="cta sm" type="button" data-do="r-show-both">Обе</button><button class="cta sm plain" type="button" data-do="r-show-pick">Одну</button>`;
      row = `<div class="after"><p>${title}</p><div class="arow2">${buttons}<button class="cta sm plain" type="button" data-do="r-show-none">Не показывать</button></div></div>`;
    }
    if (rabbit) row += `<div class="after rabbit"><p>Ты сбросил. Интересно, что пришло бы?</p><button class="cta sm plain" type="button" data-do="r-rabbit">Что пришло бы?</button></div>`;
    else if (ghost) row += `<div class="after rabbit"><p>Карты, которые пришли бы, видишь только ты</p></div>`;
    return row;
  }

  const straddleChip = (t: TableView) => {
    const s = straddleOffer(t);
    return s
      ? `<button class="chipsw${s.on ? ' on' : ''}" type="button" data-do="r-straddle" aria-pressed="${s.on}"><i></i>Стрэддл</button>`
      : '';
  };

  function dock(t: TableView): string {
    const me = t.you.seat === null ? null : t.seats[t.you.seat]!;
    if (isPaused(t)) {
      return t.you.isCreator
        ? quiet('Игра на паузе', `<button class="cta" type="button" data-do="start">Продолжить</button>`)
        : quiet('Пауза. Ждём, когда создатель продолжит');
    }
    if (t.hand?.runItTwice) return voteRow(t);
    if (!me) {
      if (!t.running && !t.lastHand && t.you.isCreator) return '';
      const free = freeSeats(t).length;
      return `<div class="quietrow spect">
        <p><em class="badge">Зритель</em>${free ? 'Нажми на свободное место, чтобы сесть' : 'Свободных мест нет, можно смотреть'}</p>
        ${free ? `<button class="cta" type="button" data-do="r-seat">Сесть</button>` : ''}
      </div>`;
    }
    if (me.sittingOut) {
      const owes = me.owesBlind ? '. Вернёшься — поставишь большой блайнд' : ', раздачи идут без тебя';
      return quiet(`Ты отошёл${owes}`, `<button class="cta" type="button" data-do="sitin">Вернуться</button>`);
    }
    if (waitsForNext(t, t.you.seat!)) return quiet('<i class="dot"></i>В игре со следующей раздачи', straddleChip(t));
    if (!t.hand && t.lastHand && t.running) {
      return `${showRow(t)}<div class="quietrow"><p data-clock="status"></p>${straddleChip(t)}</div>`;
    }
    if (t.hand && (!me.inHand || me.folded) && straddleOffer(t)) return quiet('Ждём следующую раздачу', straddleChip(t));
    return '';
  }

  /* ---------- table sheet ---------- */

  function settings(t: TableView): string {
    const r = t.rules;
    if (!t.you.isCreator) {
      const on = (b: boolean) => (b ? 'вкл' : 'выкл');
      return `<div class="sgroup"><p class="lbl">Правила</p>
        <p class="note">Стрэддл: ${on(r.straddle)} · Раздать дважды: ${on(r.runItTwice)}</p></div>`;
    }
    const sw = (rule: string, on: boolean, label: string) =>
      `<button type="button" class="switch" role="switch" aria-checked="${on}" data-do="r-rule" data-rule="${rule}" aria-label="${label}"><i></i></button>`;
    const group = t.groupLink
      ? `<div class="optrow"><span><b>Группа для звонка</b><small class="linkish">${esc(t.groupLink.replace('https://', ''))}</small></span>
          <button class="cta plain sm" type="button" data-do="r-group-clear">Убрать</button></div>`
      : `<div class="optrow"><span><b>Группа для звонка</b><small>у всех появится «Позвонить в группу»</small></span></div>
         <div class="joinrow"><label class="fld"><input data-rdraft="group" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="t.me/+… или @группа" value="${esc(drafts.group)}" /></label>
           <button class="cta" type="button" data-do="r-group-save">Сохранить</button></div>`;
    return `<div class="sgroup">
      <p class="lbl">Правила</p>
      <div class="optrow"><span><b>Стрэддл</b><small>2 ББ вслепую от игрока после большого блайнда</small></span>${sw('straddle', r.straddle, 'Стрэддл')}</div>
      <div class="optrow"><span><b>Раздать дважды</b><small>при олл-ине до ривера игроки решают сами</small></span>${sw('runItTwice', r.runItTwice, 'Раздать дважды')}</div>
      ${group}
    </div>`;
  }

  function manage(t: TableView, m: MemberView): string {
    if (!t.you.isCreator) return '';
    const busy = inPlay(t, m.userId);
    const self = m.userId === t.you.userId;
    const take = m.chips > 0
      ? `<div class="joinrow take">
          <label class="fld"><span>Забрать</span><input data-rdraft="take" inputmode="numeric" autocomplete="off" value="${esc(drafts.take)}" ${busy ? 'disabled' : ''} /></label>
          <button class="cta plain" type="button" data-do="r-take-all" data-user="${esc(m.userId)}" ${busy ? 'disabled' : ''}>Всё</button>
          <button class="cta plain" type="button" data-do="r-take" data-user="${esc(m.userId)}" ${busy ? 'disabled' : ''}>Забрать</button>
        </div>`
      : '';
    const kick = self
      ? ''
      : kickAsk === m.userId
        ? `<div class="confirm">
            <p>Убрать ${esc(m.name)} из-за стола? ${m.chips ? `${chipsText(m.chips)} фишек спишутся. ` : ''}${busy ? 'Карты сбросятся сразу, место освободится после раздачи.' : 'Вернуться можно будет только зрителем.'}</p>
            <div class="arow"><button class="link" type="button" data-do="r-kick-cancel">Отмена</button><button class="cta danger" type="button" data-do="r-kick" data-user="${esc(m.userId)}">Убрать</button></div>
          </div>`
        : `<button class="link danger" type="button" data-do="r-kick-ask" data-user="${esc(m.userId)}">Убрать из-за стола</button>`;
    return `<div class="manage">${take}${kick}</div>`;
  }

  /* ---------- events ---------- */

  function onClick(event: MouseEvent): void {
    const el = (event.target as HTMLElement).closest<HTMLElement>('[data-do^="r-"]');
    const t = last;
    if (!el || !t || (el as HTMLButtonElement).disabled) return;
    const d = el.dataset;
    const me = t.you.seat === null ? null : t.seats[t.you.seat];
    switch (d.do) {
      case 'r-vote':
        kit.haptic.tap('medium');
        kit.send({ t: 'runTwice', agree: d.agree === '1' });
        return;
      case 'r-show-both':
        kit.haptic.tap();
        kit.send({ t: 'show', cards: [0, 1] });
        kit.sounds.flip();
        return;
      case 'r-show-pick':
        kit.haptic.select();
        picking = true;
        return kit.redraw();
      case 'r-show-one':
        kit.haptic.tap();
        picking = false;
        kit.send({ t: 'show', cards: [Number(d.i)] });
        kit.sounds.flip();
        return kit.redraw();
      case 'r-show-cancel':
        kit.haptic.select();
        picking = false;
        return kit.redraw();
      case 'r-show-none':
        kit.haptic.select();
        kit.send({ t: 'muck' });
        dismissed = held?.handId ?? null;
        picking = false;
        return kit.redraw();
      case 'r-rabbit':
        kit.haptic.tap();
        kit.send({ t: 'rabbit' });
        return;
      case 'r-straddle':
        kit.haptic.select();
        kit.send({ t: 'straddle', on: !me?.straddle });
        return;
      case 'r-away':
        if (!me) return;
        kit.haptic.tap();
        kit.send({ t: me.sittingOut ? 'sitIn' : 'sitOut' });
        return;
      case 'r-seat': {
        const seat = freeSeats(t)[0];
        if (seat === undefined) return;
        kit.haptic.tap();
        kit.send({ t: 'sit', seat });
        return;
      }
      case 'r-rule':
        kit.haptic.select();
        kit.send(d.rule === 'straddle' ? { t: 'rules', straddle: !t.rules.straddle } : { t: 'rules', runItTwice: !t.rules.runItTwice });
        return;
      case 'r-group-save': {
        const link = groupLink(drafts.group);
        if (!link) return kit.flash('Нужна ссылка на группу: t.me/… или @название');
        kit.haptic.tap();
        kit.send({ t: 'group', link });
        drafts.group = '';
        return kit.flash('Кнопка звонка появилась у всех');
      }
      case 'r-group-clear':
        kit.haptic.select();
        kit.send({ t: 'group', link: null });
        return;
      case 'r-take-all':
      case 'r-take': {
        const chips = t.members.find((m) => m.userId === d.user)?.chips ?? 0;
        const amount = d.do === 'r-take-all' ? chips : Number(drafts.take);
        if (!Number.isInteger(amount) || amount < 1 || amount > chips) return kit.flash(`Можно забрать от 1 до ${chipsText(chips)}`);
        kit.haptic.tap('medium');
        kit.send({ t: 'take', userId: d.user!, amount });
        drafts.take = '';
        return kit.redraw();
      }
      case 'r-kick-ask':
        kit.haptic.select();
        kickAsk = d.user!;
        return kit.redraw();
      case 'r-kick-cancel':
        kit.haptic.select();
        kickAsk = null;
        return kit.redraw();
      case 'r-kick':
        kit.haptic.tap('medium');
        kit.buzz.felt('heavy');
        kit.send({ t: 'kick', userId: d.user! });
        kickAsk = null;
        return kit.redraw();
    }
  }

  kit.root.addEventListener('click', onClick);
  kit.root.addEventListener('input', (event) => {
    const el = event.target as HTMLInputElement;
    const key = el.dataset.rdraft as keyof typeof drafts | undefined;
    if (key) drafts[key] = el.value;
  });

  return {
    state,
    sync,
    tick,
    dock,
    settings,
    manage,
    reset() {
      last = null;
      held = null;
      dismissed = null;
      picking = false;
      askedFor = -1;
      wasPaused = null;
      kickAsk = null;
      voteKey = '';
    },
  };
}
