import type { CanvasNode, Project } from '@/types'
import type { ResourceHistory, ResourceOutputs, ResourceTarget, ResourceVersion } from '@/types/resourceVersion'

export const activeResourceRuns = new Set<string>()
export const resourceId = () => crypto.randomUUID()
export const resourceKey = (target: ResourceTarget) => `${target.type === 'export' ? 'final' : target.type}:${target.id}`
export function nodeResourceTarget(project: Project, node: CanvasNode): ResourceTarget | undefined {
  if (node.type === 'script' || node.type === 'groupFrame' || node.type === 'directorStage' || node.type === 'trumanMap') return
  const id = ['subject', 'subjectProps'].includes(node.type) ? node.data.subjectId
    : node.type === 'prop' ? node.data.propId
    : ['scene', 'sceneProps'].includes(node.type) ? node.data.sceneId
    : ['final', 'export'].includes(node.type) ? project.id
    : node.type.startsWith('shot') || node.type === 'audio' ? node.data.shotId : node.id
  return id ? { type: node.type === 'export' ? 'final' : node.type, id } : undefined
}
export function resourceNode(project: Project, target: ResourceTarget) {
  return project.canvas?.nodes.find(node => {
    const value = nodeResourceTarget(project, node)
    return value && resourceKey(value) === resourceKey(target)
  })
}
export function resourceExists(project: Project, target: ResourceTarget): boolean {
  if (target.type === 'final' || target.type === 'export') return project.id === target.id
  if (target.type === 'subject' || target.type === 'subjectProps') return Boolean(project.subjects?.some(s => s.id === target.id))
  if (target.type === 'prop') return Boolean(project.props?.some(s => s.id === target.id))
  if (target.type === 'scene' || target.type === 'sceneProps') return Boolean(project.scenes?.some(s => s.id === target.id))
  if (target.type.startsWith('shot') || target.type === 'audio') return project.shots.some(s => s.id === target.id)
  return Boolean(resourceNode(project, target))
}
export function resourceOutputs(project: Project, target: ResourceTarget): ResourceOutputs {
  const node = resourceNode(project, target)
  const sub = project.subjects?.find(s => s.id === target.id)
  const scene = project.scenes?.find(s => s.id === target.id)
  const shot = project.shots.find(s => s.id === target.id)
  const output = target.type === 'subject' ? sub?.designSheetAssetId
    : target.type === 'subjectProps' ? sub?.propSheetAssetId
    : target.type === 'prop' ? project.props?.find(s => s.id === target.id)?.designSheetAssetId
    : target.type === 'scene' ? scene?.plateAssetId
    : target.type === 'sceneProps' ? scene?.propSheetAssetId
    : target.type === 'shotBoard' ? shot?.boardAssetId
    : target.type === 'shotImage' ? shot?.imageAssetId
    : target.type === 'shotVideo' ? shot?.videoAssetId
    : target.type === 'audio' ? shot?.audioAssetId
    : target.type === 'final' || target.type === 'export' ? project.finalVideoAssetId
    : node?.data.outputAssetId
  return target.type === 'shotFrames'
    ? { ...(shot?.firstFrameAssetId ? { first: shot.firstFrameAssetId } : {}), ...(shot?.lastFrameAssetId ? { last: shot.lastFrameAssetId } : {}) }
    : output ? { output } : {}
}
export function outputIds(outputs: ResourceOutputs): string[] { return [...new Set(Object.values(outputs).filter((id): id is string => Boolean(id)))] }
export function sameOutputs(a: ResourceOutputs, b: ResourceOutputs) {
  return a.output === b.output && a.first === b.first && a.last === b.last
}
/** This writes adopted outputs only. It never changes prompts or generation settings. */
export function writeResourceOutputs(project: Project, target: ResourceTarget, outputs: ResourceOutputs) {
  if (!resourceExists(project, target)) throw new Error('来源节点或资产已删除，结果仅保留在历史中')
  const node = resourceNode(project, target)
  const sub = project.subjects?.find(s => s.id === target.id)
  const scene = project.scenes?.find(s => s.id === target.id)
  const shot = project.shots.find(s => s.id === target.id)
  const prop = project.props?.find(s => s.id === target.id)
  if (target.type === 'subject' && sub) sub.designSheetAssetId = outputs.output
  else if (target.type === 'subjectProps' && sub) sub.propSheetAssetId = outputs.output
  else if (target.type === 'prop' && prop) prop.designSheetAssetId = outputs.output
  else if (target.type === 'scene' && scene) scene.plateAssetId = outputs.output
  else if (target.type === 'sceneProps' && scene) scene.propSheetAssetId = outputs.output
  else if (target.type === 'shotBoard' && shot) shot.boardAssetId = outputs.output
  else if (target.type === 'shotImage' && shot) { shot.imageAssetId = outputs.output; if (!shot.videoAssetId) shot.status = 'image-generated' }
  else if (target.type === 'shotVideo' && shot) { shot.videoAssetId = outputs.output; shot.status = 'video-generated' }
  else if (target.type === 'audio' && shot) shot.audioAssetId = outputs.output
  else if (target.type === 'shotFrames' && shot) { shot.firstFrameAssetId = outputs.first; shot.lastFrameAssetId = outputs.last }
  else if (target.type === 'final' || target.type === 'export') project.finalVideoAssetId = outputs.output
  else if (node) node.data = { ...node.data, outputAssetId: outputs.output }
  if (shot && project.speechWorkflow?.mode === 'digital-human' && (target.type === 'shotVideo' || target.type === 'audio')) {
    const key = target.type === 'shotVideo' ? 'generatedVideoAssetIds' : 'generatedSpeechAssetIds'
    const adopted = [...(project.speechWorkflow[key] || [])]
    if (outputs.output) adopted[shot.index] = outputs.output
    else adopted[shot.index] = ''
    project.speechWorkflow[key] = adopted
  }
  if (node) { node.status = 'success'; node.error = undefined }
}
function legacyIds(project: Project, target: ResourceTarget): string[] {
  const sub = project.subjects?.find(s => s.id === target.id), scene = project.scenes?.find(s => s.id === target.id)
  const shot = project.shots.find(s => s.id === target.id), node = resourceNode(project, target)
  const old = target.type === 'subject' ? sub?.designSheetHistoryIds
    : target.type === 'subjectProps' ? sub?.propSheetHistoryIds
    : target.type === 'prop' ? project.props?.find(s => s.id === target.id)?.designSheetHistoryIds
    : target.type === 'scene' ? scene?.plateHistoryIds
    : target.type === 'sceneProps' ? scene?.propSheetHistoryIds
    : target.type === 'shotBoard' ? shot?.boardHistoryIds
    : target.type === 'shotImage' ? shot?.imageHistoryIds
    : target.type === 'shotVideo' ? shot?.videoHistoryIds
    : target.type === 'audio' ? shot?.audioHistoryIds : node?.data.outputAssetIds
  const keys = [node?.id, `${target.type}:${target.id}`].filter((id): id is string => Boolean(id))
  return [...new Set([...(old || []), ...keys.flatMap(id => project.promptHistories?.[id]?.events.flatMap(e => e.results?.map(r => r.assetId) || []) || [])])]
}
/** Read-only legacy projection keeps existing projects usable without eagerly rewriting them. */
export function resourceHistory(project: Project, target: ResourceTarget): ResourceHistory {
  const stored = project.resourceHistories?.[resourceKey(target)]
  const history: ResourceHistory = stored ? { ...stored, versions: [...stored.versions] } : { versions: [], attempts: [], revision: 0 }
  if (target.type !== 'shotFrames') {
    for (const id of legacyIds(project, target)) {
      if (!history.versions.some(v => outputIds(v.outputs).includes(id))) history.versions.push({ id: `legacy:${id}`, createdAt: 0, outputs: { output: id }, source: 'legacy' })
    }
  }
  const outputs = resourceOutputs(project, target)
  if (outputIds(outputs).length) {
    let current = history.versions.find(v => sameOutputs(v.outputs, outputs))
    if (!current) {
      current = { id: `legacy:${outputIds(outputs).join(':')}`, createdAt: 0, outputs, source: 'legacy', incomplete: target.type === 'shotFrames' && !(outputs.first && outputs.last) }
      history.versions.push(current)
    }
    history.adoptedVersionId = current.id
  } else history.adoptedVersionId = undefined
  return history
}
export function ensureResourceHistory(project: Project, target: ResourceTarget): ResourceHistory {
  project.resourceHistories ??= {}
  const history = resourceHistory(project, target)
  project.resourceHistories[resourceKey(target)] = history
  return project.resourceHistories[resourceKey(target)]
}
export function adoptResourceVersion(project: Project, target: ResourceTarget, versionId: string) {
  const history = ensureResourceHistory(project, target)
  const version = history.versions.find(v => v.id === versionId)
  if (!version) throw new Error('找不到这个结果版本')
  if (version.incomplete) throw new Error('首尾帧尚未完整，不能整组采用')
  if (version.cleanedAssetIds?.length) throw new Error('原文件已清理，无法采用这个版本')
  writeResourceOutputs(project, target, version.outputs)
  history.adoptedVersionId = version.id
  history.revision++
}
/** Manual uploads/edits are explicit adoption; generation uses the guarded candidate path. */
export function assignResourceOutputs(project: Project, target: ResourceTarget, outputs: ResourceOutputs) {
  const history = ensureResourceHistory(project, target)
  if (!outputIds(outputs).length) { writeResourceOutputs(project, target, outputs); history.adoptedVersionId = undefined; history.revision++; return }
  let version = history.versions.find(v => sameOutputs(v.outputs, outputs) && !v.cleanedAssetIds?.length)
  if (!version) {
    version = { id: resourceId(), createdAt: Date.now(), outputs, source: 'assigned', incomplete: target.type === 'shotFrames' && !(outputs.first && outputs.last) }
    history.versions.push(version)
  }
  if (version.incomplete) { writeResourceOutputs(project, target, outputs); history.adoptedVersionId = version.id; history.revision++ }
  else adoptResourceVersion(project, target, version.id)
}
export function allResourceTargets(project: Project): ResourceTarget[] {
  const targets = (project.canvas?.nodes || []).flatMap(node => { const t = nodeResourceTarget(project, node); return t ? [t] : [] })
  for (const s of project.subjects || []) targets.push({ type: 'subject', id: s.id }, { type: 'subjectProps', id: s.id })
  for (const s of project.scenes || []) targets.push({ type: 'scene', id: s.id }, { type: 'sceneProps', id: s.id })
  for (const s of project.props || []) targets.push({ type: 'prop', id: s.id })
  for (const s of project.shots) for (const type of ['shotBoard', 'shotImage', 'shotFrames', 'shotVideo', 'audio'] as const) targets.push({ type, id: s.id })
  targets.push({ type: 'final', id: project.id })
  targets.push(...Object.keys(project.resourceHistories || {}).map(parseResourceKey))
  return [...new Map(targets.map(t => [resourceKey(t), t])).values()]
}
export function parseResourceKey(key: string): ResourceTarget {
  const at = key.indexOf(':')
  return { type: key.slice(0, at) as ResourceTarget['type'], id: key.slice(at + 1) }
}
export function resourcePinKey(sourceKey: string, slot: keyof ResourceOutputs = 'output') { return `${sourceKey}#${slot}` }
export function pinnedResourceOutput(project: Project, consumer: ResourceTarget | undefined, source: ResourceTarget, slot: keyof ResourceOutputs = 'output') {
  const pin = consumer && project.resourcePins?.[resourceKey(consumer)]?.[resourcePinKey(resourceKey(source), slot)]
  return pin?.assetId || resourceOutputs(project, source)[slot]
}
/** Apply pins to an isolated input snapshot so every existing renderer sees the same versions. */
export function resourceInputProject(project: Project, target: ResourceTarget): Project {
  const snapshot = JSON.parse(JSON.stringify(project)) as Project
  for (const [key, pin] of Object.entries(project.resourcePins?.[resourceKey(target)] || {})) {
    const at = key.lastIndexOf('#'), source = parseResourceKey(key.slice(0, at)), slot = key.slice(at + 1) as keyof ResourceOutputs
    if (resourceExists(snapshot, source)) writeResourceOutputs(snapshot, source, { ...resourceOutputs(snapshot, source), [slot]: pin.assetId })
  }
  return snapshot
}
export function versionDisplayLabel(history: ResourceHistory, version: ResourceVersion) {
  return `V${String(history.versions.findIndex(v => v.id === version.id) + 1).padStart(2, '0')}${version.label ? ` · ${version.label}` : ''}`
}
