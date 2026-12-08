import type { LastHandView } from './protocol.ts';

/** After this long without a hand the next one starts a new evening at the table. */
export const EVENING_GAP = 6 * 60 * 60 * 1000;

export interface Biggest {
  handId: number;
  amount: number;
  winners: string[];
  category: number | null;
}

export interface Evening {
  tableId: string;
  startedAt: number;
  at: number;
  lastId: number;
  hands: number;
  net: Record<string, number>;
  names: Record<string, string>;
  biggest: Biggest | null;
}

export const newEvening = (tableId: string, now: number): Evening => ({
  tableId,
  startedAt: now,
  at: now,
  lastId: 0,
  hands: 0,
  net: {},
  names: {},
  biggest: null,
});

/** The evening a hand belongs to: the running one, or a fresh one for another table or after a long break. */
export function eveningFor(e: Evening | null, tableId: string, now: number): Evening {
  return e && e.tableId === tableId && now - e.at < EVENING_GAP ? e : newEvening(tableId, now);
}

/** Count a finished hand once; names are taken as they are at the table now. */
export function addHand(e: Evening, last: LastHandView, names: Record<string, string>, now: number): Evening {
  if (last.id <= e.lastId) return e;
  const net = { ...e.net };
  for (const [id, d] of Object.entries(last.delta)) net[id] = (net[id] ?? 0) + d;
  const named = { ...e.names };
  for (const id of Object.keys(last.delta)) if (names[id]) named[id] = names[id];
  const amount = last.pots.reduce((sum, p) => sum + p.amount, 0);
  let biggest = e.biggest;
  if (!biggest || amount > biggest.amount) {
    const winners = [...new Set(last.pots.flatMap((p) => p.winners))];
    const top = last.pots[0]?.winners[0];
    biggest = { handId: last.id, amount, winners, category: last.byFold || !top ? null : (last.shown[top]?.category ?? null) };
  }
  return { ...e, at: now, lastId: last.id, hands: e.hands + 1, net, names: named, biggest };
}

export interface Row {
  userId: string;
  name: string;
  net: number;
}

/** Players best first; everyone who played a hand is in, even at zero. */
export function standings(e: Evening): Row[] {
  return Object.entries(e.net)
    .map(([userId, net]) => ({ userId, name: e.names[userId] ?? 'Игрок', net }))
    .sort((a, b) => b.net - a.net || a.name.localeCompare(b.name, 'ru'));
}

export function parseEvening(raw: string | null): Evening | null {
  if (!raw) return null;
  try {
    const e = JSON.parse(raw) as Evening;
    const ok =
      typeof e.tableId === 'string' &&
      Number.isFinite(e.at) &&
      Number.isFinite(e.lastId) &&
      Number.isFinite(e.hands) &&
      e.net !== null &&
      typeof e.net === 'object' &&
      Object.values(e.net).every(Number.isFinite) &&
      e.names !== null &&
      typeof e.names === 'object';
    return ok ? e : null;
  } catch {
    return null;
  }
}
