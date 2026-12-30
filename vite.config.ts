import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// REACT_APP_* variables are kept (instead of Vite's default VITE_*) so the
// Dockerfile build args and Komodo configuration do not change.
export default defineConfig({
  plugins: [react()],
  envPrefix: 'REACT_APP_',
  build: {
    outDir: 'build',
  },
  server: {
    proxy: {
      '/api': { target: 'http://localhost:3001', changeOrigin: true },
      '/ws': { target: 'http://localhost:3001', ws: true, changeOrigin: true },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
