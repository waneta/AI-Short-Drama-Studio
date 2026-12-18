import type { Asset, Project } from '@/types'
import type { ResourceTarget, ResourceVersion } from '@/types/resourceVersion'
import { useAssetsStore, useProjectStore } from '@/stores'
import { listProjects, listLibraryAssets, listProjectAssetMetadata } from '@/services/storage'
import { allResourceTargets, ensureResourceHistory, outputIds, resourceHistory, resourceKey } from './resourceVersions'

/** Historical membership is soft; live references, retained-result inputs and favorites are hard. */
export function protectedResourceAssets(projects: Project[], assets: Asset[], deleting?: { versions: Set<string>; assets: Set<string> }): Set<string> {
  const protectedIds = new Set<string>()
  const scan = (value: unknown) => {
    if (typeof value === 'string') protectedIds.add(value)
    else if (Array.isArray(value)) value.forEach(scan)
    else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) {
      if (!['promptHistories', 'resourceHistories', 'outputAssetIds', 'assetOrganization'].includes(key) && !key.endsWith('HistoryIds')) scan(item)
    }
  }
  for (const p of projects) {
    scan(p)
    for (const entry of Object.values(p.assetOrganization?.entries || {})) if (entry.saved) {
      for (const [id, other] of Object.entries(p.assetOrganization?.entries || {})) if (other === entry) protectedIds.add(id)
    }
    for (const target of allResourceTargets(p)) {
      const history = resourceHistory(p, target)
      for (const version of history.versions) {
        const removed = deleting?.versions.has(`${p.id}/${resourceKey(target)}/${version.id}`)
        if (removed) continue
        const remaining = outputIds(version.outputs).filter(id => !version.cleanedAssetIds?.includes(id))
        if (version.favorite || deleting) remaining.forEach(id => protectedIds.add(id))
        // Every result whose original is retained must keep its original generation inputs available.
        if (remaining.length) {
          version.input?.references.forEach(ref => protectedIds.add(ref.assetId))
          Object.values(version.generation || {}).forEach(g => g.promptReferences?.forEach(ref => protectedIds.add(ref.assetId)))
        }
      }
      for (const attempt of history.attempts) if (attempt.status === 'pending') {
        attempt.input?.references.forEach(ref => protectedIds.add(ref.assetId))
      }
    }
  }
  // Includes outputs imported/copied into the shared library and references across projects.
  for (const asset of assets) {
    if (asset.seriesArchive) protectedIds.add(asset.id)
    if (deleting?.assets.has(asset.id)) continue
    asset.generation?.promptReferences?.forEach(ref => protectedIds.add(ref.assetId))
    asset.generation?.referenceAudios?.forEach(ref => { if (ref.assetId) protectedIds.add(ref.assetId) })
    if (asset.generation?.referenceAudio?.assetId) protectedIds.add(asset.generation.referenceAudio.assetId)
  }
  return protectedIds
}
export async function cleanupContext() {
  const store = useProjectStore(), current = store.current
  const projects = (await listProjects()).filter(p => p.id !== current?.id)
  if (current) projects.push(current)
  const assets = [...(await listProjectAssetMetadata(projects)), ...(await listLibraryAssets())]
  return { projects, assets, protectedIds: protectedResourceAssets(projects, assets) }
}
export function cleanupCandidates(project: Project, target: ResourceTarget, protectedIds: Set<string>) {
  const history = resourceHistory(project, target)
  return history.versions.filter(v => v.id !== history.adoptedVersionId && !v.favorite && outputIds(v.outputs).some(id => !v.cleanedAssetIds?.includes(id) || v.cleanupPendingAssetIds?.includes(id)) && outputIds(v.outputs).every(id => !protectedIds.has(id)))
}
/** Compute deletion as a graph: selected results may share files or depend on one another. */
export function resourceCleanupPlan(project: Project, target: ResourceTarget, projects: Project[], assets: Asset[], requested?: string[]) {
  const history = resourceHistory(project, target)
  let candidates = history.versions.filter(v => v.id !== history.adoptedVersionId && !v.favorite && (!requested || requested.includes(v.id)) && outputIds(v.outputs).some(id => !v.cleanedAssetIds?.includes(id) || v.cleanupPendingAssetIds?.includes(id)))
  while (candidates.length) {
    const versions = new Set(candidates.map(v => `${project.id}/${resourceKey(target)}/${v.id}`)), ids = new Set(candidates.flatMap(v => outputIds(v.outputs)))
    const protectedIds = protectedResourceAssets(projects, assets, { versions, assets: ids })
    const next = candidates.filter(v => outputIds(v.outputs).every(id => !protectedIds.has(id)))
    if (next.length === candidates.length) break
    candidates = next
  }
  return candidates
}
async function previewData(id: string) {
  const store = useAssetsStore(), meta = store.getMeta(id)
  if (meta?.kind === 'audio') return
  const url = meta?.kind === 'video' ? await store.ensureThumb(id) : await store.getUrl(id)
  if (!url) return
  const img = new Image(); img.src = url; await img.decode()
  const canvas = document.createElement('canvas'), ratio = Math.min(1, 320 / Math.max(img.naturalWidth, img.naturalHeight))
  canvas.width = Math.max(1, Math.round(img.naturalWidth * ratio)); canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio))
  canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', 0.72)
}
export async function cleanResourceVersions(projectId: string, target: ResourceTarget, versionIds: string[]) {
  const store = useProjectStore(), assets = useAssetsStore()
  if (store.current?.id !== projectId) throw new Error('项目已切换，请重新检查清理范围')
  const plan = await cleanupContext()
  if (store.current?.id !== projectId) throw new Error('项目已切换')
  const candidates = resourceCleanupPlan(store.current, target, plan.projects, plan.assets, versionIds)
  if (candidates.length !== versionIds.length) throw new Error('部分版本正在使用、已收藏或已清理，请重新检查清理列表')
  const ids = [...new Set(candidates.flatMap(v => outputIds(v.outputs)))], previews: Record<string, string> = {}
  for (const id of ids) { const data = await previewData(id).catch(() => undefined); if (data) previews[id] = data }
  // Persist tombstones before unlinking. A failed unlink remains retryable and never presents a missing original as usable.
  await store.mutateResourceProject(projectId, p => {
    const latestProjects = [...plan.projects.filter(other => other.id !== projectId), p]
    const latestPlan = resourceCleanupPlan(p, target, latestProjects, [...plan.assets, ...assets.all], versionIds)
    if (latestPlan.length !== versionIds.length) throw new Error('参考关系已变化，本次清理已停止')
    const history = ensureResourceHistory(p, target)
    for (const version of history.versions) if (versionIds.includes(version.id)) {
      version.generation = { ...version.generation, ...Object.fromEntries(outputIds(version.outputs).flatMap(id => { const g = assets.getMeta(id)?.generation; return g ? [[id, JSON.parse(JSON.stringify(g))]] : [] })) }
      version.previews = { ...version.previews, ...Object.fromEntries(outputIds(version.outputs).flatMap(id => previews[id] ? [[id, previews[id]]] : [])) }
      version.cleanedAssetIds = outputIds(version.outputs)
      version.cleanupPendingAssetIds = outputIds(version.outputs)
    }
  })
  let released = 0
  for (const id of ids) {
    const size = assets.getMeta(id)?.size || 0
    await assets.remove(id, projectId)
    released += size
    await store.mutateResourceProject(projectId, p => {
      for (const history of Object.values(p.resourceHistories || {})) for (const version of history.versions) {
        if (!outputIds(version.outputs).includes(id)) continue
        version.cleanedAssetIds = [...new Set([...(version.cleanedAssetIds || []), id])]
        version.cleanupPendingAssetIds = version.cleanupPendingAssetIds?.filter(item => item !== id)
      }
    })
  }
  return released
}
export function resourceBytes(versions: ResourceVersion[], assets: Asset[]) {
  const ids = new Set(versions.flatMap(v => outputIds(v.outputs).filter(id => !v.cleanedAssetIds?.includes(id) || v.cleanupPendingAssetIds?.includes(id))))
  return assets.filter(a => ids.has(a.id)).reduce((sum, a) => sum + a.size, 0)
}
