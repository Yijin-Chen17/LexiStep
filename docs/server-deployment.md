# 服务器部署

首次部署时，先以应用目录所有者身份运行 `npm ci` 和 `npm run init:admin`，完成管理员初始化。后续更新保留 `.lexistep/` 数据目录和本机邮箱配置。

服务器需要 Node.js 24、npm 和 PM2。在项目目录创建 `.env`，设置 `LEXISTEP_ORIGIN` 为浏览器访问的完整来源，例如 `http://服务器地址:8134`；可在同一文件中配置邮箱变量。运行 `bash deploy.sh` 会拉取 `origin/main`、安装依赖、构建并重启 PM2 中的 `lexistep`，监听所有网卡的 8134 端口。更新需要先提交并推送代码；脚本不会覆盖无法快进合并的本地修改。部署时需在防火墙和云安全组放行 TCP 8134。建议通过 HTTPS 反向代理访问，以保护账号凭据和会话。

多用户部署：使用应用目录所有者执行 `bash scripts/install-deploy-service.sh`，并启用该账号的 systemd linger；管理员将 `deploy.sh` 链接到 `/usr/local/bin/deploy-lexistep`。所有本机用户即可运行 `deploy-lexistep`，通过 socket 请求服务账号部署，无需读取私有配置或访问 PM2。需要 systemd 用户服务、flock 和 socat；此入口允许所有本机用户触发部署，请按服务器访问策略开放。并发部署会被拒绝，脚本会返回实际部署结果。
