import { shares } from './chips.ts';
import { MAX_SEATS, type HandView, type Street, type TableView } from './protocol.ts';

export interface Payout {
  seat: number;
  amount: number;
}

/** What happened between two table states, in the order it is played on the felt. */
export type Step =
  | { kind: 'bomb'; seats: number[]; amount: number }
  | { kind: 'deal'; seats: number[] }
  | { kind: 'bet'; seat: number; amount: number }
  | { kind: 'fold'; seat: number }
  | { kind: 'collect'; bets: Payout[] }
  | { kind: 'board'; from: number; cards: string[] }
  | { kind: 'reveal'; seats: number[] }
  | { kind: 'runout'; from: number; board: string[]; hands: { seat: number; cards: string[] }[] }
  | { kind: 'payout'; pots: Payout[][] }
  | { kind: 'twice'; from: number; runs: { board: string[]; pots: Payout[][] }[] };

/** What each seat has put in on a street, by the action log. */
export function streetBets(h: HandView, street: Street): Map<number, number> {
  const out = new Map<number, number>();
  for (const a of h.actions) if (a.street === street) out.set(a.seat, a.to);
  return out;
}

/** Seats dealt into a hand, in dealing order: from the seat after the button, round the table. */
export function dealOrder(t: TableView): number[] {
  const h = t.hand;
  if (!h) return [];
  const order: number[] = [];
  for (let i = 1; i <= MAX_SEATS; i++) {
    const seat = (h.button + i) % MAX_SEATS;
    if (t.seats[seat]?.inHand) order.push(seat);
  }
  return order;
}

const seatIndex = (t: TableView, userId: string) => t.seats.findIndex((s) => s?.userId === userId);

function betSteps(prev: TableView, next: TableView): Step[] {
  const out: Step[] = [];
  next.seats.forEach((s, i) => {
    const before = prev.seats[i]?.userId === s?.userId ? (prev.seats[i]?.bet ?? 0) : 0;
    if (s && s.bet > before) out.push({ kind: 'bet', seat: i, amount: s.bet - before });
  });
  return out;
}

function foldSteps(prev: TableView, next: TableView): Step[] {
  return next.seats.flatMap((s, i) => {
    const was = prev.seats[i];
    return s && s.inHand && s.folded && was?.userId === s.userId && was.inHand && !was.folded ? [{ kind: 'fold' as const, seat: i }] : [];
  });
}

function boardStep(from: number, board: string[]): Step[] {
  return board.length > from ? [{ kind: 'board', from, cards: board.slice(from) }] : [];
}

/** Street over: the last bets go in, then everything on the street slides to the pot. */
function closeStreet(prev: TableView, h: HandView, street: Street): Step[] {
  const final = streetBets(h, street);
  const out: Step[] = [];
  for (const [seat, to] of final) {
    const before = prev.seats[seat]?.bet ?? 0;
    if (to > before) out.push({ kind: 'bet', seat, amount: to - before });
  }
  const bets = [...final].filter(([, to]) => to > 0).map(([seat, amount]) => ({ seat, amount }));
  if (bets.length) out.push({ kind: 'collect', bets });
  return out;
}

function payouts(prev: TableView, pots: readonly { amount: number; winners: string[] }[]): Payout[][] {
  return pots
    .filter((p) => p.amount > 0 && p.winners.length)
    .map((p) => {
      const seats = p.winners.map((id) => seatIndex(prev, id));
      return shares(p.amount, seats.length)
        .map((amount, k) => ({ seat: seats[k]!, amount }))
        .filter((x) => x.seat >= 0);
    })
    .filter((p) => p.length);
}

