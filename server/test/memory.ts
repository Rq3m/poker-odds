import { DatabaseSync } from 'node:sqlite';
import type { HandState } from '../src/hand.ts';
import { handRecord, type HandRecord } from '../src/memory/record.ts';
import { LedgerStore, type Row, type SqlValue } from '../src/memory/store.ts';
import { createTable, Table } from '../src/table.ts';
import type { TournamentConfig } from '../src/tournament.ts';
import { seeded } from './helpers.ts';

export function newStore(): LedgerStore {
  const db = new DatabaseSync(':memory:');
  return new LedgerStore({ run: (query: string, ...params: SqlValue[]) => db.prepare(query).all(...params) as Row[] });
}

export const MINUTE = 60_000;
export const DEC_1_MSK = Date.UTC(2026, 10, 30, 21);

export interface RecordOptions {
  tableId?: string;
  creatorId?: string;
  handId?: number;
  at?: number;
  tournament?: TournamentConfig;
}

/** A finished hand as the table room would send it, from a table where everyone in the hand is a member. */
export function recordOf(h: HandState, o: RecordOptions = {}): HandRecord {
  const creatorId = o.creatorId ?? h.players[0]!.userId;
  const s = createTable({
    id: o.tableId ?? 'tablaaaaaa',
    creatorId,
    creatorName: creatorId.toUpperCase(),
    smallBlind: 5,
    bigBlind: 10,
    now: 0,
    tournament: o.tournament,
  });
  const t = new Table(s, seeded(1));
  for (const p of h.players) t.join(p.userId, p.userId.toUpperCase());
  if (o.handId !== undefined) h.id = o.handId;
  return handRecord(s, h, o.at ?? DEC_1_MSK + h.id * MINUTE);
}
