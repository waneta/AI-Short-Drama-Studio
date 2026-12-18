import { WebAgentRuns } from './webRuns'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin } from 'vite'
import path from 'node:path'
import { getWebWorkspaceStore } from '../workspaces/web'
import { adoptLegacyAgent } from '../workspaces/agent'
import { readJson } from '../workspaces/files'
import { PiAgentRuntime } from './runtime'
const prefix = '/__juliu-agent'
function localRequest(req: IncomingMessage) {
  if (req.headers['x-juliu-agent'] !== '1' || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress || '')) return false
  try {
    const host = new URL('http://' + req.headers.host)
    return ['127.0.0.1', 'localhost', '[::1]'].includes(host.hostname) && (!req.headers.origin || new URL(req.headers.origin).origin === host.origin)
  } catch { return false }
}
const json = (res: ServerResponse, status: number, value: unknown) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value))
}
export function piAgentMiddleware(runtime: PiAgentRuntime) {
  const runs = new WebAgentRuns(runtime)
  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (!(req.url || '').startsWith(prefix + '/')) return next()
    if (!localRequest(req)) return json(res, 403, { error: '仅允许本机Mesa页面访问 Agent' })
    const route = (req.url || '').slice(prefix.length).split('?')[0]
    try {
      if (route === '/status' && req.method === 'GET') return json(res, 200, { instanceId:runs.instanceId })
      if (route === '/tools' && req.method === 'GET') return json(res, 200, { tools: await runtime.tools.list() })
      if (req.method !== 'POST') return json(res, 405, { error: '不支持的请求方式' })
      const chunks: Buffer[] = []; let bytes = 0
      for await (const chunk of req) {
        bytes += chunk.length
        if (bytes > 32 * 1024 * 1024) return json(res, 413, { error: 'Agent 请求过大' })
        chunks.push(Buffer.from(chunk))
      }
      const input = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (route === '/tools/configure') {
        await runtime.tools.configure(input.name, input.update)
        return json(res, 200, { tools: await runtime.tools.list() })
      }
      if (route === '/tools/install') {
        await runtime.tools.install(input.fileName, input.source)
        return json(res, 200, { tools: await runtime.tools.list() })
      }
      if (route === '/cancel') return json(res, 200, { accepted: runtime.cancel(input.runId, input.token) })
      if (route === '/tool-result') {
        const accepted = runtime.toolResult(input.runId, input.token, input.callId, input.result)
        if (accepted) runs.settle(input.runId, input.callId)
        return json(res, 200, { accepted })
      }
      if (route !== '/run') return json(res, 404, { error: '未知 Agent 接口' })
      // Legacy clients retain their original connection-bound behavior.
      if (!input.requestId) {
        const controller = new AbortController()
        res.once('close', () => controller.abort(new DOMException('Agent 连接已断开', 'AbortError')))
        res.writeHead(200, { 'Content-Type':'application/x-ndjson; charset=utf-8', 'Cache-Control':'no-store' }); res.flushHeaders()
        await runtime.run(input, event => { if (!res.destroyed) res.write(JSON.stringify(event) + '\n') }, controller.signal)
        if (!res.writableEnded) res.end()
        return
      }
      runs.stream(input, res)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!res.headersSent) json(res, 400, { error: message })
      else if (!res.writableEnded) res.end(JSON.stringify({ type: 'error', message }) + '\n')
    }
  }
}
export function piAgentBridge(options:{bundledTools?:string;pinnedTools?:{directory:string;settingsFile:string};extraWorkspace?:(input:any)=>Promise<string|undefined>}={}): Plugin {
  let runtime: PiAgentRuntime
  const setup = (server: any) => {
    runtime ??= new PiAgentRuntime({ root: process.env.JULIU_AGENT_DATA_DIR || path.resolve('data/juliu-agent-private'), bundledTools: options.bundledTools || path.resolve('build/tools'), pinnedTools: options.pinnedTools, resolveWorkspace:async input=>{
      const extra=await options.extraWorkspace?.(input);if(extra)return extra
      const store=getWebWorkspaceStore(),project=await store.project(input.projectId)
      if(!project||project.id!==input.projectId)throw Error('请先保存或打开有效项目，再启动助手')
      return store.serial.run(async()=>{
        const origin=await readJson<any>(path.join(project.folderPath!,'.agent','import.json'),null)
        await adoptLegacyAgent(project.folderPath!,process.env.JULIU_AGENT_DATA_DIR||path.resolve('data/juliu-agent-private'),origin?.clientId||input.clientId,origin?.sourceProjectId||input.projectId,!origin?.idsChanged)
        return project.folderPath!
      })
    } })
    server.middlewares.use(piAgentMiddleware(runtime))
    server.httpServer?.once('close', () => runtime.close())
  }
  return { name: 'juliu-pi-agent', configureServer: setup, configurePreviewServer: setup }
}
