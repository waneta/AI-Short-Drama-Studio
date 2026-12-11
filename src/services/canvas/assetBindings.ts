import { syncPrompt, type AssetBinding } from './referencePrompt'
import { defaultSubjectSheetPrompt, defaultScenePlatePrompt } from '@/utils/nodePrompt'
import { videoNodeCapabilities, videoNodeReferenceIds } from '@/services/ai/videoNodeCapabilities'
import type { VideoEndpoint } from '@/stores/settings'
import { referenceAudioIds, shotVideoInputs, videoReferenceBindings } from './videoReferences'
import { videoRequiresStoryboard } from '@/utils/storyboardGate'
import type { CanvasNode, Project, Scene, Shot, Subject } from '@/types'
import type { VideoReferenceBinding } from '@/services/ai/videoReferenceTokens'
import { castImage, collectShotVideoEntries, shotRefOwner } from '@/utils/consistency'
import { canvasNodeOutputAssetId, canvasNodeProducesImage, canvasReferenceImageOrder, resolvedCanvasReferenceAssetIds } from './references'

export type { AssetBinding } from './referencePrompt'

export function sheetBindings(project: Project, entity: Subject | Scene): AssetBinding[] {
  const character = 'kind' in entity
  const inherited = character && (entity.fromReference || entity.kind === 'other')
    ? project.script?.referenceAssetIds?.slice(0, 3) || [] : []
  const ids = [...new Set([...inherited, ...(entity.referenceAssetIds || [])])].slice(0, 10)
  const fallback = character ? entity.name + '的外观参考' : entity.name + '的空间与光线参考'
  return ids.map((id, i) => ({ id, kind: 'image', number: i + 1, purpose: entity.referencePurposes?.[id] || fallback }))
}

function gridKeyframePurpose(shot: Shot): string {
  const motion = {
    pull: '随动作连续拉远', push: '随动作连续推近', pan: '随动作连续平移',
    tilt: '随动作连续俯仰摇摄', orbit: '随动作连续环绕拍摄', static: '保持固定机位，让画面内的动作自然推进'
  }[shot.cameraMovement] || '按本镜的运镜描述连续推进动作'
  return '按左上、右上、左下、右下的顺序参考四格中的构图和动作。视频从第一帧起就是全屏单画面：以左上格的构图开场，' +
    motion + '。全程不出现分屏、格线或整张分镜板。'
}

export function mediaBindings(project: Project, node: CanvasNode | undefined, refs: VideoReferenceBinding[], referenceMode: boolean): AssetBinding[] {
  const shot = node?.data.shotId && project.shots.find(s => s.id === node.data.shotId)
  const entries = shot ? collectShotVideoEntries(shot, project) : []
  const first = node?.data.firstFrameAssetId || (shot && shot.firstFrameAssetId)
  const last = node?.data.lastFrameAssetId || (shot && shot.lastFrameAssetId)
  return refs.map(ref => {
    const saved = node?.data.referencePurposes?.[ref.id]
    if (saved) return { ...ref, purpose: saved }
    if (ref.kind === 'audio') {
      const speaker = project.subjects?.find(s => s.voiceRefAssetId === ref.id)
      return { ...ref, purpose: speaker ? speaker.name + '的音色参考' : '参考声音' }
    }
    let entry: { kind: string; name?: string } | undefined = entries.find(item => item.id === ref.id)
    if (shot && (!entry || entry.name === 'user reference')) entry = shotRefOwner(ref.id, shot, project)
    let purpose: string | undefined
    if (ref.id === first) purpose = '镜头起始画面'
    else if (ref.id === last) purpose = '镜头结束画面'
    else if (entry?.kind === 'character' && shot) {
      const subject = project.subjects?.find(item => castImage(shot, item) === ref.id)
      const look = subject && shot.subjectLooks?.[subject.id]?.label
      if (subject?.kind === 'animal') purpose = (look || subject.name) + '的体型、毛色与外观参考'
      else purpose = (look || entry.name) + '的外观与本镜造型参考'
    }
    else if (entry?.kind === 'scene') purpose = entry.name + '的空间布局与光线参考'
    else if (entry?.kind === 'board') purpose = '本镜的动作和构图参考'
    else if (entry?.kind === 'keyframe') {
      if (shot && node?.type === 'shotVideo' && referenceMode && !videoRequiresStoryboard(project)) {
        return { ...ref, purpose: gridKeyframePurpose(shot), previousPurpose: '本镜关键帧' }
      }
      purpose = '本镜关键帧'
    }
    else if (entry && (entry.kind === 'prop' || project.props?.some(prop => prop.designSheetAssetId === ref.id))) purpose = entry.name + '的形状、材质与配色参考'
    else if (entry?.kind === 'extra' && entry.name && entry.name !== '额外参考图') purpose = entry.name + '的外观参考'
    if (!purpose) {
      const source = project.canvas?.nodes.find(n => canvasNodeProducesImage(n) && canvasNodeOutputAssetId(project, n) === ref.id)
      purpose = source?.data.label ? source.data.label + '的画面参考' : '补充画面细节与风格参考'
    }
    return { ...ref, purpose }
  })
}

export function syncProjectReferencePrompts(project: Project, profileFor: (id?: string) => VideoEndpoint | undefined) {
  let changed = false
  for (const subject of project.subjects || []) {
    if (syncPrompt(subject, sheetBindings(project, subject), false,
      () => subject.sheetPrompt ?? defaultSubjectSheetPrompt(subject, project), text => { subject.sheetPrompt = text })) changed = true
  }
  for (const scene of project.scenes || []) {
    if (syncPrompt(scene, sheetBindings(project, scene), false,
      () => scene.platePrompt ?? defaultScenePlatePrompt(scene, project), text => { scene.platePrompt = text })) changed = true
  }
  for (const node of project.canvas?.nodes || []) {
    const data = node.data
    if (node.type !== 'imageGen' && node.type !== 'videoGen' && node.type !== 'shotVideo') continue
    const shot = node.type === 'shotVideo' ? project.shots.find(s => s.id === data.shotId) : undefined
    if (node.type === 'shotVideo' && !shot) continue
    const video = node.type !== 'imageGen'
    let referenceMode = false
    let images: string[], audios: string[] = []
    if (shot) {
      const profile = profileFor(data.videoProfileId || shot.videoProfileId)
      const inputs = shotVideoInputs(project, shot, data, profile)
      if (inputs.mode === 'audio-sync' || (project.pipelineMode === 'smart-speech' && project.speechWorkflow?.mode === 'digital-human')) continue
      referenceMode = inputs.mode === 'reference' || inputs.mode === 'omni'
      images = inputs.images
      audios = inputs.audios
    } else {
      images = resolvedCanvasReferenceAssetIds(project, node)
      if (video) {
        const caps = videoNodeCapabilities(data, profileFor(data.videoProfileId))
        if (caps.audioSync) continue
        const active = videoNodeReferenceIds(data, caps, images, referenceAudioIds(data))
        images = active.images
        audios = active.audios
      }
    }
    const bindings = videoReferenceBindings(images, audios, video ? data.videoReferenceOrder : [])
    const rows = mediaBindings(project, node, bindings, referenceMode).sort((a, b) => a.number! - b.number!)
    if (syncPrompt(shot || data, rows, video, () => (shot ? shot.compiledVideoPrompt : data.prompt) ?? '', text => {
      if (shot) { shot.compiledVideoPrompt = text; shot.videoTaskId = undefined }
      else data.prompt = text
      data.videoTaskId = undefined
    }, video ? undefined : canvasReferenceImageOrder(project, node, images))) changed = true
  }
  return changed
}
