import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

// The Go server embeds web/dist. During `npm run dev` API calls are proxied
// to a locally running server (make run).
export default defineConfig({
  plugins: [preact()],
  base: './',
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 1500, sourcemap: false },
  server: { proxy: { '/api': 'http://127.0.0.1:8080' } },
  test: { environment: 'node' },
} as never);
