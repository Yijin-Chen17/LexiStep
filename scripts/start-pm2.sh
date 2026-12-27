#!/usr/bin/env bash
set -euo pipefail
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP_DIR"
export PATH="$HOME/nodejs/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
export PM2_HOME="${PM2_HOME:-$HOME/.pm2}"
export LEXISTEP_HOME="${LEXISTEP_HOME:-$APP_DIR}"
if [ -f "$LEXISTEP_HOME/.env" ]; then
  set -a
  source "$LEXISTEP_HOME/.env"
  set +a
fi
node -e 'if (parseInt(process.versions.node) < 24) throw Error("需要 Node.js 24 或更新版本")'
command -v pm2 >/dev/null || { echo '请先安装 PM2。' >&2; exit 1; }
if [ -z "${LEXISTEP_ORIGIN:-}" ]; then
  echo '请先在 .env 中设置 LEXISTEP_ORIGIN（浏览器访问的完整来源）。' >&2
  exit 1
fi
if [ ! -s "$LEXISTEP_HOME/.lexistep/accounts.sqlite" ]; then
  echo '未找到账号数据库。已有账号请检查 LEXISTEP_HOME，首次部署请先运行 npm run init:admin。' >&2
  exit 1
fi
if [ "${1:-}" = '--check' ]; then exit 0; fi
test -s client/dist/index.html || { echo '未找到前端构建产物。' >&2; exit 1; }
node serve.js --check
pm2 startOrRestart ecosystem.config.cjs --only lexistep --update-env
node --input-type=module <<'NODE'
import { readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
const expected = readFileSync('client/dist/index.html', 'utf8');
const base = 'http://127.0.0.1:8134';
const deadline = Date.now() + 15000;
for (;;) {
  try {
    const signal = AbortSignal.timeout(1500);
    const home = await fetch(base, { signal });
    if (!home.ok || await home.text() !== expected) throw Error('首页与部署版本不一致');
    const me = await fetch(base + '/api/auth/me', { signal });
    if (!me.ok || (await me.json()).user !== null) throw Error('账号接口未就绪');
    console.log('首页和账号接口检查通过。');
    break;
  } catch (error) {
    if (Date.now() >= deadline) throw error;
    await wait(500);
  }
}
NODE
pm2 save
pm2 status lexistep
