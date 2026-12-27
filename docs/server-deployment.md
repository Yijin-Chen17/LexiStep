# 服务器部署

服务器使用 Node.js 24 或更新版本、Bash 和 PM2。服务默认监听所有网卡的 8134 端口。在应用目录的 `.env` 中设置 `LEXISTEP_ORIGIN` 为浏览器实际访问的完整来源，例如 `https://study.example.com`。建议由 HTTPS 反向代理提供访问，按需要配置防火墙。使用部署账号运行所有命令。

## 2 核 2 GB 服务器从 Git 自动部署

现有自动部署继续执行 `bash deploy.sh` 或已配置的 `deploy-lexistep`，无需手动上传文件或迁移数据。保留应用目录中的 `.env`、`.lexistep/` 和邮箱配置。需要 Git、npm、tar、flock 和 nice。新服务器首次部署先用 `npm ci` 安装依赖并运行 `npm run init:admin`。

从 `781b227` 通过旧脚本拉取本次更新时，正在运行的脚本还会执行一次 `npm ci`。该次部署的 `npm run build` 能识别旧脚本环境并优先使用仓库前端包。下次启动部署脚本时将执行以下完整流程。

1. 加锁，获取 `origin/main` 并快进合并。拉取失败或版本不一致时退出。
2. 检查 Node.js、PM2、站点来源和数据库。对照锁文件检查已安装依赖，缺失或不匹配时才在临时目录安装，成功后替换。
3. 校验前端输入和已有产物。文件未变就跳过，否则优先解压并校验 `release/frontend.tar.gz`。包缺失或不匹配时才调用 Vite。新产物就绪后才替换 `client/dist`。
4. 检查运行依赖和数据库，再由 PM2 重启单个进程。首页内容与本次构建一致且匿名账号接口可用后才执行 `pm2 save`。重启后的检查失败会报告错误，需要查看日志处理，脚本不会自动回滚代码。

### 在开发机准备提交

执行 `npm test` 完成类型检查、构建和测试。改动前端、共享代码、构建脚本或依赖锁文件后，执行 `npm run build:release`，把生成的 `release/frontend.tar.gz` 与源码一同提交。只改文档或服务端业务逻辑时可复用原包。用 `npm run build:server` 可单独验证前端部署步骤。

安装和回退构建会降低 CPU 调度优先级。192 MiB 是 V8 老生代堆限制，实际进程内存还包括其他堆区、原生分配及子进程。Linux 在安装或重新构建前检查可用内存，默认少于 384 MiB 就停止重任务。该值为预留余量的经验值，可在部署命令前用 `LEXISTEP_MIN_FREE_MIB` 调整。复用缓存和解压前端包无需这一检查。

## 可选的独立部署包

在开发机运行 `npm ci` 和 `npm run pack:server`。打包命令完成类型检查和前端构建，在临时目录解压并验证管理员登录、静态资源和外部数据目录。生成的 `output/lexistep-server.tar.gz` 包含运行所需的 JavaScript 依赖和浏览器 PDF 资源，排除了开发工具、原生二进制依赖、账号数据库、录音和私有配置。服务器只需解压，不要在包内执行 `npm ci`，它会移除随包提供的依赖。

### 已有服务器切换

先备份账号数据库和配置。使用 SQLite 在线备份，或停服后备份整个 `.lexistep/` 目录，保留 WAL 文件。将压缩包上传到原项目根目录，确认当前目录中存在 `.env` 和 `.lexistep/accounts.sqlite`。以下示例解压到独立子目录，沿用原来的账号、进度和邮箱配置。

```sh
tar -xzf lexistep-server.tar.gz
export LEXISTEP_HOME="$PWD"
bash lexistep-server/scripts/start-pm2.sh --check
pm2 describe lexistep
```

检查通过后，如果 PM2 中同名进程仍指向旧目录，首次切换时在维护窗口运行 `pm2 delete lexistep`，移除旧的 PM2 进程登记。此操作会短暂停服。随后在同一终端启动并检查服务。

```sh
bash lexistep-server/scripts/start-pm2.sh
pm2 describe lexistep
curl -fsS http://127.0.0.1:8134/api/auth/me
```

确认进程路径为 `lexistep-server/serve.js`，再使用原账号登录检查记录。保留旧代码以便回退。后续更新继续在原项目根目录解压新包，设置相同的 `LEXISTEP_HOME`，运行启动脚本即可。不要同时运行两个占用 8134 端口的实例。

### 新服务器

解压后进入 `lexistep-server`，在该目录创建 `.env`。首次执行 `node scripts/init-admin.mjs`，再运行 `bash scripts/start-pm2.sh`。默认数据库位于该目录下的 `.lexistep/accounts.sqlite`，更新时保留整个数据目录、`.env` 和邮箱配置。

## 定位服务器卡顿

部署脚本会输出可用内存、空闲交换空间和当前阶段。在另一个终端记录部署前后的变化。

```sh
free -h
df -h .
vmstat 1 10
ps -eo pid,comm,%cpu,rss --sort=-rss | head
journalctl -k --since '30 minutes ago' | grep -Ei 'oom|out of memory|killed process'
pm2 status lexistep
```

内核日志可用于确认内存不足导致的进程终止。若 `vmstat` 的 `si/so` 持续升高，检查换页压力。若 `wa` 很高，优先检查磁盘负载和空间。若卡在依赖安装且资源充足，检查 npm 网络和下载超时。进程重启数持续增加时，先查看 `pm2 logs lexistep --lines 50 --nostream` 的启动错误。分享日志前隐藏密钥、邮箱和私有路径。

## 多用户入口

多用户部署：使用应用目录所有者执行 `bash scripts/install-deploy-service.sh`，并启用该账号的 systemd linger；管理员将 `deploy.sh` 链接到 `/usr/local/bin/deploy-lexistep`。所有本机用户即可运行 `deploy-lexistep`，通过 socket 请求服务账号部署，无需读取私有配置或访问 PM2。需要 systemd 用户服务、flock 和 socat；此入口允许所有本机用户触发部署，请按服务器访问策略开放。并发部署会被拒绝，脚本会返回实际部署结果。
