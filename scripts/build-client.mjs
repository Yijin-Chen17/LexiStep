import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
import { checkHeadroom } from './deploy-memory.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const client = join(root, 'client');
const dist = join(client, 'dist');
const manifest = '.lexistep-build.json';
const archive = join(root, 'release/frontend.tar.gz');
// The first update may still be running the old shell after git merge. That
// shell exports both variables and invokes npm run build unconditionally.
const checked = process.argv.includes('--check');
const legacyDeploy = checked && process.env.PM2_HOME && process.env.GIT_TERMINAL_PROMPT === '0';
const reuse = legacyDeploy || process.argv.includes('--if-needed');
if (checked && !legacyDeploy) {
  execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', join(client, 'tsconfig.json')], { stdio: 'inherit' });
}

// Include uncommitted edits and public files. An interrupted deploy or missing
// chunk must never count as a cache hit just because index.html still exists.
function fingerprint(base, paths) {
  const hash = createHash('sha256');
  function add(path) {
    let bytes = readFileSync(join(base, path));
    // Git on Windows can check out the same source with different line endings.
    if (base === root && /\.(ts|mjs|json|css|html|svg|csv)$/.test(path)) {
      bytes = Buffer.from(bytes.toString('utf8').replaceAll('\r\n', '\n'));
    }
    hash.update(JSON.stringify([path, bytes.length])).update(bytes);
  }
  for (const path of paths) {
    if (!path.endsWith('/')) { add(path); continue; }
    const files = readdirSync(join(base, path), { recursive: true, withFileTypes: true });
    for (const name of files.filter(f => f.isFile() && f.name !== manifest)
      .map(f => relative(base, join(f.parentPath, f.name)).replaceAll('\\', '/')).sort()) add(name);
  }
  return hash.digest('hex');
}

const inputs = fingerprint(root, [
  'client/src/', 'client/styles/', 'client/public/', 'shared/', 'client/index.html',
  'client/vite.config.ts', 'scripts/build-client.mjs', 'package-lock.json',
]);
function fresh(directory) {
  try {
    const saved = JSON.parse(readFileSync(join(directory, manifest), 'utf8'));
    return saved.inputs === inputs && existsSync(join(directory, 'index.html')) &&
      saved.output === fingerprint(directory, ['./']);
  } catch { return false; }
}

function restore(directory) {
  if (!existsSync(archive)) return false;
  mkdirSync(directory);
  try {
    // A Windows drive letter in an absolute archive path means a remote host to GNU tar.
    execFileSync('tar', ['-xzf', relative(directory, archive).replaceAll('\\', '/')], { cwd: directory });
    if (fresh(directory)) return true;
  } catch { /* A broken or unavailable archive can be rebuilt from the checked-out source. */ }
  console.warn('仓库前端包不匹配，将使用当前源码构建。');
  return false;
}

if (reuse && fresh(dist)) {
  console.log('前端文件已是最新，跳过构建。');
} else {
  const stage = mkdtempSync(join(client, '.dist-'));
  let next = join(stage, 'prebuilt');
  const previous = join(stage, 'previous');
  try {
    if (reuse && restore(next)) {
      console.log('已校验并使用仓库前端包，跳过 Vite 构建。');
    } else {
      if (reuse) checkHeadroom('构建前端');
      process.env.GOMAXPROCS ??= '1';
      const { build } = await import('vite');
      next = join(stage, 'next');
      await build({ configFile: join(client, 'vite.config.ts'), build: {
        outDir: next, reportCompressedSize: false,
      } });
      if (!existsSync(join(next, 'index.html'))) throw new Error('构建未生成首页。');
      writeFileSync(join(next, manifest), JSON.stringify({ inputs, output: fingerprint(next, ['./']) }));
    }
    if (process.argv.includes('--publish')) {
      mkdirSync(dirname(archive), { recursive: true });
      const packed = join(stage, 'frontend.tar.gz');
      execFileSync('tar', ['-czf', '../frontend.tar.gz', '.'], { cwd: next });
      renameSync(packed, archive);
      console.log('已生成 release/frontend.tar.gz，请与源码一同提交。');
    }
    if (existsSync(dist)) renameSync(dist, previous);
    try { renameSync(next, dist); }
    catch (error) {
      if (existsSync(previous)) renameSync(previous, dist);
      throw error;
    }
  } finally {
    // Preserve the old output if even rollback failed.
    if (dirname(realpathSync(stage)) === realpathSync(client) && (existsSync(dist) || !existsSync(previous))) {
      rmSync(stage, { recursive: true, force: true });
    }
  }
  console.log('前端构建峰值 RSS %d MiB（Node 进程）', Math.ceil(process.resourceUsage().maxRSS / 1024));
}
