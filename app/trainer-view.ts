import { STREETS, actionLabel } from '../src/engine/actions.ts';
import { pct } from '../src/engine/analyze.ts';
import type { Card } from '../src/engine/cards.ts';
import { styleLabel } from '../src/engine/ranges.ts';
import { scoreCall, scoreGuess, type CallScore, type GuessScore, type TrainerQuestion } from '../src/engine/trainer.ts';
import type { Tone } from './history.ts';
import { PROGRESS_KEY, averageError, callRate, parseProgress, record, restartSession, sessionAt } from './progress.ts';
import type { Request, Response } from './worker.ts';

export interface TrainerDeps {
  root: HTMLElement;
  /** Full-size card face, or an empty slot when the card is null. */
  card: (c: Card | null, caption: string) => string;
  chip: (c: Card) => string;
  haptic: { select(): void; tap(style?: 'light' | 'medium'): void; verdict(tone: Tone): void };
  read(key: string): string | null;
  write(key: string, value: string): void;
}

type Done = { kind: 'equity'; guess: number; score: GuessScore } | { kind: 'call'; call: boolean; score: CallScore };

const STREET_BY_COUNT = ['префлоп', '', '', 'флоп', 'тёрн', 'ривер'];
const BOARD_CAPTIONS = ['флоп', 'флоп', 'флоп', 'тёрн', 'ривер'];
const GRADE: Record<GuessScore['grade'], [Tone, string]> = {
  exact: ['go', 'Точно!'],
  close: ['go', 'Близко'],
  near: ['edge', 'Рядом'],
  miss: ['no', 'Мимо'],
};

const plural = (n: number, one: string, few: string, many: string): string => {
  const t = n % 100;
  const u = t % 10;
  return t >= 11 && t <= 14 ? many : u === 1 ? one : u >= 2 && u <= 4 ? few : many;
};
const points = (n: number) => `${n > 0 ? '+' : ''}${n} ${plural(n, 'очко', 'очка', 'очков')}`;
const fmt = (x: number) => (x * 100).toFixed(1);
const ppAbs = (x: number) => `${Math.abs(x * 100).toFixed(1)} п.п.`;
const seed = () => (Math.random() * 2 ** 32) >>> 0;

