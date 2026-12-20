import { owner } from '../access.ts';
import { authenticate, type TgUser } from '../auth.ts';
import { fail, json } from '../http.ts';
import { CryptoRandom, isTableId, randomId } from '../random.ts';
import type { Env } from '../table-room.ts';
import { ACHIEVEMENTS } from './achievements.ts';
import { ledgerOf } from './ledger.ts';
import { moscowMonth, MONTH_RE } from './month.ts';
import type { TableMeta } from './record.ts';
import { shareText } from './share.ts';

const STATUS: Record<string, number> = { not_found: 404, forbidden: 403, not_standing: 409 };
const USER_ID = /^[A-Za-z0-9_-]{1,32}$/;
const MAX_USERS = 40;

async function userOf(request: Request, env: Env): Promise<TgUser | null> {
  const auth = request.headers.get('Authorization') ?? '';
  return auth.startsWith('tma ') ? authenticate(auth.slice(4), env, Date.now()) : null;
}

const refuse = (code: string): Response => fail(code, STATUS[code] ?? 400);

async function body(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const b: unknown = await request.json();
    return typeof b === 'object' && b !== null ? (b as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function shareUrl(env: Env, tableId: string, text: string): string | null {
  if (!env.BOT_NAME) return null;
  const link = `https://t.me/${env.BOT_NAME}?startapp=${tableId}`;
  return `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`;
}

async function reopen(env: Env, user: TgUser, tableId: string): Promise<Response> {
  const ledger = ledgerOf(env);
  const plan = await ledger.reopenPlan(user.id, tableId);
  if ('error' in plan) return refuse(plan.error);
  const { title, creator, settings, members } = plan.value;
  const id = randomId(new CryptoRandom());
  const init = {
    id,
    creatorId: user.id,
    creatorName: user.name,
    variant: settings.variant,
    smallBlind: settings.smallBlind,
    bigBlind: settings.bigBlind,
    tournament: settings.tournament ?? undefined,
    seed: { helper: settings.helper, rules: settings.rules, groupLink: settings.groupLink, members },
  };
  await env.TABLES.get(env.TABLES.idFromName(id)).create(init);
  const meta: TableMeta = { id, creator: { ...creator, name: user.name }, createdAt: Date.now(), settings };
  await ledger.reopened(tableId, meta, title);
  return json({ id, name: title }, 201);
}

export async function memory(request: Request, env: Env, path: string): Promise<Response> {
  const user = await userOf(request, env);
  if (!user) return fail('unauthorized', 401);
  if (!owner(env)) return fail('forbidden', 403);
  const allowed = (id: string) => isTableId(id) && env.TABLES.get(env.TABLES.idFromName(id)).allowed(user.id);
  const ledger = ledgerOf(env);
  const query = new URL(request.url).searchParams;
  const get = request.method === 'GET';
  const post = request.method === 'POST';

  if (path === '/memory/tables') {
    if (!get) return fail('method_not_allowed', 405);
    const rows = await ledger.tables(user.id);
    const visible = await Promise.all(rows.map(row => allowed(row.id)));
    return json({ tables: rows.filter((_, i) => visible[i]), canCreate: user.id === owner(env) });
  }

  // Aggregate only over currently accessible tables, including the first hand of a new table.
  const scope = async () => {
    const ids = new Set((await ledger.tables(user.id)).map(row => row.id));
    const current = query.get('table');
    if (current && isTableId(current)) ids.add(current);
    const list = [...ids];
    const visible = await Promise.all(list.map(allowed));
    return list.filter((_, i) => visible[i]);
  };

  if (path === '/memory/rating') {
    if (!get) return fail('method_not_allowed', 405);
    const month = query.get('month') ?? moscowMonth(Date.now());
    if (!MONTH_RE.test(month)) return fail('bad_month', 400);
    return json(await ledger.rating(user.id, month, await scope()));
  }

  if (path === '/memory/achievements') {
    if (!get) return fail('method_not_allowed', 405);
    const who = query.get('user') ?? user.id;
    if (!USER_ID.test(who)) return fail('bad_user', 400);
    const catalogue = Object.entries(ACHIEVEMENTS).map(([code, a]) => ({ code, ...a }));
    const tables = new Set(await scope());
    const achievements = (await ledger.achievements(who)).filter(a => tables.has(a.tableId));
    return json({ userId: who, achievements, catalogue });
  }

  if (path === '/memory/stats') {
    if (!get) return fail('method_not_allowed', 405);
    const ids = [...new Set((query.get('users') ?? '').split(',').filter(Boolean))];
    if (!ids.length || ids.length > MAX_USERS || !ids.every((id) => USER_ID.test(id))) return fail('bad_users', 400);
    return json({ players: await ledger.stats(ids, await scope()) });
  }

  const m = /^\/memory\/tables\/([^/]+)\/(standing|reopen|hands\/(\d{1,9})\/share)$/.exec(path);
  if (!m || !isTableId(m[1]!)) return fail('not_found', 404);
  const tableId = m[1]!;

  if (!(await allowed(tableId))) return refuse('forbidden');
  if (post && user.id !== owner(env)) return refuse('forbidden');
  if (m[2] === 'standing') {
    if (!post) return fail('method_not_allowed', 405);
    const b = await body(request);
    if (!b || !('title' in b)) return fail('bad_message', 400);
    const result = await ledger.setStanding(user.id, tableId, b.title);
    return 'error' in result ? refuse(result.error) : json({ ok: true });
  }

  if (m[2] === 'reopen') return post ? reopen(env, user, tableId) : fail('method_not_allowed', 405);

  if (!get) return fail('method_not_allowed', 405);
  const hand = await ledger.hand(tableId, Number(m[3]));
  if (!hand) return fail('not_found', 404);
  const text = shareText(hand.summary, hand.title);
  return json({ text, url: shareUrl(env, tableId, text) });
}
