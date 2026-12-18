import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, chmodSync } from 'node:fs'
import path from 'node:path'
import { InMemoryCredentialStore } from '@earendil-works/pi-ai'
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, type AgentSession } from '@earendil-works/pi-coding-agent'
import type { PiEvent, PiRunInput, PiToolResult } from '../../src/services/assistant/piProtocol'
import { ModelNetwork } from './modelNetwork'
import { compatibleModelFetch, modelApi } from './modelFetch'
import { modelFailureCode, publicModelError } from '../../src/services/assistant/modelFailure'
import { ToolManager } from './tools'
import { acquireSession, atomicJson, privateDirectory, readJson } from './storage'
import { transcriptBinding, transcriptMatches, type TranscriptBinding } from './transcript'

interface Binding { sessionFile: string; inProgress: boolean; updatedAt: number; historyRevision?: number; transcript?: TranscriptBinding }
interface Pending { finish(result?: PiToolResult, error?: Error): void }
interface Run { token: string; controller: AbortController; pending: Map<string, Pending> }
export interface RuntimeOptions { root: string; bundledTools: string; pinnedTools?: { directory: string; settingsFile: string }; resolveWorkspace?: (input: PiRunInput) => Promise<string> }
const idValid = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 200
export function validateRun(input: PiRunInput) {
  if (!input || !['agent', 'text'].includes(input.kind) || ![input.clientId, input.projectId, input.conversationId].every(idValid)) throw Error('缺少有效项目或会话标识')
  if (typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.length > 700_000 || typeof input.systemPrompt !== 'string' || input.systemPrompt.length > 200_000) throw Error('任务或系统规则无效、过长')
  if (!input.model || typeof input.model.apiKey !== 'string' || input.model.apiKey.length > 10000 || typeof input.model.model !== 'string' || !input.model.model || input.model.model.length > 200) throw Error('模型配置无效')
  const url = new URL(input.model.baseUrl)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error('模型地址必须是 HTTP(S) 接口地址')
  if (input.history !== undefined && (!Array.isArray(input.history) || input.history.length > 10000 || input.history.some(m => !m || !['user', 'assistant'].includes(m.role) || typeof m.content !== 'string' || m.content.length > 200000))) throw Error('旧会话记录无效或过大')
  if (input.historyMode !== undefined && (input.historyMode !== 'conversation-v1' || !input.currentMessage || input.currentMessage.role!=='user' || !idValid(input.currentMessage.id) || typeof input.currentMessage.content!=='string' || input.currentMessage.content.length>200000 || (input.history||[]).some(m=>!idValid(m.id)||m.decision!==undefined&&typeof m.decision!=='boolean'))) throw Error('会话同步记录无效')
  if (input.images !== undefined && (!Array.isArray(input.images) || input.images.length > 20 || input.images.some(url => typeof url !== 'string' || !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(url)))) throw Error('图片附件无效')
  if (input.toolNames !== undefined && (!Array.isArray(input.toolNames) || input.toolNames.length > 200 || input.toolNames.some(name => !/^[a-z][a-zA-Z0-9_]{0,63}$/.test(name)))) throw Error('工具清单无效')
  if (input.model.reasoningEffort !== undefined && !['low', 'medium', 'high'].includes(input.model.reasoningEffort)) throw Error('推理等级无效')
  if (input.model.contextWindow !== undefined && (!Number.isSafeInteger(input.model.contextWindow) || input.model.contextWindow < 2048 || input.model.contextWindow > 2_000_000)) throw Error('上下文窗口无效')
  if (input.maxTokens !== undefined && (!Number.isSafeInteger(input.maxTokens) || input.maxTokens < 1 || input.maxTokens > 65536)) throw Error('输出上限无效')
  if (input.timeoutMs !== undefined && (!Number.isSafeInteger(input.timeoutMs) || input.timeoutMs < 1000 || input.timeoutMs > 1800000)) throw Error('请求超时设置无效')
  if (input.temperature !== undefined && (typeof input.temperature !== 'number' || !Number.isFinite(input.temperature) || input.temperature < 0 || input.temperature > 2)) throw Error('温度设置无效')
  if (input.historyRevision !== undefined && (!Number.isSafeInteger(input.historyRevision) || input.historyRevision < 0)) throw Error('聊天版本无效')
}
function abortError(signal?: AbortSignal) { return signal?.reason instanceof Error ? signal.reason : new DOMException('已停止生成', 'AbortError') }
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) { void promise.catch(() => undefined); return Promise.reject(abortError(signal)) }
  return new Promise((resolve, reject) => {
    const abort = () => reject(abortError(signal))
    signal.addEventListener('abort', abort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}
export class PiAgentRuntime {
  readonly tools: ToolManager
  private modelCompatibility = new Map()
  private network = new ModelNetwork()
  private runs = new Map<string, Run>()
  constructor(readonly options: RuntimeOptions) {
    privateDirectory(options.root)
    this.tools = new ToolManager(options.root, options.bundledTools, options.pinnedTools)
  }
  cancel(runId: string, token: string) {
    const run = this.runs.get(runId)
    if (!run || run.token !== token) return false
    run.controller.abort(new DOMException('已停止生成', 'AbortError'))
    return true
  }
  toolResult(runId: string, token: string, callId: string, result: PiToolResult) {
    const run = this.runs.get(runId)
    if (!run || run.token !== token) throw Error('Agent 任务不存在或标识无效')
    if (!result || typeof result.success !== 'boolean' || typeof result.content !== 'string' || result.content.length > 2_000_000) throw Error('工具结果无效或过长')
    const pending = run.pending.get(callId)
    if (!pending) return false
    pending.finish(result); return true
  }
  close() { for (const run of this.runs.values()) run.controller.abort(new DOMException('Agent 服务已关闭', 'AbortError')); this.network.close() }
  async run(input: PiRunInput, emit: (event: PiEvent) => void, parentSignal?: AbortSignal) {
    validateRun(input)
    if (this.runs.size >= 6) throw Error('本机 Agent 任务繁忙，请稍后重试')
    const runId = randomUUID(), controller = new AbortController(), token = randomUUID()
    const run: Run = { token, controller, pending: new Map() }
    const signal = parentSignal ? AbortSignal.any([parentSignal, controller.signal]) : controller.signal
    const safeEmit = (event: PiEvent) => { if (!signal.aborted) emit(event) }
    this.runs.set(runId, run)
    let lease: ReturnType<typeof acquireSession> | undefined
    let history: SessionManager | undefined
    let session: AgentSession | undefined
    let unsubscribe = () => {}
    let toolCalls = 0, modelCalls = 0
    let text = '', failure = '', completed = false
    const api = modelApi(input.model.baseUrl, input.model.model)
    try {
      emit({ type: 'started', runId, token })
      signal.throwIfAborted()
      if (input.kind === 'agent') {
        lease = acquireSession(this.options.root, input, [input.model.baseUrl.replace(/\/+$/, ''), input.model.model], await this.options.resolveWorkspace?.(input))
        let previous = readJson<Binding | undefined>(lease.file, undefined)
        if (previous && (!/^[\w.-]+\.jsonl$/.test(previous.sessionFile) || !existsSync(path.join(lease.sessions, previous.sessionFile)))) throw Error('API 原生会话文件缺失，请新建对话或恢复会话备份；旧聊天仍然保留')
        const wasInterrupted=previous?.inProgress
        if (previous && ((previous.historyRevision ?? 0) !== (input.historyRevision ?? 0) || !transcriptMatches(previous.transcript,input))) {
          history = SessionManager.create(lease.cwd, lease.sessions, {parentSession:path.join(lease.sessions,previous.sessionFile)})
          previous = undefined
          safeEmit({type:'progress',message:'正在补齐当前对话的完整历史、附件和确认记录；原生历史另行保留。'})
        }
        history ??= previous ? SessionManager.open(path.join(lease.sessions, previous.sessionFile), lease.sessions, lease.cwd) : SessionManager.create(lease.cwd, lease.sessions)
        if (!previous) {
          for (const message of input.history ?? []) {
            if (!message.content.trim()) continue
            history.appendMessage(message.role === 'user'
              ? { role: 'user', content: message.content, timestamp: message.createdAt ?? Date.now() }
              : { role: 'assistant', content: [{ type: 'text', text: message.content }], api, provider: 'juliu-api', model: input.model.model, stopReason: 'stop', timestamp: message.createdAt ?? Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } })
          }
          history.appendCustomEntry('juliuHistoryImport', { messages: input.history?.length ?? 0, at: Date.now() })
          safeEmit({ type: 'progress', message: '已建立 Pi 会话并接入已有聊天记录。' })
        } else safeEmit({ type: 'progress', message: '已恢复本项目 API 会话，继续已有上下文。' })
        if (wasInterrupted) input = { ...input, systemPrompt: input.systemPrompt + '\n上次任务曾中断。先查询实际项目状态，只处理本次要求，不重放历史操作。' }
        atomicJson(lease.file, { sessionFile: path.basename(history.getSessionFile()!), inProgress: true, updatedAt: Date.now(), historyRevision:input.historyRevision ?? 0, transcript:transcriptBinding(input) })
        if (!existsSync(history.getSessionFile()!)) {
          const file = history.getSessionFile()!
          writeFileSync(file, [history.getHeader(), ...history.getEntries()].map(entry=>JSON.stringify(entry)).join('\n')+'\n', {mode:0o600,flag:'wx'})
          // Reopen through the public API so Pi appends to this initial history,
          // including a first user message cancelled before any assistant reply.
          history.setSessionFile(file)
        }
      } else history = SessionManager.inMemory(this.options.root)
      const cwd = lease?.cwd ?? this.options.root
      const requestTool = async (action: Record<string, unknown>, toolSignal?: AbortSignal, timeoutMs = 120_000) => {
        signal.throwIfAborted(); toolSignal?.throwIfAborted()
        if (++toolCalls > 120) throw Error('本轮工具调用达到 120 次上限')
        const callId = randomUUID()
        const combined = toolSignal ? AbortSignal.any([signal, toolSignal]) : signal
        return new Promise<string>((resolve, reject) => {
          let timer: ReturnType<typeof setTimeout> | undefined
          const abort = () => finish(undefined, abortError(combined))
          const finish = (result?: PiToolResult, error?: Error) => {
            if (!run.pending.delete(callId)) return
            clearTimeout(timer); combined.removeEventListener('abort', abort)
            if (error) { safeEmit({type:'tool_cancel',callId,message:error.message}); reject(error) }
            else if (!result?.success) reject(Error(result?.content || '工具执行失败'))
            else resolve(result.content)
          }
          run.pending.set(callId, { finish })
          combined.addEventListener('abort', abort, { once: true })
          if (timeoutMs) timer = setTimeout(() => finish(undefined, Error('工具执行超时，请先查询实际状态再决定是否继续')), timeoutMs)
          safeEmit({ type: 'tool', callId, name: String(action.tool), action })
        })
      }
      const tools = input.kind === 'agent' ? await this.tools.createTools({ discussion: !!input.discussion, canAsk: !!input.canAsk, toolNames: input.toolNames ?? [], call: requestTool }) : []
      const settings = SettingsManager.inMemory({ compaction: { enabled: input.kind === 'agent', reserveTokens: Math.min(input.maxTokens ?? 6000, 8192, Math.floor((input.model.contextWindow ?? 128000)/4)), keepRecentTokens: Math.min(12000,Math.floor((input.model.contextWindow ?? 128000)/4)) }, retry: { enabled: input.kind === 'agent', maxRetries: 2, baseDelayMs: 1000, provider: { timeoutMs: input.timeoutMs ?? 120000, maxRetries: 0 } } })
      const runtime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, refreshOnCreate: false })
      runtime.registerProvider('juliu-api', { api, baseUrl: input.model.baseUrl.replace(/\/+$/, ''), models: [{
        id: input.model.model, name: input.model.model, reasoning: !!input.model.reasoningEffort, input: ['text', 'image'],
        contextWindow: input.model.contextWindow ?? 128000, maxTokens: Math.min(input.maxTokens ?? 6000, (input.model.contextWindow ?? 128000)-1024),
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        compat: { maxTokensField: 'max_tokens', supportsStore: false, supportsStrictMode: false },
      }] })
      await runtime.setRuntimeApiKey('juliu-api', input.model.apiKey)
      const rulesPath = path.join(cwd, 'AGENTS.md')
      const rules = existsSync(rulesPath) ? readFileSync(rulesPath, 'utf8') : ''
      const system = [input.systemPrompt, rules && '项目规则：\n' + rules, tools.length && '本轮可用工具：\n' + tools.map(tool => '- ' + tool.name + ': ' + tool.description).join('\n'), ...tools.flatMap(tool => tool.promptGuidelines ?? [])].filter(Boolean).join('\n\n')
      const loader = new DefaultResourceLoader({ cwd, agentDir: lease?.agentDir ?? this.options.root, settingsManager: settings, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
        agentsFilesOverride: () => ({ agentsFiles: [] }), skillsOverride: () => ({ skills: [], diagnostics: [] }), systemPromptOverride: () => system })
      await loader.reload()
      const created = await createAgentSession({ cwd, agentDir: lease?.agentDir ?? this.options.root, modelRuntime: runtime,
        model: runtime.getModel('juliu-api', input.model.model)!, thinkingLevel: input.model.reasoningEffort ?? 'off', sessionManager: history, settingsManager: settings, resourceLoader: loader,
        tools: tools.map(tool => tool.name), customTools: tools.map(tool => ({ ...tool, parameters: tool.parameters as any, executionMode: 'sequential' as const,
          execute: async (id, args, toolSignal) => {
            const combined = toolSignal ? AbortSignal.any([signal, toolSignal]) : signal
            const result = await abortable(Promise.resolve(tool.execute(id, args, combined)), combined)
            return { ...result, details: result.details ?? {} }
          },
        })),
      })
      session = created.session
      const stream = session.agent.streamFunction!
      session.agent.streamFunction = (model, context, options) => {
        signal.throwIfAborted()
        if (++modelCalls > 28) throw Error('本轮模型请求达到上限，请检查已完成结果后继续')
        const streamSignal = AbortSignal.any([signal, ...(options?.signal ? [options.signal] : []), AbortSignal.timeout(input.timeoutMs ?? 120_000)])
        return stream(model, context, { ...options, fetch: compatibleModelFetch(this.modelCompatibility, JSON.stringify([input.model.baseUrl,input.model.model,api]), this.network.fetch), signal: streamSignal, temperature: input.model.reasoningEffort ? undefined : input.temperature ?? 0.2 })
      }
      unsubscribe = session.subscribe(event => {
        if (event.type === 'compaction_start') safeEmit({ type: 'progress', message: '正在压缩较早上下文，保留会话记录。' })
        if (event.type === 'auto_retry_start') safeEmit({ type: 'progress', message: '模型请求暂时失败，正在重试。' })
        if (event.type === 'message_start' && event.message.role === 'assistant') safeEmit({ type: 'progress', message: '模型正在根据当前上下文判断。' })
        if (event.type === 'message_end' && event.message.role === 'assistant') {
          const message = event.message
          text = message.content.filter(part => part.type === 'text').map(part => part.text).join('\n')
          failure = message.stopReason === 'error' ? message.errorMessage || '模型请求失败' : message.stopReason === 'length' ? '模型回复达到长度上限，本轮未完整完成' : ''
          const inputTokens = message.usage.input + message.usage.cacheRead + message.usage.cacheWrite
          safeEmit({ type: 'usage', input: inputTokens, output: message.usage.output, total: inputTokens + message.usage.output, model: input.model.model })
        }
      })
      const aborted = () => { void session?.abort().catch(() => undefined) }
      signal.addEventListener('abort', aborted, { once: true })
      try {
        signal.throwIfAborted()
        const images = (input.images ?? []).map(url => { const match = /^data:([^;]+);base64,(.*)$/.exec(url)!; return { type: 'image' as const, mimeType: match[1], data: match[2] } })
        await session.prompt(input.prompt + (input.jsonMode ? '\n只返回有效 JSON，不使用 Markdown 围栏。' : ''), { ...(images.length ? { images } : {}), expandPromptTemplates: false })
        signal.throwIfAborted()
        if (failure) throw Error(failure)
        if (!text.trim()) throw Error('模型未返回最终答复，请检查工具结果后继续')
        completed = true
        safeEmit({ type: 'done', text, model: input.model.model, sessionId: history.getSessionId() })
      } finally { signal.removeEventListener('abort', aborted) }
    } catch (error) {
      const message = signal.aborted ? abortError(signal).message : error instanceof Error ? error.message : String(error)
      emit({ type: 'error', message:publicModelError(message, input.model.apiKey), code: modelFailureCode(message) || 'provider' })
    } finally {
      try {
        for (const pending of run.pending.values()) pending.finish(undefined, Error('本轮任务已结束'))
        unsubscribe()
        try { session?.dispose() } finally {
          if (lease && history) {
            const file = history.getSessionFile()!
            if (existsSync(file)) chmodSync(file, 0o600)
            atomicJson(lease.file, { sessionFile: path.basename(file), inProgress: !completed, updatedAt: Date.now(), historyRevision:input.historyRevision ?? 0, transcript:transcriptBinding(input,completed?text:undefined) })
          }
        }
      } finally {
        try { lease?.release() } finally { this.runs.delete(runId) }
      }
    }
  }
}
