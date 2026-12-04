export interface ContextUsage {
  input?: number
  output?: number
  total?: number
  estimated?: boolean
  model?: string
}

type UsageListener = (usage: ContextUsage) => void
const listeners = new WeakMap<AbortSignal, UsageListener>()

// Only requests belonging to the active composer turn update its meter.
export function observeContextUsage(signal: AbortSignal, listener: UsageListener) {
  listeners.set(signal, listener)
  return () => listeners.delete(signal)
}

export function publishContextUsage(signal: AbortSignal | undefined, usage: ContextUsage) {
  if (signal) listeners.get(signal)?.(usage)
}

function estimateTokens(text: string) {
  let units = 0
  for (const char of text) units += char.codePointAt(0)! <= 127 ? 1 : 4
  return Math.ceil(units / 4)
}

const count = (n: unknown): number | undefined =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined

export function measureContextRequest(signal: AbortSignal | undefined, payload: Record<string, unknown>, model: string) {
  const notify = signal && listeners.get(signal)
  if (!notify) return
  const input = estimateTokens(JSON.stringify({messages: payload.messages, tools: payload.tools, response_format:payload.response_format}))
  notify({input, total:input, model, estimated:true})
  return (data: {model?:string; usage?:Record<string,unknown>; choices?:{message?:unknown}[]}) => {
    const usage = data?.usage
    const reportedInput = count(usage?.prompt_tokens)
    const reportedOutput = count(usage?.completion_tokens)
    const total = count(usage?.total_tokens)
    const resolvedModel = data?.model || model
    if (total !== undefined || (reportedInput !== undefined && reportedOutput !== undefined)) {
      notify({model:resolvedModel, input:reportedInput, output:reportedOutput, total:total ?? reportedInput! + reportedOutput!})
    } else {
      const output = reportedOutput ?? estimateTokens(JSON.stringify(data?.choices?.[0]?.message || ''))
      notify({model:resolvedModel, input:reportedInput ?? input, output, total:(reportedInput ?? input) + output, estimated:true})
    }
  }
}

// Standard API windows from the Toonflow modelContextLimits catalogue.
const modelWindows: Record<string, number> = {
  'deepseek-flash': 1_048_576,
  'deepseek-v4-flash': 1_048_576,
  'deepseek-v4.1-flash': 1_048_576,
  'deepseek-v4-pro': 1_048_576,
  'gpt-6.1-sol': 1_050_000,
  'gpt-6-astra': 1_050_000,
  'gpt-6-sol': 1_050_000,
  'gpt-6-luna': 1_050_000,
  'gpt-5.6': 1_050_000,
  'gpt-5.6-sol': 1_050_000,
  'gpt-5.6-terra': 1_050_000,
  'gpt-5.6-luna': 1_050_000,
  'gpt-5.5': 1_050_000,
  'gpt-5.5-pro': 1_050_000,
  'gpt-5.4': 1_050_000,
  'gpt-5.4-pro': 1_050_000,
  'gpt-5.4-mini': 400_000,
  'gpt-5.4-nano': 400_000,
  'gpt-5.3-codex': 400_000,
  'gpt-5.2': 400_000,
  'gpt-5.2-pro': 400_000,
  'gpt-5.1': 400_000,
  'gpt-5': 400_000,
  'gpt-5-mini': 400_000,
  'gpt-5-nano': 400_000,
  'gpt-4.1': 1_047_576,
  'gpt-4.1-mini': 1_047_576,
  'gpt-4.1-nano': 1_047_576,
  'gpt-4o': 128_000,
  'gpt-4o-2024-08-06': 128_000,
  'gpt-4o-2024-11-20': 128_000,
  'gpt-4o-mini': 128_000,
  'gpt-4o-mini-2024-07-18': 128_000,
  'gemini-3.1-pro-preview': 1_048_576,
  'gemini-3.1-pro-preview-customtools': 1_048_576,
  'gemini-3-flash-preview': 1_048_576,
  'gemini-3-pro-preview': 1_048_576,
  'gemini-2.5-pro': 1_048_576,
  'gemini-2.5-flash': 1_048_576,
  'gemini-2.5-flash-lite': 1_048_576,
  'claude-fable-5-1': 1_000_000,
  'claude-opus-5': 1_000_000,
  'claude-sonnet-5': 1_000_000,
  'claude-opus-4-6': 1_000_000,
  'claude-sonnet-4-6': 1_000_000,
  'claude-sonnet-4-5': 200_000,
  'claude-sonnet-4-5-20250929': 200_000,
  'claude-haiku-4-5': 200_000,
  'claude-haiku-4-5-20251001': 200_000,
  'claude-opus-4-1': 200_000,
  'claude-sonnet-4': 200_000,
  'qwen3.5-plus': 1_000_000,
  'qwen3.5-plus-2026-04-20': 1_000_000,
  'qwen3.5-397b-a17b': 262_144,
  'qwen3.5-35b-a3b': 262_144,
  'qwen3.5-27b': 262_144,
  'glm-5': 200_000,
  'glm-4.7': 200_000,
  'kimi-k3': 1_048_576,
  'kimi-k2.7-code': 262_144,
  'kimi-k2.7-code-highspeed': 262_144,
  'kimi-k2.6': 262_144,
  'doubao-seed-evolving': 1_048_576,
  'doubao-seed-2-1-pro-260915': 1_048_576,
  'doubao-seed-2-1-pro-260628': 262_144,
  'doubao-seed-2-1-turbo-260628': 262_144,
  'doubao-seed-2-0-lite-260428': 262_144,
  'doubao-seed-2-0-mini-260428': 262_144,
  'doubao-seed-2-0-pro-260215': 262_144,
  'doubao-seed-2-0-lite-260215': 262_144,
  'doubao-seed-2-0-mini-260215': 262_144,
  'doubao-seed-2-0-code-preview-260215': 262_144,
  'doubao-seed-character-260628': 131_072,
  'doubao-seed-1-8-251228': 262_144,
  'doubao-seed-code-preview-251028': 262_144,
  'doubao-seed-character-251128': 131_072,
  'doubao-seed-1-6-flash-250828': 262_144,
  'doubao-seed-translation-250915': 4_096,
  'doubao-seed-1-6-vision-250815': 262_144,
  'doubao-seed-1-6-250615': 262_144,
  'doubao-seed-1-6-251015': 262_144,
  'doubao-seed-1-6-flash-250615': 262_144,
  'doubao-1-5-pro-32k-250115': 131_072,
  'doubao-1-5-pro-32k-character-250715': 32_768,
  'doubao-1-5-lite-32k-250115': 32_768,
  'glm-5-3-flash-260828': 1_048_576,
  'glm-5-2-260617': 1_048_576,
  'glm-4-7-251222': 204_800,
  'deepseek-v4-1-flash-260910': 1_048_576,
  'deepseek-v4-pro-ga-260813': 1_048_576,
  'deepseek-v4-flash-ga-260731': 1_048_576,
  'deepseek-v4-pro-260425': 1_048_576,
  'deepseek-v4-flash-260425': 1_048_576,
  'agnes-3.0-flash': 524_288,
  'agnes-2.5-flash': 524_288,
  'agnes-2.5-pro': 1_048_576,
  'deepseek-v4.1-flash-1017': 1_048_576,
  'deepseek-v4-pro-0813': 1_048_576,
  'deepseek-v4-flash-0731': 1_048_576,
}

export function modelContextWindow(id: string) {
  const name = id.trim().toLowerCase().split('/').pop() || ''
  return Object.prototype.hasOwnProperty.call(modelWindows,name) ? modelWindows[name] : undefined
}
