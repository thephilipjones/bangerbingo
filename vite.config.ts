import { defineConfig, loadEnv } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { sveltePhosphorOptimize } from 'phosphor-svelte/vite'

// PORT (server) and VITE_PORT (client) let a second git worktree run beside the first.
const env = loadEnv('development', process.cwd(), '')
const serverPort = env.PORT || '3000'

export default defineConfig({
  plugins: [sveltePhosphorOptimize(), svelte()],
  root: 'src/client',
  build: {
    outDir: '../../dist/client',
    emptyOutDir: true,
  },
  server: {
    host: true,
    port: Number(env.VITE_PORT || 5173),
    // Never drift to another port: the Spotify redirect URI is tied to it.
    strictPort: true,
    allowedHosts: true,
    proxy: {
      '/auth': `http://127.0.0.1:${serverPort}`,
      '/api': `http://127.0.0.1:${serverPort}`,
      '/ws': { target: `ws://127.0.0.1:${serverPort}`, ws: true },
    },
  },
})
