import { createReadStream } from 'node:fs';
import { cp, stat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import { siteConfig } from './site.mjs';

const folders = ['cmaps', 'standard_fonts', 'wasm', 'iccs'];
export default defineConfig(({ mode }) => {
  const site = siteConfig(process.env.SITE_URL ?? loadEnv(mode, process.cwd(), 'SITE_URL').SITE_URL);
  return {
    base: site.base,
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('/pdfjs-dist/')) return 'pdf-renderer';
            if (id.includes('/pdf-lib/') || id.includes('/@pdf-lib/standard-fonts/') || id.includes('/@pdf-lib/upng/')) return 'pdf-writer';
          },
        },
      },
    },
    plugins: [site.plugin, {
      name: 'pdf-rendering-resources',
      configureServer(server) {
        server.middlewares.use(site.base + 'pdf-assets', async (request, response, next) => {
          const [, folder, file, extra] = (request.url ?? '').split('?')[0].split('/');
          if (extra !== undefined || !folders.includes(folder) || !file || basename(file) !== file || file.startsWith('.')) return next();
          const path = resolve('node_modules/pdfjs-dist', folder, file);
          if (!(await stat(path).catch(() => undefined))?.isFile()) return next();
          response.setHeader('Content-Type', file.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream');
          createReadStream(path).pipe(response);
        });
      },
      async writeBundle({ dir }) {
        await Promise.all(folders.map(folder => cp(resolve('node_modules/pdfjs-dist', folder), resolve(dir, 'pdf-assets', folder), { recursive: true })));
      },
    }],
  };
});
