// Disposable workerd instance. Never read project credentials or connect to a configured service.
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
const result = await build({
  entryPoints: ['src/index.ts'], bundle: true, format: 'esm', write: false, external: ['cloudflare:workers'],
});
export const origin = 'https://app.invalid';
export const token = 'synthetic-only';
export const worker = new Miniflare(convertV4MiniflareOptions({
  host: '127.0.0.1', port: 0, modules: true, script: result.outputFiles[0].text,
  compatibilityDate: '2026-11-01',
  bindings: { BOT_TOKEN: token, APP_ORIGIN: origin, OWNER_TELEGRAM_ID: '1' },
  durableObjects: {
    TABLES: { className: 'TableRoom', useSQLite: true },
    LEDGER: { className: 'Ledger', useSQLite: true },
  },
  outboundService: () => new Response(null, { status: 403 }),
}));
