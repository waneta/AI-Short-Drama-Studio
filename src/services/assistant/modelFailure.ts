/** Provider error bodies may echo a credential. Clean them before streaming
 * or journaling failures. Never interpolate the secret as a regular expression. */
export function publicModelError(message:string, key?:string) {
  const literal=key?.trim()
  const clean=literal?message.split(literal).join('[已隐藏]'):message
  return clean.replace(/\bBearer\s+(?!\[已隐藏\])[^\s"',;)}\]]+/gi,'Bearer [已隐藏]')
}

/** Shared by the local runtime and browser; never imports Node or stores. */
export type ModelFailureCode = 'length' | 'overloaded' | 'timeout' | 'network' | 'provider'
export function modelFailureCode(message: string): ModelFailureCode | undefined {
  if (/长度上限|输出.*(?:上限|截断)|truncated response|finish_reason.{0,8}length/i.test(message)) return 'length'
  if (/overload|service unavailable|rate.?limit|too many requests|\b(?:429|502|503|529)\b|过载|限流/i.test(message)) return 'overloaded'
  if (/timed?\s*out|timeout|超时|超过.{0,15}秒|\b504\b/i.test(message)) return 'timeout'
  if (/fetch failed|failed to fetch|ECONN|socket|network|网络|连接中断/i.test(message)) return 'network'
  return undefined
}
export class ModelRequestError extends Error {
  constructor(message: string, readonly code: ModelFailureCode = modelFailureCode(message) || 'provider') {
    super(message); this.name = 'ModelRequestError'
  }
}
export function productionFailureHint(code: ModelFailureCode) {
  if (code === 'length') return '模型输出达到上限。已停止本轮自动重写；可分集生成，或直接保存对话中已确认的完整剧本。'
  if (code === 'overloaded') return '模型服务当前过载或限流。已停止本轮自动重试，请稍后重试失败步骤。'
  if (code === 'timeout') return '模型请求超时。已停止本轮自动重试，可缩小本次范围后重试失败步骤。'
  return '模型服务请求失败。已停止本轮自动重试，请检查模型服务后重试失败步骤。'
}
