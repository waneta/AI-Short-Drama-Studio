import { executorWorker } from '@/services/executor/protocol'
import { useProjectStore, useSettingsStore } from '@/stores'
import { isDesktop } from '@/services/desktop'
import { getAIMode } from '@/services/ai/client'
import { chatEndpointId } from '@/services/ai/runtime'
import { agentServiceInstance, bindExtractionRun, toolRecoveryOwner, extractionRuns, removeExtractionRun, saveExtractionRun, type ExtractRun } from '@/services/assistant/runRecovery'
import { withNodeJob, restoreNodeJobStart } from './jobs'

const active = new Map<string, Promise<unknown>>()
export async function withRecoverableExtraction<T>(nodeId: string, params: Pick<ExtractRun,'stage'|'model'|'group'>, fn: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
  const p = useProjectStore().current
  if (executorWorker() || !p || isDesktop() || getAIMode() !== 'real' || useSettingsStore().config.assistantEngine === 'codex') return withNodeJob(nodeId, fn, signal)
  const owner = toolRecoveryOwner(signal)
  const key = p.id + '/' + nodeId
  if (active.has(key)) return active.get(key) as Promise<T>
  const promise = withNodeJob(nodeId, async jobSignal => {
    let record = extractionRuns().find(r => r.projectId === p.id && r.nodeId === nodeId)
    if (record?.done) {
      if (owner && record.owner === owner) return record.result as T
      removeExtractionRun(record.id); record = undefined
    }
    try {
      const serviceInstance = await agentServiceInstance(), endpoint = await chatEndpointId() || ''
      if (record && (record.serviceInstance !== serviceInstance || record.endpoint !== endpoint)) throw Error('原提炼任务因本机服务重启或模型接入变化而中断；已保存结果保留，请确认后重新点击提炼。')
      if (record && (record.stage !== params.stage || !!record.group !== !!params.group)) throw Error('这个节点有尚未完成的提炼任务，请等待恢复或先停止。')
      record ??= { ...params, owner, id:crypto.randomUUID(), projectId:p.id, nodeId, serviceInstance, endpoint, startedAt:Date.now() }
      saveExtractionRun(record); bindExtractionRun(jobSignal, record, () => { if (useProjectStore().current?.id !== p.id) throw Error('项目已切换，旧提炼任务已停止；未向新项目提交后续请求') }); restoreNodeJobStart(nodeId,record.startedAt)
      if (useProjectStore().current?.id !== p.id) throw Error('项目已切换，旧提炼任务未重新提交')
      const result = await fn(jobSignal)
      if (owner) { record.done = true; record.result = result; saveExtractionRun(record) }
      return result
    } catch (error) {
      const store = useProjectStore()
      if (store.current?.id === p.id) {
        const node = store.current.canvas?.nodes.find(n => n.id === nodeId)
        if (node) { node.status = 'failed'; node.error = error instanceof Error ? error.message : String(error); await store.save() }
      }
      throw error
    } finally { if (record && !(record.owner && record.done)) removeExtractionRun(record.id) }
  }, signal)
  active.set(key, promise)
  try { return await promise } finally { active.delete(key) }
}
export function savedExtractions(projectId: string) { return extractionRuns().filter(r => r.projectId === projectId && !r.owner && !r.done) }
