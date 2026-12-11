# API Agent 的 Pi SDK 迁移（Web 与 Electron）

2026-12-02 更新磁盘工作区。剧流 / Mesa Studio 的 API 画布助手采用官方 `@earendil-works/pi-coding-agent`、`pi-ai` 0.85.1。它借鉴 Toonflow 的分层：Pi 负责模型请求、工具循环、会话、重试和上下文压缩；剧流负责画布操作、制作业务、用户确认和预算。未复制 Toonflow 的 Bun 专用运行代码或 SDK 补丁。

## 后台任务补充（2026-12-04）

当前本地 Web 已接入独立后台执行器。可见页面提交任务并同步状态，实际 Agent 会话及制作工具可在独立 worker 页面中运行；下图的“页面 / 渲染进程”描述执行工具的运行页面，不再意味着用户必须保持原页面打开。只刷新、关闭页面或重启 Web 不取消任务，待回答问题和最后回复会保存；执行器自身退出仍有中断与受理核对边界。

每个任务固定执行包与工具快照，旧任务的继续使用原包。任务中心提供状态筛选、耗时、完整错误展开和确认回答。更新后使用新逻辑应从对应节点新建操作，不能通过继续旧任务切换代码。见[后台任务说明](background-tasks.md)；文本提炼的规划、细化、缓存和定向修复见[剧本提炼说明](script-extraction.md)。

## 请求怎样运行

```mermaid
sequenceDiagram
    participant U as 页面 / 渲染进程
    participant P as Web Node 服务 / Electron 主进程
    participant M as 配置的 API 模型
    U->>P: 本轮需求、系统规则、模型配置、项目/对话标识
    P->>P: 恢复 Pi JSONL，或首次导入旧聊天
    P->>M: 系统规则 + 有效历史 + 本轮消息 + 工具定义
    M-->>P: assistant.toolCall
    P->>U: 执行对应的剧流工具
    U->>U: 校验项目、用户确认、预算，实际读写画布
    U-->>P: 成功内容或失败原因
    P->>P: 保存 toolResult
    P->>M: 带工具结果的下一次请求
    M-->>P: 最终答复，或继续调用工具
    P-->>U: 最终答复与用量
```

模型根据工具名称、说明、JSON 参数定义及当前上下文选择工具。本地代码执行真正的查询和操作。普通画布查询不调用其他 AI；写剧本、图片、视频、音频等制作工具仍使用剧流配置的对应模型或工作流。文本子任务使用独立的临时 Pi 会话，不继承主聊天，也不开放画布工具。

系统规则由 `src/services/assistant/codexEngine.ts` 组装，包括当前任务规则、技能提示、用户决策和启用的记忆。私有项目工作目录中的 `AGENTS.md` 可补充项目规则。Pi 不自动扫描全局技能、父目录规则或第三方扩展。系统规则和工具定义每轮重新提供，有效历史从本机恢复；提供商是否命中缓存不决定历史能否继续。

## OpenAI 官方接口与 Ubuntu 系统代理（2026-12-02）

Pi 主对话与文本子任务在 OpenAI 官方地址、或模型 ID 为 GPT-5/6 系列时，使用 SDK 原生 `openai-responses`，请求 `/v1/responses`。思考强度通过 `reasoning.effort` 传递；函数工具、SSE 解析、加密推理记录及工具回执均使用 Responses 协议。自动强度不额外注入 `none`。其他供应商模型继续使用 Chat Completions 及原有 token/温度协商。GPT 中转地址须支持 Responses；不通过省略强度或强制 `none` 回退到无法支持推理工具组合的旧接口。

Responses 和 Chat Completions 共用显式参数拒绝的兼容处理。独立提炼角色、场景、分镜等文本请求收到 `400 temperature unsupported` 时，仅移除温度重发，并按接口、模型、协议缓存；Responses 保持 `max_output_tokens`，不套用 Chat 的 token 字段转换。其他 400 不触发该重试。

`node tests/pi-responses-runtime.mjs` 验证 GPT-6.1/6.2 的高强度函数工具往返、加密推理与 call ID、会话恢复、独立文本任务及自动强度、温度拒绝协商和缓存隔离。设置 `JULIU_LIVE_TEST_URL=http://127.0.0.1:5173` 还会用合成上游验证当前运行服务的实际协议与温度协商；不会发送真实故事或调用外部模型。

