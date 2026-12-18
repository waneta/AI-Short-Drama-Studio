import { workerStep } from '@/services/executor/workerRuntime'
/**
 * AI 服务通用 client
 */

export type { AIMode } from '@/stores/settings'
export { getAIMode } from './runtime'

import { measureContextRequest } from './contextUsage'
import { useSettingsStore } from '@/stores'
import { withAssistantTask } from '@/services/assistant/state'
import { desktop, isDesktop } from '@/services/desktop'
import { parseJsonRobust } from '@/utils/jsonRepair'
import { mockLLM } from './mock'
import { getAIMode, getLlmConfig, getVisionConfig } from './runtime'
import { tokenPlanWebProxyUrl } from './tokenPlanWebProxy'

export type LLMContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

export interface LLMToolCall {
  id: string
  type: 'function'
  function: {name:string; arguments:string}
}
export interface LLMTool {
  type: 'function'
  function: {name:string; description:string; parameters:Record<string,unknown>}
}
export interface LLMMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  tool_call_id?: string
  tool_calls?: LLMToolCall[]
  reasoning_content?: string
  content: string | LLMContentPart[]
}

export interface LLMRequest {
  /** Budgeted jobs require a new confirmation before paid JSON repair. */
  singleAttempt?: boolean
  /** The callback is process-local. Only the opaque Codex revision goes to the bridge. */
  checkConnection?: () => void
  expectedCodexRevision?: string
  /** Source analysis and explicit preview supply their own isolated evidence. */
  skipProjectContext?: boolean
  reasoningEffort?: 'low' | 'medium' | 'high'
  toolChat?: boolean
  tools?: LLMTool[]
  messages: LLMMessage[]
  provider?: 'llm' | 'vision'
  /** 覆盖设置页模型，例如视频复刻用 qwen3.8-max */
  model?: string
  temperature?: number
  maxTokens?: number
  jsonMode?: boolean
  signal?: AbortSignal
  timeoutMs?: number
}

export interface LLMResponse {
  toolCalls?: LLMToolCall[]
  reasoningContent?: string
  finishReason?: string
  content: string
  model: string
  usage?: {
    promptTokens: number
    completionTokens: number
    totalTokens: number
  }
}

export function messageText(content: LLMMessage['content']): string {
  if (typeof content === 'string') return content
  return content
    .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
    .map((p) => p.text)
    .join('\n')
}

function flattenText(value: unknown): string {
  if (value == null) return ''
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    return value
      .map((part) =>
        typeof part === 'string' ? part : flattenText((part as any)?.text ?? (part as any)?.content)
      )
      .filter(Boolean)
      .join('\n')
  }
  if (typeof value === 'object') {
    return flattenText((value as any).text ?? (value as any).content)
  }
  return String(value)
}

function hasJsonObject(text: string) {
  return /[{｛]/.test(text)
}

function isValidJsonOutput(text: string): boolean {
  if (!text.trim()) return false
  try {
    parseJsonRobust(text)
    return true
  } catch {
    return false
  }
}

function looksLikeShotList(text: string) {
  return /镜头\s*\d+\s*[：:]/.test(text) && /画面[：:]/.test(text)
}

/** 推理模型常把正文放进 reasoning_content；必须优先用带 JSON 的字段，不能把思考过程当成答案。 */
function pickMessageContent(message: any): string {
  const content = flattenText(message?.content).trim()
  const reasoning = flattenText(
    message?.reasoning_content ?? message?.reasoning ?? message?.reasoningContent
  ).trim()
  if (hasJsonObject(content)) return content
  if (hasJsonObject(reasoning)) return reasoning
  if (looksLikeShotList(reasoning) && !looksLikeShotList(content)) return reasoning
  return content || reasoning
}

function hasImageParts(messages: LLMMessage[]): boolean {
  return messages.some(
    (m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url')
  )
}

function isRetryableNetwork(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e ?? '')
  return /Failed to fetch|NetworkError|ERR_NETWORK|ERR_CONNECTION|ECONNRESET|ETIMEDOUT|ENOTFOUND|ECONNREFUSED|net::ERR|socket hang up|fetch failed|连不上语言模型/i.test(
    msg
  )
}

function shouldRetryHttp(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504
}

function llmHttpError(status: number, detail: string, baseUrl: string, provider?: string): Error {
  let host = baseUrl
  try { host = new URL(baseUrl).host } catch { /* keep configured URL */ }
  const source = provider === 'vision' ? '视觉模型' : '语言模型'
  if (status === 401) {
    return new Error(`[${source}] 401 鉴权失败（${host}）：当前 API Key 无效、已过期，或不属于这个接口地址。${detail ? `\n${detail}` : ''}`)
  }
  return new Error(`[LLM] ${status} ${detail}`)
}

function friendlyNetworkError(e: unknown): Error {
  const msg = e instanceof Error ? e.message : String(e ?? '')
  if (/连不上语言模型/.test(msg)) return e instanceof Error ? e : new Error(msg)
  return new Error('连不上语言模型（网络中断或被页面拦截）。请检查网络后点右侧重试。')
}

async function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw new DOMException('任务已取消', 'AbortError')
  let onAbort: (() => void) | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        onAbort = () => reject(new DOMException('任务已取消', 'AbortError'))
        signal.addEventListener('abort', onAbort, { once: true })
      })
    ])
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort)
  }
}

