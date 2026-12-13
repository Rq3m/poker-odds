import { winningFives } from './winners.ts';
import { esc, face } from './draw.ts';
import type { LastHandView, TableView } from './protocol.ts';
import { nameOf } from './state.ts';

const lengths = { preflop: 0, flop: 3, turn: 4, river: 5 };
const labels = { sb: 'МБ', bb: 'ББ', post: 'Блайнд', straddle: 'Страддл', bomb: 'Бомб-пот',
  fold: 'Пас', check: 'Чек', call: 'Колл до', bet: 'Ставка', raise: 'Рейз до', allin: 'Олл-ин до' };

export function replayFrames(last: LastHandView, resolve?: (id: string) => string | undefined) {
  const frames: { title: string; board: string[]; pot: number; final: boolean }[] = [];
  const log = last.replay;
  if (log) {
    let pot = log.players.reduce((sum, p) => sum + p.ante, 0);
    const bets = new Map<string, number>();
    const board = last.runs?.[0]?.board ?? last.board;
    let seen = 0;
    const add = (title: string) => frames.push({ title, board: board.slice(0, seen), pot, final: false });
    const advance = (n: number) => {
      for (const k of [3, 4, 5]) if (seen < k && k <= Math.min(n, board.length)) {
        seen = k;
        add(k === 3 ? 'Флоп' : k === 4 ? 'Тёрн' : 'Ривер');
      }
    };
    if (pot) add('Анте');
    for (const a of log.actions) {
      advance(lengths[a.street]);
      const key = a.street + a.seat;
      pot += a.to - (bets.get(key) ?? 0);
      bets.set(key, a.to);
      const amount = a.action === 'check' || a.action === 'fold' ? '' : ' ' + a.to;
      const player = log.players.find(p => p.seat === a.seat);
      const who = (player && resolve?.(player.userId)) || `Место ${a.seat + 1}`;
      add(`${who} · ${labels[a.action]}${amount}${a.auto ? ' · авто' : ''}`);
    }
    advance(board.length);
    const second = last.runs?.[1]?.board;
    if (second) for (const n of [3, 4, 5]) {
      if (second.slice(0, n).some((c, i) => board[i] !== c))
        frames.push({ title: 'Вторая доска', board: second.slice(0, n), pot, final: false });
    }
  }
  frames.push({ title: log ? 'Итог' : 'Итог · журнал действий недоступен', board: last.board,
    pot: last.pots.reduce((sum, p) => sum + p.amount, 0), final: true });
  return frames;
}

export function replayBody(t: TableView, index: number): string {
  const last = t.lastHand!;
  const frames = replayFrames(last, id => t.members.find(m => m.userId === id)?.name ?? t.seats.find(s => s?.userId === id)?.name);
  const f = frames[index]!;
  const end = frames.length - 1;
  const cards = (codes: string[]) => codes.map(c => face(c)).join('');
  const player = (id: string) => esc(nameOf(t, id));
  const fives = f.final ? winningFives(last, t.variant ?? 'holdem') : [];
  const result = (last.runs ?? [last]).map((r, run) => `<div class="rp-cards">${cards(r.board)}</div>
    ${r.pots.map(p => `<p>${p.winners.map(player).join(' + ')} · банк ${p.amount}</p>`).join('')}
    ${fives.filter(five => five.run === run).map(five => `<small>Пятёрка · ${player(five.userId)}</small><div class="rp-cards">${cards(five.cards)}</div>`).join('')}`).join('');
  return `<div class="sbody rp">
    <div class="slide"><button class="ib sm" data-do="seek" data-step="${index-1}" aria-label="Назад" ${index ? '' : 'disabled'}>‹</button>
    <input type="range" min="0" max="${end}" value="${index}" data-seek aria-label="Шаг повтора">
    <button class="ib sm" data-do="seek" data-step="${index+1}" aria-label="Вперёд" ${index < end ? '' : 'disabled'}>›</button></div>
    <p class="note">${index+1} / ${end+1} · Банк ${f.pot}</p><strong>${esc(f.title)}</strong>
    ${f.final ? result : `<div class="rp-cards">${cards(f.board)}</div>`}
    ${(last.replay?.players ?? Object.keys(last.delta).map(userId => ({ userId, seat: -1 }))).map(({ seat, userId }) =>
      `<div class="rp-player">${seat < 0 ? '' : seat+1 + ' · '}${player(userId)}
      ${f.final ? `<span>${cards(last.shown[userId]?.cards ?? [])}</span><b>${last.delta[userId] ?? ''}</b>` : ''}</div>`).join('')}
  </div>`;
}
