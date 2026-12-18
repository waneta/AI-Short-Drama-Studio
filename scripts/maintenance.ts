import { randomUUID } from 'node:crypto'
import type { Plugin, ViteDevServer } from 'vite'
import type { IncomingMessage } from 'node:http'

interface Client { busy: number; ready: boolean; seen: number; closed?: boolean }
interface State {
  version: string; pending: boolean; draining: boolean; applying: boolean; error: string
  revision: number; clients: Map<string, Client>; holds: Set<symbol>
}
// Vite rebundles config dependencies on restart. Keep the barrier shared across those bundles.
const key = Symbol.for('juliu.maintenance.v1')
const globals = globalThis as typeof globalThis & { [key: symbol]: State }
const state = globals[key] ??= { version: randomUUID(), pending: false, draining: false,
  applying: false, error: '', revision: 0, clients: new Map(), holds: new Set() }

/** Detached model calls must hold the barrier even when their browser has disconnected. */
export function holdServerTask() {
  const token = Symbol(); state.holds.add(token)
  return () => { state.holds.delete(token) }
}
function localRequest(req: IncomingMessage) {
  if (req.headers['x-juliu-maintenance'] !== '1' || !['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress || '')) return false
  try {
    const host = new URL('http://' + req.headers.host)
    return ['localhost','127.0.0.1','[::1]'].includes(host.hostname) && (!req.headers.origin || new URL(req.headers.origin).origin === host.origin)
  } catch { return false }
}
function blocksUpdate(route: string, method?: string) {
  if (route.startsWith('/__juliu-')) {
    // Workspace previews and task/status polling are safe to retry after a restart.
    if (method === 'GET' || method === 'HEAD') {
      if (route.startsWith('/__juliu-workspace/')) return false
      if (/^\/__juliu-tasks\/(?:status|list|task|by-request|blob)$/.test(route)) return false
      if (/^\/__juliu-(?:codex\/(?:health|status|config|cli-provider)|agent\/(?:status|tools))$/.test(route)) return false
    }
    return method !== 'OPTIONS'
  }
  return /^\/(?:autodl-|comfy-|token-plan|volc-tts|openai-image-api|ark-chat-api|ark-image-api)/.test(route)
}
function snapshot() {
  // Idle closed pages can expire. A missing busy page is never assumed to have finished.
  for (const [id, client] of state.clients) if (!client.busy && Date.now() - client.seen > 90_000) state.clients.delete(id)
  return { version: state.version, pending: state.pending, draining: state.draining,
    applying: state.applying, error: state.error,
    busyPages: [...state.clients.values()].filter(c => c.busy > 0).length,
    disconnected: [...state.clients.values()].filter(c => c.busy > 0 && Date.now() - c.seen > 30_000).length,
    backendBusy: state.holds.size }
}
export function maintenanceBridge(): Plugin {
  return {
    name: 'juliu-safe-development-updates',
    configureServer(server: ViteDevServer) {
      const restart = server.restart.bind(server)
      const markPending = () => { state.pending = true; state.revision++; state.error = '' }
      // Vite's beforeUpdate notification is not cancellable. Suppress updates on the server.
      const send = server.ws.send.bind(server.ws)
      server.ws.send = ((...args: any[]) => {
        const message = args[0]
        if (message && typeof message === 'object' && ['update','full-reload'].includes(message.type)) { markPending(); return }
        return (send as any)(...args)
      }) as typeof server.ws.send
      server.restart = async () => {
        if (!state.clients.size && !state.holds.size && !state.pending) return restart()
        markPending()
      }
      let ticking = false
      const timer = setInterval(async () => {
        if (ticking || !state.pending || !state.draining || state.applying) return
        snapshot()
        if (state.holds.size || [...state.clients.values()].some(c => c.busy || !c.ready)) return
        ticking = true; state.applying = true
        const revision = state.revision, oldMiddlewares = server.middlewares.stack
        try {
          await restart()
          // Vite logs config errors instead of rejecting restart(). Detect that case explicitly.
          if (server.middlewares.stack === oldMiddlewares) throw Error('新代码未能启动，请修复终端中的编译错误后重试')
          state.version = randomUUID(); state.pending = state.revision !== revision
          state.draining = false; state.error = ''
          for (const client of state.clients.values()) client.ready = false
        } catch (error) {
          state.error = error instanceof Error ? error.message : String(error)
          state.draining = false
        } finally { state.applying = false; ticking = false }
      }, 250)
      timer.unref()
      server.httpServer?.once('close', () => clearInterval(timer))
      server.middlewares.use(async (req, res, next) => {
        const route = (req.url || '').split('?')[0]
        if (!route.startsWith('/__juliu-maintenance/')) {
          // Preserve proxy requests and disk writes, in addition to detached model calls.
          if (blocksUpdate(route, req.method)) {
            const release = holdServerTask(); res.once('finish', release); res.once('close', release)
          }
          return next()
        }
        const json = (status: number, value: unknown) => { res.writeHead(status, { 'Content-Type':'application/json', 'Cache-Control':'no-store' }); res.end(JSON.stringify(value)) }
        if (!localRequest(req)) return json(403, {error:'仅允许本机Mesa页面管理更新'})
        if (route === '/__juliu-maintenance/status' && req.method === 'GET') return json(200,snapshot())
        if (req.method !== 'POST') return json(405, {error:'请使用 POST'})
        try {
          const chunks: Buffer[] = []; let bytes = 0
          for await (const chunk of req) { bytes += chunk.length; if (bytes > 4096) return json(413,{error:'请求过大'}); chunks.push(Buffer.from(chunk)) }
          const input = JSON.parse(Buffer.concat(chunks).toString())
          if (typeof input.id !== 'string' || !/^[\w-]{1,100}$/.test(input.id)) return json(400,{error:'无效页面标识'})
          if (route.endsWith('/heartbeat')) {
            const busy = Math.max(0, Math.min(10000, Number(input.busy) || 0))
            if (typeof input.replaces === 'string' && state.clients.get(input.replaces)?.closed) state.clients.delete(input.replaces)
            state.clients.set(input.id, {busy, ready:!busy && input.ready === true, seen:Date.now()})
          } else if (route.endsWith('/leave')) {
            const client = state.clients.get(input.id)
            if (client && !client.busy) state.clients.delete(input.id)
            else if (client) client.closed = true
          } else if (route.endsWith('/apply')) {
            if (state.pending && !state.draining) {
              state.draining = true; state.error = ''
              server.ws.send('juliu:sync-update', {})
            }
          } else if (route.endsWith('/cancel')) {
            if (!state.applying) {
              state.draining = false
              for (const client of state.clients.values()) client.ready = false
              server.ws.send('juliu:sync-update', {})
            }
          } else return json(404,{error:'未知更新接口'})
          return json(200,snapshot())
        } catch { return json(400,{error:'无效更新请求'}) }
      })
    }
  }
}