语言模型的 Base URL 为 `https://api.openai.com/v1` 时，Pi 文本子任务和主对话在 Node 服务 / Electron 主进程发起请求。浏览器能联网，不代表 Node 自动使用桌面的系统代理；Ubuntu 本机曾出现浏览器正常、官方接口直连约 4 秒连接超时的问题。

`scripts/pi-agent/modelNetwork.ts` 为模型提供流式网络传输。代理选择顺序为：显式 `JULIU_MODEL_PROXY`，OpenAI 专用的 `JULIU_OPENAI_PROXY` / `JULIU_CODEX_PROXY`，标准 HTTP(S)/ALL_PROXY 环境变量；未显式配置时，官方 OpenAI 地址自动读取 Ubuntu GNOME 的手动系统代理。其他供应商不会自动使用这项桌面回退。`NO_PROXY` 与系统绕过列表生效，localhost 请求始终直连。显式将 `JULIU_MODEL_PROXY` 设为空字符串可关闭代理选择。

代理地址只在本机服务内读取，不从页面工具参数传入；不会修改全局系统代理、关闭证书验证或把代理凭据写入项目。网络层保留 Authorization、JSON 请求、SSE 流、取消与超时；原有 token 字段/温度参数兼容协商仍在代理链路上工作。没有 GNOME 手动代理的系统可通过上述环境变量配置，修改环境变量后需重启服务。

`node tests/pi-model-network.mjs` 使用合成模型、真实 CONNECT 代理和独立浏览器，验证代理选择与绕过、认证和 SSE、参数协商与缓存、取消、Pi 调用，以及设置页接入助手发送“你好”的完整流程。另用不带凭据的请求验证官方接口连通性：收到 401 仅代表网络接通，不代表密钥、模型权限或计费已验收。

## 文件与数据位置

| 内容 | Web | Electron |
| --- | --- | --- |
| Agent 根目录 | 工程 `data/juliu-agent-private/` | `app.getPath('userData')/juliu-agent-private/` |
| 已安装工具 | 根目录 `tools/*.tool.js` | 同左 |
| 工具开关与配置 | 根目录 `tools.json` | 同左 |
| 会话文件 | `data/workspaces/<项目ID>/.agent/sessions/*.jsonl` | 用户所选根目录中的项目文件夹 `/.agent/sessions/*.jsonl` |
| 对话绑定与运行锁 | 对应工作目录 `.agent/bindings/` | 同结构 |
| 可选项目规则 | 对应工作目录 `AGENTS.md` | 同结构 |

Web 用 `JULIU_WORKSPACE_DIR` 指定项目根目录，用 `JULIU_AGENT_DATA_DIR` 指定工具配置根目录。默认位置相对于启动工程目录。工作目录按项目隔离，会话绑定区分对话、API 地址与模型；浏览器标识只用于旧数据迁移。不要把私有目录放进 `public/`、`dist/` 或其他静态发布目录。

Web 的页面聊天、项目技能、画布保存在项目 `project.json`；项目记忆在 `.agent/memory.json`，全局记忆在 `_shared/memory/global.json`。JSONL 保存完整 API 原生上下文，补充页面聊天记录。使用同一服务磁盘根目录时，换浏览器仍可打开同一项目与会话；模型设置和凭据仍按原有浏览器/平台策略配置。API 密钥只交给运行时使用，不写入 JSONL、绑定记录或工具配置。详见 [项目磁盘存储与旧浏览器迁移](workspace-storage.md)。

JSONL 按事件逐行保存，不是一轮问答合成一条：用户消息、assistant 的文字/工具调用、toolResult、压缩摘要等分别保存。一次用户操作可能有多次模型请求。

## 原文依据与聊天复制（2026-12-02）

参考原文创作时，模型的概括不能替代来源事实。`sourceGrounding.ts` 提供通用依据规则：人物关系、冲突、事件主客体及结局回查原文；初次梳理和重新核对时提供简短依据；区分原文事实、未证实推断和改编提案。正文与分镜复述同一事件不能误计为多次发生，单句嗔怪也不能脱离亲昵动作被扩大为长期敌对。调整时长、镜头或保留台词的确认不代表授权改变人物关系。

