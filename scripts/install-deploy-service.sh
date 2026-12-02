#!/usr/bin/env bash
set -euo pipefail
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [ "$(id -u)" != "$(stat -c %u "$APP_DIR")" ]; then
  echo '请使用应用目录的所有者执行此脚本。' >&2; exit 1
fi
if [[ "$APP_DIR" == *[[:space:]]* ]]; then echo '应用路径不能包含空格。' >&2; exit 1; fi
command -v socat >/dev/null || { echo '请先安装 socat。' >&2; exit 1; }
SERVICE_DIR="$HOME/.local/share/lexistep-deploy"
UNIT_DIR="$HOME/.config/systemd/user"
mkdir -p "$SERVICE_DIR" "$UNIT_DIR"
chmod 711 "$SERVICE_DIR"
cat > "$UNIT_DIR/lexistep-deploy.socket" <<EOF
[Unit]
Description=LexiStep deployment trigger
[Socket]
ListenStream=$SERVICE_DIR/deploy.sock
SocketMode=0666
Accept=yes
[Install]
WantedBy=sockets.target
EOF
cat > "$UNIT_DIR/lexistep-deploy@.service" <<EOF
[Unit]
Description=LexiStep deployment request
[Service]
Type=simple
ExecStart=/usr/bin/bash $APP_DIR/scripts/dispatch-deploy.sh
StandardInput=socket
StandardOutput=socket
StandardError=socket
EOF
systemctl --user daemon-reload
systemctl --user enable --now lexistep-deploy.socket
echo '部署服务已启用。请确保登录用户的 PATH 包含 deploy-lexistep 公共入口。'
