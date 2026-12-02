#!/usr/bin/env bash
set -euo pipefail
umask 0002
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PATH="$HOME/nodejs/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
export PM2_HOME="${PM2_HOME:-$HOME/.pm2}"
export GIT_TERMINAL_PROMPT=0
cd "$APP_DIR"

echo '📥 [1/4] 更新代码'
if git remote get-url origin >/dev/null 2>&1; then
  if git -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=15 fetch origin main; then
    git merge --ff-only origin/main
  else
    echo '无法拉取更新，使用当前代码。' >&2
  fi
fi

echo '📦 [2/4] 安装依赖'
if [ -d node_modules ] && [ -n "$(find node_modules -type d ! -writable -print -quit)" ]; then
  mkdir -p .lexistep
  backup_dir="$(mktemp -d .lexistep/dependencies-backup.XXXXXX)"
  mv node_modules "$backup_dir/node_modules"
  echo "已将不可写的依赖目录保留在 $backup_dir，重新安装依赖。"
fi
npm ci
echo '🔨 [3/4] 构建前端'
npm run build

# 仅加载服务器管理员自行配置的环境变量；此文件不会被 Git 跟踪。
if [ -f "$APP_DIR/.env" ]; then
  set -a
  source "$APP_DIR/.env"
  set +a
fi
if [ -z "${LEXISTEP_ORIGIN:-}" ]; then
  echo '请先在 .env 中设置 LEXISTEP_ORIGIN（浏览器访问的完整来源）。' >&2
  exit 1
fi
echo '🔄 [4/4] 启动或重启 PM2 服务'
pm2 startOrRestart ecosystem.config.cjs --only lexistep --update-env
pm2 save
pm2 status lexistep
