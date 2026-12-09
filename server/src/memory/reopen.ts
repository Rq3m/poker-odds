import { MAX_MEMBERS, type Rules, type Table } from '../table.ts';
import type { Person } from './record.ts';

export interface TableSeed {
  helper: boolean;
  rules: Rules;
  groupLink: string | null;
  members: Person[];
}

/** Gives a fresh table the settings and the players of the standing table it reopens. */
export function plant(table: Table, seed: TableSeed): void {
  const s = table.state;
  s.helper = seed.helper;
  s.rules = { ...seed.rules };
  s.groupLink = seed.groupLink;
  for (const p of seed.members) {
    if (Object.keys(s.members).length >= MAX_MEMBERS) break;
    table.join(p.id, p.name);
  }
}