type LlmHttpResult = {
  ok: boolean
  status: number
  errText: string
  json: () => Promise<any>
}

type LlmTokenKey = 'max_tokens' | 'max_completion_tokens'
type LlmCompatibility = { tokenKey: LlmTokenKey; omitTemperature: boolean }
// Endpoint/model capabilities only; credentials and user messages are never cached.
const llmCompatibility = new Map<string, LlmCompatibility>()

function applyLlmCompatibility(payload: Record<string, unknown>, compatibility?: LlmCompatibility) {
  if (!compatibility) return
  const limit = payload.max_completion_tokens ?? payload.max_tokens
  delete payload.max_tokens
  delete payload.max_completion_tokens
  if (limit !== undefined) payload[compatibility.tokenKey] = limit
  if (compatibility.omitTemperature) delete payload.temperature
}

/** Retry only explicit parameter rejection, never authentication/quota/general validation errors. */
function adaptLlmParameters(payload: Record<string, unknown>, status: number, detail: string, changed: Set<string>): boolean {
  if (status !== 400) return false
  let error: { param?: string; code?: string; message?: string } = {}
  try { const data = JSON.parse(detail); error = data.error || data } catch { /* Some compatible endpoints return plain text. */ }
  const message = typeof error.message === 'string' ? error.message : detail
  if (!/unsupported_parameter|unsupported_value/.test(error.code || '') && !/unsupported|not supported|does not support/i.test(message)) return false
  const rejects = (param: string) => error.param ? error.param === param : new RegExp(`\\b${param}\\b`).test(message)
  for (const [from, to] of [['max_tokens', 'max_completion_tokens'], ['max_completion_tokens', 'max_tokens']] as const) {
    if (!changed.has('token_limit') && payload[from] !== undefined && rejects(from) && new RegExp(`\\b${to}\\b`).test(message)) {
      payload[to] = payload[from]
      delete payload[from]
      changed.add('token_limit')
      return true
    }
  }
  if (!changed.has('temperature') && payload.temperature !== undefined && rejects('temperature')) {
    delete payload.temperature
    changed.add('temperature')
    return true
  }
  return false
}

