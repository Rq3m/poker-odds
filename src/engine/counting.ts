import type { EquityResult } from './equity.ts';

export const binom = (n: number, k: number): number => {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return Math.round(r);
};

export class Tally {
  sum = 0;
  sumSq = 0;
  wins = 0;
  ties = 0;
  count = 0;

  add(hero: number, best: number, tied: number): void {
    this.count++;
    if (hero > best) {
      this.sum += 1;
      this.sumSq += 1;
      this.wins++;
    } else if (hero === best) {
      const share = 1 / (tied + 1);
      this.sum += share;
      this.sumSq += share * share;
      this.ties++;
    }
  }

  result(exact: boolean): EquityResult {
    const n = this.count;
    const equity = this.sum / n;
    const variance = Math.max(0, this.sumSq / n - equity * equity);
    return {
      equity,
      win: this.wins / n,
      tie: this.ties / n,
      samples: n,
      exact,
      stdError: exact ? 0 : Math.sqrt(variance / n),
    };
  }
}
