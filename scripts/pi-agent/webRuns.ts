import { holdServerTask } from '../maintenance'
import { randomUUID } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import type { PiEvent, PiRunInput } from '../../src/services/assistant/piProtocol'
import { PiAgentRuntime, validateRun } from './runtime'

type Event = PiEvent & { sequence: number }
interface Run {
  key: string; events: Event[]; pending: Set<string>; subscribers: Set<ServerResponse>
  finished: boolean; updatedAt: number; bytes: number
}

/** A browser connection observes a task; closing the connection does not cancel that task. */
export class WebAgentRuns {
  readonly instanceId = randomUUID()
  private runs = new Map<string, Run>()
  private expired = new Set<string>()
  constructor(private runtime: PiAgentRuntime) {}
  private key(input: PiRunInput) { return JSON.stringify([input.clientId, input.projectId, input.requestId]) }
  start(input: PiRunInput): Run {
    validateRun(input)
    if (!input.requestId || !/^[\w:.-]{1,200}$/.test(input.requestId)) throw Error('缺少有效任务请求标识')
    const key = this.key(input), existing = this.runs.get(key)
    if (existing) return existing
    if (this.expired.has(key)) throw Error('原任务的重连记录已过期；已保存结果保留，请确认后手动重试。')
    // Keep completed results for reconnects, with bounded local memory. Never evict live tasks.
    for (const [id, run] of this.runs) if (run.finished && Date.now() - run.updatedAt > 24 * 3600_000) { this.expired.add(id); this.runs.delete(id) }
    if (this.runs.size >= 200) {
      const oldest = [...this.runs].find(([,run]) => run.finished)
      if (!oldest) throw Error('本机任务繁忙，请稍后重试')
      this.expired.add(oldest[0]); this.runs.delete(oldest[0])
    }
    const run: Run = { key, events: [], pending: new Set(), subscribers: new Set(), finished: false, updatedAt: Date.now(), bytes: 0 }
    this.runs.set(key, run)
    const emit = (value: PiEvent) => {
      const event = { ...value, sequence: run.events.length + 1 }
      run.events.push(event); run.updatedAt = Date.now(); run.bytes += JSON.stringify(event).length
      if (event.type === 'tool') run.pending.add(event.callId)
      if (event.type === 'tool_cancel') run.pending.delete(event.callId)
      for (const res of run.subscribers) if (!res.destroyed && !res.writableEnded) res.write(JSON.stringify(event) + '\n')
    }
    const release = holdServerTask()
    void this.runtime.run(input, emit).catch(error => emit({ type:'error', message:error instanceof Error ? error.message : String(error) })).finally(() => {
      run.finished = true; run.updatedAt = Date.now()
      for (const res of run.subscribers) if (!res.writableEnded) res.end()
      run.subscribers.clear(); release()
    })
    return run
  }
  settle(runId: string, callId: string) {
    for (const run of this.runs.values()) if (run.events.some(e => e.type === 'started' && e.runId === runId)) run.pending.delete(callId)
  }
  stream(input: PiRunInput, res: ServerResponse) {
    if (input.serviceInstance && input.serviceInstance !== this.instanceId) throw Error('本机服务已重启，原任务已中断；已保存结果保留，请确认后手动重试。')
    const run = this.start(input)
    res.writeHead(200, { 'Content-Type':'application/x-ndjson; charset=utf-8', 'Cache-Control':'no-store', 'X-Accel-Buffering':'no' }); res.flushHeaders()
    for (const event of run.events) {
      // Completed mutations must never be replayed when reconnecting the model stream.
      if (event.type === 'tool' && !run.pending.has(event.callId)) continue
      res.write(JSON.stringify(event) + '\n')
    }
    if (run.finished) { res.end(); return }
    run.subscribers.add(res)
    const heartbeat = setInterval(() => { if (!res.destroyed) res.write('\n') }, 15_000)
    res.once('close', () => { clearInterval(heartbeat); run.subscribers.delete(res) })
  }
}
