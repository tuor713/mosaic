import { defaultClientConditions, defaultServerConditions } from 'vite';
import { defineConfig } from 'vitest/config';

// upstream packages export their TypeScript sources under this condition
const sourceCondition = '@uwdata/source';
const conditions = process.env.VITEST
  ? defaultServerConditions.filter(c => c !== 'module')
  : defaultClientConditions;

export default defineConfig({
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
