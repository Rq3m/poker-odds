import { fromCode, rankLabel as engineRankLabel, rankOf, suitOf } from '../../src/engine/cards.ts';
import { stackOf } from './chips.ts';

const SUIT = ['c', 'd', 'h', 's'];
const GLYPH = ['♣︎', '♦︎', '♥︎', '♠︎'];
const SUIT_NAME = ['трефы', 'бубны', 'червы', 'пики'];
const HUES = ['#c8873a', '#3f8f74', '#9b5fc0', '#c0504d', '#3d7fb8', '#b8913d', '#5f9e4d', '#c0628f', '#6a6fc4'];

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const rankText = (r: number) => (r === 12 ? 'А' : engineRankLabel(r));

export function cardParts(code: string): { rank: string; suit: string; glyph: string; label: string } {
  const c = fromCode(code);
  const rank = rankText(rankOf(c));
  return { rank, suit: SUIT[suitOf(c)]!, glyph: GLYPH[suitOf(c)]!, label: `${rank} ${SUIT_NAME[suitOf(c)]}` };
}

/** A card face up. */
export function face(code: string, extra = ''): string {
  const p = cardParts(code);
  return `<span class="pc ${p.suit}${extra}" data-r="${p.rank}" data-s="${p.glyph}" role="img" aria-label="${p.label}"></span>`;
}

/** A card that can turn over: the face on one side, the chosen back on the other. */
export function card3(code: string | null, up: boolean, extra = ''): string {
  return `<span class="c3${up && code ? ' up' : ''}${extra}">${code ? face(code) : '<span class="pc blank"></span>'}<i class="cb"></i></span>`;
}

export function stack(amount: number, columns?: number): string {
  return stackOf(amount, columns)
    .map((c) => `<span class="col" aria-label="${c.count} × ${c.denom}">${`<i class="chip d${c.denom}"></i>`.repeat(c.count-1)}<i class="chip d${c.denom}" data-denom="${c.denom}"></i></span>`)
    .join('');
}

export const hueOf = (id: string) => {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return HUES[h % HUES.length]!;
};

export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const two = words.length > 1 ? words[0]![0]! + words[1]![0]! : (words[0] ?? '?').slice(0, 1);
  return two.toUpperCase();
}

/** Photo when Telegram gave one, initials on a coloured disc under it in case the photo fails. */
export function avatar(id: string, name: string, photo: string | null | undefined, portrait?: number): string {
  if (portrait !== undefined && Number.isInteger(portrait) && portrait >= 0 && portrait < 30) {
    const tile = portrait < 9 ? portrait : portrait < 18 ? [0,2,3,4,5,7,8,9,10][portrait-9]! : portrait-18;
    const cols = portrait < 9 ? 3 : 4;
    return `<span class="face selected p${portrait<9?0:portrait<18?1:2}" style="--pos:${tile%cols*100/(cols-1)}% ${Math.floor(tile/cols)*50}%"></span>`;
  }
  const img = photo && /^https:\/\//.test(photo) ? `<img src="${esc(photo)}" alt="" loading="lazy" referrerpolicy="no-referrer" />` : '';
  const tile = [...id].reduce((n, c) => (31 * n + c.charCodeAt(0)) % 9, 0);
  return `<span class="face" style="--hue:${hueOf(id)};--portrait:${tile % 3 * 50}% ${Math.floor(tile / 3) * 50}%"><b>${esc(initials(name))}</b>${img}</span>`;
}
