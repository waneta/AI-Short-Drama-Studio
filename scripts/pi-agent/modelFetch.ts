/** Negotiate explicit OpenAI-compatible parameter errors without replaying tools. */
interface Compatibility { tokenKey: 'max_tokens' | 'max_completion_tokens'; omitTemperature: boolean }

/** Modern OpenAI reasoning models need Responses for function tools with thinking. */
export function modelApi(baseUrl: string, model: string): 'openai-responses' | 'openai-completions' {
  return new URL(baseUrl).hostname === 'api.openai.com' || /^gpt-(?:5|6)(?:[.-]|$)/i.test(model)
    ? 'openai-responses' : 'openai-completions'
}
export function compatibleModelFetch(cache: Map<string, Compatibility>, key: string, transport: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init)
    if (request.method !== 'POST') return transport(request)
    const responses = new URL(request.url).pathname.endsWith('/responses')
    const body = JSON.parse(await request.clone().text()) as Record<string, unknown>
    const known = cache.get(key)
    if (known) {
      if (!responses) {
        const limit = body.max_completion_tokens ?? body.max_tokens
        delete body.max_tokens; delete body.max_completion_tokens
        if (limit !== undefined) body[known.tokenKey] = limit
      }
      if (known.omitTemperature) delete body.temperature
    }
    const changed = new Set<string>()
    while (true) {
      const response = await transport(new Request(request, {body:JSON.stringify(body)}))
      if (response.ok) {
        cache.set(key,{tokenKey:body.max_tokens !== undefined ? 'max_tokens':'max_completion_tokens',omitTemperature:known?.omitTemperature === true || changed.has('temperature')})
        return response
      }
      if (response.status !== 400) return response
      const detail = await response.clone().text()
      let error: {param?:string;code?:string;message?:string} = {}
      try { const data = JSON.parse(detail); error = data.error || data } catch { /* Plain-text compatible providers. */ }
      const message = error.message || detail
      if (!/unsupported_parameter|unsupported_value/.test(error.code || '') && !/unsupported|not supported|does not support/i.test(message)) return response
      const rejects = (name: string) => error.param ? error.param === name : new RegExp('\\b'+name+'\\b').test(message)
      let adapted = false
      for (const [from,to] of [['max_tokens','max_completion_tokens'],['max_completion_tokens','max_tokens']]) {
        if (!responses && !changed.has('token_limit') && body[from] !== undefined && rejects(from) && new RegExp('\\b'+to+'\\b').test(message)) {
          body[to] = body[from]; delete body[from]; changed.add('token_limit'); adapted = true; break
        }
      }
      if (!adapted && !changed.has('temperature') && body.temperature !== undefined && rejects('temperature')) {
        delete body.temperature; changed.add('temperature'); adapted = true
      }
      if (!adapted) return response
      await response.body?.cancel()
      request.signal.throwIfAborted()
    }
  }
}
