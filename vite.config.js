import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// Em desenvolvimento e no preview, /api vai para a API (porta 3022). Duas páginas: o painel
// (index.html) e a página pública de status (status.html).
const proxy = { '/api': { target: 'http://127.0.0.1:3022', changeOrigin: false } };

export default defineConfig({
  server: { proxy },
  preview: { proxy },
  build: { rollupOptions: { input: { main: resolve(import.meta.dirname, 'index.html'), status: resolve(import.meta.dirname, 'status.html') } } },
});