export function mountTrainer(d: TrainerDeps): { show(): void; hide(): void } {
  const { root, haptic } = d;
  let worker: Worker | null = null;
  let requestId = 0;
  let inFlight = false;
  let current: TrainerQuestion | null = null;
  let queued: TrainerQuestion | null = null;
  let done: Done | null = null;
  let guess = 50;
  let visible = false;
  let progress = parseProgress(d.read(PROGRESS_KEY), Date.now());

  /** Keeps one question being dealt in the worker until there is one to show and one in reserve. */
  function deal(): void {
    if (inFlight || (current && queued)) return;
    if (!worker) {
      worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event: MessageEvent<Response>) => {
        inFlight = false;
        const r = event.data;
        if (r.kind === 'train') {
          if (current) queued = r.question;
          else present(r.question);
        }
        deal();
      };
      worker.onerror = () => {
        inFlight = false;
      };
    }
    inFlight = true;
    worker.postMessage({ id: ++requestId, kind: 'train', seed: seed() } satisfies Request);
  }

  function present(q: TrainerQuestion): void {
    current = q;
    done = null;
    guess = 50;
    if (visible) render();
    deal();
  }

  function next(): void {
    haptic.tap();
    current = null;
    if (queued) {
      const q = queued;
      queued = null;
      present(q);
      return;
    }
    render();
    deal();
  }

  function answer(result: Done): void {
    done = result;
    const s = result.score;
    const tone = result.kind === 'equity' ? GRADE[result.score.grade][0] : result.score.correct ? 'go' : 'no';
    haptic.verdict(tone);
    progress = record(
      progress,
      result.kind === 'equity'
        ? { kind: 'equity', error: result.score.error, points: s.points, hit: result.score.hit }
        : { kind: 'call', correct: result.score.correct, points: s.points },
      Date.now(),
    );
    d.write(PROGRESS_KEY, JSON.stringify(progress));
    render();
  }

  /* ---------- views ---------- */

  function statView(): string {
    const s = sessionAt(progress, Date.now());
    return `<div class="tstat">
      <span>очки <b>${s.score}</b></span><span>серия <b>${s.streak}</b></span><span>лучшая <b>${s.best}</b></span>
      <button class="link" type="button" data-restart ${s.answered ? '' : 'disabled'}>Заново</button>
    </div>`;
  }

  function footView(): string {
    const avg = averageError(progress);
    const rate = callRate(progress);
    const n = progress.guesses + progress.calls;
    if (!n) return '<p class="foot">Точный ответ считает тот же движок, что и стол</p>';
    const parts = [`${n} ${plural(n, 'ответ', 'ответа', 'ответов')}`];
    if (avg !== null) parts.push(`средняя ошибка ${avg.toFixed(1)} п.п.`);
    if (rate !== null) parts.push(`колл/фолд верно ${Math.round(rate * 100)}%`);
    return `<p class="foot">За всё время: ${parts.join(' · ')}</p>`;
  }

  function spotView(q: TrainerQuestion): string {
    const { query: s } = q;
    const moves = s.actions ? STREETS.filter((st) => s.actions![st]).map((st) => actionLabel(st, s.actions![st]!)).join(', ') : '';
    const board = Array.from({ length: 5 }, (_, i) => d.card(s.board[i] ?? null, BOARD_CAPTIONS[i]!)).join('');
    const dead = s.dead.length ? `<span class="chips">${s.dead.map(d.chip).join('')}</span>` : '<span class="none">нет</span>';
    return `<section class="tspot">
      <p class="tmeta"><b>${STREET_BY_COUNT[s.board.length]}</b> · против ${s.opponents} · ${styleLabel(s.style, s.opponents)}${moves ? `<br><span>${moves}</span>` : ''}</p>
      <div class="cards">${board}</div>
      <div class="trow">
        <div><p class="lbl">Рука</p><div class="cards">${s.hero.map((c) => d.card(c, '')).join('')}</div></div>
        <div class="end"><p class="lbl">Вышли</p>${dead}</div>
      </div>
    </section>`;
  }

  function questionView(q: TrainerQuestion): string {
    if (q.kind === 'call') {
      return `<section class="tq">
        <p class="tqh">Банк <b>${q.query.pot}</b> с его ставкой, тебе колл <b>${q.query.bet}</b></p>
        <p class="tqs">Колл или фолд?</p>
        <div class="seg txt tcall"><button type="button" data-call="0">Фолд</button><button type="button" data-call="1">Колл</button></div>
      </section>`;
    }
    return `<section class="tq">
      <p class="tqh">Сколько у тебя эквити?</p>
      <div class="dial">
        <button class="ib sm" type="button" data-step="-1" aria-label="Меньше на 1">−</button>
        <output class="eq" aria-live="polite"><span class="n">${guess}</span><span class="u">%</span></output>
        <button class="ib sm" type="button" data-step="1" aria-label="Больше на 1">+</button>
      </div>
      <input class="slider" type="range" min="0" max="100" step="1" value="${guess}" style="--v:${guess}%" aria-label="Эквити, процентов" />
      <button class="cta" type="button" data-answer>Ответить</button>
    </section>`;
  }

  function doneView(q: TrainerQuestion, r: Done): string {
    const eq = q.equity.equity;
    const accuracy = q.equity.exact ? 'точно' : `±${(q.equity.stdError * 100).toFixed(1)}`;
    let plate: string;
    let you: string;
    let tick: number;
    if (r.kind === 'equity') {
      const [tone, word] = GRADE[r.score.grade];
      plate = `<div class="plate ${tone} pop"><b>${word}</b><span>${points(r.score.points)}<br>ошибка ${r.score.error.toFixed(1)} п.п.</span></div>`;
      you = `ты сказал <b>${r.guess}%</b>`;
      tick = r.guess / 100;
    } else {
      const s = r.score;
      const tone = !s.correct ? 'no' : s.right === 'either' ? 'edge' : 'go';
      const word = !s.correct ? 'Неверно' : s.right === 'either' ? 'На грани' : 'Верно';
      const line = s.right === 'either' ? 'оба ответа верны' : s.correct ? `${s.margin > 0 ? 'запас' : 'не хватает'} ${ppAbs(s.margin)}` : `ошибка ${s.error.toFixed(1)} п.п.`;
      plate = `<div class="plate ${tone} pop"><b>${word}</b><span>${points(s.points)}<br>${line}</span></div>`;
      const right = s.right === 'either' ? 'оба' : s.right === 'call' ? 'колл' : 'фолд';
      you = `нужно <b>${pct(q.required!)}</b><br>ты: ${r.call ? 'колл' : 'фолд'} · верно: ${right}`;
      tick = q.required!;
    }
    return `<section class="tq done">
      ${plate}
      <div class="tans">
        <div class="eq"><span class="n">${fmt(eq)}</span><span class="u">%</span></div>
        <p>эквити · ${accuracy}<br>${you}</p>
      </div>
      <div class="meter" aria-hidden="true"><i style="width:${fmt(eq)}%"></i><s style="left:${(tick * 100).toFixed(1)}%"></s></div>
      <button class="cta" type="button" data-next>Дальше</button>
    </section>`;
  }

  function render(): void {
    const body = current
      ? spotView(current) + (done ? doneView(current, done) : questionView(current))
      : '<section class="tspot"><p class="wait">Раздаю…</p></section>';
    root.innerHTML = statView() + body + footView();
  }

  /* ---------- input ---------- */

  function setGuess(value: number): void {
    const v = Math.max(0, Math.min(100, Math.round(value)));
    if (v === guess) return;
    guess = v;
    haptic.select();
    root.querySelector('output .n')!.textContent = String(v);
    const slider = root.querySelector<HTMLInputElement>('.slider')!;
    slider.value = String(v);
    slider.style.setProperty('--v', `${v}%`);
  }

  root.addEventListener('input', (event) => {
    const slider = (event.target as HTMLElement).closest<HTMLInputElement>('.slider');
    if (slider) setGuess(Number(slider.value));
  });

  root.addEventListener('click', (event) => {
    const el = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!el || el.disabled) return;
    if (el.dataset.step) return setGuess(guess + Number(el.dataset.step));
    if (el.hasAttribute('data-restart')) {
      progress = restartSession(progress, Date.now());
      d.write(PROGRESS_KEY, JSON.stringify(progress));
      haptic.tap();
      return render();
    }
    if (el.hasAttribute('data-next')) return next();
    if (!current || done) return;
    if (el.hasAttribute('data-answer') && current.kind === 'equity') {
      return answer({ kind: 'equity', guess, score: scoreGuess(guess, current.equity.equity) });
    }
    if (el.dataset.call && current.kind === 'call') {
      const call = el.dataset.call === '1';
      answer({ kind: 'call', call, score: scoreCall(call, current.equity.equity, current.required!) });
    }
  });

  let start: { x: number; y: number; id: number } | null = null;
  root.addEventListener('pointerdown', (event) => {
    start = (event.target as HTMLElement).closest('.slider') ? null : { x: event.clientX, y: event.clientY, id: event.pointerId };
  });
  root.addEventListener('pointerup', (event) => {
    if (!start || start.id !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    start = null;
    if (done && dx < -70 && Math.abs(dy) < Math.abs(dx) / 2) next();
  });

  return {
    show() {
      visible = true;
      deal();
      render();
    },
    hide() {
      visible = false;
    },
  };
}
