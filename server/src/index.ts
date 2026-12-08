import { authenticate } from './auth.ts';
import { GameError } from './errors.ts';
import { CryptoRandom, isTableId, randomId } from './random.ts';
import { isVariant, validBlinds } from './table.ts';
import { parseTournament, type TournamentConfig } from './tournament.ts';
import type { Env } from './table-room.ts';

export { TableRoom } from './table-room.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Max-Age': '86400',
};

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...CORS } });

const fail = (code: string, status: number): Response => json({ error: code }, status);

async function createTable(request: Request, env: Env): Promise<Response> {
  const auth = request.headers.get('Authorization') ?? '';
  const user = auth.startsWith('tma ') ? await authenticate(auth.slice(4), env, Date.now()) : null;
  if (!user) return fail('unauthorized', 401);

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
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (url.pathname === '/') return json({ ok: true });
    if (url.pathname === '/tables') {
      return request.method === 'POST' ? createTable(request, env) : fail('method_not_allowed', 405);
    }

    const m = /^\/tables\/([^/]+)(\/ws)?$/.exec(url.pathname);
    if (!m || !isTableId(m[1]!)) return fail('not_found', 404);
    const stub = env.TABLES.get(env.TABLES.idFromName(m[1]!));
    if (m[2]) return stub.fetch(request);
    if (request.method !== 'GET') return fail('method_not_allowed', 405);
    const info = await stub.info();
    return info ? json(info) : fail('not_found', 404);
  },
} satisfies ExportedHandler<Env>;
