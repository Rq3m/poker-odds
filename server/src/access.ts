import type { AuthEnv } from './auth.ts';

export interface PrivateEnv extends AuthEnv {
  OWNER_TELEGRAM_ID?: string;
  APP_ORIGIN?: string;
}

export function owner(env: PrivateEnv): string | null {
  const id = env.OWNER_TELEGRAM_ID;
  if (!id || !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)) ||
      !env.BOT_TOKEN || env.DEV_AUTH === '1') return null;
  try {
    const url = new URL(env.APP_ORIGIN ?? '');
    return url.protocol === 'https:' && url.origin === env.APP_ORIGIN ? id : null;
  } catch { return null; }
}

interface Pass {
  ref: string;
  digest: string;
  expires: number;
  user?: string;
}

export interface Access {
  owner: string;
  serial: number;
  passes: Pass[];
  attempts: Record<string, number>;
  minute: number;
}

export function grant(a: Access, user: string, now: number): string | undefined {
  if (user === a.owner) return 'owner';
  return a.passes.find(p => p.user === user && now < p.expires)?.ref;
}

const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
async function digest(code: string) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code))));
}

// Called only inside the table's exclusive event gate, on a private copy.
export async function change(a: Access, user: string, body: Record<string, unknown>) {
  const now = Date.now();
  a.passes = a.passes.filter(p => p.expires > now);
  if (body.action === 'redeem') {
    if (grant(a, user, now)) return { error: 'denied' };
    const minute = Math.floor(now / 60000);
    if (minute !== a.minute) {
      a.minute = minute;
      a.attempts = {};
    }
    const count = a.attempts[user] ?? 0;
    if (count >= 5 || Object.keys(a.attempts).length >= 100) return { error: 'slow_down' };
    a.attempts[user] = count + 1;
    if (typeof body.code === 'string' && /^[a-f0-9]{32}$/.test(body.code)) {
      const hash = await digest(body.code);
      const pass = a.passes.find(p => !p.user && p.digest === hash && p.expires > Date.now());
      if (pass) {
        pass.user = user;
        return { ok: true };
      }
    }
    return { error: 'denied' };
  }
  if (user !== a.owner) return { error: 'denied' };
  let code: string | undefined;
  if (body.action === 'issue') {
    if (a.passes.length >= 64) return { error: 'limit' };
    code = hex(crypto.getRandomValues(new Uint8Array(16)));
    a.passes.push({ ref: String(++a.serial), digest: await digest(code), expires: now + 6 * 3600000 });
  } else if (body.action === 'revoke') {
    a.passes = a.passes.filter(p => p.ref !== body.ref);
  } else if (body.action !== 'list') return { error: 'denied' };
  return { code, ref: code ? String(a.serial) : undefined, passes: a.passes.map(({ ref, expires, user }) => ({ ref, expires, used: !!user })) };
}
