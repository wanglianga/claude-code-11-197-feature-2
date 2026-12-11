import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 静态发布版使用相对基址，可托管在任意子路径；题给 serve.py 以 dist 为根并对
// /fonts/B-* 施加约 300ms 的额外延时（见 serve.py）。
export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    target: 'esnext',
    outDir: 'dist',
    sourcemap: false,
    assetsInlineLimit: 0,
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
  },
});