/** 把图片压成 JPEG data URL，避免多模态请求过大（最多约 1280 边） */
export async function blobToChatImageUrl(
  blob: Blob,
  maxEdge = 1280,
  quality = 0.82
): Promise<string> {
  const bitmap = await createImageBitmap(blob)
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height))
  const w = Math.max(1, Math.round(bitmap.width * scale))
  const h = Math.max(1, Math.round(bitmap.height * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法压缩产品图')
  ctx.drawImage(bitmap, 0, 0, w, h)
  bitmap.close()
  return canvas.toDataURL('image/jpeg', quality)
}

/** LLM 通用调用（OpenAI 兼容 /chat/completions） */
async function callLLMLocal(req: LLMRequest): Promise<LLMResponse> {
  // Vision keeps its separate provider. All text functions share the selected engine.
  return withAssistantTask(async () => {
    if (req.provider !== 'vision' && useSettingsStore().config.assistantEngine === 'codex') {
      const { callCodexText } = await import('@/services/assistant/transport')
      req.checkConnection?.()
      return callCodexText(req)
    }
    if (req.provider !== 'vision' && !req.toolChat && getAIMode() === 'real' && !req.messages.some(m => Array.isArray(m.content) && m.content.some(p => p.type === 'image_url' && !p.image_url.url.startsWith('data:')))) {
      const { callPiText } = await import('@/services/assistant/piText')
      req.checkConnection?.()
      return callPiText(req)
    }
    return callLLMApi(req)
  })
}

async function callLLMApi(req: LLMRequest): Promise<LLMResponse> {
  if (getAIMode() === 'mock') {
    return mockLLM(req)
  }

  const { baseUrl, apiKey, model: cfgModel } =
    req.provider === 'vision' ? getVisionConfig() : getLlmConfig()
  const { abortableDelay, controlledSignal, isAbortError, llmAbortError, throwIfAborted } =
    await import('./abort')
  const timeoutMs = req.timeoutMs ?? 120_000
  const control = controlledSignal(req.signal, timeoutMs)
  const model = req.model?.trim() || cfgModel

  if (!baseUrl || !apiKey) {
    const label = req.provider === 'vision' ? '视觉模型' : 'LLM'
    throw new Error(`[AI] 真实模式但没配 ${label} 地址或密钥，请到设置页配置`)
  }

  const withImages = hasImageParts(req.messages)
  const body: Record<string, unknown> = {
    model,
    messages: req.messages,
    temperature: req.temperature ?? 0.7,
    max_tokens: req.maxTokens ?? (withImages ? 8192 : 4000)
  }
  if (req.reasoningEffort) body.reasoning_effort = req.reasoningEffort
  if (req.tools?.length) body.tools = req.tools
  if (req.jsonMode) {
    body.response_format = { type: 'json_object' }
  }

  const url = `${String(baseUrl).replace(/\/+$/, '')}/chat/completions`

  const postOnce = async (
    payload: Record<string, unknown>,
    signal = control.signal
  ): Promise<LlmHttpResult> => {
    const payloadBody = JSON.stringify(payload)
    const authorization = `Bearer ${apiKey}`
    if (isDesktop() && typeof desktop().llmFetch === 'function') {
      const res = await withAbort(
        desktop().llmFetch({
          url,
          authorization,
          body: payloadBody,
          timeoutMs
        }),
        signal
      )
      return {
        ok: res.ok,
        status: res.status,
        errText: res.ok ? '' : res.text,
        json: async () => JSON.parse(res.text || '{}')
      }
    }
    const requestUrl = tokenPlanWebProxyUrl(url, import.meta.env.VITE_TOKEN_PLAN_WEB_PROXY === 'true', isDesktop())
    const resp = await fetch(requestUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: authorization
      },
      body: payloadBody,
      signal
    })
    const errText = resp.ok ? '' : await resp.text()
    return { ok: resp.ok, status: resp.status, errText, json: () => resp.json() }
  }

  const postWithNetworkRetry = async (
    payload: Record<string, unknown>,
    signal = control.signal
  ): Promise<LlmHttpResult> => {
    let last: unknown
    for (let attempt = 0; attempt < 3; attempt++) {
      throwIfAborted(signal)
      try {
        const result = await postOnce(payload, signal)
        if (result.ok || !shouldRetryHttp(result.status) || attempt === 2) return result
        last = new Error(`[LLM] ${result.status} ${result.errText}`)
      } catch (e) {
        last = e
        if (isAbortError(e) || !isRetryableNetwork(e) || attempt === 2) throw e
      }
      await abortableDelay(700 * (attempt + 1), signal)
    }
    throw last instanceof Error ? last : new Error(String(last ?? '语言模型请求失败'))
  }

  const compatibilityKey = `${url}\0${model}`
  const post = async (payload: Record<string, unknown>, signal = control.signal): Promise<LlmHttpResult> => {
    const measured = req.provider !== 'vision' ? measureContextRequest(req.signal, payload, model) : undefined
    applyLlmCompatibility(payload, llmCompatibility.get(compatibilityKey))
    const changed = new Set<string>()
    // Retry each explicitly rejected compatibility parameter at most once.
    for (let attempt = 0; ; attempt++) {
      const result = await postWithNetworkRetry(payload, signal)
      if (result.ok) {
        llmCompatibility.set(compatibilityKey, {
          tokenKey: payload.max_completion_tokens !== undefined ? 'max_completion_tokens' : 'max_tokens',
          omitTemperature: payload.temperature === undefined
        })
        if (llmCompatibility.size > 128) llmCompatibility.delete(llmCompatibility.keys().next().value!)
        if (!measured) return result
        return {...result, json: async () => {
          const data = await result.json()
          measured(data)
          return data
        }}
      }
      if (attempt >= 2 || !adaptLlmParameters(payload, result.status, result.errText, changed)) return result
    }
  }

  try {
    let { ok, status, errText, json } = await post(body)
    if (
      !ok &&
      body.response_format &&
      (/response_format|json_object/i.test(errText) ||
        (req.provider === 'vision' && withImages && status === 400))
    ) {
      delete body.response_format
      ;({ ok, status, errText, json } = await post(body))
    }
    if (
      !ok &&
      req.provider === 'vision' &&
      withImages &&
      /Unexpected item type in content|does not support.*image|image.*not supported/i.test(errText)
    ) {
      throw new Error(
        `当前视觉模型不支持看图。请到设置页把「视觉理解」换成能看图的模型。`
      )
    }
    if (!ok) throw llmHttpError(status, errText, baseUrl, req.provider)
    let data = await json()
    if (req.toolChat) {
      const choice = data.choices?.[0], message = choice?.message
      const calls = message?.tool_calls ?? []
      if (!Array.isArray(calls) || calls.some(call => !call?.id || call.type !== 'function' ||
        typeof call.function?.name !== 'string' || typeof call.function.arguments !== 'string')) {
        throw new Error('模型返回的工具调用格式不完整，本批未执行。')
      }
      return {content:flattenText(message?.content).trim(), model:data.model || model,
        usage: data.usage && {promptTokens:data.usage.prompt_tokens, completionTokens:data.usage.completion_tokens, totalTokens:data.usage.total_tokens},
        finishReason:choice?.finish_reason, toolCalls:calls,
        reasoningContent:typeof message?.reasoning_content === 'string' ? message.reasoning_content : undefined}
    }
    let content = pickMessageContent(data.choices?.[0]?.message)
    if (!content.trim() && body.response_format) {
      delete body.response_format
      ;({ ok, status, errText, json } = await post(body))
      if (!ok) throw llmHttpError(status, errText, baseUrl, req.provider)
      data = await json()
      content = pickMessageContent(data.choices?.[0]?.message)
    }
    if (req.jsonMode && !isValidJsonOutput(content)) {
      const followControl = controlledSignal(req.signal, Math.min(timeoutMs, 240_000))
      try {
        const tokenKey: LlmTokenKey = body.max_completion_tokens !== undefined ? 'max_completion_tokens' : 'max_tokens'
        const follow = {
          ...body,
          temperature: 0,
          [tokenKey]: Math.min(
            12_000,
            Math.max(Math.ceil((Number(body[tokenKey]) || 4000) * 1.5), 6000)
          ),
          messages: [
            ...req.messages,
            ...(content.trim() ? ([{ role: 'assistant', content }] as LLMMessage[]) : []),
            {
              role: 'user',
              content:
                '上一次只写了思考过程，没有 JSON。现在从第一个字符开始只输出一个 JSON 对象，禁止解释、禁止思考过程。必须以 { 开头、以 } 结尾。'
            }
          ]
        }
        ;({ ok, status, errText, json } = await post(follow, followControl.signal))
        if (ok) {
          data = await json()
          const next = pickMessageContent(data.choices?.[0]?.message)
          if (next.trim()) content = next
        }
      } finally {
        followControl.cleanup()
      }
    }
    return {
      content,
      model: data.model ?? model,
      usage: data.usage
        ? {
            promptTokens: data.usage.prompt_tokens,
            completionTokens: data.usage.completion_tokens,
            totalTokens: data.usage.total_tokens
          }
        : undefined
    }
  } catch (e) {
    if (control.signal.aborted || isAbortError(e)) {
      throw llmAbortError(e, control.signal, timeoutMs)
    }
    if (isRetryableNetwork(e)) throw friendlyNetworkError(e)
    throw e
  } finally {
    control.cleanup()
  }
}

export const callLLM = async (req: LLMRequest): Promise<LLMResponse> => {
  const { prepareProductionText } = await import('@/services/assistant/productionTask')
  const prepared = await prepareProductionText(req)
  // Include the frozen context in the journal identity so a retry cannot reuse another brief's answer.
  return workerStep('text',prepared,(_id,_submitted,signal) => callLLMLocal({...prepared,signal}),{paid:true,signal:req.signal})
}
