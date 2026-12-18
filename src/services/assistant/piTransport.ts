import { agentServiceInstance, bindToolRecovery, removeOwnedExtractionRuns } from './runRecovery'
import { abortableDelay } from '@/services/ai/abort'
import { desktop, isDesktop } from '@/services/desktop'
import { AssistantTurnStopped } from './decision'
import { ModelRequestError } from './modelFailure'
import type { PiEvent, PiRunInput, PiToolResult } from './piProtocol'
export type ToolListing = { name: string; displayName: string; version: string; author: string; enabled: boolean; config: Record<string, unknown> }
const headers = { 'Content-Type': 'application/json', 'X-Juliu-Agent': '1' }
async function request(route: string, input?: unknown, signal?: AbortSignal) {
  const response = await fetch('/__juliu-agent' + route, { method: input === undefined ? 'GET' : 'POST', headers, ...(input === undefined ? {} : { body: JSON.stringify(input) }), signal })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    throw Error(body.error || 'Pi Agent 本机服务不可用，请重新启动Mesa')
  }
  return response
}
export async function listPiTools(): Promise<ToolListing[]> {
  if (isDesktop()) return desktop().piAgentTools()
  return (await (await request('/tools')).json()).tools
}
export async function configurePiTool(name: string, update: { enabled?: boolean; config?: Record<string, unknown> }) {
  if (isDesktop()) return desktop().piAgentConfigure({ name, update })
  await request('/tools/configure', { name, update })
}
export async function installPiTool(fileName: string, source: string) {
  if (isDesktop()) return desktop().piAgentInstall({ fileName, source })
  await request('/tools/install', { fileName, source })
}
export async function runPiAgent(input: PiRunInput, options: {
  signal?: AbortSignal
  onProgress?: (label: string) => void
  onUsage?: (event: Extract<PiEvent, { type: 'usage' }>) => void
  onTool?: (action: Record<string, unknown>, signal: AbortSignal) => Promise<string>
}) {
  const controller = new AbortController()
  const runInput = { ...input, requestId:input.requestId || crypto.randomUUID() }
  const handledCalls = new Set<string>()
  const journalKey = 'juliu:tool-results:' + runInput.requestId
  const readJournal = (): Record<string, {started?:boolean;action?:string;uncertain?:boolean;result?:PiToolResult}> => { try { return JSON.parse(sessionStorage.getItem(journalKey) || '{}') } catch { return {} } }
  const writeJournal = (callId:string, value:{started?:boolean;action?:string;uncertain?:boolean;result?:PiToolResult}) => { sessionStorage.setItem(journalKey,JSON.stringify({...readJournal(),[callId]:value})) }
  const resumableAction = (action:unknown) => ['canvas_query','skillOperator','conversationHistory','askUser','extract_cast'].includes(String(action))
  let uncertainMutation = Object.values(readJournal()).some(row => row.uncertain || row.started && !resumableAction(row.action))
  const abort = () => controller.abort(options.signal?.reason ?? new DOMException('已停止生成', 'AbortError'))
  options.signal?.throwIfAborted(); options.signal?.addEventListener('abort', abort, { once: true })
  let identity: { runId: string; token: string } | undefined, finished = false
  let text = '', model = input.model.model, usage: { input: number; output: number } | undefined
  const jobs = new Set<Promise<void>>()
  const toolControllers = new Map<string, AbortController>()
  const cancel = async () => {
    if (!identity || finished) return
    if (isDesktop()) await desktop().piAgentCancel(identity)
    else await request('/cancel', identity, AbortSignal.timeout(5000))
  }
  const deliver = async (callId: string, result: PiToolResult) => {
    if (!identity || controller.signal.aborted) return
    const payload = { ...identity, callId, result }
    if (isDesktop()) await desktop().piAgentToolResult(payload)
    else await request('/tool-result', payload, controller.signal)
  }
  const handle = (event: PiEvent) => {
    if (controller.signal.aborted) return
    if (event.type === 'started') identity = { runId: event.runId, token: event.token }
    if (event.type === 'progress') options.onProgress?.(event.message)
    if (event.type === 'usage') { usage = { input: event.input, output: event.output }; options.onUsage?.(event) }
    if (event.type === 'tool_cancel') toolControllers.get(event.callId)?.abort(new DOMException(event.message, 'TimeoutError'))
    if (event.type === 'tool') {
      if (handledCalls.has(event.callId)) return
      handledCalls.add(event.callId)
      const toolController = new AbortController(); toolControllers.set(event.callId, toolController)
      const signal = AbortSignal.any([controller.signal, toolController.signal])
      bindToolRecovery(signal,runInput.requestId + ':' + event.callId)
      const timeout = event.action.tool === 'askUser' ? undefined : setTimeout(() => toolController.abort(new DOMException('工具执行超时', 'TimeoutError')),
        ['nodeTools'].includes(String(event.action.tool)) || !['canvas_query', 'canvas_edit', 'skillOperator', 'memory'].includes(String(event.action.tool)) ? 30 * 60_000 : 120_000)
      const job = (async () => {
        try {
          if (!options.onTool) throw Error('当前文本任务没有开放工具')
          const previous = readJournal()[event.callId]
          if (previous?.result) { await deliver(event.callId,previous.result); return }
          const action = event.action.tool === 'nodeTools' ? event.action.operation : event.action.tool
          if ((uncertainMutation || previous?.started) && !resumableAction(action)) throw Error('页面刷新前该操作已开始，可能已提交外部请求。为避免重复执行，本轮不自动重发；请先查询实际项目结果，再由用户决定是否重试。')
          writeJournal(event.callId,{started:true,action:String(action)})
          const result = { success:true, content:await options.onTool(event.action, signal) }
          writeJournal(event.callId,{result})
          await deliver(event.callId,result)
          removeOwnedExtractionRuns(runInput.requestId + ':' + event.callId)
        } catch (error) {
          if (error instanceof AssistantTurnStopped) { controller.abort(error); return }
          const result = { success:false, content:error instanceof Error ? error.message : String(error) }
          const interrupted = readJournal()[event.callId]
          uncertainMutation ||= !!interrupted?.started && !resumableAction(interrupted.action)
          writeJournal(event.callId,{result,uncertain:uncertainMutation}); await deliver(event.callId,result)
        } finally { clearTimeout(timeout); toolControllers.delete(event.callId) }
      })()
      jobs.add(job); void job.catch(error => controller.abort(error)).finally(() => jobs.delete(job))
    }
    if (event.type === 'done') { finished = true; text = event.text; model = event.model }
    if (event.type === 'error') controller.abort(new ModelRequestError(event.message, event.code))
  }
  let removeListener = () => {}, reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  try {
    if (isDesktop()) {
      const requestId = crypto.randomUUID()
      await new Promise<void>((resolve, reject) => {
        const failed = () => reject(controller.signal.reason)
        controller.signal.addEventListener('abort', failed, { once: true })
        const unsubscribe = desktop().onPiAgentEvent(value => {
          if (value.requestId !== requestId) return
          handle(value.event)
          if (value.event.type === 'done') resolve()
        })
        removeListener = () => { unsubscribe(); controller.signal.removeEventListener('abort', failed) }
        void desktop().piAgentRun(requestId, input).then(started => {
          if (started.runId && started.token) {
            identity ??= {runId:started.runId,token:started.token}
            if (controller.signal.aborted) void cancel().catch(()=>undefined)
          }
        },reject)
      })
    } else {
      runInput.serviceInstance ??= await agentServiceInstance()
      let failures = 0
      while (!finished) {
        try {
          const response = await request('/run', runInput, controller.signal)
          if (!response.body) throw Error('Pi Agent 没有返回执行流')
          reader = response.body.getReader()
          const decoder = new TextDecoder(); let buffer = ''
          while (true) {
            controller.signal.throwIfAborted()
            const next = await reader.read()
            buffer += decoder.decode(next.value, { stream: !next.done })
            if (buffer.length > 16_000_000) throw Error('Agent 返回内容过长')
            let end: number
            while ((end = buffer.indexOf('\n')) >= 0) {
              const line = buffer.slice(0, end); buffer = buffer.slice(end + 1)
              if (line.trim()) handle(JSON.parse(line))
            }
            controller.signal.throwIfAborted()
            if (next.done) break
          }
          if (buffer.trim()) handle(JSON.parse(buffer))
          if (!finished) throw Error('API 执行连接中断')
        } catch (error) {
          controller.signal.throwIfAborted()
          if (!/fetch|network|connection|连接中断|terminated|stream/i.test(error instanceof Error ? error.message : String(error)) || ++failures > 5) throw error
          options.onProgress?.('连接暂时中断，正在重新连接原任务；不会重复提交模型请求…')
          await abortableDelay(Math.min(1000 * failures,5000),controller.signal)
        } finally { void reader?.cancel().catch(() => undefined) }
      }
    }
    controller.signal.throwIfAborted()
    if (!finished) throw Error('API 会话执行中断，请先查询实际项目状态后继续')
    return { content: text, model, tokenUsage: usage }
  } catch (error) {
    // Chromium may replace an intentional abort reason with BodyStreamBuffer was aborted.
    controller.signal.throwIfAborted()
    throw error
  } finally {
    removeListener(); options.signal?.removeEventListener('abort', abort)
    const explicitlyStopped = controller.signal.aborted
    controller.abort(); for (const item of toolControllers.values()) item.abort()
    if (explicitlyStopped) await cancel().catch(() => undefined)
    if (finished) sessionStorage.removeItem(journalKey)
    void reader?.cancel().catch(() => undefined)
  }
}
