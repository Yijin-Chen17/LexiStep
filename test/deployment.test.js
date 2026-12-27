import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkHeadroom } from '../scripts/deploy-memory.mjs';

test('cold deployments stop before heavy work on low memory and respect the configured threshold', () => {
  assert.throws(() => checkHeadroom('安装依赖', 128, 384), /128 MiB/);
  assert.doesNotThrow(() => checkHeadroom('构建前端', 384, 384));
  assert.doesNotThrow(() => checkHeadroom('构建前端', 128, 100));
  assert.throws(() => checkHeadroom('构建前端', 128, NaN), /LEXISTEP_MIN_FREE_MIB/);
});

test('server build reuses unchanged outputs, repairs damaged files and keeps the last good build on failure', t => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const client = realpathSync(join(root, 'client'));
  const cwd = mkdtempSync(join(client, '.dist-test-'));
  t.after(() => {
    if (dirname(realpathSync(cwd)) === client) rmSync(cwd, { recursive: true, force: true, maxRetries: 5 });
  });
  for (const folder of ['scripts', 'client/src', 'client/styles', 'client/public', 'shared']) {
    mkdirSync(join(cwd, folder), { recursive: true });
  }
  for (const file of ['scripts/build-client.mjs', 'scripts/deploy-memory.mjs', 'client/vite.config.ts', 'package-lock.json']) {
    copyFileSync(join(root, file), join(cwd, file));
  }
  const source = join(cwd, 'client/index.html');
  const output = join(cwd, 'client/dist/index.html');
  function build(success = true, mode = '--if-needed', env = {}) {
    const result = spawnSync(process.execPath, ['--max-old-space-size=192', 'scripts/build-client.mjs', mode],
      { cwd, env: { ...process.env, LEXISTEP_MIN_FREE_MIB: '0', ...env }, encoding: 'utf8', timeout: 30000 });
    assert.ifError(result.error);
    assert.equal(result.status === 0, success, result.stderr);
    return result.stdout;
  }
  writeFileSync(source, '<p>first</p>\r\n');
  build(true, '--publish');
  assert.match(build(), /跳过构建/);
  writeFileSync(source, '<p>first</p>\n');
  writeFileSync(output, 'incomplete');
  assert.match(build(true, '--check', { PM2_HOME: cwd, GIT_TERMINAL_PROMPT: '0' }), /已校验并使用仓库前端包/);
  assert.match(readFileSync(output, 'utf8'), /first/);
  writeFileSync(source, '<p>second</p>');
  assert.doesNotMatch(build(), /跳过/);
  assert.match(readFileSync(output, 'utf8'), /second/);
  writeFileSync(source, '<script type="module" src="./missing.js"></script>');
  build(false);
  assert.match(readFileSync(output, 'utf8'), /second/);
});
