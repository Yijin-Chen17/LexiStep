import { access, readFile, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

const project = fileURLToPath(new URL('../', import.meta.url));
const compress = promisify(gzip);
const types = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8', '.wasm': 'application/wasm',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.bcmap': 'application/octet-stream', '.ttf': 'font/ttf', '.pfb': 'application/octet-stream',
}));

function acceptsGzip(header = '') {
  const entries = header.toLowerCase().split(',').map((item) => item.trim().split(/\s*;\s*/));
  const encoding = entries.find(([name]) => name === 'gzip') ?? entries.find(([name]) => name === '*');
  return encoding && (encoding.length === 1 || Number(encoding[1].replace(/^q=/, '')) > 0);
}

export async function createStaticHandler({ apiOnly = false, buildRoot = resolve(project, 'client/dist'), pdfRoot = resolve(project, 'node_modules/pdfjs-dist') } = {}) {
  const compiled = !apiOnly && await access(resolve(buildRoot, 'index.html')).then(() => true, () => false);
  // Share compression work across simultaneous requests. Limit retained files across rebuilds.
  const compressed = new Map();
  function gzipFile(path, tag) {
    const entry = compressed.get(path);
    if (entry?.tag === tag) return entry.body;
    if (compressed.size >= 32) compressed.delete(compressed.keys().next().value);
    const body = readFile(path).then((buffer) => compress(buffer)).catch((error) => {
      if (compressed.get(path)?.body === body) compressed.delete(path);
      throw error;
    });
    compressed.set(path, { tag, body });
    return body;
  }
  return async (request, response, path) => {
    if (!['GET', 'HEAD'].includes(request.method)) return response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    let root;
    let file;
    if (/^\/vendor\/pdfjs\/(?:build\/(?:pdf|pdf\.worker)\.mjs|(?:cmaps|standard_fonts|wasm)\/[\w.-]+)$/.test(path)) {
      root = pdfRoot;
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
    if (/[\\:]/.test(file) || file.split('/').some((part) => part.startsWith('.')) || !absolute.startsWith(`${root}${sep}`)) return response.writeHead(404).end();
    try {
      const info = await stat(absolute);
      if (!info.isFile()) return response.writeHead(404).end();
      const ext = extname(absolute);
      const hashed = root === buildRoot && /^assets\/[\w.-]+-[\w-]{8}\.[\w]+$/.test(file);
      const tag = `"${info.size.toString(16)}-${info.mtimeMs.toString(16)}"`;
      const headers = {
        'Content-Type': types.get(ext) ?? 'application/octet-stream',
        'Cache-Control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        ETag: `W/${tag}`,
      };
      const compressible = info.size >= 1024 && info.size <= 4 * 1024 * 1024 && /^(?:\.html|\.css|\.m?js|\.json|\.csv|\.svg)$/.test(ext);
      if (compressible) headers.Vary = 'Accept-Encoding';
      const matches = request.headers?.['if-none-match']?.split(',').some((item) => {
        const value = item.trim();
        return value === '*' || value === tag || value === headers.ETag;
      });
      if (matches) return response.writeHead(304, headers).end();
      const gzip = compressible && acceptsGzip(request.headers?.['accept-encoding']);
      if (gzip) headers['Content-Encoding'] = 'gzip';
      else headers['Content-Length'] = info.size;
      if (request.method === 'HEAD') return response.writeHead(200, headers).end();
      const body = gzip ? await gzipFile(absolute, tag) : await readFile(absolute);
      headers['Content-Length'] = body.length;
      return response.writeHead(200, headers).end(body);
    } catch (error) {
      if (['ENOENT', 'EISDIR', 'ENOTDIR'].includes(error.code)) return response.writeHead(404).end();
      console.error(error.message);
      return response.writeHead(500).end();
    }
  };
}
