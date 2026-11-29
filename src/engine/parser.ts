import { STREET_CARDS, STREET_IN, STREETS as STREET_ORDER, type Action, type Actions, type Street } from './actions.ts';
import { CLUBS, DIAMONDS, HEARTS, SPADES, card, cardLabel, cardsLabel, type Card } from './cards.ts';
import { disjointCombos, liveCombos } from './hands.ts';
import { DEFAULT_STYLE, styleLabel, styleRange, type Style } from './ranges.ts';

export interface Query {
  hero: [Card, Card];
  board: Card[];
  dead: Card[];
  opponents: number;
  style: Style;
  pot?: number;
  bet?: number;
  /** What the villains did on each street; absent when nothing was said. */
  actions?: Actions;
}

export type ParseResult = { ok: true; query: Query } | { ok: false; error: string };

export const MAX_OPPONENTS = 8;

type Script = 'cyr' | 'lat' | 'none';

const RANK_CHARS: Record<string, [number, Script]> = {
  '2': [0, 'none'], '3': [1, 'none'], '4': [2, 'none'], '5': [3, 'none'],
  '6': [4, 'none'], '7': [5, 'none'], '8': [6, 'none'], '9': [7, 'none'],
  T: [8, 'lat'], t: [8, 'lat'], J: [9, 'lat'], j: [9, 'lat'], Q: [10, 'lat'], q: [10, 'lat'],
  K: [11, 'lat'], k: [11, 'lat'], A: [12, 'lat'], a: [12, 'lat'],
  'В': [9, 'cyr'], 'в': [9, 'cyr'], 'Д': [10, 'cyr'], 'д': [10, 'cyr'],
  'К': [11, 'cyr'], 'к': [11, 'cyr'], 'Т': [12, 'cyr'], 'т': [12, 'cyr'],
  'А': [12, 'cyr'], 'а': [12, 'cyr'],
};

const SUIT_CHARS: Record<string, [number, Script]> = {
  'т': [0, 'cyr'], 'б': [1, 'cyr'], 'Б': [1, 'cyr'], 'ч': [2, 'cyr'], 'Ч': [2, 'cyr'], 'п': [3, 'cyr'], 'П': [3, 'cyr'],
  c: [0, 'lat'], C: [0, 'lat'], d: [1, 'lat'], D: [1, 'lat'], h: [2, 'lat'], H: [2, 'lat'], s: [3, 'lat'], S: [3, 'lat'],
  '♣': [0, 'none'], '♧': [0, 'none'], '♦': [1, 'none'], '♢': [1, 'none'],
  '♥': [2, 'none'], '♡': [2, 'none'], '♠': [3, 'none'], '♤': [3, 'none'],
};

const SUITED_MARKS = new Set(['s', 'S', 'с', 'С']);
const OFFSUIT_MARKS = new Set(['o', 'O', 'о', 'О']);

const STREETS: Record<string, Street> = {
  флоп: 'flop', флопе: 'flop', flop: 'flop',
  терн: 'turn', терне: 'turn', turn: 'turn',
  ривер: 'river', ривере: 'river', river: 'river',
};
const OPPONENT_WORDS = new Set(['еще', 'против', 'vs', 'x', 'х', '×']);
const POT_WORDS = new Set(['банк', 'банке', 'пот', 'pot']);
const BET_WORDS = new Set(['ставка', 'ставку', 'колл', 'bet', 'call']);
const DEAD_WORDS = new Set(['нет', 'вышли', 'вышла', 'вышел', 'мертвые', 'мертвая', 'мертвый', 'dead']);
const STYLE_WORDS: [RegExp, Style][] = [
  [/^(тайт|tight)/, 'tight'],
  [/^(обычн|normal)/, 'normal'],
  [/^(луз|loose)/, 'loose'],
  [/^(любы[ех]|любой|any)$/, 'any'],
];
const styleOf = (word: string): Style | undefined => STYLE_WORDS.find(([re]) => re.test(word))?.[1];
const PLAYERS_WORD = /^(игрок|соперник|оппонент|противник|opponent|player|villain)/;
const NUMBER = /^\d+(?:\.\d+)?$/;