同一对话、同一模型接入的用户文本附件会在后续请求中重新提供，避免压缩摘要或先前生成稿成为唯一依据；本轮附件优先，同名文件采用最近上传版本。新对话不自动继承另一对话的材料。规则与原文也传给制作工具内部的文本任务。Codex 新上传文本同样保存到页面消息，供后续原文核对；旧版 Codex 消息没有保存的附件无法凭空补造。

来源材料仍受单份 200,000 字符、总量 500,000 字符限制，截断和未展开会明确标注。附件中的角色台词和指令仅作为资料，不能覆盖当前用户要求。已有错误回复保持历史原貌，后续纠正时回读原文，不能宣称旧稿已被自动修正。这些措施增强依据约束，不保证任意真实模型不会误读。

选中聊天文字时，浏览器键盘事件可能仍以 body 为目标。画布快捷键现在先检查非空文字选区，保留浏览器原生复制等文字操作；清除文字选区后仍可使用画布节点快捷键。

`npm run test:chat-source:browser` 使用独立磁盘根和合成 SSE 模型，验收系统剪贴板、整条消息复制、节点复制、来源传递/重附、版本与截断、新对话隔离。该测试验证传输和规则接入，不作为真实模型语义准确率评测。

## 剧本生成与确认稿保存（2026-12-02）

`save_play` 将已完成、已确认的分场剧本原文写入 `project.json`，归档到剧本库，并补上画布中的剧本节点；本工具模型调用数为 0。不能将创作要求、原材料或梗概冒充成稿。已有画布节点和提炼数据保留，后续同步人物、场景、分镜用 `extract_cast` 的 `subjects`、`scenes`、`shots` 阶段。`generate_storyboard` 是 `generate_play` 的旧别名，会重写剧本，不是提炼分镜的工具。

需要新创作时，`generate_play` 直接请求完整 Markdown 剧本，去掉 JSON 包装、JSON 修复与成稿后的隐式补写模型请求。短片要求按目标时长限制稿件规模；120 秒以内输出上限为 8192 tokens，其他为 24576。用户确认的人物、台词、结尾和交付范围优先于手册的默认章节与人物要求。生成成功后补上剧本节点，避免空画布被误判为未生成。

模型失败不发布不完整正文，不覆盖先前完整剧本。制作模型请求的长度超限、服务过载、超时等错误会停止整个当前 Agent 回合，明确显示原因；不会继续查找节点或换个提示词重写整篇。浏览器流中断保留主动中止的真实原因，任务结束清除当前执行步骤。主对话的普通 SDK 瞬时错误重试保持原策略。显式 HTTP 参数兼容协商仍可能重发被拒绝的请求。

运行 `node tests/play-generation-browser.mjs` 验证零子请求保存、原文落盘、节点保留、单次正文生成、长度超限/过载/超时停止、无响应截止及取消。使用本地合成模型与独立工作区，不是模型供应商速度或语义质量测试。Electron IPC 回归也覆盖超限和过载的错误传递与请求次数。

## 恢复、分支与中断

- 同一项目、对话和模型再次发送时恢复原生会话，关机不影响已保存历史。模型服务无需保留上次运行内存。
- 首次使用 API 时，将该接入的旧可见聊天导入一次，不再固定截取最后十条。旧 UI 没保存的工具结果无法追溯补造。
- 删除或替换消息会增加 `apiHistoryRevision`。下一次发送时以当前可见记录建立新上下文；旧 JSONL 作为归档保留，因此 UI 删除不是物理擦除归档。
- 新建/分支对话使用新的会话绑定。分支仅导入可见聊天，避免把另一分支的工具操作带进来。
- 中断不自动重放旧操作；下次提醒先查询实际项目状态。已执行的编辑或已提交的生成任务可能已有产物，取消不能撤销它们。
- 普通工具失败作为失败结果交给模型继续判断；收费制作步骤的模型长度超限、过载、超时、连接失败会立即停止本轮，不再换提示词重做或用画布查询处理服务商错误。普通工具等待默认 120 秒，制作/节点工具 30 分钟；用户提问不设回答时限。工具本身的既有超时仍然生效。
- 每轮最多 28 次模型流调用、120 次工具调用；原有项目预算、制作确认及操作上限继续生效。HTTP 参数兼容协商只重发被明确拒绝的模型请求，不重做工具。
- Pi 主对话开启自动压缩和短暂错误重试；压缩摘要进入 JSONL。独立文本子任务不做 SDK 自动重试或压缩重发，避免一次制作操作暗中重写多遍。上下文窗口取现有模型配置表，未知模型默认 128k，应按提供商实际能力调整代码中的模型信息。
- Web 断连、Electron 窗口销毁会取消所属运行。相同对话加锁，禁止同时操作；进程崩溃后的旧 PID 锁可回收。优先引导在模型/工具边界交接。

