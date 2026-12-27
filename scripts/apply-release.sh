#!/usr/bin/env bash
set -euo pipefail
stage=检查环境
trap 'echo "部署失败，阶段：$stage，退出码：$?" >&2' ERR
bash scripts/start-pm2.sh --check

stage=安装依赖
echo '📦 [2/4] 检查依赖'
GOMAXPROCS=1 nice -n 10 node scripts/install-dependencies.mjs

stage=构建前端
echo '🔨 [3/4] 检查前端构建'
GOMAXPROCS=1 nice -n 10 node --max-old-space-size=192 scripts/build-client.mjs --if-needed

stage=PM2
echo '🔄 [4/4] 启动或重启 PM2 服务'
# A newly spawned PM2 daemon must not inherit the deploy lock.
bash scripts/start-pm2.sh 9>&-
