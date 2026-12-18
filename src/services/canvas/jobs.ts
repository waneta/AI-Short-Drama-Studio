import { onCanvasActivity } from './canvasBridge'
import { beginOperation } from '@/services/taskActivity'
import { ref,computed } from 'vue'
import { throwIfAborted } from '@/services/ai/abort'
import { inheritRecoveryScope } from '@/services/assistant/runRecovery'

/** 正在生成的画布节点。各节点互不影响，可同时点。 */
const localNodeIds = ref<string[]>([])
const remoteJobs=ref<Record<string,{taskId:string;startedAt:number;progress?:string}>>({})
let cancelRemote:(id:string)=>Promise<void> = async()=>{}
export const runningNodeIds = computed(()=>[...new Set([...localNodeIds.value,...Object.keys(remoteJobs.value)])])
export function setRemoteNodeJobs(jobs:Record<string,{taskId:string;startedAt:number;progress?:string}>,cancel:(id:string)=>Promise<void>){remoteJobs.value=jobs;cancelRemote=cancel}

const runningNodeStarts = ref<Record<string, number>>({})
const localProgress = ref<Record<string,string>>({})
onCanvasActivity(event => {
  const next={...localProgress.value}
  if(event.kind==='done'||event.kind==='error') delete next[event.nodeId]
  else next[event.nodeId]=event.message||event.label
  localProgress.value=next
})
export function nodeJobProgress(id:string):string | undefined { return remoteJobs.value[id]?.progress || localProgress.value[id] }
const nodeControllers = new Map<string, AbortController>()
const cancellingNodeIds = ref<string[]>([])

export function canCancelNodeJob(id: string) {
  return isNodeRunning(id) && (nodeControllers.has(id) || !!remoteJobs.value[id])
}

export function isNodeCancelling(id: string) {
  return cancellingNodeIds.value.includes(id)
}

/** Keep the node locked until its provider has finished cancellation cleanup. */
export function cancelNodeJob(id: string): boolean {
  if(remoteJobs.value[id]) { void cancelRemote(remoteJobs.value[id].taskId);return true }
  const controller = nodeControllers.get(id)
  if (!controller || controller.signal.aborted) return false
  cancellingNodeIds.value = [...cancellingNodeIds.value, id]
  controller.abort(new DOMException('任务已取消', 'AbortError'))
  return true
}

/** Monotonic task start survives overlay remounts and progress label changes. */
export function nodeJobStartedAt(id: string): number | undefined {
  const start=remoteJobs.value[id]?.startedAt
  return start ? performance.now()-Math.max(0,Date.now()-start) : runningNodeStarts.value[id]
}

export function isNodeRunning(id: string) {
  return runningNodeIds.value.includes(id)
}

export async function withNodeJob<T>(
  id: string,
  fn: (signal: AbortSignal) => Promise<T>,
  parentSignal?: AbortSignal
): Promise<T> {
  if (runningNodeIds.value.includes(id)) {
    throw new Error('这个节点正在生成')
  }
  const finishOperation = beginOperation('画布生成与批量任务')
  const controller = new AbortController()
  inheritRecoveryScope(parentSignal,controller.signal)
  const abort = () => controller.abort(parentSignal?.reason)
  parentSignal?.addEventListener('abort', abort, { once: true })
  if (parentSignal?.aborted) abort()
  nodeControllers.set(id, controller)
  runningNodeStarts.value = { ...runningNodeStarts.value, [id]: performance.now() }
  localNodeIds.value = [...localNodeIds.value, id]
  try {
    throwIfAborted(controller.signal)
    return await fn(controller.signal)
  } finally {
    parentSignal?.removeEventListener('abort', abort)
    nodeControllers.delete(id)
    cancellingNodeIds.value = cancellingNodeIds.value.filter(x => x !== id)
    localNodeIds.value = localNodeIds.value.filter((x) => x !== id)
    const next = { ...runningNodeStarts.value }
    delete next[id]
    runningNodeStarts.value = next
    const progress = {...localProgress.value};delete progress[id];localProgress.value=progress
    finishOperation()
  }
}

/** Restore elapsed time after a refresh while retaining the overlay's monotonic clock. */
export function restoreNodeJobStart(id:string, startedAt:number) {
  runningNodeStarts.value = {...runningNodeStarts.value,[id]:performance.now() - Math.max(0,Date.now() - startedAt)}
}

/** AutoDL 出视频支持并发；批量出片按这个上限同时提交 */
export const VIDEO_GEN_CONCURRENCY = 8

export async function mapPool<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<void>
): Promise<void> {
  if (!items.length) return
  const finishBatch = beginOperation('批量任务')
  const queue = [...items]
  const n = Math.min(Math.max(1, limit), queue.length)
  try { await Promise.all(
    Array.from({ length: n }, async () => {
      while (queue.length) {
        const item = queue.shift()
        if (item === undefined) break
        try {
          await fn(item)
        } catch {
          /* 单个失败不影响其它 */
        }
      }
    })
  ) } finally { finishBatch() }
}
