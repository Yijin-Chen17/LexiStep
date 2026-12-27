<p align="center">
  <img src="docs/images/lexistep.svg" width="266" alt="LexiStep">
</p>

<p align="center">
  <strong>用自己的词表和试卷，备考 GRE 与雅思</strong>
</p>

<p align="center">
  <a href="#下载桌面版"><strong>桌面下载</strong></a> ·
  <a href="docs/learning-guide.md">使用指南</a> ·
  <a href="#运行网页版">网页部署</a> ·
  <a href="https://github.com/Yijin-Chen17/LexiStep/issues">反馈问题</a>
</p>

<p align="center">
  <picture>
    <source media="(max-width: 520px) and (prefers-color-scheme: dark)" srcset="docs/images/home-mobile-dark.png">
    <source media="(max-width: 520px)" srcset="docs/images/home-mobile.png">
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/home-dark.png">
    <img src="docs/images/home.png" width="100%" alt="LexiStep 学习工作台，展示今日词汇与答题进度和雅思口语入口">
  </picture>
</p>

## 下载桌面版

安装后就能以游客身份离线练习，无需注册或安装 Node.js。桌面版的账号、题库和进度保存在本机，与网页版分开。

| 系统 | [v1.0.0][version] 安装包 |
| --- | --- |
| macOS | [Apple 芯片][mac-arm] · [Intel 处理器][mac-intel] |
| Windows | [64 位安装程序（x64）][windows] |

<details>
<summary>选择安装包、安装步骤与签名说明</summary>

- 在 **Mac** 上打开苹果菜单里的「关于本机」。M 系列选 Apple 芯片版，Intel 处理器选 Intel 版。打开 DMG 后，将 LexiStep 拖入「应用程序」。
- 在使用 Intel 或 AMD 64 位处理器的 **Windows** 电脑上，双击 EXE 文件，按向导安装。

本版 macOS 应用使用临时签名，未经 Apple 公证。Windows 安装包未使用发行证书签名，系统可能提示无法验证开发者。请从 [GitHub Releases][release] 下载，并核对 [SHA-256 校验值][checksums]。

</details>

## 试一轮练习

### 背单词

打开「背单词」，设好每天的新词量。赶时间时，选「闪卡快练」抽 5 个词，按 <kbd>空格</kbd> 翻面，按 <kbd>1</kbd> 标记没想起，按 <kbd>2</kbd> 标记想起了。结束后可以只重练没想起的词。

快练不占用每日额度。想让系统安排下一次复习，选「学习新词」。

<details>
<summary><strong>查看闪卡翻面与自评</strong></summary>

![看英想中闪卡，翻面后显示 apt 的中文释义和两个自评按钮](docs/images/flashcard.png)

[学过的词什么时候再复习？](docs/learning-guide.md#学习计划与复习)

</details>

### GRE

进入「刷题中心 → GRE」，添加原创演示题库，做完第一题就能对照解析。想练整场节奏，选择「添加训练卷并设置模考」，用 118 分钟完成 Issue 写作和 54 道客观题。训练卷的题目固定，成绩仅供复盘，不换算为官方分数。

<details>
<summary><strong>查看 GRE 阅读题与答题解析</strong></summary>

![GRE 自由练习，左侧显示文章与题目，右侧显示已选答案、正确选项与解析](docs/images/gre.png)

[自由练习、限时训练和完整模考有什么区别？](docs/learning-guide.md#三种练习模式)

</details>

### 雅思 IELTS

打开「刷题中心 → 雅思 IELTS」，选择专项练习。

- **阅读和听力**支持限时答题。听力材料可以用本机英文语音朗读。
- **写作**支持 Task 1 和 Task 2。练习时可以查看倒计时和字数，草稿自动保存在本机。
- **口语**覆盖 Part 1–3。试试 Part 2，用 1 分钟列提纲，再录下 2 分钟的回答，回听后重练同一道题。

<details>
<summary><strong>查看雅思口语 Part 2 题卡与计时器</strong></summary>

![雅思口语个人陈述题卡，包含提示问题、准备提纲、录音和只计时选项](docs/images/ielts-speaking.png)

[如何保存录音、写复盘备注和重练？](docs/learning-guide.md#雅思口语)

</details>

## 带上自己的资料

- **词表**可以从「我的资料库 → 单词本」导入。准备一份 UTF-8 CSV，第一列填英文，第二列填中文释义。[查看示例](docs/learning-guide.md#导入词表)
- **PDF 试卷**可以在「刷题中心」导入。选好考试板块，对照原页校对题目和答案，再保存为题库。[查看校对步骤](docs/learning-guide.md#gre-题库)
- **题库**可以导出为 ZIP，在另一台设备上继续使用。ZIP 不含练习记录或原始 PDF。[备份桌面版数据](docs/learning-guide.md#备份与迁移)

## 运行网页版

准备 Node.js 24 或更高版本。用不同设备访问同一个 LexiStep 服务，登录后就能接着背词和刷题。

```sh
git clone https://github.com/Yijin-Chen17/LexiStep.git
cd LexiStep
npm ci
npm run init:admin
npm start
```

首次按提示为 `admin` 设置密码，启动后打开 [http://127.0.0.1:4173](http://127.0.0.1:4173)。以后在项目目录运行 `npm start` 即可。

## 数据与隐私

- 网页版登录后会把词库、题包和练习进度同步到当前服务。原始 PDF、雅思写作草稿和口语录音留在当前设备。重要录音请及时下载。
- 默认单词发音需要联网，会把当前英文单词发给有道词典。可以在「发音设置」切换到系统语音，或关闭自动朗读。

---

[本地开发与测试](docs/development.md) · [服务器部署](docs/server-deployment.md) · [账号与公共资料管理](docs/account-administration.md) · [题包格式](shared/gre-bank.schema.json)

[version]: https://github.com/Yijin-Chen17/LexiStep/releases/tag/v1.0.0
[release]: https://github.com/Yijin-Chen17/LexiStep/releases/latest
[mac-arm]: https://github.com/Yijin-Chen17/LexiStep/releases/download/v1.0.0/LexiStep-1.0.0-macOS-arm64.dmg
[mac-intel]: https://github.com/Yijin-Chen17/LexiStep/releases/download/v1.0.0/LexiStep-1.0.0-macOS-x64.dmg
[windows]: https://github.com/Yijin-Chen17/LexiStep/releases/download/v1.0.0/LexiStep-1.0.0-Windows-x64-Setup.exe
[checksums]: https://github.com/Yijin-Chen17/LexiStep/releases/download/v1.0.0/SHA256SUMS.txt
