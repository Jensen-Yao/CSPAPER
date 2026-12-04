<div align="center">
  <img src="docs/assets/brand-128.png" width="80" height="80" alt="CSPAPER">
  <h1>CSPAPER</h1>
  <p><strong>本地优先的科研文献工作台</strong></p>
  <p>
    <a href="https://github.com/Jensen-Yao/CSPAPER/releases/latest"><strong>下载安装</strong></a> ·
    <a href="https://jensen-yao.github.io/CSPAPER/">官网</a> ·
    <a href="https://jensen-yao.github.io/CSPAPER/demo/">在线演示</a> ·
    <a href="https://github.com/Jensen-Yao/CSPAPER/releases">更新记录</a>
  </p>
</div>

在 **Paper** 里找文献、读 PDF、记笔记和核对原文。在 **Work** 里把选中的文献、摘录和问题变成可审阅的研究任务，整理出笔记或多文献对比表。

![CSPAPER 的文献研究台和继续阅读轮播，中央展示一篇论文的续读页，两侧展示其他论文](docs/screenshots/hub.webp)

## 下载与安装

桌面与 Android 当前版本为 **0.26.1**。下表提供对应安装包，发布页同时提供 SHA-256 校验清单。[查看发布说明](https://github.com/Jensen-Yao/CSPAPER/releases/tag/v0.26.1)

| 系统 | 下载 0.26.1 | 安装 |
| --- | --- | --- |
| Windows 10 / 11，x64 | [Windows 安装程序](https://github.com/Jensen-Yao/CSPAPER/releases/download/v0.26.1/CSPAPER-Setup-0.26.1.exe) | 按向导选择安装位置 |
| macOS，Apple Silicon | [Apple 芯片 DMG](https://github.com/Jensen-Yao/CSPAPER/releases/download/v0.26.1/CSPAPER-0.26.1-arm64.dmg) | 打开磁盘映像，将 CSPAPER 拖到「应用程序」 |
| macOS，Intel | [Intel 芯片 DMG](https://github.com/Jensen-Yao/CSPAPER/releases/download/v0.26.1/CSPAPER-0.26.1.dmg) | 打开磁盘映像，将 CSPAPER 拖到「应用程序」 |
| Android 7.0 或更新版本 | [Android 签名 APK](https://github.com/Jensen-Yao/CSPAPER/releases/download/v0.26.1/CSPAPER-0.26.1-release.apk) | 在手机上打开安装包，按系统提示完成安装或升级 |

## 第一次打开

1. **选择文献库文件夹。** 在首次设置中选一个文件夹，进入 **Paper → 研究台**。可以拖入 PDF，也可以从「Zotero 互通」迁入文献。
2. **先试读一篇。** 空库的「试读文献」轮播展示三篇随包示例。可以先切换预览，点「试读示例」才会导入并打开当前一篇。
3. **按需要连接模型。** 阅读、标注、笔记、文献整理可直接使用。问答、AI 精读和 Work 在「设置 → 模型服务」配置服务商、接口地址和模型，按服务商要求填写 API Key，再验证连接。支持 OpenAI 兼容服务、Anthropic Messages，以及 Ollama、LM Studio 等本地服务。

## 从 Paper 到 Work

| 想完成什么 | 从哪里开始 |
| --- | --- |
| 回到上次读到的页 | 在 **Paper → 研究台 → 继续阅读** 点击两侧文献、拖动卡片，或用方向键切换。点「继续阅读」打开该篇保存的页码。 |
| 找证据并记下一条想法 | 在 PDF 中选中文字，保存高亮或添加笔记。配置模型后可对论文或选区提问，通过结果里的来源回到原文页。 |
| 比较多篇论文 | 在「对比」中选择文献和维度，例如数据、方法和结论。对比条目可附原文摘录与页码，供逐项核对。 |
| 把证据变成下一步任务 | 在阅读器选中原文后点「交给 Work」，或在 Work 中附加文献。先审阅计划，再查看执行步骤、引用和生成的产物。需要每次批准写入时，选择「逐次确认」。 |
| 管理进行中的研究 | 在 **Work** 分组管理任务，在项目看板中关联文献与待办，在科研日历中跟踪日程。支持的写入可从工具调用记录撤销。 |

![Work 的今日页，展示项目、待办和研究日程入口](docs/screenshots/work.webp)

<details>
<summary>查看真实拖动、PDF 阅读器和对比表</summary>

![在文献研究台中拖动轮播，切换到另一篇论文的续读页](docs/screenshots/reading-deck.webp)

![PDF 阅读器恢复到示例文献第 2 页](docs/screenshots/reader.webp)

![多文献对比表与原文证据定位](docs/screenshots/compare.webp)

</details>

**试试这个任务。** 给 Work 附加两三篇已有 PDF 的文献，输入「按数据、方法和局限建立对比表。每个要点附原文摘录和页码，缺少证据的地方留待核对。」

**两个快捷键。** `Ctrl / ⌘ + K` 搜索文献、笔记、会话和命令，`Ctrl / ⌘ + Shift + N` 快速记录独立笔记。

## 与现有工具一起用

- **学术检索。** 在 Paper 中按关键词查找、查看来源和引用网络。可以打开知网、万方、Google Scholar、arXiv、PubMed 等平台站点卡。需要账号的站点可在内置浏览器登录，支持的站点卡可导入与该站点匹配的 Cookie 文件。全文访问取决于账号、机构权限与站点可用性。
- **Zotero。** 在「研究台 → Zotero 互通」预览并只读导入本地文库，可带入题录、PDF、笔记与标注摘录。个人文库的 Web API 支持全量及增量拉取。配置有写入权限的 Key 后，可在已关联文献详情中确认写回一条带页码摘录的 Zotero 阅读笔记。也可以导出 RIS 题录，在 Zotero 中再导入。
- **Chrome / Edge。** 在「设置 → 插件与安装」打开对应浏览器的扩展页，开启开发者模式，用「加载解压缩的扩展」选择应用提示的文件夹。安装后可把浏览器中的论文或网页保存到桌面文库。
- **Word / WPS。** 保持桌面端运行。在「设置 → 插件与安装」按向导安装 Word 引文加载项，或打开 WPS 网页引文助手生成引用后粘贴。桌面端支持 CSL 引文样式和 BibTeX 导出。

## 把论文带到手机上

1. 在桌面端打开「设置 → 文献库与数据 → 移动端」，选择当前文库或分类，导出 `.cspack` 阅读包。单包最多 300 篇、96 MB。
2. 把文件传到手机，在 Android 应用中打开。导入后，可以离线阅读 PDF、记录笔记和阅读位置。
3. 在手机端导出 `.csnotes.json`，传回电脑，在原工作区打开「合并手机端阅读数据」。预览阅读位置、笔记、标注和冲突，再确认合并。

[查看 Android 文库](docs/screenshots/android-library.webp) · [查看 Android 笔记](docs/screenshots/android-note.webp)

文献文件保存在所选文献库，数据库、索引和设置位于独立的数据目录。迁移或备份时请保存两处，可在「设置 → 文献库与数据」查看路径。使用云模型、网页检索、在线翻译或 Zotero 云同步时，相应请求会发往你选用的服务。

## 开发与验证

桌面开发需要 **Node.js 22 或更新版本**。原生依赖 `better-sqlite3` 需要按 Electron 的 ABI 重编译。

~~~sh
git clone https://github.com/Jensen-Yao/CSPAPER.git
cd CSPAPER
npm ci
npm run rebuild
npm run dev
~~~

| 目的 | 命令 |
| --- | --- |
| 类型检查与核心回归 | `npm run typecheck` · `npm run test:core` |
| 构建桌面端并运行阅读轮播回归 | `npm run build` · `node scripts/test-reading-deck.mjs` |
| Windows 综合检查 | `npm run check` |
| Windows 或 macOS 本地打包 | `npm run dist:win -- --publish never` 或 `npm run dist:mac -- --publish never` |
| 移动端 Web 回归 | `npm run test:mobile` |

Android 开发使用 JDK 17、Android SDK Platform 35 和与 AGP 8.5 兼容的 Gradle。在 `android-app/` 运行 `gradle assembleDebug`，APK 输出到 `android-app/app/build/outputs/apk/`。正式签名构建和各平台发布步骤见 [Release 工作流](.github/workflows/release.yml)。

了解内部结构：[应用架构](docs/ARCHITECTURE.md) · [对话协议](docs/CHAT_PROTOCOL.md) · [数据迁移](docs/MIGRATIONS.md) · [站点抓取脚本](docs/translators.md)。

欢迎提交 [Issue](https://github.com/Jensen-Yao/CSPAPER/issues) 或 PR。反馈问题时请附上平台、版本和复现步骤。项目采用 [Apache-2.0](LICENSE) 许可证。