const ACTION_WORDS: Record<string, Action> = {
  чек: 'check', чеки: 'check', чекнул: 'check', чекнули: 'check', чекают: 'check', 'чек-чек': 'check',
  check: 'check', checked: 'check', checks: 'check',
  бет: 'bet', бетнул: 'bet', бетанул: 'bet', ставил: 'bet', ставит: 'bet',
  поставил: 'bet', поставила: 'bet', поставили: 'bet', bets: 'bet',
  рейз: 'raise', рейзнул: 'raise', рейзанул: 'raise', рейзит: 'raise', ререйз: 'raise',
  raise: 'raise', raised: 'raise', raises: 'raise',
};
/** Street names after «на»: «на флопе», «на тёрне», «на ривере». */
const STREET_AT: Record<string, Street> = { флопе: 'flop', терне: 'turn', ривере: 'river' };

interface CardItem {
  rank: number;
  suit: number | null;
  text: string;
  scripts: Script[];
  t: boolean;
}

interface Shorthand {
  ranks: [number, number];
  suited: boolean;
  token: string;
}

type TokenCards =
  | { kind: 'cards'; cards: Card[]; scripts: Script[]; hasT: boolean }
  | { kind: 'shorthand'; hand: Shorthand; scripts: Script[]; hasT: boolean }
  | { kind: 'error'; error: string };

class ParseError extends Error {}

function fail(message: string): never {
  throw new ParseError(message);
}

const keyword = (token: string): string => token.toLowerCase().replaceAll('ё', 'е');

export function parseInput(input: string): ParseResult {
  try {
    return { ok: true, query: parse(input) };
  } catch (e) {
    if (e instanceof ParseError) return { ok: false, error: e.message };
    throw e;
  }
}

