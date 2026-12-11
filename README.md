# Mesa Studio · 方寸

<img src="public/mesa-mark.svg" width="72" height="72" alt="Mesa Studio 标识" />

> **一念成境，万象可生。**
>
> Create Worlds, Let Stories Emerge.

本地优先、模型自由接入的 **AI 原生影视创作工作台**。英文品牌 **Mesa Studio**，中文品牌 **方寸**，仓库名 `mesa-studio`。

未来面向 **AI 原生空间叙事创作平台**，探索三维世界编辑与 MR 空间创作；这是产品愿景，当前版本专注于影视创作。

本项目基于 [AI-Short-Drama-Studio](https://github.com/JerrIsTheBesta/AI-Short-Drama-Studio) 发展，保留上游 MIT 许可与版权声明。

[![Latest Release](https://img.shields.io/github/v/release/JerrIsTheBesta/AI-Short-Drama-Studio?label=上游版本&color=5865f2)](https://github.com/JerrIsTheBesta/AI-Short-Drama-Studio/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e.svg)](LICENSE)
[![Vue 3](https://img.shields.io/badge/Vue-3-42b883.svg)](https://vuejs.org/)
[![Electron](https://img.shields.io/badge/Electron-Windows-47848f.svg)](https://www.electronjs.org/)

Mesa Studio · 方寸 把剧本、角色、场景、分镜、图片、视频、配音、音乐和最终合成放进一张可视化画布。你可以让智能体推进完整创作，也可以随时修改节点、连接素材、替换模型或只重做其中一步。

项目不绑定某一家 AI 服务。语言模型、视觉理解、生图、视频、配音和音乐都可以使用不同厂商、中转站、本地 ComfyUI 或自定义工作流。

## 直接下载

Mesa Studio 当前请使用源码启动。以下为上游剧流 Studio 的历史发布入口，安装包尚不包含本分支的新品牌和定制功能：

### [下载上游剧流 Studio 安装包](https://github.com/JerrIsTheBesta/AI-Short-Drama-Studio/releases/latest)

在 Release 页面下载 `Studio.Setup.*.exe`，双击安装即可，无需安装 Node.js、npm 或 FFmpeg。

> 安装包暂未购买代码签名证书。如果 Windows SmartScreen 提示风险，请确认文件来自本项目 GitHub Releases，再选择“更多信息 → 仍要运行”。

## 一张画布完成整个创作

![Mesa Studio · 方寸 统一画布：智能体、剧本、人物、场景、分镜、视频与合成节点](docs/images/studio-workflow-overview.png)

现在不再区分“普通创作”和“自由画布”。新建项目后会直接进入统一画布：

- 想自动完成：告诉左侧智能体你要做什么，它可以规划、创建节点、连接素材并推进流程。
- 想精细控制：直接编辑剧本、分镜、提示词、模型、参考图、时长和节点连接。
- 已经有素材：把图片、视频、音频或 Markdown 剧本导入画布，从任意步骤开始。
- 只想走传统流程：仍可使用经典步骤导航，依次完成文案、分镜、配图、视频、剪辑与导出。

所有节点都可以检查、修改和局部重做，不必因为一个镜头失败而重新生成整个项目。

## 核心能力

### AI 创作智能体

- 根据自然语言判断本轮任务，生成计划并调用画布工具。
- 创建、连接、删除、重命名和整理节点，支持项目体检与失败续跑。
- 可记住本地创作偏好，回复支持富文本、计划卡片、执行轨迹和可复制提示词。
- 创作偏好集中设置画幅、图片模型和视频模型，单个节点仍可覆盖。

### 本地剧本库

- AI 生成的剧本自动保存为 Markdown，桌面端存放在项目根目录的 `_scripts/`。
- 支持分集编辑、Markdown 源码与排版预览、插入、删除、排序、导入和导出。
- 可以在剧本库中直接让 AI 写作，完成后送入任意项目继续制作。

### 专业分镜与提示词

- 从剧本分阶段提炼角色与道具、场景、分镜；名单先保存，再补齐统一美术设计。
- 分镜先做全片规划，再最多并发细化 3 镜并验收；局部问题定向修复，复用未受影响的合格镜头。
- 具体流程、断点与提速边界见[剧本提炼说明](docs/script-extraction.md)。
- 描述镜头内的动作时间轴、站位、视线、表演、运镜、对白和环境声音。
- 支持单镜头优化与批量队列优化，生成结果始终可见、可编辑。
- 支持人物身份、场景、故事看板、首尾帧和多图参考关系。

### 图片、视频与声音

- 生成人设图、角色卡、场景图、分镜图、故事看板和关键帧。
- 支持 H3、万相、APIMart、AutoDL、Zealman、本地/云端 ComfyUI 及自定义接口。
- 支持参考图视频、首尾帧视频、任务轮询、失败恢复和批量处理。
- 角色卡可配置音色描述和参考音频，按“角色名：台词”匹配配音与声音复刻。

### 剪辑与导出

- 导入本地视频、音乐、字幕和文字，也可直接使用项目生成素材。
- 支持片段排序、左右裁切、速度、音量、转场、音乐轨、字幕和文字轨。
- 可选择保留镜头原声或去除原声，再与对白、环境音和配乐合成。
- 使用 FFmpeg.wasm 在本机完成拼接、混音、字幕烧录和导出。

## 三步开始使用

1. 安装并打开应用，在“设置 → 语言模型”配置一套可用 LLM。
2. 打开“接入助手”，粘贴其他服务的 API 文档，让助手配置视觉、生图、视频、配音等能力。
3. 回到首页点击“新建”，直接告诉画布左侧智能体你想制作的视频。

新手推荐阅读：[第一次使用教程](docs/教程-第一次用.md)

> AI 服务的账号、API Key 和额度需要用户自行准备。仓库及公开安装包不包含任何真实 Key。

## 模型与服务接入

每类能力都可以保存多套配置，并在项目或节点中切换：

- 语言模型：OpenAI Chat Completions 兼容接口、官方厂商或中转站。
- 视觉理解：参考图分析、人物与场景提取、画面质检。
- 图片生成：OpenAI 图片兼容接口、Seedream、APIMart、ComfyUI 与自定义接口。
- 视频生成：AutoDL、Zealman、APIMart、万相、本地/云端 ComfyUI 与自定义工作流。
- 配音与音乐：TTS、参考音频复刻、环境声音和配乐服务。

建议先配置语言模型，再把公开 API 文档交给接入助手。私人 Key 最好在对应设置页面手动填写，不要粘贴到不可信的第三方对话中。

## Ubuntu / Linux Web 版（本分支）

14 章实操、4 套人物剧情示例（28 镜头），按 DeepSeek + 百炼云端出片、本地 ComfyUI 迁移的顺序学习，见 **[AI 漫剧实操手册](docs/ubuntu-tutorial/README.md)**，也可打开 [网页版](docs/ubuntu-tutorial/index.html)。

```bash
ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci
npm run setup:web
npm run web
```

访问 `http://127.0.0.1:5173`。Web 模式不启动 Electron；剪辑核心来自锁定的 npm 依赖。未配置语言模型时仍可创建项目、剪辑本地素材和使用自建 ComfyUI，AI 写作与接入助手仍需相应接口。

本分支内置固定目标的 ComfyUI 同源代理，默认 `http://127.0.0.1:8188`，只用于本机开发/预览。需要其它端口时用 `COMFYUI_URL=http://127.0.0.1:8189 npm run web`，并在设置里填写同一个地址。没有部署通用云端 API 代理。

验证：`npm run test:web`、`npm run build:web`；构建预览：`npm run preview:web`（4173）。Web 项目与媒体保存在 `data/workspaces/`，首次运行会迁移旧浏览器数据。切换端口可读取同一工作区；请备份整个工作区目录。

### 独立后台任务与更新

本地 Web 默认启用独立任务服务，需要 Chrome、Chromium 或 Edge（可用 `JULIU_EXECUTOR_CHROME` 指定可执行文件）。首次提交会构建执行包并保存锁定依赖，之后复用。后台服务与工作浏览器独立于用户页面及 Vite；不需要 Redis、Docker 或额外数据库安装。Linux 有用户 systemd 时，执行器自动建立独立服务单元；重启 Web 所属的系统服务也不会连带停止执行器。

提炼、提示词优化、生图、视频、配音、口播、AI 对话和成片合成在后台运行。页面顶部的“后台任务”打开任务中心，支持全部／进行中／已结束筛选、实时排队和执行耗时、完整错误展开、取消、回答确认卡及继续原任务。结束后耗时固定，刷新不归零。关闭页面、刷新或重启 Web 不取消任务。每个任务固定执行版本（源代码、依赖、助手工具与工具配置快照），升级后旧任务仍使用原包；新页面首次提交发布当前版本。同项目任务依次执行，最多同时处理 3 个项目。

完整操作、计时含义与备份见[后台任务说明](docs/background-tasks.md)。“继续原任务”仍使用旧执行包；要应用新修复，刷新后从对应节点发起新操作。

普通代码更新只需使用页面“保存并更新”，或重启 `npm run web`。独立执行器本身升级时，可使用：

```bash
npm run executor:status
npm run executor:drain   # 暂停领取新任务，已执行的任务继续
npm run executor:stop    # 有任务执行时拒绝停止
npm run web             # 无运行任务后重新启动服务
```

长任务不妨碍 Web 更新。必须中断执行器时可执行 `npm run executor:stop -- --force`；之后在任务面板继续原任务。`npm run executor:resume` 恢复排队领取。

任务、检查点和加密的接入快照保存在 `data/juliu-executor/`（`JULIU_EXECUTOR_DIR` 可修改）。备份时必须保留整个目录，特别是数据库、`credentials.key`、素材缓存和执行包；不要删除仍需恢复的旧包。已完成的阶段复用已有输出；上游已返回任务 ID 时继续查询原任务。响应丢失、无法确认受理时标记“需核对受理状态”，阻止自动重发。正在生成中的 AI 对话若遇执行器崩溃且尚无完整结果，也会要求核对；不承诺对不可查询的付费接口盲目重放。取消本机任务不能保证上游平台退款或停止已受理任务。

后台保存采用三方合并：保留用户并发修改，生成的候选版本及历史继续保存；切换对话后的迟到回复进入原对话。后台执行器启动前的旧版任务仍需完成或受控停止后再部署本次改造。

隔离验收：`npm run type-check:executor`、`npm run test:executor`、`npm run test:executor:browser`。浏览器测试需安装 Playwright 或设置 `JULIU_PLAYWRIGHT_PATH`，仅调用本机模拟接口，不消费模型额度。诊断回退可用 `JULIU_EXECUTOR_DISABLED=1 npm run web`，但回退模式不具备后台任务保证。

## 从源码运行

### 环境要求

- Node.js 22.13+（本地 Web 后台任务使用内置 SQLite）
- npm 10+
- Windows 10/11（Electron 桌面版）

### 安装

```bash
git clone https://github.com/waneta/mesa-studio.git
cd mesa-studio
npm install
```

下载本地 FFmpeg 核心：

```bash
# 国际网络
node scripts/download-ffmpeg-core.cjs

# 中国大陆镜像
node scripts/download-ffmpeg-core.cjs --source=npmmirror
```

启动开发环境：

```bash
npm run dev
```

只运行 Web 版本：

```bash
npm run web
```

## 构建 Windows 安装包

```bash
npm run electron:build
```

安装包会生成到 `release/`。构建流程会自动执行类型检查、源码凭据扫描、生产构建和打包内容检查。

也可以分别执行：

```bash
npm run type-check
npm run security:check
npm run build
```

## 数据存储与隐私

- 桌面端默认将项目保存在“文档/AI-Cut”，也可以在设置中修改素材根目录。
- 每个项目拥有独立目录和 `project.json`；剧本、图片、视频和音频均保存在本地。
- Web 版将项目、素材、聊天和历史保存到本机工作区；IndexedDB 仅用于首次迁移。
- 必要的提示词和素材会发送给用户自行配置的第三方 AI 服务，其数据政策由对应服务商决定。
- `.env`、私钥和常见凭据文件默认被 Git 忽略，发布前还会扫描源码与构建产物。

详细说明：[安全策略](SECURITY.md) · [项目架构](ARCHITECTURE.md) · [完整功能](FEATURES.md)

## 技术栈

Vue 3 · TypeScript · Pinia · Vue Flow · Electron · FFmpeg.wasm

```text
src/
├─ components/   画布节点、智能体、设置与时间线组件
├─ services/     AI 接口、画布编排、存储与 FFmpeg
├─ stores/       项目、剧本、素材与设置状态
├─ types/        项目、节点、任务与时间线类型
└─ views/        首页、统一画布、剧本库、剪辑与设置页面
```

## 参与开发

欢迎提交 Issue 和 Pull Request。新增模型或服务时，请把协议差异封装在 `src/services/ai/`，不要在源码、日志或截图中提交真实凭据。

- [贡献指南](CONTRIBUTING.md)
- [更新日志](CHANGELOG.md)
- [上游版本](https://github.com/JerrIsTheBesta/AI-Short-Drama-Studio/releases/latest)

## License

[MIT License](LICENSE)
