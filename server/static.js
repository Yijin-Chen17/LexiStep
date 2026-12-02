import { access, readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('../', import.meta.url));
const types = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8', '.wasm': 'application/wasm',
  '.bcmap': 'application/octet-stream', '.ttf': 'font/ttf', '.pfb': 'application/octet-stream',
}));

export async function createStaticHandler({ apiOnly = false } = {}) {
  const buildRoot = resolve(project, 'client/dist');
  const compiled = !apiOnly && await access(resolve(buildRoot, 'index.html')).then(() => true, () => false);
  return async (request, response, path) => {
    if (!['GET', 'HEAD'].includes(request.method)) return response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    let root;
    let file;
    if (/^\/vendor\/pdfjs\/(?:build\/(?:pdf|pdf\.worker)\.mjs|(?:cmaps|standard_fonts|wasm)\/[\w.-]+)$/.test(path)) {
      root = resolve(project, 'node_modules/pdfjs-dist');
      file = path.slice('/vendor/pdfjs/'.length);
    } else if (!apiOnly && compiled) {
      root = buildRoot;
      file = path === '/' ? 'index.html' : path.slice(1);
    } else if (!apiOnly && (path === '/' || path === '/index.html')) {
      return response.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' })
        .end('前端尚未构建。请运行 npm start 或 npm run build。');
    } else {
      return response.writeHead(404).end();
    }
    const absolute = resolve(root, file);
    if (file.split('/').some((part) => part.startsWith('.')) || !absolute.startsWith(`${root}${sep}`)) return response.writeHead(404).end();
    try {
      const body = await readFile(absolute);
      response.writeHead(200, {
        'Content-Type': types.get(extname(absolute)) ?? 'application/octet-stream',
        'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff',
      });
      return response.end(request.method === 'HEAD' ? undefined : body);
    } catch (error) {
      if (['ENOENT', 'EISDIR', 'ENOTDIR'].includes(error.code)) return response.writeHead(404).end();
      console.error(error.message);
      return response.writeHead(500).end();
    }
  };
}
