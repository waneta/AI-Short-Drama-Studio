/** Server-side model transport. Never changes global proxy settings or TLS validation. */
import http from 'node:http'
import https from 'node:https'
import { execFileSync } from 'node:child_process'
import { Readable } from 'node:stream'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'
import { HttpsProxyAgent } from 'https-proxy-agent'
import { resolveHttpProxyUrlForTarget } from '@earendil-works/pi-ai/utils/node-http-proxy'

export interface SystemProxy { url: string; bypass?: string }
let systemCache: { expires: number; value?: SystemProxy } | undefined
function readGnomeProxy(): SystemProxy | undefined {
  if (process.platform !== 'linux') return undefined
  if (systemCache && systemCache.expires > Date.now()) return systemCache.value
  let value: SystemProxy | undefined
  try {
    const get = (schema: string, key: string) => execFileSync('gsettings', ['get', schema, key], { encoding: 'utf8', timeout: 500, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    const unquote = (s: string) => s.replace(/^'|'$/g, '')
    if (unquote(get('org.gnome.system.proxy', 'mode')) === 'manual') {
      let host = unquote(get('org.gnome.system.proxy.https', 'host'))
      let port = Number(get('org.gnome.system.proxy.https', 'port'))
      if (!host || !port) { host = unquote(get('org.gnome.system.proxy.http', 'host')); port = Number(get('org.gnome.system.proxy.http', 'port')) }
      if (host && Number.isInteger(port) && port > 0 && port <= 65535) {
        const bypass = [...get('org.gnome.system.proxy', 'ignore-hosts').matchAll(/'([^']*)'/g)].map(m => m[1]).join(',')
        value = { url: `http://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${port}`, bypass }
      }
    }
  } catch { /* Non-GNOME desktops use the explicit environment configuration. */ }
  systemCache = { expires: Date.now() + 30_000, value }
  return value
}

/** Explicit model proxy / standard env apply to any provider; desktop fallback only to official OpenAI. */
export function modelProxy(target: URL, env: NodeJS.ProcessEnv = process.env, system = readGnomeProxy): URL | undefined {
  // Local tools and test models must never be sent to an external proxy.
  if (['localhost', '127.0.0.1', '[::1]', '::1'].includes(target.hostname)) return undefined
  const explicit = env.JULIU_MODEL_PROXY ?? (target.hostname === 'api.openai.com' ? env.JULIU_OPENAI_PROXY ?? env.JULIU_CODEX_PROXY : undefined)
  if (explicit !== undefined) {
    if (!explicit.trim()) return undefined
    return resolveHttpProxyUrlForTarget(target, { ...env, http_proxy: explicit, https_proxy: explicit, all_proxy: explicit })
  }
  if ([env.http_proxy, env.HTTP_PROXY, env.https_proxy, env.HTTPS_PROXY, env.all_proxy, env.ALL_PROXY].some(Boolean)) return resolveHttpProxyUrlForTarget(target, Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined)) as Record<string, string>)
  if (target.hostname !== 'api.openai.com') return undefined
  const configured = system()
  if (!configured) return undefined
  return resolveHttpProxyUrlForTarget(target, { ...env, http_proxy: configured.url, https_proxy: configured.url, all_proxy: configured.url, no_proxy: [env.no_proxy || env.NO_PROXY, configured.bypass].filter(Boolean).join(',') })
}

export class ModelNetwork {
  private agents = new Map<string, HttpsProxyAgent<string>>()
  constructor(private resolveProxy: (url: URL) => URL | undefined = modelProxy) {}
  close() { for (const agent of this.agents.values()) agent.destroy(); this.agents.clear() }
  fetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init), target = new URL(request.url)
    const proxy = this.resolveProxy(target)
    if (!proxy) return fetch(request)
    request.signal.throwIfAborted()
    let agent = this.agents.get(proxy.href)
    if (!agent) { agent = new HttpsProxyAgent(proxy); this.agents.set(proxy.href, agent) }
    const body = request.body ? Buffer.from(await request.arrayBuffer()) : undefined
    return new Promise<Response>((resolve, reject) => {
      const headers = Object.fromEntries(request.headers)
      const send = target.protocol === 'https:' ? https.request : http.request
      const upstream = send(target, { method: request.method, headers, agent }, incoming => {
        const responseHeaders = new Headers()
        for (const [key, value] of Object.entries(incoming.headers)) {
          if (value !== undefined) responseHeaders.set(key, Array.isArray(value) ? value.join(', ') : value)
        }
        let stream: Readable = incoming
        const encoding = incoming.headers['content-encoding']
        const decompressor = encoding === 'gzip' ? createGunzip() : encoding === 'br' ? createBrotliDecompress() : encoding === 'deflate' ? createInflate() : undefined
        if (decompressor) {
          incoming.once('error', error => decompressor.destroy(error))
          stream = incoming.pipe(decompressor)
          responseHeaders.delete('content-encoding'); responseHeaders.delete('content-length')
        }
        const status = incoming.statusCode || 502
        const noBody = request.method === 'HEAD' || [204, 205, 304].includes(status)
        resolve(new Response(noBody ? null : Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status, statusText: incoming.statusMessage, headers: responseHeaders }))
        if (noBody) incoming.resume()
      })
      const abort = () => upstream.destroy(request.signal.reason instanceof Error ? request.signal.reason : new DOMException('模型请求已取消', 'AbortError'))
      upstream.once('error', reject)
      upstream.once('close', () => request.signal.removeEventListener('abort', abort))
      request.signal.addEventListener('abort', abort, { once: true })
      if (request.signal.aborted) abort()
      else upstream.end(body)
    })
  }
}
