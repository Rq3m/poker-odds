/* Filled in at build time by the service-worker plugin in vite.config.ts. */
const VERSION = '__VERSION__';
const PRECACHE = __PRECACHE__;
const FONTS = __FONTS__;

const APP = `app-${VERSION}`;
const RUNTIME = 'runtime-v1';
const SHELL = new URL('./', self.registration.scope).href;
const PAGE_TIMEOUT = 2500;
const SCRIPT_TIMEOUT = 3000;

const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function cacheFonts() {
  if (!FONTS) return;
  const cache = await caches.open(RUNTIME);
  const css = await fetch(FONTS);
  if (!css.ok) return;
  await cache.put(FONTS, css.clone());
  const files = [...(await css.text()).matchAll(/url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/g)].map((m) => m[1]);
  await Promise.allSettled(
    files.map(async (url) => {
      if (await cache.match(url)) return;
      const font = await fetch(url);
      if (font.ok) await cache.put(url, font);
    }),
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(APP);
      await cache.addAll(PRECACHE.map((url) => new Request(url, { cache: 'reload' })));
      await cacheFonts().catch(() => {});
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key.startsWith('app-') && key !== APP) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

/**
 * The page goes to the network first, so the first open after a deploy gets the new build.
 * Offline, or when the network is slower than PAGE_TIMEOUT, the shell precached with this
 * version's assets is served; network pages are never written to the cache, so a cached shell
 * always matches the cached assets.
 */
async function page(request) {
  const cached = await caches.match(SHELL, { cacheName: APP, ignoreVary: true });
  if (!cached) return fetch(request);
  const fresh = fetch(request.url, { cache: 'no-cache', credentials: 'same-origin' }).then((res) => {
    if (!res.ok) throw new Error(`page ${res.status}`);
    return res.redirected ? new Response(res.body, { status: res.status, statusText: res.statusText, headers: res.headers }) : res;
  });
  fresh.catch(() => {});
  return Promise.race([fresh, later(PAGE_TIMEOUT).then(() => cached)]).catch(() => cached);
}

/**
 * Hashed build files never change under the same name: cache first. Vary is ignored because
 * servers add `Vary: Origin` while module scripts and stylesheets differ in the Origin they send.
 */
async function asset(request) {
  const cached = await caches.match(request, { ignoreVary: true });
  if (cached) return cached;
  const res = await fetch(request);
  if (res.ok) {
    const cache = await caches.open(APP);
    await cache.put(request, res.clone());
  }
  return res;
}

/** Font files are immutable; the stylesheet is served from the cache and refreshed behind it. */
async function font(event) {
  const { request } = event;
  const cache = await caches.open(RUNTIME);
  const cached = await cache.match(request, { ignoreVary: true });
  const refresh = () =>
    fetch(request).then(async (res) => {
      if (res.ok) await cache.put(request, res.clone());
      return res;
    });
  if (!cached) return refresh();
  if (request.url.startsWith('https://fonts.googleapis.com/')) event.waitUntil(refresh().catch(() => {}));
  return cached;
}

/**
 * Telegram's script always comes from the network when there is one; a copy is kept only for
 * opening offline. With no copy and no network the request fails and the app runs without it.
 */
async function telegram(request) {
  const cache = await caches.open(RUNTIME);
  const cached = await cache.match(request, { ignoreVary: true });
  const fresh = fetch(request).then(async (res) => {
    if (res.ok || res.type === 'opaque') await cache.put(request, res.clone());
    return res;
  });
  if (!cached) return fresh;
  fresh.catch(() => {});
  return Promise.race([fresh, later(SCRIPT_TIMEOUT).then(() => cached)]).catch(() => cached);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || request.headers.has('Authorization')) return;
  const url = new URL(request.url);
  if (request.mode === 'navigate') event.respondWith(page(request));
  else if (url.origin === self.location.origin) event.respondWith(asset(request));
  else if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') event.respondWith(font(event));
  else if (url.hostname === 'telegram.org') event.respondWith(telegram(request));
});