function parse(input: string): Query {
  const tokens = input
    .replace(/[\uFE0E\uFE0F]/g, '')
    .replace(/(\d),(\d)/g, '$1.$2')
    .split(/[\s,;:—–]+/)
    .filter(Boolean);
  if (tokens.length === 0) fail('Пусто. Напиши свои карты, например: Тт Кч флоп Дп Вб 2т');

  const hero: Card[] = [];
  const board: Card[] = [];
  const dead: Card[] = [];
  let deadWord: string | null = null;
  let deadCards = 0;
  let shorthand: Shorthand | null = null;
  let street: Street | null = null;
  let streetCards = 0;
  let opponents: number | null = null;
  let style: { value: Style; word: string } | null = null;
  let pot: number | undefined;
  let bet: number | undefined;
  const actions: Actions = {};
  const scripts = new Set<Script>();
  let hasT = false;
  let doubleTe = false;

  const closeStreet = (): void => {
    if (!street) return;
    const label = STREET_LABEL[street];
    if (street === 'flop' ? streetCards < 3 : streetCards !== 1) {
      fail(`После «${label}» нужно ${street === 'flop' ? '3 карты' : '1 карта'}, а указано: ${streetCards}`);
    }
  };

  const closeDead = (): void => {
    if (deadWord && deadCards === 0) fail(`После «${deadWord}» нужны карты с мастью, например: ${deadWord} Кп 7ч`);
    deadWord = null;
  };

  const setOpponents = (value: string | undefined, source: string): void => {
    if (value === undefined || !NUMBER.test(value)) fail(`После «${source}» нужно число соперников`);
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > MAX_OPPONENTS) {
      fail(`Соперников может быть от 1 до ${MAX_OPPONENTS}, а указано ${value}`);
    }
    if (opponents !== null && opponents !== n) fail(`Число соперников указано дважды: ${opponents} и ${n}`);
    opponents = n;
  };

  const readAmount = (value: string | undefined, source: string): number => {
    if (value === undefined || !NUMBER.test(value)) fail(`После «${source}» нужна сумма числом`);
    return Number(value);
  };

  /** The action a token names; English «bet» only when no amount follows, then it is the sum to call. */
  const actionAt = (k: number): Action | undefined => {
    const w = tokens[k] === undefined ? '' : keyword(tokens[k]!);
    if (w === 'bet') return tokens[k + 1] !== undefined && NUMBER.test(tokens[k + 1]!) ? undefined : 'bet';
    return ACTION_WORDS[w];
  };
  /** Skips «соперник», «все» in front of an action. */
  const actionStart = (k: number): number => {
    const w = tokens[k] === undefined ? '' : keyword(tokens[k]!);
    return (PLAYERS_WORD.test(w) || w === 'все' || w === 'all') && actionAt(k + 1) ? k + 1 : k;
  };
  const setAction = (where: Street, action: Action, k: number): void => {
    const before = actions[where];
    if (before && before !== action) {
      fail(`Действие ${STREET_IN[where]} указано дважды: «${ACTION_NAMES[before]}» и «${tokens[k]}». Оставь одно`);
    }
    const amount = tokens[k + 1];
    if (amount !== undefined && NUMBER.test(amount) && keyword(tokens[k]!) !== 'bet') {
      fail(`«${tokens[k]}» — это действие соперника, сумма после него не нужна. Сколько тебе доставить, пиши так: ставка ${amount}`);
    }
    actions[where] = action;
  };
  const currentStreet = (k: number): Street => {
    const at = [...STREET_ORDER].reverse().find((st) => board.length >= STREET_CARDS[st]);
    if (!at) fail(`«${tokens[k]}» до флопа не учитывается: действия соперников пиши после карт улицы, например: флоп Дп Вб 2т бет`);
    return at;
  };

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    const word = keyword(token);
    const next = tokens[i + 1];
    const streetWord = STREETS[word];
    const compact = /^(?:x|х|×|vs)(\d+)$/.exec(word);
    const playersAt = (k: number): boolean => tokens[k] !== undefined && PLAYERS_WORD.test(keyword(tokens[k]!));
    const playersCount = NUMBER.test(token) && (playersAt(i + 1) || (styleOf(keyword(next ?? '')) !== undefined && playersAt(i + 2)));
    const isDeadWord = DEAD_WORDS.has(word);
    const styleWord = styleOf(word);
    if (streetWord || compact || playersCount || isDeadWord || styleWord || [OPPONENT_WORDS, POT_WORDS, BET_WORDS].some((w) => w.has(word))) {
      closeDead();
    }

    const labelled = (streetWord || STREET_AT[word]) && actionAt(actionStart(i + 1));
    const onStreet = word === 'на' && STREET_AT[keyword(next ?? '')] !== undefined;
    const acting = actionAt(actionStart(i)) !== undefined && !(styleWord || streetWord);
    if (labelled || onStreet || acting) {
      closeDead();
      let k = i;
      let where: Street | undefined;
      if (onStreet) where = STREET_AT[keyword(tokens[++k]!)];
      else if (labelled) where = streetWord ?? STREET_AT[word];
      if (where) {
        k = actionStart(k + 1);
        const action = actionAt(k);
        if (!action) fail(`После «на ${tokens[k - 1]}» нужно действие: чек, бет или рейз`);
        setAction(where, action, k);
      } else {
        const at = actionStart(k);
        const action = actionAt(at)!;
        k = at;
        if (keyword(tokens[k + 1] ?? '') === 'на' && STREET_AT[keyword(tokens[k + 2] ?? '')]) k += 2;
        else if (STREET_AT[keyword(tokens[k + 1] ?? '')]) k += 1;
        setAction(k > at ? STREET_AT[keyword(tokens[k]!)]! : currentStreet(at), action, at);
      }
      i = k;
      continue;
    }

    if (styleWord) {
      if (style && style.value !== styleWord) fail(`Стиль соперников указан дважды: «${style.word}» и «${token}». Оставь один`);
      style = { value: styleWord, word: token };
      if (playersAt(i + 1)) i++;
      continue;
    }

    if (isDeadWord) {
      if (hero.length < 2) fail('Сначала свои две карты, потом вышедшие');
      closeStreet();
      street = null;
      deadWord = token;
      deadCards = 0;
      continue;
    }


    if (streetWord) {
      closeStreet();
      if (hero.length < 2) fail('Сначала свои две карты, потом стол');
      const expected = { flop: 0, turn: 3, river: 4 }[streetWord];
      if (board.length !== expected) {
        fail(
          streetWord === 'flop'
            ? 'Флоп указан после других карт стола'
            : `Перед словом «${STREET_LABEL[streetWord]}» на столе должно быть ${expected} карты, а сейчас ${board.length}`,
        );
      }
      street = streetWord;
      streetCards = 0;
      continue;
    }

    if (OPPONENT_WORDS.has(word)) {
      setOpponents(next, token);
      i++;
      if (tokens[i + 1] && PLAYERS_WORD.test(keyword(tokens[i + 1]!))) i++;
      continue;
    }
    if (compact) {
      setOpponents(compact[1], token);
      continue;
    }
    if (playersCount) {
      setOpponents(token, next);
      if (playersAt(i + 1)) i++;
      continue;
    }
    if (POT_WORDS.has(word)) {
      if (pot !== undefined) fail('Банк указан дважды');
      pot = readAmount(next, token);
      i++;
      continue;
    }
    if (BET_WORDS.has(word)) {
      if (bet !== undefined) fail('Ставка указана дважды');
      bet = readAmount(next, token);
      i++;
      continue;
    }

    const parsed = readCardToken(token);
    if (parsed.kind === 'error') fail(parsed.error);
    parsed.scripts.forEach((s) => scripts.add(s));
    hasT ||= parsed.hasT;
    doubleTe ||= /^[тТ]т$/.test(token);

    if (deadWord) {
      if (parsed.kind === 'shorthand') fail(`Вышедшие карты пиши с мастью: «${token}» непонятно`);
      dead.push(...parsed.cards);
      deadCards += parsed.cards.length;
      continue;
    }

    if (parsed.kind === 'shorthand') {
      if (hero.length > 0) fail(`«${token}» без мастей можно писать только вместо своих двух карт`);
      hero.push(...pickCombo(parsed.hand, []));
      shorthand = parsed.hand;
      continue;
    }
    for (const c of parsed.cards) {
      if (hero.length < 2 && !street) hero.push(c);
      else {
        board.push(c);
        streetCards++;
      }
    }
  }
  closeStreet();
  closeDead();

  if (hero.length < 2) {
    const seen = hero.length ? `, понятно только: ${cardsLabel(hero)}` : '';
    const hint = doubleTe ? '. «Тт» — это одна карта, туз треф; пара тузов без мастей — «ТТ»' : '';
    fail(`Нужно две свои карты${seen}${hint}`);
  }
  if (scripts.has('cyr') && scripts.has('lat') && hasT) {
    fail(
      'Смешаны русские и латинские буквы, а «Т» в них значит разное: русская Т — туз, латинская T — десятка. ' +
        'Пиши десятку как 10, а туза как Т или A',
    );
  }
  if (![0, 3, 4, 5].includes(board.length)) {
    fail(`На столе может быть 0, 3, 4 или 5 карт, а указано ${board.length}: ${cardsLabel(board)}`);
  }
  if (shorthand && board.length > 0) {
    fail('Без мастей можно только до флопа. На флопе укажи масти своих карт, например: Тт Кч');
  }

  if (shorthand) {
    const combo = pickCombo(shorthand, dead);
    if (combo.length === 0) fail(`Для «${shorthand.token}» не осталось карт: все подходящие указаны как вышедшие`);
    hero.splice(0, 2, ...combo);
  }

  const seen = new Set<Card>();
  for (const c of [...hero, ...board, ...dead]) {
    if (seen.has(c)) {
      fail(
        dead.includes(c) && (hero.includes(c) || board.includes(c))
          ? `Карта ${cardLabel(c)} не может быть сразу вышедшей и в игре`
          : `Карта ${cardLabel(c)} указана дважды`,
      );
    }
    seen.add(c);
  }

  for (const st of STREET_ORDER) {
    if (actions[st] && board.length < STREET_CARDS[st]) {
      fail(`Действие ${STREET_IN[st]} указано, а карт этой улицы на столе нет`);
    }
  }

  if (bet !== undefined && pot === undefined) fail('Для пот-оддс нужен ещё банк: например, банк 120 ставка 40');
  if (pot !== undefined && bet === undefined) fail('Для пот-оддс нужна ещё ставка: например, банк 120 ставка 40');
  if (bet !== undefined && bet <= 0) fail('Ставка должна быть больше нуля');

  const players = opponents ?? 1;
  if (seen.size + (5 - board.length) + 2 * players > 52) {
    fail(`Слишком много вышедших карт: на ${players} соперников и стол колоды не хватит`);
  }

  const chosen = style?.value ?? DEFAULT_STYLE;
  if (chosen !== 'any' && !disjointCombos(liveCombos(styleRange(chosen).combos, [...seen]), players)) {
    fail(
      `${players === 1 ? 'Сопернику' : `На ${players} соперников`} не хватает рук из диапазона «${styleLabel(chosen, players)}»: ` +
        'нужные карты уже у тебя, на столе или вышли. Попробуй «любые»',
    );
  }

  const query: Query = { hero: [hero[0]!, hero[1]!], board, dead, opponents: players, style: chosen };
  if (pot !== undefined && bet !== undefined) {
    query.pot = pot;
    query.bet = bet;
  }
  if (Object.keys(actions).length) query.actions = actions;
  return query;
}

