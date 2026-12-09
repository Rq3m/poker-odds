import { cardsLabel, type Card } from '../../../src/engine/cards.ts';
import { handName } from '../../../src/engine/names.ts';
import { evaluateHand, VARIANTS, type Variant } from '../../../src/engine/variants.ts';

export interface SummaryPlayer {
  userId: string;
  name: string;
  seat: number;
  net: number;
  won: number;
  folded: boolean;
  showdown: boolean;
  shown: Card[];
}

/** The public part of a finished hand: no hole card that was not shown. */
export interface HandSummary {
  tableId: string;
  handId: number;
  at: number;
  variant: Variant;
  smallBlind: number;
  bigBlind: number;
  board: Card[];
  runs: Card[][] | null;
  pot: number;
  byFold: boolean;
  pots: { amount: number; winners: string[] }[];
  players: SummaryPlayer[];
}

const VARIANT_NAMES: Record<Variant, string> = { holdem: 'холдем', omaha: 'омаха', shortdeck: 'шорт-дек' };

const chips = (n: number): string => Math.abs(n).toLocaleString('ru-RU');
const signed = (n: number): string => (n > 0 ? `+${chips(n)}` : n < 0 ? `−${chips(n)}` : '0');
const lower = (s: string): string => s[0]!.toLowerCase() + s.slice(1);

function playerLine(h: HandSummary, p: SummaryPlayer): string {
  const parts: string[] = [];
  if (p.shown.length) {
    let cards = cardsLabel(p.shown);
    if (p.shown.length === VARIANTS[h.variant].holeCards && h.board.length === 5) {
      cards += `, ${lower(handName(evaluateHand(h.variant, p.shown, h.board)))}`;
    }
    parts.push(cards);
  }
  if (p.folded) parts.push('пас');
  parts.push(signed(p.net));
  return `${p.name}: ${parts.join(', ')}`;
}

export function shareText(h: HandSummary, title: string | null): string {
  const names = new Map(h.players.map((p) => [p.userId, p.name]));
  const lines = [
    [`Раздача №${h.handId}`, title, `${VARIANT_NAMES[h.variant]} ${h.smallBlind}/${h.bigBlind}`]
      .filter(Boolean)
      .join(' · '),
  ];
  const boards = h.runs ?? (h.board.length ? [h.board] : []);
  boards.forEach((b, i) => lines.push(`${boards.length > 1 ? `Борд ${i + 1}` : 'Борд'}: ${cardsLabel(b)}`));
  for (const p of h.players) lines.push(playerLine(h, p));
  h.pots.forEach((pot, i) => {
    const who = pot.winners.map((id) => names.get(id)).join(', ');
    lines.push(`${i === 0 ? 'Банк' : 'Побочный банк'} ${chips(pot.amount)} — ${who}`);
  });
  return lines.join('\n');
}
