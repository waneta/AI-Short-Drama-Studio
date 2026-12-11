# 🏗 AI Cut 架构速查

## 数据流

```
┌──────────┐    ┌──────────┐    ┌──────────┐    ┌──────────┐
│ Script   │ →  │ Shot[]   │ →  │ Asset[]  │ →  │Timeline[]│
│ (文案)   │    │ (分镜)   │    │ (素材)   │    │ (剪辑)   │
└──────────┘    └──────────┘    └──────────┘    └──────────┘
   LLM拆分       AI 配图/视频       磁盘资源        FFmpeg 导出
```

每个 Shot 通过 `imageAssetId` / `videoAssetId` 关联到 Asset；
每个 TimelineClip 通过 `shotId` 反向找到对应的 Shot 和 Asset。

## 模块依赖

```
views/  →  stores/  →  services/  →  external (AI / FFmpeg / IDB)
                                ↓
                              types/
```

- `views/` 只调 store 和 service
- `stores/` 是状态层（Pinia），自动持久化
- `services/` 是业务逻辑
- `types/` 是纯类型，无运行时

## AI 服务切换

`src/services/ai/runtime.ts` 的 `getAIMode()` 当前固定返回 `real`（真实 API）。
代码里仍保留 mock 实现便于本地开发，但产品默认不会进入演示模式。

每个 AI service 文件结构相同：
```
xxx.ts:
  - realXxx(): 真实实现
  - generateXxx(input, onProgress?): 入口，自动选 real/mock
```

## FFmpeg 流程

```
[素材 blob] → writeFile(虚拟 FS)
             → exec(转码/拼接/转场)
             → exec(烧字幕)
             → exec(混 BGM)
             → exec(转最终格式)
             → readFile → Blob → download
```

## 持久化

```
Pinia store 变更
   ↓
watch (deep)
   ↓
saveProject() / saveAsset()
   ↓
Web：本机工作区服务 → data/workspaces/（项目 / 素材 / 会话）
Electron：已选择的项目保存目录
   ↓
页面同步磁盘结果与后台任务事件
```

旧 Web 的 IndexedDB 用作首次迁移来源；模型配置和部分偏好仍使用平台设置。后台执行器保存使用任务提交快照、工作副本与当前项目三方合并，保留用户并发修改和生成历史。存储布局与备份见[工作区说明](docs/workspace-storage.md)。

## Web 后台执行（2026-12-04）

可见页面通过 `src/services/executor/client.ts` 提交版本化任务并同步事件；`scripts/executor/server.ts` 使用 SQLite 持久化任务、阶段与待回答问题，调度独立浏览器 worker。worker 在固定的执行包中运行现有画布、AI 和 FFmpeg 业务，而不是依赖原用户页面存活。

执行包固定源码、锁定依赖、工具及工具配置。Web 更新发布新包，旧任务和继续原任务保持旧包；同项目串行，最多 3 个项目并行。执行器进程退出时，未完成任务保留恢复状态，受理不明的请求进入待核对状态。页面关闭与执行器关闭是不同生命周期。

任务数据默认在 `data/juliu-executor/`，包含加密快照、`credentials.key`、检查点、缓存及执行包。`BackgroundTaskPanel.vue` 基于持久化时间计算实时和历史耗时，直接提供完整错误展开；执行版本等元数据默认折叠。操作与维护见[后台任务说明](docs/background-tasks.md)。

## 分阶段提炼与分镜规划（2026-12-04）

`storyboard.ts` 先交付人物／道具名单，`assetDesign.ts` 按输入键复用设计或完善待更新资产；场景通过 `sceneDesign.ts` 保持空间和统一美术。`plannedStoryboard.ts` 负责原文条目 → 全片规划 → 最多并发细化 3 镜 → 验收与定向修复。该镜头并发限制独立于执行器的项目并发限制。

`storyboardPlanning.ts` 校验原文覆盖与对白、真实资产 ID、模型时长、动作时间轴和跨镜状态，展开显式的 `inherit`／`unchanged` 状态缩写。`script.shotPlanCheckpoint` 保存完整计划、合格单镜细化与验收状态。局部计划修复保留未变镜头，镜头或相邻上下文变化会失效其细化；全局结构变化才重新规划。模型输入剔除缓存、素材历史和可重建资产板排版，保留具体设计与手工要求。

分镜文本断点键不因仅生成资产图片或上传音频而变化；剧本、模型、美术、手工要求或协议变化则重新判断匹配。分镜素材按稳定原文身份及内容合并，用户运行中的手工修改受保存保护。完整流程和验证入口见[剧本提炼说明](docs/script-extraction.md)。

## 路由

```
/                  HomeView         项目列表
/script            ScriptView       1. 文案
/storyboard        StoryboardView   2. 分镜
/images            ImagesView       3. AI 配图
/videos            VideosView       4. AI 视频
/edit              EditView         5. 剪辑
/caption           CaptionView      6. 字幕
/export            ExportView       7. 导出
/settings          SettingsView     设置
```

侧栏 StepNav 根据当前 route 高亮，根据项目状态显示 ✓。

## 主题系统

所有颜色 / 间距 / 圆角在 `src/style.css` 的 `:root`。
改一个变量全站生效。

## 关键约束

- **FFmpeg 必须 COOP/COEP**：vite.config.ts 里已加 headers
- **IndexedDB 是异步**：所有 IDB 操作都是 Promise
- **跨域隔离**：SharedArrayBuffer 需要 `crossOriginIsolated`