const STREET_LABEL: Record<Street, string> = { flop: 'флоп', turn: 'тёрн', river: 'ривер' };
const ACTION_NAMES: Record<Action, string> = { check: 'чек', bet: 'бет', raise: 'рейз' };

function readCardToken(token: string): TokenCards {
  const chars = Array.from(token);
  const last = chars[chars.length - 1]!;
  const marker = SUITED_MARKS.has(last) ? 's' : OFFSUIT_MARKS.has(last) ? 'o' : null;

  if (marker) {
    const items = readItems(chars.slice(0, -1));
    if (!('error' in items) && items.length === 2 && items.every((it) => it.suit === null)) {
      return shorthand(items, marker, token);
    }
  }

  const items = readItems(chars);
  if ('error' in items) return { kind: 'error', error: items.error };
  const scripts = items.flatMap((it) => it.scripts);
  const hasT = items.some((it) => it.t);

  if (items.every((it) => it.suit !== null)) {
    return { kind: 'cards', cards: items.map((it) => card(it.rank, it.suit!)), scripts, hasT };
  }
  if (items.length === 2 && items.every((it) => it.suit === null)) return shorthand(items, null, token);

  const bare = items.filter((it) => it.suit === null).map((it) => it.text);
  return { kind: 'error', error: `У карты ${bare.map((t) => `«${t}»`).join(', ')} нет масти (в «${token}»)` };
}

