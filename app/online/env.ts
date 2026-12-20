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

// This is only a routing hint. The Worker independently verifies the signed start_param.
export function launchTable(): { id: string; invited: boolean } | null {
  const tg = window.Telegram?.WebApp;
  const start = tg?.initDataUnsafe?.start_param ?? new URLSearchParams(tg?.initData).get('start_param');
  const match = start && /^([a-z0-9]{10})_[a-f0-9]{32}$/.exec(start);
  const id = match ? match[1]! : start ?? params().get('table') ?? '';
  return isTableId(id) ? { id, invited: !!match } : null;
}
