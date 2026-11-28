import { analyze, formatResult, parseInput } from './engine/index.ts';

const input = process.argv.slice(2).join(' ');
const started = performance.now();
const parsed = parseInput(input);

if (!parsed.ok) {
  console.error(parsed.error);
  process.exit(1);
}

const result = analyze(parsed.query);
const elapsed = performance.now() - started;

console.log(formatResult(result));
console.log(
  `\n${elapsed.toFixed(1)} мс · ${result.equity.exact ? 'точный перебор' : 'Монте-Карло'}, ` +
    `${result.equity.samples.toLocaleString('ru-RU')} раздач` +
    (result.equity.exact ? '' : ` · ±${(result.equity.stdError * 100).toFixed(2)} п.п.`),
);
