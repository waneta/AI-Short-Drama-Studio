import http from 'node:http'
import https from 'node:https'
import { HttpsProxyAgent } from 'https-proxy-agent'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin } from 'vite'
import { isDashscopeUploadHost, isAlibabaResultUrl, isTokenPlanApiUrl, TOKEN_PLAN_ORIGIN, ARK_IMAGE_ORIGIN, isArkChatApiUrl, isArkImageApiUrl, OPENAI_IMAGE_ORIGIN, isOpenAIImageApiUrl } from '../src/services/ai/tokenPlanWebProxy'

/** Test-only overrides are passed in code; browser requests cannot change the upstream. */
export function tokenPlanWebProxy(options: { apiOrigin?: string; mediaOrigin?: string; arkOrigin?: string; openaiOrigin?: string } = {}): Plugin {
  // Reuse an explicitly configured host proxy for OpenAI only; never change system proxy settings.
  const openaiProxy = process.env.JULIU_OPENAI_IMAGE_PROXY ?? process.env.JULIU_CODEX_PROXY ?? process.env.HTTPS_PROXY ?? process.env.https_proxy
  const openaiAgent = openaiProxy && !options.openaiOrigin ? new HttpsProxyAgent(openaiProxy) : undefined
  const middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const raw = req.url || ''
    if (!/^(?:\/token-plan-(?:api(?:\/|$)|media(?:\?|$))|\/(?:ark-(?:chat|image)|openai-image)-api(?:\/|$))/.test(raw)) return next()
    const fail = (status: number, message: string) => {
      res.statusCode = status
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.end(JSON.stringify({ code: 'LocalTokenPlanProxy', message }))
    }
    // The local transport accepts this page's requests, not cross-site calls.
    if (req.headers.origin) {
      try {
        const origin = new URL(req.headers.origin)
        if (origin.host !== req.headers.host || origin.protocol !== 'http:') return fail(403, '本机转发拒绝跨站请求')
      } catch { return fail(403, '无效 Origin') }
    }
    let target: URL
    let media = false
    let ark = false
    let openai = false
    try {
      if (raw.startsWith('/openai-image-api/')) {
        openai = true
        target = new URL(raw.slice('/openai-image-api'.length), OPENAI_IMAGE_ORIGIN)
        if (!isOpenAIImageApiUrl(target)) return fail(403, '仅支持 OpenAI 官方生图接口')
        if (req.method !== 'POST') return fail(405, '生图接口仅支持POST')
      } else if (raw.startsWith('/ark-chat-api/')) {
        ark = true
        target = new URL(raw.slice('/ark-chat-api'.length), ARK_IMAGE_ORIGIN)
        if (!isArkChatApiUrl(target)) return fail(403, '仅支持火山方舟官方对话接口')
        if (req.method !== 'POST') return fail(405, '对话接口仅支持 POST')
      } else if (raw.startsWith('/ark-image-api/')) {
        ark = true
        target = new URL(raw.slice('/ark-image-api'.length), ARK_IMAGE_ORIGIN)
        if (!isArkImageApiUrl(target)) return fail(403, '仅支持火山方舟官方生图接口')
        if (req.method !== 'POST') return fail(405, '生图接口仅支持POST')
      } else if (raw.startsWith('/token-plan-api/')) {
        target = new URL(raw.slice('/token-plan-api'.length), TOKEN_PLAN_ORIGIN)
        if (!isTokenPlanApiUrl(target)) return fail(403, '仅支持已配置的 Token Plan 模型接口')
        const poll = target.pathname.startsWith('/api/v1/tasks/') || target.pathname === '/api/v1/uploads'
        if (req.method !== (poll ? 'GET' : 'POST')) return fail(405, '不支持此请求方法')
      } else {
        media = true
        const query = new URL(raw, 'http://localhost').searchParams
        target = new URL(query.get('url') || '')
        if (!isAlibabaResultUrl(target)) return fail(403, '仅允许阿里云 OSS 媒体下载地址')
        if (req.method !== 'GET' && req.method !== 'HEAD' && !(req.method === 'POST' && isDashscopeUploadHost(target))) return fail(405, '媒体只支持读取')
      }
    } catch { return fail(400, '无效的转发地址') }

    // Keep the original signed path/query when replacing the origin in an isolated test.
    const override = media ? options.mediaOrigin : openai ? options.openaiOrigin : ark ? options.arkOrigin : options.apiOrigin
    if (override) target = new URL(target.pathname + target.search, override)
    const headers: Record<string, string> = { Accept: media ? '*/*' : 'application/json' }
    if (media && req.method === 'POST') headers['Content-Type'] = String(req.headers['content-type'] || '')
    if (!media) {
      if (!ark && !openai && req.headers['x-dashscope-ossresourceresolve'] === 'enable') headers['X-DashScope-OssResourceResolve'] = 'enable'
      if (req.headers.authorization) headers.Authorization = req.headers.authorization
      if (req.headers['content-type']) headers['Content-Type'] = String(req.headers['content-type'])
      if (!ark && !openai && req.headers['x-dashscope-async']) headers['X-DashScope-Async'] = String(req.headers['x-dashscope-async'])
    }
    const request = target.protocol === 'https:' ? https.request : http.request
    const upstream = request(target, { method: req.method, headers, agent: openai ? openaiAgent : undefined }, response => {
      res.statusCode = response.statusCode || 502
      for (const name of ['content-type', 'content-length', 'cache-control']) {
        const value = response.headers[name]
        if (value !== undefined) res.setHeader(name, value)
      }
      response.on('error', () => res.destroy())
      response.pipe(res)
    })
    upstream.setTimeout(180_000, () => upstream.destroy(new Error('timeout')))
    upstream.on('error', error => {
      if (!res.headersSent) fail(502, `本机无法连接${media ? '阿里云媒体存储' : openai ? 'OpenAI 图片接口' : ark ? '火山方舟接口' : 'Token Plan 接口'}：${error.message}`)
      else res.destroy()
    })
    req.on('aborted', () => upstream.destroy())
    res.on('close', () => { if (!res.writableEnded) upstream.destroy() })
    req.pipe(upstream)
  }
  return {
    name: 'local-token-plan-transport',
    configureServer(server) { server.middlewares.use(middleware) },
    configurePreviewServer(server) { server.middlewares.use(middleware) }
  }
}
