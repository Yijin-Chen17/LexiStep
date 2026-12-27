import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Run outside the repository so missing files cannot be supplied by the developer's node_modules.
const archive = fileURLToPath(new URL('../output/lexistep-server.tar.gz', import.meta.url));
const temp = realpathSync(tmpdir());
const stage = mkdtempSync(join(temp, 'lexistep-smoke-'));
const cwd = join(stage, 'lexistep-server');
const home = join(stage, 'existing installation');
const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
  LEXISTEP_HOME: home, LEXISTEP_PORT: '0', LEXISTEP_HOST: '127.0.0.1' };
const password = 'local test only';
try {
  execFileSync('tar', ['-xzf', archive, '-C', stage]);
  for (const path of ['.env', '.lexistep', 'config.yaml', 'config.json', 'node_modules/vite', 'node_modules/typescript']) {
    assert(!existsSync(join(cwd, path)), 'Unexpected file: ' + path);
  }
  const { scripts } = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'));
  assert.equal(scripts.start, 'node serve.js');
  assert(!scripts.prestart);
  mkdirSync(home);
  execFileSync(process.execPath, ['scripts/init-admin.mjs'], { cwd, env, input: password + '\n', timeout: 20000 });
  assert(existsSync(join(home, '.lexistep/accounts.sqlite')));
  const service = spawn(process.execPath, ['serve.js'], { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
  const stopped = once(service, 'exit');
  try {
    const signal = AbortSignal.timeout(15000);
    const output = await Promise.race([
      once(service.stdout, 'data', { signal }).then(([data]) => data.toString()),
      stopped.then(() => { throw new Error('服务启动失败'); }),
    ]);
    const origin = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    assert(origin);
    const html = await (await fetch(origin, { signal })).text();
    const script = html.match(/src="(\/assets\/index-[^"]+\.js)"/)?.[1];
    assert(script);
    for (const path of [script, '/gre-words1300.csv', '/vendor/pdfjs/build/pdf.worker.mjs']) {
      const response = await fetch(origin + path, { method: 'HEAD', signal, headers: { 'accept-encoding': 'identity' } });
      assert.equal(response.status, 200, path);
      assert(Number(response.headers.get('content-length')) > 0);
    }
    const login = await fetch(origin + '/api/auth/login', {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ login: 'admin', password }), signal,
    });
    assert.equal((await login.json()).user?.role, 'admin');
    assert(!existsSync(join(cwd, '.lexistep')));
    assert(existsSync(join(home, 'config.yaml')));
    console.log('部署包验证通过：独立启动、外部数据目录、管理员登录、首页、词库和 PDF 资源。');
  } finally {
    service.kill();
    await stopped;
  }
} finally {
  if (dirname(realpathSync(stage)) === temp) rmSync(stage, { recursive: true, force: true, maxRetries: 5 });
}
