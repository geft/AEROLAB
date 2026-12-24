import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { snapshotPwaPlugin } from './scripts/snapshot-pwa.js';

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    ...(mode.startsWith('snapshot') ? [snapshotPwaPlugin()] : []),
    ...(mode.startsWith('snapshot') ? [{
      name: 'snapshot-api-client',
      enforce: 'pre' as const,
      resolveId(source: string) {
        if (source.endsWith('/api/client.js')) return path.resolve('src/frontend/api/snapshot-client.ts');
        return null;
      }
    }] : [])
  ],
  define: {
    'import.meta.env.VITE_AEROLAB_TARGET': JSON.stringify(mode.startsWith('snapshot') ? 'snapshot' : 'desktop')
  },
  ...(mode.startsWith('snapshot') ? { publicDir: 'snapshot-public' } : {}),
  build: {
    ...(mode === 'snapshot'
      ? { outDir: 'dist-snapshot', emptyOutDir: true }
      : mode === 'snapshot-template'
        ? { outDir: 'dist-snapshot-template', emptyOutDir: true }
        : {}),
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/') || id.includes('node_modules/scheduler/')) {
            return 'vendor-react';
          }
          if (id.includes('node_modules/lucide-react/')) {
            return 'vendor-icons';
          }
          return undefined;
        }
      }
    }
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${process.env.AEROLAB_API_PORT || 3001}`,
        changeOrigin: true
      }
    }
  }
}));
