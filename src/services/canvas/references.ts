import { nodeResourceTarget, pinnedResourceOutput, resourceKey, resourcePinKey } from './resourceVersions'
import type { CanvasNode, ID, Project } from '@/types'
import { normalizeVideoGenModel, videoMaxRefImages } from '@/types'

/** 返回节点当前产物；绑定节点而不是绑定旧 asset，所以上游重绘后会自动跟随。 */
export function canvasNodeOutputAssetId(project: Project, node?: CanvasNode): ID | undefined {
  if (!node) return undefined
  if (node.type === 'imageGen' || node.type === 'videoGen' || node.type === 'audioGen') return node.data.outputAssetId
  if (node.type === 'final' || node.type === 'export') return project.finalVideoAssetId
  if (node.type === 'subject' || node.type === 'subjectProps') {
    const subject = (project.subjects ?? []).find((item) => item.id === node.data.subjectId)
    return node.type === 'subject' ? subject?.designSheetAssetId : subject?.propSheetAssetId
  }
  if (node.type === 'prop') return project.props?.find(item => item.id === node.data.propId)?.designSheetAssetId
  if (node.type === 'scene') {
    return (project.scenes ?? []).find((item) => item.id === node.data.sceneId)?.plateAssetId
  }
  if (node.type === 'sceneProps') {
    return (project.scenes ?? []).find((item) => item.id === node.data.sceneId)?.propSheetAssetId
  }
  const shot = project.shots.find((item) => item.id === node.data.shotId)
  if (!shot) return undefined
  if (node.type === 'shotBoard') return shot.boardAssetId
  if (node.type === 'shotImage') return shot.imageAssetId
  // 首尾帧节点有两张产出，对外连线默认给起始帧
  if (node.type === 'shotFrames') return shot.firstFrameAssetId || shot.lastFrameAssetId
  if (node.type === 'shotVideo') return shot.videoAssetId
  if (node.type === 'audio') return shot.audioAssetId
  return undefined
}

/** 新建下游节点时带过去的文字：剧本正文、节点提示词，或角色 / 场景 / 分镜描述。 */
export function carryTextFromNode(project: Project, node: CanvasNode): string {
  const clip = (value: string) => value.trim().slice(0, 8000)
  if (node.type === 'script') {
    return clip(project.script?.content || project.script?.topic || '')
  }
  if (node.type === 'imageGen' || node.type === 'videoGen' || node.type === 'audioGen') {
    return clip(node.data.prompt || '')
  }
  if (node.type === 'subject' || node.type === 'subjectProps') {
    const subject = (project.subjects ?? []).find((item) => item.id === node.data.subjectId)
    return clip([subject?.name, subject?.description].filter(Boolean).join('\n'))
  }
  if (node.type === 'prop') {
    const prop = (project.props ?? []).find((item) => item.id === node.data.propId)
    return clip([prop?.name, prop?.description].filter(Boolean).join('\n'))
  }
  if (node.type === 'scene' || node.type === 'sceneProps') {
    const scene = (project.scenes ?? []).find((item) => item.id === node.data.sceneId)
    return clip([scene?.name, scene?.description].filter(Boolean).join('\n'))
  }
  if (node.type === 'shotBoard' || node.type === 'shotImage' || node.type === 'shotFrames') {
    const shot = project.shots.find((item) => item.id === node.data.shotId)
    return clip(shot?.visualPrompt || shot?.title || '')
  }
  return ''
}

export function canvasNodeProducesImage(node?: CanvasNode): boolean {
  return Boolean(
    node &&
      ['imageGen', 'subject', 'prop', 'subjectProps', 'scene', 'sceneProps', 'shotBoard', 'shotImage', 'shotFrames'].includes(
        node.type
      )
  )
}

/** Source keys preserve positions when connected nodes produce a new asset. */
function canvasReferenceImages(project: Project, node: CanvasNode): Array<{ key: string; id: ID }> {
  const entries: Array<{ key: string; id: ID }> = []
  for (const sourceId of node.data.referenceSourceNodeIds ?? []) {
    const source = project.canvas?.nodes.find(item => item.id === sourceId)
    const owner = source && nodeResourceTarget(project, source)
    const consumer = nodeResourceTarget(project, node)
    const id = owner ? pinnedResourceOutput(project, consumer, owner, source?.type === 'shotFrames' ? 'first' : 'output') : undefined
    if (id) entries.push({ key: `node:${sourceId}`, id })
  }
  for (const id of node.data.referenceAssetIds ?? []) entries.push({ key: `asset:${id}`, id })
  const order = node.data.referenceImageOrder ?? []
  const rank = (key: string) => { const index = order.indexOf(key); return index < 0 ? order.length : index }
  entries.sort((a, b) => rank(a.key) - rank(b.key))
  const seen = new Set<ID>()
  return entries.filter(item => { if (seen.has(item.id)) return false; seen.add(item.id); return true })
}

/** Without an explicit order, retain the original connected-then-manual behavior. */
export function resolvedCanvasReferenceAssetIds(project: Project, node?: CanvasNode): ID[] {
  return node ? canvasReferenceImages(project, node).map(item => item.id) : []
}

