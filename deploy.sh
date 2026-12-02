#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
if [ "$#" -ne 0 ]; then
  echo '用法：deploy-lexistep（不接受参数）' >&2
  exit 2
fi
SERVICE_HOME="$(getent passwd "$(stat -c %u "$SCRIPT_DIR")" | cut -d: -f6)"
SOCKET="${SERVICE_HOME}/.local/share/lexistep-deploy/deploy.sock"
if [ -S "$SOCKET" ]; then
  command -v socat >/dev/null || { echo '请先安装 socat。' >&2; exit 1; }
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      __LEXISTEP_DEPLOY_EXIT__=*)
        code="${line#__LEXISTEP_DEPLOY_EXIT__=}"
        case "$code" in ''|*[!0-9]*) exit 1 ;; esac
        exit "$code" ;;
      *) printf '%s\n' "$line" ;;
    esac
  done < <(socat -u "UNIX-CONNECT:${SOCKET}" -)
  echo '部署服务连接中断，请检查部署服务状态。' >&2
  exit 1
fi
if [ "$(id -u)" = "$(stat -c %u "$SCRIPT_DIR")" ]; then
  exec bash "${SCRIPT_DIR}/scripts/update-and-restart.sh"
fi
echo '部署服务未运行，请联系服务账号执行 scripts/install-deploy-service.sh。' >&2
exit 1
