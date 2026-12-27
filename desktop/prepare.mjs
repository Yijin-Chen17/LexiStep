import { build } from 'esbuild';
import { Resvg } from '@resvg/resvg-js';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
// Ship only compiled assets. Never package the installation's database, mail
// configuration, development dependencies or the rest of the source tree.
rmSync('app', { recursive: true, force: true });
mkdirSync('build', { recursive: true });
const svg = readFileSync('../client/styles/lexistep.svg');
const icon = new Resvg(svg, { fitTo: { mode: 'width', value: 1024 } }).render();
writeFileSync('build/icon.png', icon.asPng());

await build({
  absWorkingDir: process.cwd(), entryPoints: ['main.mjs'], bundle: true, outfile: 'app/main.mjs', platform: 'node',
  format: 'esm', target: 'node24', external: ['electron'],
});
cpSync('../client/dist', 'app/web', { recursive: true, filter: source => !source.endsWith('.lexistep-build.json') });
for (const path of ['build/pdf.mjs', 'build/pdf.worker.mjs', 'cmaps', 'standard_fonts', 'wasm', 'LICENSE']) {
  cpSync('../node_modules/pdfjs-dist/' + path, 'app/pdfjs/' + path, { recursive: true });
}
cpSync('../node_modules/@noble/hashes/LICENSE', 'app/hashes-LICENSE.txt');

const html = readFileSync('app/web/index.html', 'utf8').replaceAll('\r\n', '\n');
const theme = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const hash = createHash('sha256').update(theme).digest('base64');
const policy = [
  "default-src 'self'", "base-uri 'none'", "object-src 'none'", "frame-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval' 'sha256-" + hash + "'",
  "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self' data: blob:",
  "connect-src 'self' blob: https://dict.youdao.com https://upload.wikimedia.org",
  "media-src 'self' blob: data: https://dict.youdao.com https://upload.wikimedia.org",
  "worker-src 'self' blob:", "form-action 'self'",
].join('; ');
writeFileSync('app/web/index.html', html.replace('<html ', '<html data-desktop ')
  .replace('<head>', '<head>\n  <meta http-equiv="Content-Security-Policy" content="' + policy + '">')
  .replace('你的英语学习空间', '桌面版 · 数据保存在本机'));
