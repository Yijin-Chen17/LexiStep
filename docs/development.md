# LexiStep 本地运行与开发

[返回首页](../README.md) · [网页版启动](#网页版启动) · [邮箱验证](#邮箱验证) · [桌面版开发](#桌面版开发) · [验证](#验证) · [服务器部署](server-deployment.md)

## 网页版启动

需要 Node.js 24 或更新版本。首次使用时在项目根目录安装依赖并初始化管理员。

```sh
npm ci
npm run init:admin
npm start
```

`npm run init:admin` 会提示输入两次密码，输入时不显示字符。首次创建的管理员用户名为 `admin`。已有管理员的密码不会改变。以后直接运行 `npm start` 即可。账号、已同步的学习记录与题包保存在 `.lexistep/accounts.sqlite`，请妥善备份。详见[账号与公共资料管理](account-administration.md)和[服务器部署](server-deployment.md)。

源码版 `npm start` 只在前端源码、依赖锁文件或产物变化时构建。完整类型检查保留在 `npm run build` 和 `npm test`。打开 [http://127.0.0.1:4173](http://127.0.0.1:4173)。如果端口已被占用，可在 macOS 或 Linux 上运行 `LEXISTEP_PORT=4174 npm start`，再访问终端显示的地址。浏览器按地址保存进度，日常使用时请保持同一个地址。

### 分开开发前端与 API

在两个终端分别运行以下命令。在 PowerShell 中先运行 `$env:LEXISTEP_ORIGIN = 'http://127.0.0.1:5173'`，再运行 `npm run dev:api`。

```sh
LEXISTEP_ORIGIN=http://127.0.0.1:5173 npm run dev:api
npm run dev:client
```

开发时打开 [http://127.0.0.1:5173](http://127.0.0.1:5173)。前端 TypeScript 源码位于 `client/src/`，共享类型和校验规则位于 `shared/`。运行 `npm run typecheck` 可单独执行严格类型检查，`npm run build` 会检查类型并将前端构建到 `client/dist/`。API 和账户存储位于 `server/`。

### 邮箱验证

首次启动会从 `config.example.yaml` 创建本地 `config.yaml`（已有配置时跳过）。可以按[配置说明](account-administration.md)填写 SMTP 信息并重启，或同时设置 `RESEND_API_KEY` 和 `LEXISTEP_MAIL_FROM`，后者填写 Resend 中已验证的发件地址，例如 `LexiStep <study@example.com>`。SMTP 优先。启用后，新注册用户需输入邮箱验证码，可以用已验证的邮箱登录或重置密码。原先未绑定邮箱的账户继续使用用户名登录。

服务默认监听 `127.0.0.1`。通过 HTTPS 反向代理提供访问时，将 `LEXISTEP_ORIGIN` 设置为浏览器使用的完整站点来源，例如 `https://study.example.com`，以便校验写入请求来源并启用 `Secure` 会话 Cookie。

账号流程参考了 [clawbot-agent 的认证控制器](https://github.com/Yijin-Chen17/clawbot-agent/blob/main/server/src/controllers/authController.ts)。

## 桌面版开发

在仓库根目录依次执行以下命令。

```sh
npm ci
npm ci --prefix desktop
npm --prefix desktop start
```

在目标系统运行 `npm --prefix desktop run dist`，安装包会生成在 `desktop/dist/`。安装和数据备份见[桌面版使用指南](learning-guide.md#桌面版)。

### 发布桌面版

1. 更新 [desktop/package.json](../desktop/package.json)、[锁文件](../desktop/package-lock.json)和[发布说明](../desktop/release.md)。
2. 在 GitHub Actions 选择 main 分支，手动运行 [Desktop release](../.github/workflows/desktop.yml)。三个安装包都通过测试后，工作流会按桌面版本号创建 Release，附上安装包和 SHA-256 校验值。
3. 核对发布页的文件名，更新 [README 的下载链接](../README.md#下载桌面版)和对应的签名说明。

## 更新网页服务

**2 核 2 GB 服务器可继续用 `bash deploy.sh` 或 `deploy-lexistep` 自动更新。** 部署时复用已安装的依赖，校验并解压仓库中的前端包。改动前端后，在开发机运行 `npm run build:release`，将 `release/frontend.tar.gz` 与源码一同提交。详见[自动部署与故障排查](server-deployment.md)。

## 验证

运行 `npm test` 执行类型检查、生产构建和自动化测试，覆盖词汇与账号、GRE 和雅思题库导入与同步、静态资源缓存等。验证码测试使用模拟发信。运行 `npm run check:pdf` 检查仓库中的 9 页样例，或运行 `npm run check:pdf -- 路径/文件.pdf` 查看自选文件的识别统计。

运行 `npm run check:browser` 可在本机无头 Chrome 或 Chromium 中验证考试分类与同步、雅思各专项、GRE 三种模式、词汇练习、口语录音、打卡、账号隔离与断网重连。脚本会构建前端，使用独立临时浏览器配置、模拟麦克风和内存数据库，不需要启动日常服务。浏览器安装在其他位置时，用环境变量 `CHROME_PATH` 指定可执行文件。

## 项目文档

- [项目评估与验证结果](project-review.md)
- [分板块功能检查与验证步骤](feature-review.md)
- [备考需求与部署取舍](exam-roadmap.md)
- [开发计划与验收清单](development-plan.md)
- [设计与落地方案](design-and-implementation.md)