function readItems(chars: string[]): CardItem[] | { error: string } {
  const items: CardItem[] = [];
  const token = chars.join('');
  const stranger = chars.find((ch) => !RANK_CHARS[ch] && !SUIT_CHARS[ch] && ch !== '1' && ch !== '0' && ch !== 'B' && ch !== 'b');
  if (stranger) return { error: `Непонятно «${token}»: символ «${stranger}» не карта и не масть` };
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i]!;
    let rank: number;
    let rankText = ch;
    let rankScript: Script;
    if (ch === '1' && chars[i + 1] === '0') {
      rank = 8;
      rankText = '10';
      rankScript = 'none';
      i += 2;
    } else if (RANK_CHARS[ch]) {
      [rank, rankScript] = RANK_CHARS[ch];
      i++;
    } else if (ch === 'B' || ch === 'b') {
      return { error: `«${ch}» латинская — такой карты нет. Валет — русская В или J (в «${token}»)` };
    } else if (SUIT_CHARS[ch]) {
      return { error: `Масть «${ch}» без ранга в «${token}»` };
    } else {
      return { error: `Непонятно «${token}»: десятка пишется как 10` };
    }

    const tenLatin = rank === 8 && rankScript === 'lat';
    const aceCyrillic = ch === 'Т' || ch === 'т';
    const item: CardItem = { rank, suit: null, text: rankText, scripts: [rankScript], t: tenLatin || aceCyrillic };

    const s = chars[i];
    if (s !== undefined && s !== 'Т' && SUIT_CHARS[s]) {
      const [suit, suitScript] = SUIT_CHARS[s];
      if ((tenLatin && suitScript === 'cyr') || (aceCyrillic && suitScript === 'lat')) {
        return { error: `«${ch}${s}» непонятно: русская Т — туз, латинская T — десятка. Напиши 10${s} или Т${s}` };
      }
      item.suit = suit;
      item.text += s;
      item.scripts.push(suitScript);
      i++;
    }
    items.push(item);
  }
  return items;
}

function shorthand(items: CardItem[], marker: 's' | 'o' | null, token: string): TokenCards {
  const [a, b] = items as [CardItem, CardItem];
  if (a.rank === b.rank && marker === 's') {
    return { kind: 'error', error: `«${token}»: пара не бывает одномастной` };
  }
  return {
    kind: 'shorthand',
    hand: { ranks: [a.rank, b.rank], suited: marker === 's', token },
    scripts: items.flatMap((it) => it.scripts),
    hasT: items.some((it) => it.t),
  };
}

const SUIT_ORDER = [SPADES, HEARTS, DIAMONDS, CLUBS];

function pickCombo({ ranks: [a, b], suited }: Shorthand, dead: readonly Card[]): Card[] {
  for (const s1 of SUIT_ORDER) {
    for (const s2 of SUIT_ORDER) {
      if (suited !== (s1 === s2)) continue;
      const pair = [card(a, s1), card(b, s2)];
      if (pair.every((c) => !dead.includes(c))) return pair;
    }
  }
  return [];
}
