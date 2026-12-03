/**
 * Renderer build configuration adapted from trench-flow `vite.config.ts` (MIT,
 * pinned commit 8390d5d1972653a82828c6b5bf0c7f402f64683f). Dependencies are
 * not added by this slice; the future package wiring runs this config.
 */
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  build: { outDir: 'dist', emptyOutDir: true },
})
