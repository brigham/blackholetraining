import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

// Git short SHA so each telemetry record ties to the exact deployed build
// (and thus the exact model files). Falls back to 'dev' outside a git checkout.
function gitVersion(): string {
  try {
    return execSync('git rev-parse --short HEAD').toString().trim()
  } catch {
    return 'dev'
  }
}

// Stable public filenames need a content-derived cache version when artifacts
// are rebuilt. Hash actual bytes rather than the git revision (dirty builds and
// downloaded books can differ while the revision stays the same).
const runtimeDigest = createHash('sha256')
for (const filename of ['solver.wasm', 'solver6.wasm', 'wasm_exec.js', 'smallgame_book.jsonl']) {
  runtimeDigest.update(filename)
  runtimeDigest.update(readFileSync(new URL(`./public/${filename}`, import.meta.url)))
}
const runtimeCacheName = `ai-runtime-${runtimeDigest.digest('hex').slice(0, 16)}`

// https://vite.dev/config/
export default defineConfig({
  // Served from the domain root (playblackhole.com). The legacy WebDAV site
  // lives under /blackhole/: build it with `npm run build -- --base /blackhole/`.
  base: '/',
  server: {
    allowedHosts: ['your-device.your-tailnet.ts.net'],
  },
  define: {
    __APP_VERSION__: JSON.stringify(gitVersion()),
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['favicon.svg', 'icons.svg', 'wasm_exec.js'],
      manifest: {
        name: 'Black Hole',
        short_name: 'Black Hole',
        description: 'Twenty pieces. One empty space. Keep your biggest numbers out of the black hole.',
        theme_color: '#05060f',
        background_color: '#05060f',
        display: 'standalone',
        icons: [
          {
            src: 'pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png'
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png'
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable'
          }
        ]
      },
      workbox: {
        // Solver binaries, models and the five-row book load on first use.
        // Visiting the homepage should not download either solver or book.
        globPatterns: ['**/*.{js,css,html,ico,png,svg,jsonl}'],
        globIgnores: ['**/books/solver6/**', '**/solver6_book.jsonl', '**/smallgame_book.jsonl'],
        runtimeCaching: [
          {
            urlPattern: /(?:\.(?:ort|wasm)|\/smallgame_book\.jsonl)$/,
            handler: 'CacheFirst',
            options: {
              cacheName: runtimeCacheName,
              expiration: {
                // Four models, ONNX runtime, two solvers and the five-row book.
                maxEntries: 8,
                purgeOnQuotaError: true,
              },
            },
          },
          {
            // The 6-row book manifest changes whenever the book is rebuilt, so
            // check the network first and fall back to the cached copy offline.
            urlPattern: ({ url }) => url.pathname.endsWith('/books/solver6/v3/manifest.json'),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'solver6-book-manifest',
              networkTimeoutSeconds: 5,
            },
          },
          {
            // Shard URLs carry the manifest's buildId (?v=...), so a cached
            // shard always belongs to the build that requested it, and shards
            // of older builds age out of this cache instead of going stale.
            urlPattern: ({ url }) => url.pathname.includes('/books/solver6/v3/') && url.pathname.endsWith('.bin'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'solver6-book-shards-v3',
              expiration: {
                // More than one build's shards (about 4,400 files through ply
                // 6); a visitor normally fetches only a few.
                maxEntries: 5000,
                purgeOnQuotaError: true,
              },
            },
          },
        ],
        // Catch accidentally bundled large files instead of downloading them
        // during service worker installation. Runtime assets are excluded.
        maximumFileSizeToCacheInBytes: 2 * 1024 * 1024,
      }
    })
  ],
  build: {
    sourcemap: true,
  },
})
