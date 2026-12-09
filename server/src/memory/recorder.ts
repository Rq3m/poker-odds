import type { Table, TableState } from '../table.ts';
import { handRecord, tableMeta, type LedgerEntry } from './record.ts';

const shownKey = (s: TableState): string =>
  s.lastHand ? `${s.lastHand.id}:${Object.values(s.lastHand.shown).flat().length}` : '';

/**
 * Hands a table's finished hands and late shows to the ledger in the background, in order.
 * Nothing it does can throw into the table or make a hand wait.
 */
export class Recorder {
  private shown: string;
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly deliver: (entry: LedgerEntry) => Promise<void>,
    private readonly defer: (work: Promise<void>) => void,
    state: TableState,
  ) {
    this.shown = shownKey(state);
  }

  opened(state: TableState): void {
    this.guard(() => this.send({ t: 'open', table: tableMeta(state) }));
  }

  collect(table: Table, now: number): void {
    this.guard(() => {
      const s = table.state;
      const ended = table.finished.splice(0);
      for (const h of ended) this.send({ t: 'hand', hand: handRecord(s, h, now) });
      const key = shownKey(s);
      if (!ended.length && key !== this.shown && s.lastHand) {
        const shown = Object.fromEntries(Object.entries(s.lastHand.shown).map(([id, cards]) => [id, [...cards]]));
        this.send({ t: 'reveal', reveal: { tableId: s.id, handId: s.lastHand.id, shown } });
      }
      this.shown = key;
    });
  }

  private guard(work: () => void): void {
    try {
      work();
    } catch (e) {
      console.warn('ledger: could not build a record', e);
    }
  }

  private send(entry: LedgerEntry): void {
    this.queue = this.queue.then(async () => {
      try {
        await this.deliver(entry);
      } catch (e) {
        console.warn(`ledger: ${entry.t} not saved`, e);
      }
    });
    this.defer(this.queue);
  }
}