/** After the hand: cards turned up with «show», and my rabbit cards. */
function afterHand(prev: TableView, next: TableView): Step[] {
  const a = prev.lastHand;
  const b = next.lastHand;
  if (!a || !b || a.id !== b.id) return [];
  const out: Step[] = [];
  const flipped = Object.keys(b.shown).filter((id) => b.shown[id]!.cards.length > (a.shown[id]?.cards.length ?? 0));
  const seats = flipped.map((id) => seatIndex(next, id)).filter((i) => i >= 0);
  if (seats.length) out.push({ kind: 'reveal', seats });
  if (!prev.you.rabbit && next.you.rabbit?.length) out.push({ kind: 'board', from: b.board.length, cards: next.you.rabbit });
  return out;
}

function handOver(prev: TableView, next: TableView): Step[] {
  const h = prev.hand!;
  const last = next.lastHand!;
  const out: Step[] = [];
  if (last.byFold && h.toActSeat !== null && prev.seats[h.toActSeat] && !prev.seats[h.toActSeat]!.folded) out.push({ kind: 'fold', seat: h.toActSeat });
  const total = last.pots.reduce((sum, p) => sum + p.amount, 0);
  const extra = total - h.pot;
  const bets = new Map<number, number>();
  prev.seats.forEach((s, i) => s && s.bet > 0 && bets.set(i, s.bet));
  if (extra > 0 && h.toActSeat !== null) {
    out.push({ kind: 'bet', seat: h.toActSeat, amount: extra });
    bets.set(h.toActSeat, (bets.get(h.toActSeat) ?? 0) + extra);
  }
  if (bets.size) out.push({ kind: 'collect', bets: [...bets].map(([seat, amount]) => ({ seat, amount })) });

  const shownSeats = Object.keys(last.shown)
    .map((id) => seatIndex(prev, id))
    .filter((i) => i >= 0);
  const from = h.board.length;
  if (last.runs) {
    if (shownSeats.length) out.push({ kind: 'reveal', seats: shownSeats });
    out.push({ kind: 'twice', from, runs: last.runs.map((r) => ({ board: r.board, pots: payouts(prev, r.pots) })) });
    return out;
  }
  if (!last.byFold && last.board.length > from && shownSeats.length >= 2) {
    out.push({ kind: 'reveal', seats: shownSeats });
    out.push({
      kind: 'runout',
      from,
      board: last.board,
      hands: shownSeats.map((seat) => ({ seat, cards: last.shown[prev.seats[seat]!.userId]!.cards })),
    });
  } else {
    out.push(...boardStep(from, last.board));
    if (!last.byFold && shownSeats.length) out.push({ kind: 'reveal', seats: shownSeats });
  }

  const pots = payouts(prev, last.pots);
  if (pots.length) out.push({ kind: 'payout', pots });
  return out;
}

export function stepsBetween(prev: TableView | null, next: TableView): Step[] {
  if (!prev) return [];
  const a = prev.hand;
  const b = next.hand;
  if (b && a?.id !== b.id) {
    const seats = dealOrder(next);
    const deal: Step[] = b.bomb ? [{ kind: 'bomb', seats, amount: b.bomb }] : [];
    deal.push({ kind: 'deal', seats });
    next.seats.forEach((s, i) => s && s.bet > 0 && deal.push({ kind: 'bet', seat: i, amount: s.bet }));
    return [...deal, ...boardStep(0, b.board)];
  }
  if (a && b) {
    const folds = foldSteps(prev, next);
    if (a.street === b.street) return [...folds, ...betSteps(prev, next), ...boardStep(a.board.length, b.board)];
    const reopened: TableView = { ...prev, seats: prev.seats.map((s) => s && { ...s, bet: 0 }) };
    return [...folds, ...closeStreet(prev, b, a.street), ...boardStep(a.board.length, b.board), ...betSteps(reopened, next)];
  }
  if (a && !b && next.lastHand?.id === a.id) return handOver(prev, next);
  if (!a && !b) return afterHand(prev, next);
  return [];
}

/** Leave room for payouts and the result. Skip staging on late packets. */
export function runoutGap(remaining: number, animation: number, streets: number, payout: number): number | null {
  const available = Math.min(9600, remaining) - animation - payout - 650;
  return available < 250 * (streets + 1) ? null : Math.min(2000, available / (streets + 1));
}
