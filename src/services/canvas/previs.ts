import type { CanvasNode, Project } from '@/types'
import type { StageCamera } from '@/types/previs'
import { nextFreeformPosition } from './layout'
import { collectShotKeyframeRefIds, shotRefOwner } from '@/utils/consistency'

export const roleNames = { scene: '场景锚点', start: '分镜起幅', end: '分镜落幅' }
export function outputFor(project: Project, directorId: string, camera: StageCamera) {
  return project.canvas?.nodes.find((node) => {
    const source = node.data.previsSource
    return (
      node.type === 'imageGen' &&
      source?.directorId === directorId &&
      source.cameraId === camera.id &&
      source.destination === `${camera.role}:${camera.entityId}`
    )
  })
}
export function frameNode(
  project: Project,
  director: CanvasNode,
  camera: StageCamera,
  draftId: string,
  imageRole = roleNames[camera.role]
): CanvasNode {
  const scene = camera.role === 'scene' && project.scenes?.find((s) => s.id === camera.entityId)
  const shot = camera.role !== 'scene' && project.shots.find((s) => s.id === camera.entityId)
  const existing = outputFor(project, director.id, camera)
  const data = existing?.data || {}
  const oldId = data.previsSource?.draftId
  const key = `asset:${draftId}`
  const replaceKey = (id: string) => (oldId && id === `asset:${oldId}` ? key : id)
  const refs = existing
    ? (data.referenceAssetIds || []).filter((id) => id !== oldId)
    : shot
      ? collectShotKeyframeRefIds(shot, project).ids
      : scene
        ? scene.referenceAssetIds || []
        : []
  const purposes = { ...data.referencePurposes }
  const draftPurpose = oldId && purposes[oldId]
  if (oldId) delete purposes[oldId]
  purposes[draftId] =
    draftPurpose ||
    (camera.role === 'scene'
      ? '按白模的空间比例、布局和透视绘制环境，材质与氛围按场景描述完成。'
      : '按这张单幅草图确定机位、景别、人物站位和遮挡，角色外观与场景美术取自对应参考。')
  if (!existing)
    for (const id of refs) {
      const owner = shot && shotRefOwner(id, shot, project)
      purposes[id] =
        owner && owner.kind !== 'extra'
          ? owner.name + '的外观与细节参考'
          : (scene && scene.referencePurposes?.[id]) || '场景材质与美术细节参考'
    }
  const siblings = project.canvas?.nodes.filter((n) => n.data.previsSource?.directorId === director.id) || []
  const position = nextFreeformPosition(project.canvas?.nodes || [], { source: director })
  if (siblings.length) position.y = Math.max(...siblings.map((n) => n.position.y + (n.data.height || 360))) + 60
  const sourceText = scene ? scene.description : shot ? shot.visualPrompt || shot.title : ''
  const order = (data.referenceImageOrder || []).map(replaceKey)
  if (!order.includes(key)) order.unshift(key)
  return {
    ...existing,
    id: existing?.id || crypto.randomUUID(),
    type: 'imageGen',
    status: existing?.status || 'idle',
    position: existing?.position || position,
    data: {
      ...data,
      label: data.label || `${camera.name} · ${imageRole}`,
      aspectRatio: camera.ratio,
      prompt:
        data.prompt ??
        [sourceText, `生成一张全画幅的${imageRole}，按草图构图完成正式画面。`]
          .filter(Boolean)
          .join('\n'),
      referenceAssetIds: [draftId, ...refs],
      referenceImageOrder: order,
      referencePurposes: purposes,
      promptReferenceIds: data.promptReferenceIds?.map(replaceKey),
      previsSource: {
        directorId: director.id,
        cameraId: camera.id,
        destination: `${camera.role}:${camera.entityId}`,
        draftId
      }
    }
  }
}
