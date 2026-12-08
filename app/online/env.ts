import { isTableId } from './protocol.ts';

const DEV_NAMES = ['Петя', 'Оля', 'Вася', 'Катя', 'Дима', 'Аня', 'Миша', 'Лена', 'Гоша'];
const DEV_KEY = 'poker-online:dev-user';

export interface OnlineEnv {
  /** Game server base URL, null when the build has none. */
  server: string | null;
  bot: string;
  app: string;
  /** What the server checks: Telegram initData, or `dev:<id>:<name>` in a local dev build. */
  initData: string | null;
  devName: string | null;
}

const params = () => new URLSearchParams(location.search);

function devUser(): { id: string; name: string } {
  const asked = params().get('u')?.trim().slice(0, 32);
  let saved: { id: string; name: string } | null = null;
  try {
    saved = JSON.parse(sessionStorage.getItem(DEV_KEY) ?? 'null');
  } catch {}
  const user = saved ?? {
    id: String(100 + Math.floor(Math.random() * 900)),
    name: DEV_NAMES[Math.floor(Math.random() * DEV_NAMES.length)]!,
  };
  if (asked) user.name = asked;
  try {
    sessionStorage.setItem(DEV_KEY, JSON.stringify(user));
  } catch {}
  return user;
}

export function readEnv(): OnlineEnv {
  const e = import.meta.env;
  const server = (e.VITE_SERVER_URL as string | undefined)?.trim().replace(/\/+$/, '') || (e.DEV ? `http://${location.hostname || 'localhost'}:8787` : null);
  const tgData = window.Telegram?.WebApp?.initData || null;
  let initData = tgData;
  let devName: string | null = null;
  if (!initData && e.DEV) {
    const u = devUser();
    initData = `dev:${u.id}:${u.name}`;
    devName = u.name;
  }
  return {
    server,
    bot: (e.VITE_TG_BOT as string | undefined) ?? '',
    app: (e.VITE_TG_APP as string | undefined) ?? '',
    initData,
    devName,
  };
}

/** Table the app was opened for: Telegram `start_param` from an invite link, or `?table=` in a browser. */
export function startTable(): string | null {
  const id = window.Telegram?.WebApp?.initDataUnsafe?.start_param ?? params().get('table') ?? '';
  return isTableId(id) ? id : null;
}
