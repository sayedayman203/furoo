import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { pwaPlugin } from './pwa-plugin';

export default defineConfig({
  // Set POS_BASE=/pos/ to serve the till under a sub-path (see hosting/).
  base: process.env.POS_BASE ?? '/',
  plugins: [react(), pwaPlugin()],
  server: {
    port: 5174,
    // Same-origin API in development, like the back office.
    proxy: { '/api': 'http://localhost:3000' },
  },
  preview: { port: 4174, proxy: { '/api': 'http://localhost:3000' } },
  build: {
    sourcemap: true,
    rollupOptions: {
      output: { manualChunks: { react: ['react', 'react-dom'], storage: ['dexie', 'dexie-react-hooks'], shared: ['@mbr/shared'] } },
    },
  },
});
