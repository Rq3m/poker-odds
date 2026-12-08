import {
  analyze,
  fromCodes,
  nextCardEquities,
  parseInput,
  rangesFor,
  styleRange,
  variantEquity,
  villainHands,
  type Variant,
  type VariantSpot,
} from '../src/engine/index.ts';

const spots = [
  ['preflop', 'Тт Кч'],
  ['flop', 'Тч Кч флоп Дч 7ч 2т'],
  ['turn', 'Тч Кч флоп Дч 7ч 2т терн 3б'],
  ['river', 'Тч Кч флоп Дч 7ч 2т терн 3б ривер 9п'],
];
const styles = ['любые', 'тайт', 'обычные', 'луз'];

const time = (input: string): number => {
  const started = performance.now();
  const parsed = parseInput(input);
  if (!parsed.ok) throw new Error(parsed.error);
  analyze(parsed.query);
  return performance.now() - started;
};

const runs = 15;
let worst = 0;
console.log('style    street   opp  first ms  median ms  max ms  method');
for (const style of styles) {
  for (const [street, base] of spots) {
    for (const opponents of [1, 2, 4, 8]) {
      const input = `${base} против ${opponents} ${style}`;
      const first = time(input);
      const samples = Array.from({ length: runs }, () => time(input)).sort((a, b) => a - b);
      worst = Math.max(worst, first, samples[runs - 1]!);
      const parsed = parseInput(input);
      const method = parsed.ok && analyze(parsed.query).equity.exact ? 'exact' : 'monte carlo';
      console.log(
        `${style.padEnd(8)} ${street!.padEnd(8)} ${String(opponents).padStart(3)} ${first.toFixed(1).padStart(9)} ` +
          `${samples[runs >> 1]!.toFixed(1).padStart(10)} ${samples[runs - 1]!.toFixed(1).padStart(7)}  ${method}`,
      );
    }
  }
}
console.log(`worst ${worst.toFixed(1)} ms`);

const boardSpots = [
  ['flop, flush draw', 'Тч Дч флоп Кч 7ч 2т'],
  ['flop, top pair', 'Тп Кб флоп Кч 8т 3п'],
  ['flop, wet', '9п 8п флоп 7ч 6т 2п'],
  ['turn, flush draw', 'Тч Дч флоп Кч 7ч 2т терн 9п'],
  ['turn, two pair', 'Кп 8б флоп Кч 8т 3п терн 5ч'],
];
const nextCard = (input: string) => {
  const parsed = parseInput(input);
  if (!parsed.ok) throw new Error(parsed.error);
  const q = parsed.query;
  const started = performance.now();
  const r = nextCardEquities({
    hero: q.hero,
    board: q.board,
    opponents: q.opponents,
    opponentRange: q.style === 'any' ? undefined : styleRange(q.style).combos,
    dead: q.dead,
  });
  return { ms: performance.now() - started, r };
};

let worstGrid = 0;
let worstError = 0;
console.log('\nnext-card grid');
console.log('style    spot               opp  first ms  median ms  max ms  deals   max SE pp');
for (const style of styles) {
  for (const [name, base] of boardSpots) {
    for (const opponents of [1, 2, 4, 8]) {
      const input = `${base} против ${opponents} ${style}`;
      const first = nextCard(input);
      const samples = Array.from({ length: 5 }, () => nextCard(input).ms).sort((a, b) => a - b);
      worstGrid = Math.max(worstGrid, first.ms, samples[4]!);
      worstError = Math.max(worstError, first.r.maxStdError);
      console.log(
        `${style.padEnd(8)} ${name!.padEnd(18)} ${String(opponents).padStart(3)} ${first.ms.toFixed(1).padStart(9)} ` +
          `${samples[2]!.toFixed(1).padStart(10)} ${samples[4]!.toFixed(1).padStart(7)} ${String(first.r.deals || 'exact').padStart(6)} ` +
          `${(first.r.maxStdError * 100).toFixed(2).padStart(10)}`,
      );
    }
  }
}
console.log(`worst grid ${worstGrid.toFixed(1)} ms, worst SE ${(worstError * 100).toFixed(2)} pp`);

let worstVillain = 0;
console.log('\nvillain hands, flop «Тч Дч | Кч 7ч 2т»');
for (const style of styles) {
  for (const opponents of [1, 2, 4, 8]) {
    const parsed = parseInput(`${boardSpots[0]![1]} против ${opponents} ${style}`);
    if (!parsed.ok) throw new Error(parsed.error);
    const q = parsed.query;
    const started = performance.now();
    const v = villainHands({
      hero: q.hero,
      board: q.board,
      opponents,
      opponentRange: q.style === 'any' ? undefined : styleRange(q.style).combos,
    });
    const ms = performance.now() - started;
    worstVillain = Math.max(worstVillain, ms);
    const se = v.atLeastOne ? Math.max(...v.atLeastOne.stdError) * 100 : 0;
    console.log(`${style.padEnd(8)} ${String(opponents).padStart(3)} ${ms.toFixed(1).padStart(7)} ms  max SE ${se.toFixed(2)} pp`);
  }
}
console.log(`worst villain ${worstVillain.toFixed(1)} ms`);

