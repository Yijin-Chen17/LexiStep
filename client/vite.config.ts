import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const api = `http://127.0.0.1:${process.env.LEXISTEP_PORT || 4173}`;
export default defineConfig({
  root: fileURLToPath(new URL('./', import.meta.url)),
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    fs: { allow: [fileURLToPath(new URL('../', import.meta.url))] },
    proxy: { '/api': api, '/vendor/pdfjs': api },
  },
});
