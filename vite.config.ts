import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/**
 * Writes dist/sw.js from app/sw.js with the list of built files to precache, the Google Fonts
 * stylesheet from index.html, and a version hashed from the template and every built file, so each
 * deploy that changes anything installs a fresh cache and drops the old one.
 */
function serviceWorker(): Plugin {
  let outDir = '';
  return {
    name: 'poker-odds:service-worker',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    writeBundle(_, bundle) {
      const files = Object.keys(bundle).filter((f) => f !== 'index.html' && !f.endsWith('.map')).sort();
      const html = readFileSync(join(outDir, 'index.html'), 'utf8');
      const template = readFileSync(join(import.meta.dirname, 'app/sw.js'), 'utf8');
      const hash = createHash('sha256').update(template).update(html);
      for (const f of files) hash.update(f).update(readFileSync(join(outDir, f)));
      const fonts = html.match(/https:\/\/fonts\.googleapis\.com\/css2\?[^"]+/)?.[0]?.replaceAll('&amp;', '&') ?? null;
      writeFileSync(
        join(outDir, 'sw.js'),
        template
          .replace('__VERSION__', hash.digest('hex').slice(0, 12))
          .replace('__PRECACHE__', JSON.stringify(['./', ...files]))
          .replace('__FONTS__', JSON.stringify(fonts)),
      );
    },
  };
}

export default defineConfig({
  root: 'app',
  base: './',
  build: { outDir: '../dist', emptyOutDir: true, target: 'es2020' },
  plugins: [serviceWorker()],
});