export function canvasReferenceImageOrder(project: Project, node: CanvasNode, ids: ID[]): string[] {
  const entries = canvasReferenceImages(project, node)
  return [...new Set(ids)].map(id => entries.find(item => item.id === id)?.key).filter((key): key is string => Boolean(key))
}

/** 从自由节点拿掉一张参考图：手工添加的和连线带进来的都能删，连线一并断开。 */
export function removeCanvasNodeReference(project: Project, nodeId: ID, assetId: ID): boolean {
  const canvas = project.canvas
  const node = canvas?.nodes.find((item) => item.id === nodeId)
  if (!canvas || !node) return false
  const dropSources = (node.data.referenceSourceNodeIds ?? []).filter((sourceId) => {
    const source = canvas.nodes.find((item) => item.id === sourceId)
    const owner = source && nodeResourceTarget(project, source)
    return owner && pinnedResourceOutput(project, nodeResourceTarget(project, node), owner, source?.type === 'shotFrames' ? 'first' : 'output') === assetId
  })
  const nextSources = (node.data.referenceSourceNodeIds ?? []).filter((id) => !dropSources.includes(id))
  const nextManual = (node.data.referenceAssetIds ?? []).filter((id) => id !== assetId)
  node.data = {
    ...node.data,
    referenceSourceNodeIds: nextSources,
    referenceAssetIds: nextManual
  }
  if (dropSources.length) {
    const consumer = nodeResourceTarget(project, node)
    const pins = consumer && project.resourcePins?.[resourceKey(consumer)]
    for (const id of dropSources) { const source = canvas.nodes.find(n => n.id === id); const owner = source && nodeResourceTarget(project, source); if (pins && owner) delete pins[resourcePinKey(resourceKey(owner), source?.type === 'shotFrames' ? 'first' : 'output')] }
    const drop = new Set(dropSources)
    canvas.edges = canvas.edges.filter((edge) => !(edge.target === nodeId && drop.has(edge.source)))
  }
  return true
}

export function appendCanvasReferenceSource(project: Project, targetId: ID, sourceId: ID): boolean {
  const target = project.canvas?.nodes.find((node) => node.id === targetId)
  const source = project.canvas?.nodes.find((node) => node.id === sourceId)
  if (!target || !source || !canvasNodeProducesImage(source)) return false
  if (target.type !== 'imageGen' && target.type !== 'videoGen') return false
  const max = target.type === 'videoGen' ? videoMaxRefImages(normalizeVideoGenModel(target.data.videoModel)) : 9
  const current = target.data.referenceSourceNodeIds ?? []
  if (current.includes(sourceId)) return true
  if (current.length + (target.data.referenceAssetIds ?? []).length >= max) return false
  target.data.referenceSourceNodeIds = [...current, sourceId]
  return true
}

/** 自由节点参考图按连线来源标身份：图1是人设/场景名，而不是笼统的 first frame。 */
export function canvasReferenceSlotEntries(
  project: Project,
  node?: CanvasNode
): Array<{ kind: 'character' | 'scene' | 'board' | 'extra' | 'keyframe'; name: string }> {
  const ids = resolvedCanvasReferenceAssetIds(project, node)
  const nodes = project.canvas?.nodes ?? []
  return ids.map((id, i) => {
    const source =
      nodes.find((item) => canvasNodeOutputAssetId(project, item) === id) ||
      (node?.data.referenceSourceNodeIds ?? [])
        .map((sid) => nodes.find((item) => item.id === sid))
        .find((item) => { const owner = item && nodeResourceTarget(project, item); return owner && pinnedResourceOutput(project, node && nodeResourceTarget(project, node), owner, item?.type === 'shotFrames' ? 'first' : 'output') === id })
    if (source?.type === 'subject' || source?.type === 'subjectProps') {
      const sub = (project.subjects ?? []).find((item) => item.id === source.data.subjectId)
      return {
        kind: 'character' as const,
        name: sub?.name || source.data.label || `person ${i + 1}`
      }
    }
    if (source?.type === 'scene') {
      const scn = (project.scenes ?? []).find((item) => item.id === source.data.sceneId)
      return { kind: 'scene' as const, name: scn?.name || source.data.label || `place ${i + 1}` }
    }
    if (source?.type === 'sceneProps') {
      const scn = (project.scenes ?? []).find((item) => item.id === source.data.sceneId)
      return {
        kind: 'extra' as const,
        name: scn?.name ? `${scn.name} props` : source.data.label || `props ${i + 1}`
      }
    }
    if (source?.type === 'shotBoard') {
      return { kind: 'board' as const, name: source.data.label || 'storyboard' }
    }
    if (source?.type === 'shotImage') {
      return { kind: 'keyframe' as const, name: source.data.label || 'keyframe' }
    }
    if (source?.type === 'shotFrames') {
      return { kind: 'extra' as const, name: `${source.data.label || 'frame'} start frame` }
    }
    return {
      kind: 'extra' as const,
      name: source?.data.label || `reference ${i + 1}`
    }
  })
}
