import { owner } from './access.ts';
import { authenticate } from './auth.ts';
import { GameError } from './errors.ts';
import { CORS, fail, json } from './http.ts';
import { memory } from './memory/routes.ts';
import { CryptoRandom, isTableId, randomId } from './random.ts';
import { isVariant, validBlinds } from './table.ts';
import { parseTournament, type TournamentConfig } from './tournament.ts';
import type { Env } from './table-room.ts';

export { Ledger } from './memory/ledger.ts';
export { TableRoom } from './table-room.ts';

async function createTable(request: Request, env: Env): Promise<Response> {
  const auth = request.headers.get('Authorization') ?? '';
  const user = auth.startsWith('tma ') ? await authenticate(auth.slice(4), env, Date.now()) : null;
  if (!user) return fail('unauthorized', 401);

  if (user.id !== owner(env)) return fail('forbidden', 403);
  let body: { variant?: unknown; smallBlind?: unknown; bigBlind?: unknown; tournament?: unknown };
  try {
    body = await request.json();
  } catch {
    return fail('bad_message', 400);
  }
  const variant = body?.variant ?? 'holdem';
  if (!isVariant(variant)) return fail('bad_variant', 400);
  let tournament: TournamentConfig | undefined;
  if (body?.tournament !== undefined) {
    try {
      tournament = parseTournament(body.tournament);
    } catch (e) {
      if (e instanceof GameError) return fail(e.code, 400);
      throw e;
    }
  }
  const smallBlind = tournament ? tournament.levels[0]!.small : (body?.smallBlind ?? 1);
  const bigBlind = tournament ? tournament.levels[0]!.big : (body?.bigBlind ?? 2);
  if (!validBlinds(smallBlind, bigBlind)) return fail('bad_blinds', 400);

  const id = randomId(new CryptoRandom());
  await env.TABLES.get(env.TABLES.idFromName(id)).create({
    id,
    creatorId: user.id,
    creatorName: user.name,
    variant,
    smallBlind: smallBlind as number,
    bigBlind: bigBlind as number,
    tournament,
  });
  return json({ id }, 201);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.endsWith('/access')) return access(request, env, url.pathname);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (url.pathname === '/') return json({ ok: true });
    if (url.pathname === '/tables') {
      return request.method === 'POST' ? createTable(request, env) : fail('method_not_allowed', 405);
    }
    if (url.pathname.startsWith('/memory/')) return memory(request, env, url.pathname);

    const m = /^\/tables\/([^/]+)(\/ws)?$/.exec(url.pathname);
    if (!m || !isTableId(m[1]!)) return fail('not_found', 404);
    const stub = env.TABLES.get(env.TABLES.idFromName(m[1]!));
    if (m[2]) return stub.fetch(request);
    if (request.method !== 'GET') return fail('method_not_allowed', 405);
    const auth = request.headers.get('Authorization') ?? '';
    const user = auth.startsWith('tma ') ? await authenticate(auth.slice(4), env, Date.now()) : null;
    if (!user) return fail('unauthorized', 401);
    const info = await stub.info(user.id);
    return info ? json(info) : fail('access_required', 403);
  },
} satisfies ExportedHandler<Env>;

async function access(request: Request, env: Env, path: string) {
  const origin = request.headers.get('Origin');
  const match = /^\/tables\/([^/]+)\/access$/.exec(path);
  if (!owner(env) || !origin || origin !== env.APP_ORIGIN || !match || !isTableId(match[1]!))
    return new Response(null, { status: 403, headers: { 'Cache-Control': 'no-store', Vary: 'Origin' } });
  const headers = { ...CORS, 'Access-Control-Allow-Origin': origin, 'Cache-Control': 'no-store', Vary: 'Origin' };
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  const reply = (body: unknown, status: number) => Response.json(body, { status, headers });
  if (request.method !== 'POST') return reply({}, 405);
  const auth = request.headers.get('Authorization') ?? '';
  const user = auth.startsWith('tma ') ? await authenticate(auth.slice(4), env, Date.now()) : null;
  if (!user) return reply({}, 401);
  const body = await request.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== 'object') return reply({}, 400);
  const start = new URLSearchParams(auth.slice(4)).get('start_param');
  const result = await env.TABLES.get(env.TABLES.idFromName(match[1]!)).manage(user.id, body, start);
  return reply(result, result.error === 'in_hand' ? 409 : result.error ? 403 : 200);
}
