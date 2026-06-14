import { defineConfig, normalizePath } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { viteStaticCopy } from 'vite-plugin-static-copy'
import path from 'node:path'

// https://vite.dev/config/
export default defineConfig({
  base: '/blackhole/',
  plugins: [
    react(),
    viteStaticCopy({
      targets: [
        {
          src: normalizePath(path.resolve(__dirname, 'node_modules/onnxruntime-web/dist/*.{wasm,mjs}')),
          dest: 'onnx'
        }
      ]
    }),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'icons.svg', 'maskable_ppo_*.ort', 'solver.wasm', 'wasm_exec.js', 'smallgame_book.jsonl'],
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
        globPatterns: ['**/*.{js,css,html,ico,png,svg,ort,wasm,mjs,jsonl}'],
        // Increase maximum size for caching large model files and WASM (up to 30MB)
        maximumFileSizeToCacheInBytes: 30 * 1024 * 1024,
      }
    })
  ],
  build: {
    sourcemap: true,
  },
})
