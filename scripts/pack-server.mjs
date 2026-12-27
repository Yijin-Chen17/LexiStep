import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = join(root, 'output');
const archive = join(output, 'lexistep-server.tar.gz');
const temp = realpathSync(tmpdir());
const stage = mkdtempSync(join(temp, 'lexistep-pack-'));
const app = join(stage, 'lexistep-server');

// Carry only platform-independent runtime files. PDF.js runs in the browser.
// Never copy the working tree, credentials, local databases or native binaries.
const paths = [
  'serve.js', 'ecosystem.config.cjs', 'scripts/init-admin.mjs', 'scripts/start-pm2.sh',
  'server/accounts.js', 'server/mail.js', 'server/static.js', 'server/paths.js',
  'shared/study-snapshot.ts', 'shared/validation.ts', 'shared/gre-bank.ts',
  'client/src/gre/zip.ts', 'client/src/gre/bundle.ts', 'client/src/shuffle.ts',
  'client/src/vocabulary/vocabulary.ts', 'client/dist',
  ...['yaml', 'nodemailer'].flatMap(name =>
    ['dist', 'package.json', 'LICENSE'].map(file => 'node_modules/' + name + '/' + file)),
  ...['build/pdf.mjs', 'build/pdf.worker.mjs', 'cmaps', 'standard_fonts', 'wasm', 'LICENSE']
    .map(file => 'node_modules/pdfjs-dist/' + file),
  'node_modules/@noble/hashes/LICENSE',
];

try {
  const { name, version, type, engines, scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  for (const path of paths) {
    const target = join(app, path);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(root, path), target, { recursive: true, filter: file => !file.endsWith('.lexistep-build.json') });
  }
  writeFileSync(join(app, 'package.json'), JSON.stringify({
    name, version, private: true, type, engines,
    scripts: { start: scripts.start, 'init:admin': scripts['init:admin'] },
  }, null, 2));
  writeFileSync(join(app, 'config.example.yaml'), 'smtp: {}\n');
  const start = join(app, 'scripts/start-pm2.sh');
  writeFileSync(start, readFileSync(start, 'utf8').replaceAll('\r\n', '\n'));
  if (!existsSync(join(app, 'client/dist/index.html'))) throw new Error('请先执行 npm run build。');
  mkdirSync(output, { recursive: true });
  execFileSync('tar', ['-czf', archive, '-C', stage, 'lexistep-server']);
  console.log('已生成 %s (%s MiB)', archive, (statSync(archive).size / 1024 ** 2).toFixed(2));
} finally {
  if (dirname(realpathSync(stage)) === temp) rmSync(stage, { recursive: true, force: true });
}
