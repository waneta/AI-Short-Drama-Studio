import { workerStep } from '@/services/executor/workerRuntime'
import { beginOperation } from '@/services/taskActivity'
import { useAssetsStore, useProjectStore } from '@/stores'
import type { GenerationRecord, Project } from '@/types'
import type { ResourceInputSnapshot, ResourceOutputs, ResourceTarget, ResourceVersion } from '@/types/resourceVersion'
import { activeResourceRuns, adoptResourceVersion, allResourceTargets, ensureResourceHistory, outputIds, resourceExists, resourceId, resourceInputProject, resourceKey, resourceOutputs, sameOutputs } from './resourceVersions'
import { resourceInputSnapshot } from './resourceInputs'
import { friendlyAiError, isAbortError, isTimeoutAbort } from '@/services/ai/abort'

interface ResourceRun {
  id: string
  projectId: string
  target: ResourceTarget
  input: ResourceInputSnapshot
  revision: number
  hadOutput: boolean
}
const runs = new Map<string, ResourceRun>()
const runKey = (projectId: string, target: ResourceTarget) => `${projectId}/${resourceKey(target)}`
export function resourceRunInput(projectId: string, target: ResourceTarget) { return runs.get(runKey(projectId, target))?.input }
/** Refresh after automatically supplying missing prerequisites, before reading input media. */
export function captureResourceRunInput(project: Project, target: ResourceTarget) {
  const run = runs.get(runKey(project.id, target))
  if (run) {
    run.input = resourceInputSnapshot(project, target)
    const entry = useProjectStore().current?.id === project.id && useProjectStore().current?.resourceHistories?.[resourceKey(target)]?.attempts.find(a => a.id === run.id)
    if (entry) entry.input = JSON.parse(JSON.stringify(run.input))
  }
}
async function withResourceRunLocal<T>(target: ResourceTarget, signal: AbortSignal | undefined, generate: () => Promise<T>): Promise<T> {
  const store = useProjectStore(), p = store.current
  if (!p) throw new Error('没有打开的项目')
  const key = runKey(p.id, target)
  if (runs.has(key)) throw new Error('这个节点正在生成，请等待完成')
  const history = ensureResourceHistory(p, target)
  const run: ResourceRun = { id: resourceId(), projectId: p.id, target, input: resourceInputSnapshot(p, target), revision: history.revision, hadOutput: outputIds(resourceOutputs(p, target)).length > 0 }
  const finishOperation = beginOperation('图片、视频、音频与合成')
  runs.set(key, run)
  activeResourceRuns.add(key)
  try {
    await store.mutateResourceProject(p.id, latest => { ensureResourceHistory(latest, target).attempts.push({ id: run.id, createdAt: Date.now(), status: 'pending', input: JSON.parse(JSON.stringify(run.input)) }) })
    if (store.current?.id !== p.id) throw new Error('已切换项目，请重新生成')
    signal?.throwIfAborted()
    const result = await generate()
    await store.mutateResourceProject(p.id, latest => {
      const entry = ensureResourceHistory(latest, target).attempts.find(a => a.id === run.id)
      if (entry) { entry.status = 'success'; entry.finishedAt = Date.now() }
    })
    return result
  } catch (error) {
    await store.mutateResourceProject(p.id, latest => {
      const entry = ensureResourceHistory(latest, target).attempts.find(a => a.id === run.id)
      if (entry) { entry.status = !isTimeoutAbort(error, signal) && (signal?.aborted || isAbortError(error)) ? 'cancelled' : 'failed'; entry.finishedAt = Date.now(); entry.error = friendlyAiError(error).slice(0, 4000) }
    }).catch(() => undefined)
    throw error
  } finally { runs.delete(key); activeResourceRuns.delete(key); finishOperation() }
}
/** A completed result is a candidate. Only the first result on an unchanged empty target auto-adopts. */
export async function publishGeneratedResource(projectId: string, target: ResourceTarget, outputs: ResourceOutputs, incomplete = false) {
  const run = runs.get(runKey(projectId, target)), assets = useAssetsStore()
  const input = run?.input
  let published: ResourceVersion | undefined
  await useProjectStore().mutateResourceProject(projectId, p => {
    const history = ensureResourceHistory(p, target)
    const duplicate = history.versions.find(v => v.runId === run?.id && sameOutputs(v.outputs, outputs))
    if (duplicate) { published = duplicate; return }
    const generation: Record<string, GenerationRecord> = Object.fromEntries(outputIds(outputs).flatMap(id => { const record = assets.getMeta(id)?.generation; const exact = record && !record.parametersUnknown && record.kind === 'image' && !record.promptReferences && input ? { ...record, promptReferences: input.references.map((ref, index) => ({ assetId: ref.assetId, kind: 'image', number: index + 1 })) } : record; return exact ? [[id, JSON.parse(JSON.stringify(exact))]] : [] }))
    // Prompt history may have recorded this output just before publication. Enrich that
    // projected row instead of creating a second version for the same original file.
    const projected = history.versions.find(v => v.source === 'legacy' && sameOutputs(v.outputs, outputs))
    const version: ResourceVersion = { ...projected, id: projected?.id || resourceId(), createdAt: Date.now(), source: 'generated', outputs: { ...outputs }, runId: run?.id, input: input && JSON.parse(JSON.stringify(input)), generation, incomplete }
    const records = Object.values(generation)
    if (version.input && records.length && records.every(g => g.promptReferences && !g.parametersUnknown)) {
      const snapshot = resourceInputProject(p, target)
      const ids = [...new Set(records.flatMap(g => g.promptReferences!.map(ref => ref.assetId)))]
      version.input.references = ids.map(assetId => {
        const captured = input?.references.find(ref => ref.assetId === assetId)
        if (captured) return { ...captured }
        for (const source of allResourceTargets(snapshot)) for (const [slot, id] of Object.entries(resourceOutputs(snapshot, source))) {
          if (id === assetId) return { assetId, sourceKey: resourceKey(source), slot: slot as 'output' | 'first' | 'last', label: `${source.type} · ${source.id}` }
        }
        return { assetId, sourceKey: `asset:${assetId}`, slot: 'output' as const, label: '当次参考' }
      })
    }
    if (projected) history.versions.splice(history.versions.indexOf(projected), 1, version)
    else history.versions.push(version)
    published = version
    if (!incomplete && run && !run.hadOutput && history.revision === run.revision && !outputIds(resourceOutputs(p, target)).length && resourceExists(p, target) && resourceInputSnapshot(p, target).state === run.input.state) {
      adoptResourceVersion(p, target, version.id)
    }
  })
  return published!
}
export async function adoptResult(projectId: string, target: ResourceTarget, versionId: string) {
  const store = useProjectStore(), p = store.current
  if (p?.id !== projectId) throw new Error('项目已切换，请重新选择')
  const version = ensureResourceHistory(p, target).versions.find(v => v.id === versionId)
  if (!version) throw new Error('找不到结果版本')
  const ids = outputIds(version.outputs)
  for (const id of ids) if (!(await useAssetsStore().getBlob(id))) throw new Error('原文件缺失，无法采用此版')
  if (store.current?.id !== projectId) throw new Error('项目已切换')
  await store.mutateResourceProject(projectId, latest => adoptResourceVersion(latest, target, versionId))
}

export async function withResourceRun<T>(target: ResourceTarget,signal:AbortSignal|undefined,generate:()=>Promise<T>):Promise<T> {
  const p=useProjectStore().current
  return workerStep('resource',{target,input:p && resourceInputSnapshot(p,target).state},() => withResourceRunLocal(target,signal,generate))
}
