#!/usr/bin/env bash
set -euo pipefail
umask 0002
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PATH="$HOME/nodejs/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
export PM2_HOME="${PM2_HOME:-$HOME/.pm2}"
export GIT_TERMINAL_PROMPT=0
cd "$APP_DIR"

mkdir -p -m 700 .lexistep
exec 9>.lexistep/deploy.lock
flock -n 9 || { echo '已有部署正在运行，请稍后重试。' >&2; exit 1; }
trap 'echo "部署失败，阶段：${stage:-准备}，退出码：$?" >&2' ERR
if [ -r /proc/meminfo ]; then
  awk '/^MemAvailable:|^SwapFree:/ { printf "%s %.0f MiB\n", $1, $2/1024 }' /proc/meminfo
fi

stage=git
echo '📥 [1/4] 更新代码'
nice -n 10 git -c pack.threads=1 -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=15 fetch origin main
target="$(git rev-parse --verify 'FETCH_HEAD^{commit}')"
git merge --ff-only "$target"
if [ "$(git rev-parse HEAD)" != "$target" ]; then
  echo '本机分支与远程 main 不一致，保留当前服务，未部署。' >&2
  exit 1
fi
echo "部署版本 $target"
# Load the new revision's commands only after the fast-forward. Keep fd 9 locked in this shell.
exec bash scripts/apply-release.sh
