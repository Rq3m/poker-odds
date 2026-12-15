import { DurableObject } from 'cloudflare:workers';
import type { LedgerEntry, TableMeta } from './record.ts';
import { LedgerError, LedgerStore, type Row } from './store.ts';

export const LEDGER_NAME = 'ledger';

export const ledgerOf = (env: { LEDGER: DurableObjectNamespace<Ledger> }) =>
  env.LEDGER.get(env.LEDGER.idFromName(LEDGER_NAME));

export type Result<T> = { value: T } | { error: string };

function attempt<T>(work: () => T): Result<T> {
  try {
    return { value: work() };
  } catch (e) {
    if (e instanceof LedgerError) return { error: e.code };
    throw e;
  }
}

/** One for the whole server: every finished hand, and what is read back from them. */
export class Ledger extends DurableObject<object> {
  private readonly store: LedgerStore;

  constructor(ctx: DurableObjectState, env: object) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    this.store = new LedgerStore({ run: (query, ...params) => sql.exec(query, ...params).toArray() as Row[] });
  }

  async write(entry: LedgerEntry) {
    this.store.write(entry);
  }

  async tables(userId: string) {
    return this.store.tables(userId);
  }

  async setStanding(userId: string, tableId: string, title: unknown) {
    return attempt(() => this.store.setStanding(userId, tableId, title));
  }

  async reopenPlan(userId: string, tableId: string) {
    return attempt(() => this.store.reopenPlan(userId, tableId));
  }

  async reopened(fromId: string, to: TableMeta, title: string) {
    this.store.reopened(fromId, to, title);
  }

  async rating(userId: string, month: string, scope: string[]) {
    return this.store.rating(userId, month, scope);
  }

  async stats(userIds: string[], scope: string[]) {
    return this.store.stats(userIds, scope);
  }

  async achievements(userId: string) {
    return this.store.achievements(userId);
  }

  async hand(tableId: string, handId: number) {
    return this.store.hand(tableId, handId);
  }
}