const actionSpots = [
  ['flop: bet', 'Тч Кч флоп Дч 7ч 2т бет'],
  ['flop: raise', 'Тч Кч флоп Дч 7ч 2т рейз'],
  ['turn: bet, bet', 'Тч Кч флоп Дч 7ч 2т бет терн 3б бет'],
  ['turn: bet, raise', 'Тч Кч флоп Дч 7ч 2т бет терн 3б рейз'],
  ['river: bet, check, bet', 'Тч Кч флоп Дч 7ч 2т бет терн 3б чек ривер 9п бет'],
  ['river: raise ×3', 'Тч Кч флоп Дч 7ч 2т рейз терн 3б рейз ривер 9п рейз'],
];
let worstActions = 0;
let worstActionGrid = 0;
let worstActionVillain = 0;
console.log('\nvillain actions: parse + narrow + analyze, then the next-card grid and villain hands on the same spot');
console.log('style    spot                    opp  first ms  median ms  max ms  method       grid ms  villain ms');
for (const style of styles) {
  for (const [name, base] of actionSpots) {
    for (const opponents of [1, 2, 4, 8]) {
      const input = `${base} против ${opponents} ${style}`;
      const first = time(input);
      const samples = Array.from({ length: runs }, () => time(input)).sort((a, b) => a - b);
      worstActions = Math.max(worstActions, first, samples[runs - 1]!);
      const parsed = parseInput(input);
      if (!parsed.ok) throw new Error(parsed.error);
      const q = parsed.query;
      const method = analyze(q).equity.exact ? 'exact' : 'monte carlo';
      const extra = (run: () => unknown) => {
        const started = performance.now();
        run();
        return performance.now() - started;
      };
      const spot = () => {
        const r = rangesFor(q);
        return { hero: q.hero, board: q.board, opponents, opponentRange: r.opponentRange, opponentRanges: r.opponentRanges, dead: q.dead };
      };
      const grid = q.board.length < 5 ? extra(() => nextCardEquities(spot())) : 0;
      const villain = extra(() => villainHands(spot()));
      worstActionGrid = Math.max(worstActionGrid, grid);
      worstActionVillain = Math.max(worstActionVillain, villain);
      console.log(
        `${style.padEnd(8)} ${name!.padEnd(23)} ${String(opponents).padStart(3)} ${first.toFixed(1).padStart(9)} ` +
          `${samples[runs >> 1]!.toFixed(1).padStart(10)} ${samples[runs - 1]!.toFixed(1).padStart(7)}  ${method.padEnd(11)} ` +
          `${(grid ? grid.toFixed(1) : '—').padStart(8)} ${villain.toFixed(1).padStart(11)}`,
      );
    }
  }
}
console.log(`worst with actions ${worstActions.toFixed(1)} ms, grid ${worstActionGrid.toFixed(1)} ms, villain ${worstActionVillain.toFixed(1)} ms`);

const variantSpots: [string, Variant, VariantSpot][] = [
  ['omaha preflop vs 1 known', 'omaha', { hero: fromCodes('As Ah Ks Kh'), villains: [fromCodes('Jc Tc 9d 8d')] }],
  ['omaha preflop vs 5 random', 'omaha', { hero: fromCodes('As Ah Ks Kh'), randomOpponents: 5 }],
  ['omaha flop vs 2 random', 'omaha', { hero: fromCodes('As Ah Ks Kh'), board: fromCodes('Qc 7d 2s'), randomOpponents: 2 }],
  ['omaha river vs 1 random', 'omaha', { hero: fromCodes('As Ah Ks Kh'), board: fromCodes('Qc 7d 2s 3h 4h'), randomOpponents: 1 }],
  ['short deck preflop vs 1 known', 'shortdeck', { hero: fromCodes('As Ah'), villains: [fromCodes('Kd Kc')] }],
  ['short deck preflop vs 5 random', 'shortdeck', { hero: fromCodes('As Kh'), randomOpponents: 5 }],
];
console.log('\nvariants, 20 000 deals when sampled');
console.log('spot                             first ms  median ms  method');
for (const [name, variant, spot] of variantSpots) {
  const run = () => {
    const started = performance.now();
    const r = variantEquity(variant, spot, { iterations: 20_000 });
    return { ms: performance.now() - started, exact: r.exact };
  };
  const first = run();
  const samples = Array.from({ length: 5 }, () => run().ms).sort((a, b) => a - b);
  console.log(
    `${name.padEnd(32)} ${first.ms.toFixed(1).padStart(8)} ${samples[2]!.toFixed(1).padStart(10)}  ${first.exact ? 'exact' : 'monte carlo'}`,
  );
}
