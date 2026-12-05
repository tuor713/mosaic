import { createReadStream, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defaultClientConditions, defaultServerConditions } from 'vite';
import { defineConfig } from 'vitest/config';

// upstream packages export their TypeScript sources under this condition
const sourceCondition = '@uwdata/source';
const conditions = process.env.VITEST
  ? defaultServerConditions.filter(c => c !== 'module')
  : defaultClientConditions;

// The dev server rewrites served JS to import its client, which breaks the
// classic-script bundle (examples load dist/mosaic-contrib.iife.js), so serve
// the build output untouched.
function serveDist() {
  const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.map': 'application/json' };
  return {
    name: 'serve-dist',
    configureServer(server) {
      server.middlewares.use('/dist/', (req, res, next) => {
        const file = resolve('dist', decodeURIComponent(req.url.split('?')[0].slice(1)));
        const type = types[file.slice(file.lastIndexOf('.'))];
        if (!file.startsWith(resolve('dist')) || !type || !existsSync(file)) return next();
        res.setHeader('Content-Type', type);
        createReadStream(file).pipe(res);
      });
    }
  };
}

export default defineConfig({
  plugins: [serveDist()],
  resolve: { conditions: [sourceCondition, ...conditions] },
  ssr: { resolve: { conditions: [sourceCondition, ...conditions] } },
  server: { open: '/examples/index.html' },
  build: {
    target: 'esnext',
    lib: {
      entry: 'src/index.js',
      name: 'MosaicContrib',
      formats: ['es', 'iife'],
      fileName: format => `mosaic-contrib.${format === 'es' ? 'mjs' : 'iife.js'}`
    },
    sourcemap: true
  },
  test: {
    environment: 'node'
  }
});
