# 项目磁盘工作区与旧浏览器数据迁移

2026-12-02 实现；2026-12-07 补充后台任务备份范围。Web 的项目、画布、聊天、技能、媒体、公共素材库、剧本和记忆现通过本机 Node 服务保存到文件系统。Pi SDK 负责 Agent 循环；这份工作区服务负责Mesa业务资料的持久化，两者并不是同一层功能。

## 本机位置

从工程根目录执行 `npm run web`，默认工作区根为 `data/workspaces/`。本机工程的真实位置是：

```text
/home/datamesh/github_waneta/AI-Short-Drama-Studio/data/workspaces/
```

`ai-video-pipeline/references/AI-Short-Drama-Studio` 是同一工程的符号链接。Web 设置页会显示实际根目录。可在启动前用 `JULIU_WORKSPACE_DIR=/绝对路径 npm run web` 改用其他目录；这会打开另一份存储，不会自动搬迁旧磁盘目录。工作区不得放在 `public` 或构建输出目录下。

```text
data/workspaces/
├── <项目ID>/
│   ├── project.json           # 项目、画布、页面聊天、对话列表、项目技能
│   ├── assets/manifest.json   # 媒体元数据、生成记录、文件相对路径
│   ├── assets/images/         # 图片文件
│   ├── assets/videos/         # 视频文件
│   ├── assets/audio/          # 音频文件
│   ├── thumbs/                # 缩略图
│   ├── AGENTS.md              # 可选：项目的补充规则
│   └── .agent/
│       ├── sessions/*.jsonl   # Pi 原生消息、工具结果、压缩摘要
│       ├── bindings/          # 对话/模型绑定和运行锁
│       ├── memory.json        # Web 项目记忆
│       ├── import.json        # 旧项目导入来源（仅迁移项目有）
│       ├── migrations/        # 旧 Pi 历史迁移标记
│       └── legacy/            # 无法直接接续的旧 Pi 历史归档
├── _shared/
│   ├── library/               # 公共素材、缩略图、分类 folders.json
│   ├── uploads/               # 没有关联有效项目的旧素材
│   ├── scripts/index.json
│   ├── scripts/<剧本ID>.md
│   └── memory/global.json     # Web 全局记忆
├── _meta/                    # 存储 UUID、浏览器迁移计划/完成状态
├── _imports/                 # 旧数据迁移的暂存文件与校验记录
├── _uploads/                 # 普通素材上传的暂存记录
└── _trash/                   # 删除项目时移入的完整项目目录
```

正常使用不再把项目或素材写入 IndexedDB。模型配置、凭据和部分界面偏好仍沿用既有浏览器/平台设置；换浏览器后需要配置对应模型。独立剧本库仍为跨项目共享，项目内剧本/章节随 `project.json` 保存。

Electron 继续使用设置中选择的保存根目录和现有项目文件夹名称；项目、媒体保持原有文件格式。Pi 会话现在进入那个项目的 `.agent` 目录。Electron 的全局/项目记忆仍沿用保存根下 `app.db` 的 KV 存储。Web 与 Electron **不会因使用同一套 Pi SDK 就自动共享根目录或全部共享文件布局**；本次保留桌面已选择的文件夹，避免改名或重复迁移用户数据。

## 首次打开旧浏览器

1. 页面先连接本机工作区，读取该浏览器原有 `ai-cut-db` 和相关记忆/分类数据。
2. 为项目、素材、剧本、分类安排目标 ID。冲突时建立带 `-import-` 后缀的导入副本，并更新结构化引用；聊天和提示词正文保持原文。
3. 逐个上传媒体原始二进制与缩略图。按声明大小检查完整性，并以 SHA256 核对迁移暂存文件。
4. 全部媒体校验后发布项目文件，合并公共库、剧本和记忆，最后记录完成状态并进入页面。

旧 IndexedDB、localStorage 和旧 Pi 文件均保留。页面在上传/校验阶段显示进度；中断或磁盘写入失败会显示原因和“重试”。相同浏览器再次打开可重用原迁移计划，重复完成不会重复导入。尚未完成时不要用旧版程序修改原数据；如果源快照已变化，服务会明确停止，避免混合两份不同快照。部分发布中断的项目可能已在磁盘出现，重试按导入标记跳过已发布目录，并完成剩余步骤。

