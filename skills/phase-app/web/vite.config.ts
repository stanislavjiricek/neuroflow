/// <reference types="vitest/config" />
// The neuroflow app's build. `npm run build` writes the committed build to ../assets/app/ (not dist/,
// which .gitignore excludes): index.html, hashed assets, sw.js and the manifest, no source maps.
// CI rebuilds it and fails on any difference, so the output must be deterministic.
//
// In `npm run dev` and `npm run preview` the mock API (src/mock/) answers /api/*, and /nf.css and
// /brand/* come straight from the repo, as the real server serves them.

import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import { mockApiPlugin } from './src/mock/vite-plugin'
import { shellPlugin } from './tools/shell-plugin'

const here = fileURLToPath(new URL('.', import.meta.url))
const repo = resolve(here, '../../..')

export default defineConfig({
  root: here,
  base: '/',
  publicDir: false,
  esbuild: {
    jsx: 'automatic',
    jsxImportSource: 'preact',
    legalComments: 'none',
  },
  plugins: [
    mockApiPlugin({ repo, today: process.env['NF_MOCK_TODAY'], latency: Number(process.env['NF_MOCK_LATENCY'] ?? 0) }),
    shellPlugin(repo),
  ],
  build: {
    outDir: resolve(here, '../assets/app'),
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
    assetsInlineLimit: 0,
    reportCompressedSize: false,
    modulePreload: { polyfill: false },
  },
  server: { host: '127.0.0.1', port: 5173 },
  preview: { host: '127.0.0.1', port: 4173 },
  test: {
    environment: 'jsdom',
    // *.spec, never *.test: `claude plugin test .` runs every *.test.ts(x) in the plugin as a mod test.
    include: ['src/**/*.spec.{ts,tsx}', 'tools/**/*.spec.ts'],
    restoreMocks: true,
  },
})
