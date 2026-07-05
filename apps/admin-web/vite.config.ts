import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Operator admin SPA (docs/admin-panel.md). Talks to apps/server's admin API; in dev, /admin/api is
// proxied to the server on :3000 so the SPA and API share an origin (cookies work).
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/admin/api': { target: 'http://localhost:3000', changeOrigin: true },
    },
  },
});