迁移只发生在拥有旧资料的浏览器首次打开页面时。服务端不能主动读取一个尚未打开的用户浏览器；服务重启也不意味着用户原浏览器已迁移。请继续使用原来的站点地址（如 `http://127.0.0.1:5173`），`localhost` 和 `127.0.0.1` 的旧浏览器存储彼此独立。

浏览器的 `juliu-codex-browser-id` 标识迁移来源；`juliu:disk-import:<存储UUID>` 是该根目录的完成标记。磁盘 `_meta/migrations` 保存权威迁移状态。清除浏览器完成标记不会重复复制同一来源已经完成的旧快照。

旧 Pi 文件原来位于 `data/juliu-agent-private/workspaces/<浏览器与项目哈希>/.agent`。迁移会复制 JSONL 和绑定、改写工作目录，保留中断标记。若 ID 重映射或目标已有会话，旧历史归入 `.agent/legacy`；下轮以当前可见聊天建立可用上下文，避免引用其他项目/素材 ID。不会恢复关机前仍在执行的进程或自动重放生成任务。当前启用独立后台执行器时，刷新或关闭页面后可重新同步仍在运行的任务；执行器自身异常退出则标记中断或待核对，再按任务状态恢复。

## 保存、恢复和清理

同一服务和磁盘根下，所有本机浏览器都能列出项目、读取素材；同项目/对话/接入继续使用同一原生上下文。关机后文件仍在，下次发请求重新读取有效历史、当前系统规则和工具定义，再组装发给模型。它不依赖模型服务器缓存。

项目保存带 `storageRevision`，过期窗口保存会被拒绝，避免覆盖较新文件。素材先完整上传再发布清单；大媒体使用流式二进制，不包成 base64 JSON。Web 媒体接口支持 Range。工作区接口校验本机来源，私有文件不通过 Vite 静态目录公开；当前仅面向本机使用。

删除项目会把整个目录移到 `_trash`，其中仍有素材和会话；这不是彻底擦除。恢复应先停止相关任务，再人工将完整目录移回根目录，避免同 ID 冲突。磁盘备份应包含工作区根、工具根 `data/juliu-agent-private`（工具安装副本与配置），以及启用独立后台任务时的 `data/juliu-executor`（或 `JULIU_EXECUTOR_DIR` 指定目录）。执行器目录需要连同数据库、`credentials.key`、执行包和素材缓存完整保留，单独的项目 JSON 不含这些恢复资料。后台任务与版本更新见[操作说明](background-tasks.md)。不要把这些运行数据加入 Git 或安装包。

`_imports` 和 `_uploads` 为重试保留暂存资料，本版没有自动过期清理，可能占用额外磁盘。确认迁移全部完成、已备份且无上传任务后，可在停服期间清理对应暂存子目录；保留 `_meta` 中的完成记录。不要在迁移未完成时清理它们。

## 源码和验证

- `scripts/workspaces/`：本机 HTTP、文件服务、迁移与旧 Pi 会话复制。
- `src/services/storage/web.ts`：Web 存储客户端与旧浏览器迁移。
- `src/services/storage/index.ts`：Web / Electron 统一存储门面。
- `src/main.ts`：迁移完成后才挂载应用，失败可重试。
- `scripts/pi-agent/web.ts`、`electron/main.ts`：把 Pi 运行目录解析到真实项目。

```bash
npm run type-check
npm run type-check:agent
npm run type-check:workspaces
npm run test:workspaces
npm run test:agent
JULIU_PLAYWRIGHT_PATH=/已安装/playwright npm run test:workspaces:browser
JULIU_PLAYWRIGHT_PATH=/已安装/playwright npm run test:agent:browser
```

浏览器测试端口为 5198（存储）、5197（Pi）；两者均使用临时工作区、空白浏览器和合成模型，不生成付费媒体。验收涵盖旧数据保留、真实页面迁移/重试、换浏览器读取、新建后刷新、原生工具历史恢复、目录隔离和磁盘/HTTP 回归。

本机 Electron 缺少运行二进制，桌面仅完成类型检查、主进程/预加载编译和 IPC 回归，未验证原生窗口与 Windows 安装包。完整 build 的既有源码凭据扫描会把旧测试占位文本判为疑似凭据；本次不放宽扫描，另行执行 Vite 编译与产物检查。
