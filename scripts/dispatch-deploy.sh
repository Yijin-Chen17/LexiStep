#!/usr/bin/env bash
set -uo pipefail
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOCK="$HOME/.local/share/lexistep-deploy/deploy.lock"
flock -n -o "$LOCK" bash "$APP_DIR/scripts/update-and-restart.sh" </dev/null 2>&1
code=$?
if [ "$code" -eq 1 ]; then echo '部署失败，或另一项部署正在运行。'; fi
printf '\n__LEXISTEP_DEPLOY_EXIT__=%s\n' "$code"
exit "$code"
