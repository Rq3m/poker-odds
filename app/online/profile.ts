import { esc } from './draw.ts';
import type { LastHandView, TableView } from './protocol.ts';

interface Sample {
  id: number;
  win: boolean;
  moves: number;
  aggressive: number;
  start: string | null;
}

const LIMIT = 200;
const ranks = '23456789TJQKA';

export function startClass(cards: string[]): string {
  const high = cards.map(c => c[0]!).sort((a,b) => ranks.indexOf(b) - ranks.indexOf(a)).join('');
  if (cards.length === 4 || high[0] === high[1]) return high;
  return high + (cards[0]![1] === cards[1]![1] ? 's' : 'o');
}

export function sample(last: LastHandView, me: string, start: string): Sample | null {
  const log = last.replay;
  const player = log?.players.find(p => p.userId === me);
  if (!log || !player) return null;
  let moves = 0, aggressive = 0, voluntary = false;
  const prices = new Map<string, number>();
  for (const a of log.actions) {
    const price = prices.get(a.street) ?? 0;
    prices.set(a.street, Math.max(price, a.to));
    if (a.seat !== player.seat || a.auto || !['check','fold','call','bet','raise','allin'].includes(a.action)) continue;
    moves++;
    if (a.action === 'bet' || a.action === 'raise' || (a.action === 'allin' && a.to > price)) aggressive++;
    if (a.street === 'preflop' && a.action !== 'check' && a.action !== 'fold') voluntary = true;
  }
  return { id: last.id, win: last.pots.some(p => p.winners.includes(me)), moves, aggressive, start: voluntary ? start : null };
}

function restore(raw: string | null): Sample[] {
  try {
    const rows = JSON.parse(raw ?? '[]');
    return rows.filter((s: Sample) => Number.isSafeInteger(s.id) && typeof s.win === 'boolean' &&
      Number.isSafeInteger(s.moves) && Number.isSafeInteger(s.aggressive) && s.moves >= s.aggressive && s.aggressive >= 0 &&
      (s.start === null || (typeof s.start === 'string' && /^[2-9TJQKA]{2,4}[so]?$/.test(s.start)))).slice(-LIMIT);
  } catch { return []; }
}

/** Only an observed private start is paired with its own public result. No card codes are persisted. */
export function localProfile(store: { read(key: string): string | null; write(key: string, value: string): void }) {
  let key = '';
  let pending: { id: number; start: string } | null = null;
  let rows: Sample[] = [];
  return {
    observe(t: TableView) {
      const me = t.you.userId;
      const next = 'poker-online:profile:' + JSON.stringify([me, t.id]);
      if (key !== next) {
        key = next;
        rows = restore(store.read(key));
        pending = null;
      }
      const last = t.lastHand;
      if (pending && last && last.id === pending.id) {
        const row = sample(last, me, pending.start);
        if (row && !rows.some(s => s.id === row.id)) {
          rows = [...rows, row].slice(-LIMIT);
          store.write(key, JSON.stringify(rows));
        }
        pending = null;
      }
      const cards = t.you.hole;
      if (t.hand && cards?.length === (t.variant === 'omaha' ? 4 : 2)) pending = { id: t.hand.id, start: startClass(cards) };
    },
    wins: () => rows.filter(s=>s.win).length,
    view(omaha: boolean) {
      const freq = new Map<string, number>();
      for (const { start } of rows) if (start) freq.set(start, (freq.get(start) ?? 0) + 1);
      const top = [...freq].sort((a,b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0,3);
      const ratio = (n: number, d: number) => d ? `${Math.round(n*100/d)}% · ${n}/${d}` : 'нет решений';
      const moves = rows.reduce((n,s) => n+s.moves, 0);
      const aggressive = rows.reduce((n,s) => n+s.aggressive, 0);
      return `<section class="personal"><b>Мой профиль · ${rows.length} из ${LIMIT}</b>
        <p>На этом устройстве · этот стол. Последние завершённые раздачи, где клиент видел мои карты и журнал действий.</p>
        ${!rows.length ? '<p>Пока нет данных. Сыграй раздачу за этим столом.</p>' : `
        <b>Победы · ${ratio(rows.filter(s => s.win).length, rows.length)}</b>
        <p>Выигран хотя бы один банк или его доля.</p>
        <b>Агрессивность · ${ratio(aggressive, moves)}</b>
        <p>Ставки и повышения среди всех моих решений, включая чек, колл и пас. Без автоходов и обязательных ставок.</p>
        <b>Любимые руки · входов — ${rows.filter(s => s.start).length}</b>
        <p>Чаще всего добровольно вкладывал фишки до флопа. Один вход на раздачу. ${omaha ? 'По рангам без мастей.' : 's — одной масти, o — разных.'}</p>
        <strong>${top.map(([hand,n]) => esc(hand) + ' × ' + n).join(' · ') || 'Пока нет добровольных входов'}</strong>`}
      </section>`;
    },
  };
}
