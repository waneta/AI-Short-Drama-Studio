# 本机作者索引

这个独立命令把 PostgreSQL 试点工作区里已确认的创作资料同步到本机 Neo4j 和 Qdrant。默认关闭。运行 Mesa、打开图谱或单独运行 `project.mjs` 都不会启动后台任务。SQLite 工作区无需配置。

## 准备

在 Mesa 源码根目录使用 Node.js 22，根项目需已安装开发依赖 `esbuild`。单独安装 PostgreSQL 驱动。

```sh
npm ci --prefix scripts/knowledge-engine
```

选择已经使用 PostgreSQL 的工作区。以下示例中的 `KB` 指向其知识库目录。目录内已有 `postgres.json`，内容形如 `{"space":"pilot-01"}`，同一目录不得同时存在 `series.sqlite`。命令不会迁移已有 SQLite 资料。为每个工作区分配独立的 space，在同一套图和向量服务内也要唯一。space 只用于逻辑分区，复制相同标识会读取同一批资料。试点限受信任的本机用户。

首次试点请使用全新工作区和独立的空 PostgreSQL 16 UTF-8 数据库。在第一次打开知识库之前，创建上述目录及标识文件。工作台、执行器和命令行都要从服务端环境取得相同的连接与驱动配置。首次访问会创建表和索引。服务故障时会显示错误，不会改用本机 SQLite。不要移动或移除使用中的标识，也不要把连接串放进标识文件。

试点支持原著全文、向量混合、按需重排、作品修订与核对、回收恢复以及图谱查询。图谱视角查询在请求内从主库记录构建临时内存索引。回收站永久删除仅清理所选记录，单独移除过的原著或知识记录需分别核对。自动测试请将单独的空库地址传给 `MESA_KB_TEST_PG_URL` 后运行 `node tests/knowledge-postgres.mjs`，测试会写入独立随机标识的样本，完成后销毁该测试库。

```sh
KB=/path/to/workspace/_shared/knowledge
```

由启动环境或机密管理工具注入凭据。服务地址必须指向本机，只接受 `127.0.0.1`、`localhost` 或 `[::1]`，其中 `localhost` 会归一为 IPv4 回环地址。禁止 URL 查询串、片段和 HTTP 重定向。不要启用 Node 的环境代理，也不要使用会转发到第三方的本机代理。命令不读取工作区里的密钥或加载项目的 .env。

| 环境变量 | 用途 |
|---|---|
| `MESA_KB_PG_URL` | 与 Mesa 试点相同的数据库。格式示例 `postgresql://user@127.0.0.1:5432/mesa`，密码通过受信任环境注入 |
| `MESA_KB_PG_DRIVER_DIR` | 可选。已安装 pg 的包目录，默认为本目录 |
| `MESA_KB_NEO4J_URL` | Neo4j 5 的 HTTP 根地址，如 `http://127.0.0.1:7474`。使用 neo4j 数据库，需要写入及建立索引权限 |
| `MESA_KB_NEO4J_AUTH` | Neo4j 认证，格式为用户名和口令以冒号分隔，或完整的 Basic 认证头值。未设时不发送认证头 |
| `MESA_KB_QDRANT_URL` | Qdrant HTTP 根地址，如 `http://127.0.0.1:6333`。需允许列出和创建集合、写入、查找、删除点 |
| `MESA_KB_QDRANT_KEY` | 可选的 Qdrant 服务密钥 |
| `MESA_KB_EMBED_URL` | 本机兼容 embeddings 的完整 HTTP 接口，如 `http://127.0.0.1:8080/v1/embeddings` |
| `MESA_KB_EMBED_MODEL` | 可选，默认 `Qwen3-Embedding-0.6B` |
| `MESA_KB_EMBED_REVISION` | 可选的模型修订标识。模型权重或维度变化时同步更新 |

## 操作

先做离线检查。它会核对工作区标识、地址和依赖，不会验证账号权限、启动服务或连接数据库。

```sh
node scripts/knowledge-engine/project.mjs --check "$KB"
```

选择一次处理或持续监听。一次最多领取一部作品的最新变动，旧修订会被合并。持续模式空闲时每 3 秒检查，失败后等待 10 秒再试。按 Ctrl+C 等当前事务结束。

```sh
node scripts/knowledge-engine/project.mjs --once "$KB"
node scripts/knowledge-engine/project.mjs --watch "$KB"
```

作者可以用作品 ID 和 1 至 600 字的关键词查找候选。查询使用本机嵌入模型及 Qdrant，默认返回最多 12 个图谱键，例如 `["entity:dog","event:night"]`。请勿在命令行输入敏感原稿，终端可能保留历史。

