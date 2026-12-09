export interface TgUser {
  id: string;
  name: string;
  photo?: string;
}

export interface AuthEnv {
  BOT_TOKEN?: string;
  DEV_AUTH?: string;
}

export const MAX_AGE_S = 24 * 3600;
const CLOCK_SKEW_S = 60;
const NAME_MAX = 32;
const PHOTO_RE = /^https:\/\/[^\s"'<>()\\]{1,500}$/;

const enc = new TextEncoder();

async function hmac(key: Uint8Array<ArrayBuffer>, data: string): Promise<Uint8Array<ArrayBuffer>> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(data)));
}

const toHex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function displayName(u: { first_name?: unknown; last_name?: unknown; username?: unknown }, id: string): string {
  const full = [u.first_name, u.last_name].filter((x) => typeof x === 'string' && x.trim()).join(' ').trim();
  const name = full || (typeof u.username === 'string' ? u.username : '') || id;
  return name.slice(0, NAME_MAX);
}

export async function verifyInitData(
  initData: string,
  botToken: string,
  nowSec: number,
  maxAge = MAX_AGE_S,
): Promise<TgUser | null> {
  const params = new URLSearchParams(initData);
  const fields = new Map<string, string>();
  for (const [k, v] of params) {
    if (fields.has(k)) return null;
    fields.set(k, v);
  }
  const hash = fields.get('hash');
  if (!hash || !/^[0-9a-f]{64}$/.test(hash)) return null;
  fields.delete('hash');
  const check = [...fields.keys()]
    .sort()
    .map((k) => `${k}=${fields.get(k)}`)
    .join('\n');
  const secret = await hmac(enc.encode('WebAppData'), botToken);
  if (!sameString(toHex(await hmac(secret, check)), hash)) return null;

  const authDate = Number(fields.get('auth_date'));
  if (!Number.isSafeInteger(authDate) || nowSec - authDate > maxAge || authDate - nowSec > CLOCK_SKEW_S) return null;

  let user: { id?: unknown; first_name?: unknown; last_name?: unknown; username?: unknown; photo_url?: unknown };
  try {
    user = JSON.parse(fields.get('user') ?? '');
  } catch {
    return null;
  }
  if (typeof user !== 'object' || user === null || !Number.isSafeInteger(user.id)) return null;
  const id = String(user.id);
  const photo = typeof user.photo_url === 'string' && PHOTO_RE.test(user.photo_url) ? user.photo_url : undefined;
  return { id, name: displayName(user, id), ...(photo && { photo }) };
}

const DEV_TOKEN = /^dev:([A-Za-z0-9_-]{1,32}):(.{1,64})$/;

export async function authenticate(initData: unknown, env: AuthEnv, nowMs: number): Promise<TgUser | null> {
  if (typeof initData !== 'string' || initData.length > 4096) return null;
  if (env.DEV_AUTH === '1') {
    const m = DEV_TOKEN.exec(initData);
    if (m) return { id: m[1]!, name: m[2]!.slice(0, NAME_MAX) };
  }
  if (!env.BOT_TOKEN) return null;
  return verifyInitData(initData, env.BOT_TOKEN, Math.floor(nowMs / 1000));
}
