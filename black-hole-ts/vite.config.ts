import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { execSync } from 'node:child_process'

// Git short SHA so each telemetry record ties to the exact deployed build
// (and thus the exact model files). Falls back to 'dev' outside a git checkout.
function gitVersion(): string {
  try {
    return execSync('git rev-parse --short HEAD').toString().trim()
  } catch {
    return 'dev'
  }
}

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
      includeAssets: ['favicon.svg', 'icons.svg', 'solver.wasm', 'wasm_exec.js', 'smallgame_book.jsonl'],
      manifest: {
        name: 'Black Hole AI',
        short_name: 'Black Hole',
        description: 'A strategic board game played against a reinforcement learning AI.',
        theme_color: '#000000',
        background_color: '#000000',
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
        // Models and ONNX Runtime WASM are fetched and cached on first use.
        // Solver assets listed in includeAssets remain explicitly precached.
        globPatterns: ['**/*.{js,css,html,ico,png,svg,jsonl}'],
        globIgnores: ['**/books/solver6/*.jsonl', '**/solver6_book.jsonl'],
        runtimeCaching: [
          {
            urlPattern: /\.(?:ort|wasm)$/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'ai-runtime-v1',
              expiration: {
                // Four model files plus the ONNX Runtime WASM binary.
                maxEntries: 5,
                purgeOnQuotaError: true,
              },
            },
          },
          {
            urlPattern: ({ url }) => url.pathname.includes('/books/solver6/'),
            handler: 'CacheFirst',
            options: {
              // Bump when the manifest's shard-key contract changes. Version 2
              // uses hash[13:16], so v1 prefix shards must never satisfy it.
              cacheName: 'solver6-book-shards-v2',
              expiration: {
                // One manifest plus all 16^3 possible three-character shards.
                // If hashSliceLength changes, bump the manifest/cache version
                // and update this limit to at least 1 + 16^hashSliceLength.
                maxEntries: 4097,
              },
            },
          },
        ],
        // Keep the explicitly precached solver WASM below Workbox's size cap.
        maximumFileSizeToCacheInBytes: 30 * 1024 * 1024,
      }
    })
  ],
  build: {
    sourcemap: true,
  },
})
