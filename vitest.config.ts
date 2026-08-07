import { defineConfig } from 'vitest/config'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { sveltePhosphorOptimize } from 'phosphor-svelte/vite'

export default defineConfig({
  plugins: [sveltePhosphorOptimize(), svelte({ hot: false })],
  resolve: {
    // `browser` condition ensures svelte resolves to the client runtime (needed for
    // component-mount tests using @testing-library/svelte + jsdom).
    conditions: ['browser'],
  },
  test: {
    environment: 'node',
    globals: true,
    // The 5s default is sized for a fast laptop disk. A few tests are genuinely
    // file-backed (the initDb migration test writes a real sqlite file), and on
    // slower CI hardware they exceeded it — failing the run for infrastructure
    // reasons rather than product ones. Still low enough to catch a hang.
    testTimeout: 20_000,
  },
})