```sh
node scripts/knowledge-engine/project.mjs --search "$KB" work-id '夜巡 徽章'
```

查询前后检查 PostgreSQL 的队列序号、作品修订、原著版本和有效资料。未处理、版本有变或没有可用记录时可能返回空数组。图和向量服务只能提供候选，展示前需回到当前作品核对。此入口只供作者使用，不能把其结果直接送入角色、观众或单镜上下文。正式图谱页面仍按平台的可见性规则读取。

## 数据范围与恢复

索引丢失或模型更换时，登记当前工作区的重建队列，再启动索引进程。重复登记复用尚未处理的当前版本和删除通知。登记只访问 PostgreSQL，索引服务可以稍后启动。原著向量仍由工作台按作品和原著版准备。

```sh
node scripts/knowledge-engine/project.mjs --rebuild "$KB"
node scripts/knowledge-engine/project.mjs --watch "$KB"
```

- 仅投影有效档案名称、公开事件标题、明确因果、参与关系、关系名称与端点，以及已采用的非创意记忆和适用对象。跳过试验线记忆、角色认知、限知事件、作者依据、原文和草稿。确认资料前仍应检查自由文本中是否夹带私密内容。
- Neo4j 事务会替换该作品的图。Qdrant 仅存向量、范围标识、版本和图谱键，按模型指纹分集合。每次按作品全量构建，每批最多 32 条，长篇作品会占用本机算力。切换模型后用重建命令给旧作品登记新索引。
- 领取任务和确认处理由 PostgreSQL 事务控制。外部服务之间没有分布式事务。部分失败后任务保留，重新运行可覆盖同一序号。删除作品也要运行一次或持续监听，待该作品的删除任务完成才会清理旧图和旧向量。请保留最新队列记录供查询核对。
- 运行失败时先检查本机服务、认证、权限、模型维度和网络配置。命令会隐藏连接详情及服务响应。首次对空数据库执行运行模式时，公共 PostgreSQL 适配器可能初始化表结构。

## 工作台内查找关联

全剧知识库中按 Ctrl / ⌘ + K，选择「查作品资料 · 作者视角」，输入关键词后点「再查两跳内的关联资料」。默认先做名称、别名和文字匹配，展开时查询本作品的双向路径。每次最多取 4 个直接匹配作起点，限制每层的扩展量，展示最多 12 条附加线索。路径可正向或反向浏览，因果方向应以事件页为准。

PG 试点工作台和独立执行器配置上述本机索引地址、认证和同一版嵌入模型后，这个动作还会使用 Qdrant 查询和 Neo4j 两跳查询。各路按名次倒数相加，同类结果交替显示。额外候选须回到本次作者视图取得名称。未同步、依赖不可用时仅展示当前工作区关系。此入口限定作者查询，分集和角色视角拒绝扩展。SQLite 工作区可直接展开本地关系。

隔离测试使用本机临时 PG、Neo4j 5.26 和 Qdrant。仅在一次性测试库上设置 MESA_KB_TEST_PG_URL、MESA_KB_TEST_GRAPH_URL、MESA_KB_TEST_VECTOR_URL 和 MESA_KB_EMBED_URL，运行 `node tests/knowledge-services.mjs`。测试会建表、建集合、写入与回收测试记录，使用无认证、仅监听回环的隔离图和向量进程，结束后销毁测试环境。

## 原著检索与媒体分析

SQLite 与 PostgreSQL 在授权章段内按正文的物理记录计算向量相似度。同一正文出现在多个章段时，结果保留各自版本、坐标与顺序。本机 Qwen3 重排会对完全相同的候选正文只请求一次分数，并将分数映射到所有位置。自定义重排服务使用完整候选批次。

可给媒体时间线启用本机 OCR 与语音识别。安装 FFmpeg、Tesseract 和所需语言数据。语音识别使用含英文 PocketSphinx 模型的 FFmpeg 构建，`--asr-model-root` 指向含 `en-us/`、`cmudict-en-us.dict` 和 `en-us.lm.bin` 的目录。

```sh
node scripts/knowledge-engine/media-timeline.mjs input.mp4 /path/to/private-results \
  --ocr-language chi_sim --tessdata /path/to/tessdata --ocr-interval 1 \
  --asr-model-root /usr/share/pocketsphinx/model/en-us --query '招牌'
```

OCR 按指定间隔取样，输出时间、文字、位置和置信度，逐帧保存检查点。语音结果记录识别触发时间。检索可同时匹配已有字幕、OCR 和转写。按同一文件、模型和配置重跑可复用结果。若仅缺 OCR 汇总，完整逐帧检查点可直接重建汇总。缺帧时重新解码，识别时复用其余检查点。输出目录包含识别文字，请和原文件一起保管。
