import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkHeadroom } from './deploy-memory.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const dependencies = join(root, 'node_modules');
const lock = read(join(root, 'package-lock.json')).packages;

// npm ci writes a hidden lockfile. Reuse it even when upgrading from an older deploy script.
function installed(base) {
  try {
    const actual = read(join(base, 'node_modules/.package-lock.json')).packages;
    for (const [path, pkg] of Object.entries(lock)) {
      if (!path || pkg.optional) continue;
      if (actual[path]?.version !== pkg.version || actual[path]?.integrity !== pkg.integrity ||
          read(join(base, path, 'package.json')).version !== pkg.version) return false;
    }
    return ['vite/dist/node/index.js', 'pdfjs-dist/build/pdf.worker.mjs', 'pdfjs-dist/build/pdf.mjs']
      .every(file => existsSync(join(base, 'node_modules', file)));
  } catch { return false; }
}

if (installed(root)) {
  console.log('依赖未变，跳过安装。');
} else {
  checkHeadroom('安装依赖');
  const data = join(root, '.lexistep');
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const stage = mkdtempSync(join(data, 'install-'));
  const previous = join(stage, 'previous');
  try {
    for (const file of ['package.json', 'package-lock.json', '.npmrc']) {
      copyFileSync(join(root, file), join(stage, file));
    }
    execFileSync('npm', ['ci', '--include=dev', '--include=optional', '--no-audit', '--no-fund'], {
      cwd: stage, stdio: 'inherit', shell: process.platform === 'win32',
      env: { ...process.env, NODE_OPTIONS: ((process.env.NODE_OPTIONS || '') + ' --max-old-space-size=192').trim() },
    });
    if (!installed(stage)) throw new Error('依赖安装不完整，保留现有依赖。');
    if (existsSync(dependencies)) renameSync(dependencies, previous);
    try { renameSync(join(stage, 'node_modules'), dependencies); }
    catch (error) {
      if (existsSync(previous)) renameSync(previous, dependencies);
      throw error;
    }
  } finally {
    if (dirname(realpathSync(stage)) === realpathSync(data) && (existsSync(dependencies) || !existsSync(previous))) {
      try { rmSync(stage, { recursive: true, force: true }); }
      catch { console.warn('旧依赖未能清理，保留在', stage); }
    }
  }
}
