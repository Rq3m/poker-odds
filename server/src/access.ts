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
  // #27 records keep their existing identity bindings and deadlines.
  passes: Pass[];
  link?: string;
  admitted?: Record<string, string>;
  closed?: boolean;
  serial?: number;
  attempts?: Record<string, number>;
  minute?: number;
}

export function grant(a: Access, user: string, now: number): string | undefined {
  if (a.closed) return;
  if (user === a.owner) return 'owner';
  if (a.admitted?.[user]) return a.admitted[user];
  return a.passes.find(p => p.user === user && now < p.expires)?.ref;
}

// Private storage only. The owner can retrieve the same capability on another device.
function newLink(id: string) {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return id + '_' + Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

// Only called under the table event gate. start comes from verified initData, never JSON.
export function change(a: Access, id: string, user: string, action: unknown, start?: string | null) {
  if (a.closed) return { error: 'denied' };
  if (action === 'join') {
    if (!a.link || start !== a.link || !start.startsWith(id + '_')) return { error: 'denied' };
    // Preserve any attached #27 socket's ticket when upgrading via a valid link.
    if (user !== a.owner) (a.admitted ??= {})[user] = grant(a, user, Date.now()) ?? 'member';
    return { ok: true };
  }
  if (user !== a.owner) return { error: 'denied' };
  switch (action) {
    case 'invite': return { link: a.link ??= newLink(id) };
    case 'replace': return { link: a.link = newLink(id) };
    case 'disable':
      delete a.link;
      return { ok: true };
    default: return { error: 'denied' };
  }
}
