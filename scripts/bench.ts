import { analyze, parseInput } from '../src/engine/index.ts';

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
