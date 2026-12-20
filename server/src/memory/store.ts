import type { Variant } from '../../../src/engine/variants.ts';
import { ACHIEVEMENTS, badBeats, bluffed, shownAwards, STREAKS, type AchievementCode } from './achievements.ts';
import { moscowMonth } from './month.ts';
import type { HandRecord, LedgerEntry, Person, Reveal, TableMeta, TableSettings } from './record.ts';
import type { HandSummary } from './share.ts';
import { statsOf, type PlayerStats, type Totals } from './stats.ts';

export type SqlValue = string | number | null;
export type Row = Record<string, SqlValue>;

export interface Sql {
  run(query: string, ...params: SqlValue[]): Row[];
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS players (id TEXT PRIMARY KEY, name TEXT NOT NULL, photo TEXT)`,
  `CREATE TABLE IF NOT EXISTS tables (
    id TEXT PRIMARY KEY, creator TEXT NOT NULL, title TEXT, settings TEXT NOT NULL,
    created INTEGER NOT NULL, active INTEGER NOT NULL, hands INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS tables_creator ON tables (creator)`,
  `CREATE TABLE IF NOT EXISTS hands (
    table_id TEXT NOT NULL, hand_id INTEGER NOT NULL, at INTEGER NOT NULL, summary TEXT NOT NULL,
    PRIMARY KEY (table_id, hand_id))`,
  `CREATE TABLE IF NOT EXISTS seats (
    table_id TEXT NOT NULL, hand_id INTEGER NOT NULL, user_id TEXT NOT NULL,
    month TEXT NOT NULL, cash INTEGER NOT NULL, net INTEGER NOT NULL, won INTEGER NOT NULL,
    vpip INTEGER NOT NULL, pfr INTEGER NOT NULL, aggr INTEGER NOT NULL, calls INTEGER NOT NULL,
    saw_flop INTEGER NOT NULL, showdown INTEGER NOT NULL, won_showdown INTEGER NOT NULL,
    PRIMARY KEY (table_id, hand_id, user_id))`,
  `CREATE INDEX IF NOT EXISTS seats_user ON seats (user_id, table_id)`,
  `CREATE TABLE IF NOT EXISTS streaks (
    table_id TEXT NOT NULL, user_id TEXT NOT NULL, wins INTEGER NOT NULL, PRIMARY KEY (table_id, user_id))`,
  `CREATE TABLE IF NOT EXISTS achievements (
    user_id TEXT NOT NULL, code TEXT NOT NULL, at INTEGER NOT NULL, table_id TEXT NOT NULL, hand_id INTEGER NOT NULL,
    PRIMARY KEY (user_id, code))`,
];

export const MY_TABLES = 50;
export const TITLE_MAX = 32;

export interface MyTable {
  id: string;
  name: string;
  standing: boolean;
  variant: Variant;
  mode: 'cash' | 'tournament';
  smallBlind: number;
  bigBlind: number;
  creatorId: string;
  players: Person[];
  hands: number;
  lastActivity: number;
}

export interface RatingRow extends Person {
  net: number;
  hands: number;
}

export interface Earned {
  code: AchievementCode;
  title: string;
  description: string;
  at: number;
  tableId: string;
  handId: number;
}

export interface ReopenPlan {
  title: string;
  creator: Person;
  settings: TableSettings;
  members: Person[];
}

export class LedgerError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

const num = (v: SqlValue | undefined): number => Number(v ?? 0);
const str = (v: SqlValue | undefined): string => String(v ?? '');

export function cleanTitle(title: unknown): string | null {
  if (title === null) return null;
  const t = typeof title === 'string' ? title.trim().replace(/\s+/g, ' ') : '';
  if (!t || [...t].length > TITLE_MAX) throw new LedgerError('bad_title');
  return t;
}

export class LedgerStore {
  constructor(private readonly sql: Sql) {
    for (const q of SCHEMA) sql.run(q);
  }

  write(e: LedgerEntry): void {
    if (e.t === 'open') this.open(e.table);
    else if (e.t === 'hand') this.record(e.hand);
    else this.reveal(e.reveal);
  }

  open(t: TableMeta): void {
    this.person(t.creator);
    this.sql.run(
      `INSERT INTO tables (id, creator, settings, created, active) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET settings = excluded.settings`,
      t.id,
      t.creator.id,
      JSON.stringify(t.settings),
      t.createdAt,
      t.createdAt,
    );
  }

  record(r: HandRecord): void {
    if (this.sql.run('SELECT 1 FROM hands WHERE table_id = ? AND hand_id = ?', r.table.id, r.handId).length) return;
    this.open(r.table);
    this.sql.run('UPDATE tables SET active = MAX(active, ?), hands = hands + 1 WHERE id = ?', r.at, r.table.id);
    const summary: HandSummary = {
      tableId: r.table.id,
      handId: r.handId,
      at: r.at,
      variant: r.variant,
      smallBlind: r.smallBlind,
      bigBlind: r.bigBlind,
      board: r.board,
      runs: r.runs,
      pot: r.pot,
      byFold: r.byFold,
      pots: r.pots,
      players: r.players.map((p) => ({
        userId: p.userId,
        name: p.name,
        seat: p.seat,
        net: p.net,
        won: p.won,
        folded: p.folded,
        showdown: p.showdown,
        shown: p.shown,
      })),
    };
    this.sql.run(
      'INSERT INTO hands (table_id, hand_id, at, summary) VALUES (?, ?, ?, ?)',
      r.table.id,
      r.handId,
      r.at,
      JSON.stringify(summary),
    );
    const month = moscowMonth(r.at);
    const cash = r.table.settings.tournament ? 0 : 1;
    for (const p of r.players) {
      this.person({ id: p.userId, name: p.name, photo: p.photo });
      this.sql.run(
        `INSERT INTO seats (table_id, hand_id, user_id, month, cash, net, won, vpip, pfr, aggr, calls,
           saw_flop, showdown, won_showdown) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        r.table.id,
        r.handId,
        p.userId,
        month,
        cash,
        p.net,
        p.won,
        +p.vpip,
        +p.pfr,
        p.aggr,
        p.calls,
        +p.sawFlop,
        +p.showdown,
        +(p.showdown && p.won > 0),
      );
      const [streak] = this.sql.run(
        `INSERT INTO streaks (table_id, user_id, wins) VALUES (?, ?, ?)
         ON CONFLICT (table_id, user_id) DO UPDATE SET wins = CASE WHEN excluded.wins = 0 THEN 0 ELSE streaks.wins + 1 END
         RETURNING wins`,
        r.table.id,
        p.userId,
        +(p.net > 0),
      );
      for (const [n, code] of STREAKS)
        if (num(streak?.wins) >= n) this.award(p.userId, code, r.table.id, r.handId, r.at);
      if (bluffed(r, p)) this.award(p.userId, 'bluff', r.table.id, r.handId, r.at);
    }
    for (const id of badBeats(r)) this.award(id, 'bad_beat', r.table.id, r.handId, r.at);
    for (const p of summary.players) this.awardShown(summary, p.userId);
  }

  reveal(v: Reveal): void {
    const [row] = this.sql.run('SELECT summary FROM hands WHERE table_id = ? AND hand_id = ?', v.tableId, v.handId);
    if (!row) return;
    const h = JSON.parse(str(row.summary)) as HandSummary;
    const grown = h.players.filter((p) => (v.shown[p.userId]?.length ?? 0) > p.shown.length);
    if (!grown.length) return;
    for (const p of grown) p.shown = [...v.shown[p.userId]!];
    this.sql.run(
      'UPDATE hands SET summary = ? WHERE table_id = ? AND hand_id = ?',
      JSON.stringify(h),
      v.tableId,
      v.handId,
    );
    for (const p of grown) this.awardShown(h, p.userId);
  }

  private awardShown(h: HandSummary, userId: string): void {
    const p = h.players.find((x) => x.userId === userId)!;
    const boards = h.runs ?? [h.board];
    for (const code of shownAwards({
      variant: h.variant,
      boards,
      net: p.net,
      won: p.won,
      showdown: p.showdown,
      cards: p.shown,
    })) {
      this.award(userId, code, h.tableId, h.handId, h.at);
    }
  }

  private award(userId: string, code: AchievementCode, tableId: string, handId: number, at: number): void {
    this.sql.run(
      'INSERT OR IGNORE INTO achievements (user_id, code, at, table_id, hand_id) VALUES (?, ?, ?, ?, ?)',
      userId,
      code,
      at,
      tableId,
      handId,
    );
  }

  private person(p: Person): void {
    this.sql.run(
      `INSERT INTO players (id, name, photo) VALUES (?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         name = CASE WHEN excluded.name = '' THEN players.name ELSE excluded.name END,
         photo = CASE WHEN excluded.name = '' THEN players.photo ELSE excluded.photo END`,
      p.id,
      p.name,
      p.photo,
    );
  }

  private players(tableId: string): Person[] {
    return this.sql
      .run(
        `SELECT p.id, p.name, p.photo FROM seats s JOIN players p ON p.id = s.user_id
         WHERE s.table_id = ? GROUP BY p.id ORDER BY MIN(s.hand_id), p.id`,
        tableId,
      )
      .map(toPerson);
  }

  private playerById(id: string): Person {
    const [row] = this.sql.run('SELECT id, name, photo FROM players WHERE id = ?', id);
    return row ? toPerson(row) : { id, name: '', photo: null };
  }

  tables(userId: string): MyTable[] {
    const rows = this.sql.run(
      `SELECT id, creator, title, settings, active, hands FROM tables t
       WHERE creator = ? OR EXISTS (SELECT 1 FROM seats s WHERE s.table_id = t.id AND s.user_id = ?)
       ORDER BY active DESC, id`,
      userId,
      userId,
    );
    return rows
      .filter((r, i) => i < MY_TABLES || r.title !== null)
      .map((r) => {
        const settings = JSON.parse(str(r.settings)) as TableSettings;
        const creator = this.playerById(str(r.creator));
        const players = this.players(str(r.id));
        if (!players.some((p) => p.id === creator.id)) players.unshift(creator);
        return {
          id: str(r.id),
          name: r.title === null ? `${creator.name}, ${settings.smallBlind}/${settings.bigBlind}` : str(r.title),
          standing: r.title !== null,
          variant: settings.variant,
          mode: settings.tournament ? 'tournament' : 'cash',
          smallBlind: settings.smallBlind,
          bigBlind: settings.bigBlind,
          creatorId: creator.id,
          players,
          hands: num(r.hands),
          lastActivity: num(r.active),
        };
      });
  }

  private own(userId: string, tableId: string): Row {
    const [row] = this.sql.run('SELECT creator, title, settings FROM tables WHERE id = ?', tableId);
    if (!row) throw new LedgerError('not_found');
    if (row.creator !== userId) throw new LedgerError('forbidden');
    return row;
  }

  setStanding(userId: string, tableId: string, title: unknown): void {
    const clean = cleanTitle(title);
    this.own(userId, tableId);
    this.sql.run('UPDATE tables SET title = ? WHERE id = ?', clean, tableId);
  }

  reopenPlan(userId: string, tableId: string): ReopenPlan {
    const row = this.own(userId, tableId);
    if (row.title === null) throw new LedgerError('not_standing');
    return {
      title: str(row.title),
      creator: this.playerById(userId),
      settings: JSON.parse(str(row.settings)) as TableSettings,
      members: this.players(tableId).filter((p) => p.id !== userId),
    };
  }

  reopened(fromId: string, to: TableMeta, title: string): void {
    this.open(to);
    this.sql.run('UPDATE tables SET title = NULL WHERE id = ?', fromId);
    this.sql.run('UPDATE tables SET title = ? WHERE id = ?', title, to.id);
  }

  rating(userId: string, month: string, scope?: string[]): { month: string; allTime: RatingRow[]; monthly: RatingRow[] } {
    const query = (only: string | null) =>
      this.sql
        .run(
          `SELECT p.id, p.name, p.photo, SUM(s.net) AS net, COUNT(*) AS hands
           FROM seats s JOIN players p ON p.id = s.user_id
           WHERE s.cash = 1 ${scope ? 'AND s.table_id IN (SELECT value FROM json_each(?))' : ''} ${only ? 'AND s.month = ?' : ''} AND s.user_id IN (
             SELECT DISTINCT b.user_id FROM seats a JOIN seats b ON b.table_id = a.table_id WHERE a.user_id = ? ${scope ? 'AND a.table_id IN (SELECT value FROM json_each(?))' : ''})
           GROUP BY p.id ORDER BY net DESC, hands DESC, p.id`,
          ...(scope ? [JSON.stringify(scope)] : []),
          ...(only ? [only, userId] : [userId]),
          ...(scope ? [JSON.stringify(scope)] : []),
        )
        .map((r) => ({ ...toPerson(r), net: num(r.net), hands: num(r.hands) }));
    return { month, allTime: query(null), monthly: query(month) };
  }

  stats(userIds: readonly string[], scope?: string[]): PlayerStats[] {
    if (!userIds.length) return [];
    const rows = this.sql.run(
      `SELECT user_id, COUNT(*) AS hands, SUM(vpip) AS vpip, SUM(pfr) AS pfr, SUM(aggr) AS aggr, SUM(calls) AS calls,
         SUM(saw_flop) AS saw_flop, SUM(showdown) AS showdown, SUM(won_showdown) AS won_showdown,
         MAX(CASE WHEN cash = 1 THEN won ELSE 0 END) AS biggest
       FROM seats WHERE user_id IN (${userIds.map(() => '?').join(', ')}) ${scope ? 'AND table_id IN (SELECT value FROM json_each(?))' : ''} GROUP BY user_id`,
      ...userIds,
      ...(scope ? [JSON.stringify(scope)] : []),
    );
    const byId = new Map(rows.map((r) => [str(r.user_id), r]));
    return userIds.map((id) => {
      const r = byId.get(id) ?? {};
      const totals: Totals = {
        hands: num(r.hands),
        vpip: num(r.vpip),
        pfr: num(r.pfr),
        aggr: num(r.aggr),
        calls: num(r.calls),
        sawFlop: num(r.saw_flop),
        showdown: num(r.showdown),
        wonShowdown: num(r.won_showdown),
        biggestPot: num(r.biggest),
      };
      return statsOf(id, totals);
    });
  }

  achievements(userId: string): Earned[] {
    return this.sql
      .run('SELECT code, at, table_id, hand_id FROM achievements WHERE user_id = ? ORDER BY at, code', userId)
      .map((r) => {
        const code = str(r.code) as AchievementCode;
        return { code, ...ACHIEVEMENTS[code], at: num(r.at), tableId: str(r.table_id), handId: num(r.hand_id) };
      });
  }

  hand(tableId: string, handId: number): { summary: HandSummary; title: string | null } | null {
    const [row] = this.sql.run(
      `SELECT h.summary, t.title FROM hands h LEFT JOIN tables t ON t.id = h.table_id
       WHERE h.table_id = ? AND h.hand_id = ?`,
      tableId,
      handId,
    );
    if (!row) return null;
    return { summary: JSON.parse(str(row.summary)) as HandSummary, title: row.title === null ? null : str(row.title) };
  }
}

function toPerson(r: Row): Person {
  return { id: str(r.id), name: str(r.name), photo: r.photo === null || r.photo === undefined ? null : str(r.photo) };
}
