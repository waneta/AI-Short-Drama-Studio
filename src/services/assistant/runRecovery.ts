import type { LLMRequest } from '@/services/ai/client'
import { inheritWorkflowScope } from './workflowScope'

/** No credentials are persisted. This identity distinguishes browser refresh from server restart. */
export async function agentServiceInstance(): Promise<string> {
  const response = await fetch('/__juliu-agent/status', { headers:{ 'X-Juliu-Agent':'1' }, signal:AbortSignal.timeout(8000) })
  if (!response.ok) throw Error('无法连接本机任务服务，请检查Mesa服务后刷新页面')
  const data = await response.json()
  if (typeof data.instanceId !== 'string') throw Error('本机任务服务尚未支持恢复，请重启Mesa服务')
  return data.instanceId
}
export interface ExtractRun {
  id: string; projectId: string; nodeId: string; group?: boolean; stage?: 'subjects'|'scenes'|'shots'; model?: string
  serviceInstance: string; endpoint: string; startedAt: number; input?: Record<string, unknown>; progress?: string; owner?: string; done?: boolean; result?: unknown
}
const key = 'juliu:extract-recovery:v1'
export function extractionRuns(): ExtractRun[] {
  try { const rows = JSON.parse(sessionStorage.getItem(key) || '[]'); return Array.isArray(rows) ? rows : [] } catch { return [] }
}
export function saveExtractionRun(run: ExtractRun) {
  const rows = extractionRuns().filter(r => r.id !== run.id); rows.push(run)
  sessionStorage.setItem(key, JSON.stringify(rows))
}
export function removeExtractionRun(id: string) { sessionStorage.setItem(key, JSON.stringify(extractionRuns().filter(r => r.id !== id))) }
const scopes = new WeakMap<AbortSignal, ExtractRun>()
export function extractionRun(signal?: AbortSignal) { return signal && scopes.get(signal) }
const guards = new WeakMap<AbortSignal,() => void>()
export function bindExtractionRun(signal: AbortSignal, run: ExtractRun, guard?:() => void) { scopes.set(signal, run); if (guard) guards.set(signal,guard) }
export function extractionInput<T extends object>(signal: AbortSignal | undefined, input: T): T {
  const run = signal && scopes.get(signal)
  if (!run) return input
  if (run.input && 'content' in input && run.input.content !== input.content) throw Error('剧本已变化，原提炼任务已中断；保留当前修改，请确认后重新提炼。')
  if (!run.input) { run.input = JSON.parse(JSON.stringify(input)); saveExtractionRun(run) }
  return { ...input, ...run.input }
}
export async function recoveredTextRequest(req: LLMRequest, model: string) {
  const run = req.signal && scopes.get(req.signal)
  if (!run) return {}
  if (req.signal) guards.get(req.signal)?.()
  const bytes = new TextEncoder().encode(JSON.stringify({ messages:req.messages, model, maxTokens:req.maxTokens, jsonMode:req.jsonMode, temperature:req.temperature }))
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2,'0')).join('')
  return { requestId:run.id + ':' + hash, serviceInstance:run.serviceInstance }
}

const toolOwners = new WeakMap<AbortSignal,string>()
export function bindToolRecovery(signal:AbortSignal, owner:string) { toolOwners.set(signal,owner) }
export function toolRecoveryOwner(signal?:AbortSignal) { return signal && toolOwners.get(signal) }
export function inheritRecoveryScope(parent:AbortSignal|undefined,child:AbortSignal) {
  inheritWorkflowScope(parent,child)
  if (!parent) return
  const run = scopes.get(parent); if (run) scopes.set(child,run)
  const guard = guards.get(parent); if (guard) guards.set(child,guard)
  const owner = toolOwners.get(parent); if (owner) toolOwners.set(child,owner)
}
export function removeOwnedExtractionRuns(owner:string) { for (const run of extractionRuns()) if (run.owner === owner) removeExtractionRun(run.id) }