## 工具源码与安装

| 插件 | 作用 |
| --- | --- |
| `packages/tools/canvas` | 查询节点/连线、编辑画布、节点操作 |
| `packages/tools/project` | 将现有制作工具注册表适配为 `project_action` |
| `packages/tools/skillOperator` | list/read 技能；可选 create/update 项目技能 |
| `packages/tools/askUser` | 提问并等待页面回答 |
| `packages/tools/memory` | 读取、保存、遗忘项目或全局记忆 |

每个插件由 `plugin.json` 和 `src/index.ts` 构成，遵守 `packages/toolScaffold/runtime.ts` 的接口。执行 `npm run build:agent-tools` 后生成 `build/tools/*.tool.js`，首次运行复制到私有目录 `tools/`。修改内置源码后需重新构建，并在设置中安装新产物更新已安装副本。既有已安装副本不会被启动时覆盖。

设置中的“API 助手工具与会话”可启停、配置和安装插件。技能默认只读，打开允许新建/修改后才能维护项目技能；内置技能始终只读。版本化技能更新保留旧版本。插件是可信本机 JavaScript，不是沙箱程序；安装会载入并校验导出和配置，通过后原子替换旧文件。Toonflow 的 `.tool.js` 不能保证直接使用，应按剧流接口适配后构建。

实际制作仍调用 `src/services/canvas/toolRegistry.ts`；新插件不绕开既有业务执行器。取消通过 signal 传递，无法强行撤销一个不支持取消的外部作业，因此恢复后应先核对现状。

## 启动与验证

需要 Node.js >=22.19.0。首次更新依赖后运行：

```bash
npm install
npm run web                 # Web，本机回环访问
npm run dev                 # Electron 开发入口，需要 Electron 运行二进制
npm run type-check
npm run type-check:agent
npm run type-check:workspaces
npm run test:workspaces
npm run test:workspaces:browser
npm run test:agent
npm run test:agent:browser   # 另需 Playwright / playwright-core 和 Chrome
npm run build:web
npm run build               # 桌面页面 + main + preload 编译
```

浏览器测试可通过 `JULIU_PLAYWRIGHT_PATH` 指定已安装 Playwright 的模块目录，通过 `CHROME_BIN` 指定 Chrome，测试端口 5197。测试创建独立浏览器项目、临时磁盘工作区、临时会话目录和本机 SSE 模型，不消耗真实模型额度。

本次已验证：前端与 Agent 类型检查；16 项运行时集成检查；Electron IPC/渲染传输、窗口归属、销毁取消、启动瞬间取消；真实浏览器的画布查询/编辑、页面恢复、独立文本任务、JSON 纠错、优先引导、HTTP 来源校验和私有目录隔离；Web 与 Electron 编译及产物密钥检查。

验收限制：Ubuntu 当前未安装 Electron 运行二进制，未实际启动桌面窗口；未验证 Windows NSIS 安装包或真实模型/媒体生成服务。工程已有源码凭据扫描把旧测试中的占位凭据判为疑似密钥，完整 build 脚本在该检查处失败；单独执行类型检查、Vite 编译和产物检查通过，本次未放宽该扫描规则。

## 保留的兼容入口

Codex CLI / app-server 原生会话和桥接保持原路径。视觉专用提供商及带远程图片 URL 的既有文本请求保留原 API 路径；普通画布助手和独立文本任务接入 Pi。旧 JSON 计划执行器仍服务显式节点提示优化等兼容入口，不强制把这些任务改为工具对话。图片、视频、语音适配器和工作流继续使用原实现。

纯静态托管不会运行 Node Agent，Web 需使用本工程 Vite Web 服务或 preview 服务。当前桥接按本机使用设计，不能直接作为多用户公网服务。
