import type { Actions, Street } from '../src/engine/actions.ts';
import type { Card } from '../src/engine/cards.ts';

/** Everything that belongs to one hand. Mode, opponents and style are the table's and outlive it. */
export interface Hand {
  hero: (Card | null)[];
  villain: (Card | null)[];
  board: (Card | null)[];
  dead: Card[];
  actions: Actions;
  /** Street the action control edits; null follows the latest one on the board. */
  street: Street | null;
  pot: string;
  bet: string;
  /** Rank tapped in the picker, still waiting for its suit. */
  pickRank: number | null;
}

export const emptyHand = (): Hand => ({
  hero: [null, null],
  villain: [null, null],
  board: [null, null, null, null, null],
  dead: [],
  actions: {},
  street: null,
  pot: '',
  bet: '',
  pickRank: null,
});

/** The same table with nothing of the old hand on it. */
export const nextHand = <T extends Hand>(table: T): T => ({ ...table, ...emptyHand() });

export interface Post<J> {
  id: number;
  job: J;
}

/**
 * One worker, one job at a time. While a job runs, only the newest one waits; a result counts only
 * if it answers the newest job posted. `drop` forgets the waiting job and makes the running one stale,
 * so nothing computed for an old hand can reach the screen.
 */
export class Latest<J> {
  private id = 0;
  private busy = false;
  private queued: J | null = null;

  /** The message to post now, or null when the job waits for the running one. */
  submit(job: J): Post<J> | null {
    if (this.busy) {
      this.queued = job;
      return null;
    }
    this.busy = true;
    return { id: ++this.id, job };
  }

  drop(): void {
    this.id++;
    this.queued = null;
  }

  /** A result came back: whether to show it, and the waiting job to post next. */
  settle(id: number): { fresh: boolean; next: Post<J> | null } {
    const fresh = id === this.id;
    this.busy = false;
    const queued = this.queued;
    this.queued = null;
    return { fresh, next: queued === null ? null : this.submit(queued) };
  }
}
