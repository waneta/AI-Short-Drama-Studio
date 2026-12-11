import { syncPrompt } from '@/services/canvas/referencePrompt'
import { resourceInputProject } from '@/services/canvas/resourceVersions'
import { compileAssetSheetPrompt } from './assetSheetPrompt'
import { shotUsesFrames, shotVideoNode } from '@/utils/videoStill'
/**
 * 节点上展示的提示词 = 真正发给出图/出视频接口的全文。
 * 框里有字就原样发送，不再背后拼接。
 */
import {
  characterPropSheetPrompt,
  characterSheetPrompt,
  ensureCharacterSheetWhiteBackground,
  scenePlatePrompt,
  scenePropSheetPrompt,
  shotBoardPrompt,
  shotKeyframePrompt
} from '@/services/ai/consistency'
import { spokenTextOnly } from '@/services/ai/dialogue'
import { buildH3ImageSlots, pictureIdentityBlock, composeH3VideoPrompt, type H3PromptInput } from '@/services/ai/h3Prompt'
import type { Project, Scene, StoryProp, Shot, ShotImagePromptField, Subject } from '@/types'
import {
  collectShotRefIds,
  collectShotVideoEntries,
  composeShotImagePrompt,
  packVideoRefEntries,
  sceneForShot,
  shotRefOwner,
  castImage,
  collectShotBoardRefIds,
  subjectsForShot
} from '@/utils/consistency'
import { resolveShotPlace } from '@/utils/shotPlace'
import { lookFromScript, mediumLockText } from '@/utils/visualStyle'
import { videoRequiresStoryboard } from '@/utils/storyboardGate'

import { getVideoConfig, autodlVideoProfileId } from '@/services/ai/runtime'
import { VIDEO_H3_V5_10S_WORKFLOW_ID } from '@/services/ai/env'
import { videoNodeCapabilities, videoNodeDuration } from '@/services/ai/videoNodeCapabilities'
import { isH3WritingProfile } from '@/services/ai/nativeH3VideoSettings'
import { shotVideoInputs, referenceAudioIds, videoReferenceBindings } from '@/services/canvas/videoReferences'
import { compileVideoReferenceTokens } from '@/services/ai/videoReferenceTokens'
import { shotSpeechPolicy, videoPromptWithSpeechPolicy } from '@/services/ai/videoSpeechPolicy'
import { useSettingsStore } from '@/stores'

/** Resolve the same picture roles and clip length for editing and optimization. */
export function shotH3PromptInput(shot: Shot, project: Project, prompt: string): H3PromptInput | undefined {
  const data = shotVideoNode(project, shot.id)?.data
  const videoModel = data?.videoModel || useSettingsStore().config.defaultVideoModel
  if (videoModel === 'wan-prime') return
  const id = data?.videoProfileId || shot.videoProfileId ||
    (videoModel === 'h3-v5' ? autodlVideoProfileId(VIDEO_H3_V5_10S_WORKFLOW_ID) : undefined)
  const profile = getVideoConfig(id)
  if (!isH3WritingProfile(profile)) return
  const caps = videoNodeCapabilities({ ...data, videoModel, label: data?.label || '' }, profile)
  if (caps.audioSync) return
  const inputs = shotVideoInputs(project, shot, data || {videoModel}, profile)
  const {images, audios, frames, mode} = inputs
  const entries = frames || mode === 'text' ? [] : packVideoRefEntries(collectShotVideoEntries(shot, project), 9, data?.videoReferenceOrder)
  const bindings = videoReferenceBindings(images, audios, frames ? [] : data?.videoReferenceOrder)
  const policy = shotSpeechPolicy(shot, project)
  return {
    prompt: compileVideoReferenceTokens(prompt, bindings, true),
    duration: videoNodeDuration(shot.duration, caps),
    mode: mode === 'first-last' ? 'FL2VA' : mode === 'image' ? 'I2VA' : mode === 'text' ? 'T2VA' : 'R2VA',
    imageSlots: buildH3ImageSlots(entries),
    audioReferenceCount: audios.length,
    voiceMode: policy?.mode === 'h3-dialogue' ? 'dialogue' : policy?.mode === 'h3-voiceover' ? 'voiceover' : 'none',
    voiceover: policy?.speech, audioDescription: shot.audioDescription
  }
}

export function previewShotVideoPrompt(shot: Shot, project: Project, policy = shotSpeechPolicy(shot, project)): string {
  const source = shot.compiledVideoPrompt || ''
  if (!source.trim()) return ''
  const input = shotH3PromptInput(shot, project, source)
  if (!input) {
    const data = shotVideoNode(project,shot.id)?.data || {}
    const profile = getVideoConfig(data.videoProfileId || shot.videoProfileId)
    const refs = shotVideoInputs(project,shot,data,profile)
    const bindings = videoReferenceBindings(refs.images,refs.audios,refs.frames ? [] : data.videoReferenceOrder)
    return videoPromptWithSpeechPolicy(compileVideoReferenceTokens(source,bindings,refs.caps.nativeReferences), policy)
  }
  return composeH3VideoPrompt(input)
}

export function defaultSubjectSheetPrompt(subject: Subject, project: Project): string {
  const look = lookFromScript(project.script)
  return ensureCharacterSheetWhiteBackground(characterSheetPrompt(subject, look.style, Boolean(subject.referenceAssetIds?.length || subject.fromReference), look, project.script))
}

export function defaultScenePlatePrompt(scene: Scene, project: Project): string {
  const look = lookFromScript(project.script)
  return scenePlatePrompt(scene, look.style, look, project.script)
}

export function defaultScenePropPrompt(scene: Scene, project: Project): string {
  const look = lookFromScript(project.script)
  return scenePropSheetPrompt(scene, look.style, look)
}

export function defaultSubjectPropPrompt(subject: Subject, project: Project): string {
  const look = lookFromScript(project.script)
  return characterPropSheetPrompt(subject, look.style, look)
}

export function defaultBoardPrompt(shot: Shot, project: Project): string {
  const look = lookFromScript(project.script)
  return shotBoardPrompt({ ...shot, boardPrompt: undefined }, look.style, look, {
    filmChapter:
      project.pipelineMode !== 'remake' && project.script?.workflowMode === 'film-chapter',
    aspectRatio: project.settings.aspectRatio
  })
}

export function defaultShotImagePrompt(shot: Shot, project: Project): string {
  if (!videoRequiresStoryboard(project)) {
    const look = lookFromScript(project.script)
    return shotKeyframePrompt(shot, look, { aspectRatio: project.settings.aspectRatio })
  }
  return composeShotImagePrompt(shot, project, (shot.visualPrompt || shot.title).trim())
}

export function shotDirectorBrief(shot: Shot, project: Project): string {
  const scene = sceneForShot(shot, project)
  const place = resolveShotPlace(shot, scene)
  const cast = subjectsForShot(shot, project)
  const spoken = spokenTextOnly(shot.voiceover || '')
  const performance = (shot.videoPrompt || '')
    .replace(/<d>[\s\S]*?<\/d>/gi, '')
    .replace(spoken ? new RegExp(spoken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g') : /$^/, '')
    .replace(/\s*Location facts\s*:[\s\S]*$/i, '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => !/^(?:镜头|景别|地点|出场|站位|视线|动作承接|可见画面|道具|现场声|台词|对白|旁白|口播)\s*[：:]/.test(line))
    .map((line) => line.replace(/^这一镜怎么演\s*[：:]\s*/, ''))
    .filter(Boolean)
    .join('\n')
    .trim()
  const lines = [
    shot.title ? `镜头：${shot.title}` : '',
    shot.shotSize ? `景别：${shot.shotSize}` : '',
    place.name ? `地点：${place.name}` : '',
    cast.length ? `出场：${cast.map((item) => item.name).join('、')}` : '',
    shot.blocking ? `站位：${shot.blocking}` : '',
    shot.eyeline ? `视线：${shot.eyeline}` : '',
    shot.continuity ? `动作承接：${shot.continuity}` : '',
    shot.visualPrompt?.trim() ? `可见画面：${shot.visualPrompt.trim()}` : '',
    performance ? `这一镜怎么演：${performance}` : '',
    shot.propFocus && shot.propFocus !== '无' ? `道具：${shot.propFocus}` : '',
    shot.audioDescription?.trim() ? `现场声：${shot.audioDescription.trim()}` : ''
  ]
  return lines.filter(Boolean).join('\n')
}

/**
 * 本镜出场人物各自的声音描述。音色是中文，必须原样写进提示词开头，
 * 否则会被「正文去中文」的清洗一起抹掉，人物就只剩脸没有声音。
 */
export function shotVoiceBlock(shot: Shot, project: Project): string {
  const cast = subjectsForShot(shot, project)
  const speakerLabel = (shot.voiceover || '').match(/^([^：:\n]{1,12})[：:]/)?.[1]?.trim()
  const lines: string[] = []
  for (const sub of cast) {
    const voice = sub.voicePrompt?.trim()
    if (!voice) continue
    const speaking = Boolean(
      speakerLabel &&
        (sub.name === speakerLabel ||
          speakerLabel.includes(sub.name) ||
          sub.name.includes(speakerLabel))
    )
    lines.push(`${sub.name}（${speaking ? '本镜说话' : '在场'}）：${voice}`)
  }
  if (!lines.length) {
    const own = shot.speakerVoice?.trim()
    if (!own) return ''
    lines.push(`本镜说话人：${own}`)
  }
  return [
    '人物声音（每个人自己的音色，开口时按这个来，不要互相串音色）：',
    ...lines
  ].join('\n')
}

export function defaultVideoSendPrompt(shot: Shot, project: Project): string {
  const h3 = shotH3PromptInput(shot, project, [shot.visualPrompt, shot.videoPrompt, shot.blocking,
    shot.eyeline, shot.continuity, shot.propFocus === '无' ? '' : shot.propFocus].filter(Boolean).join('\n') || shot.title)
  if (h3) return composeH3VideoPrompt(h3)
  const packed = packVideoRefEntries(collectShotVideoEntries(shot, project), 9, shotVideoNode(project, shot.id)?.data.videoReferenceOrder)
  const imageSlots = buildH3ImageSlots(packed)
  const spoken = spokenTextOnly(shot.voiceover || '')
  const roster = pictureIdentityBlock({ prompt: '', imageSlots, duration: shot.duration })
  const camera: Record<string, string> = {
    push: '从当前景别随人物注意力缓慢推近，落在动作结果上',
    pull: '从动作细节缓慢后拉，逐步带出人物关系和完整空间',
    pan: '顺着人物移动或视线平移，停在新出现的信息上',
    tilt: '顺着人物抬头、俯身或物体方向俯仰，停在叙事焦点上',
    orbit: '围绕人物做有明确起点和落点的小幅弧线运动，带出空间层次',
    static: '机位是否保持不动服从具体动作；发生走位、揭示或环境变化时允许跟随和重新构图'
  }
  const visual = String(shot.visualPrompt || '').trim()
  const performance = String(shot.videoPrompt || '').trim()
  const voices = shotVoiceBlock(shot, project)
  return [
    roster,
    voices,
    `镜头：${shot.title || `第${shot.index + 1}镜`}`,
    `景别与运镜：${shot.shotSize || '按动作选择景别'}；${camera[shot.cameraMovement || 'static']}；在 ${shot.duration} 秒内完成并落到清楚的结束状态。`,
    visual ? `画面与动作依据：${visual}` : '',
    performance && performance !== visual ? `动态表演依据：${performance}` : '',
    shot.blocking ? `人物调度：${shot.blocking}` : '',
    shot.eyeline ? `视线关系：${shot.eyeline}` : '',
    shot.continuity ? `动作承接：${shot.continuity}` : '',
    shot.propFocus && shot.propFocus !== '无' ? `关键道具：${shot.propFocus}` : '',
    shot.audioDescription ? `同步声音：${shot.audioDescription}` : '',
    spoken ? `原词台词：${shot.voiceover}` : '无对白，不需要人物做说话口型。'
  ]
    .filter(Boolean)
    .join('\n\n')
}

export function defaultPropSheetPrompt(prop: StoryProp, project: Project): string {
  return compileAssetSheetPrompt(prop, 'prop', project.script, Boolean(prop.referenceAssetIds?.length))
}

export function propSendPrompt(prop: StoryProp, project: Project): string {
  const raw = prop.sheetPrompt?.trim() || defaultPropSheetPrompt(prop, project)
  return ensureCharacterSheetWhiteBackground(raw)
}

export function subjectSendPrompt(subject: Subject, project: Project): string {
  const raw = subject.sheetPrompt?.trim() || defaultSubjectSheetPrompt(subject, project)
  return ensureCharacterSheetWhiteBackground(raw)
}

export function sceneSendPrompt(scene: Scene, project: Project): string {
  return scene.platePrompt?.trim() || defaultScenePlatePrompt(scene, project)
}

export function scenePropSendPrompt(scene: Scene, project: Project): string {
  return scene.propSheetPrompt?.trim() || defaultScenePropPrompt(scene, project)
}

export function boardSendPrompt(shot: Shot, project: Project): string {
  return shotImagePromptDraft(shot, project, 'boardPrompt').text
}

export function shotImageSendPrompt(shot: Shot, project: Project): string {
  return shotImagePromptDraft(shot, project, 'imagePrompt').text
}

/** 运镜对结束帧构图的影响：结束帧不是把开场画面复制一遍，要走到运镜的落点 */
const CAMERA_END_TEXT: Record<string, string> = {
  push: '运镜是推近：结束帧比开场更近，落在这镜要交代的动作结果或情绪上。',
  pull: '运镜是后拉：结束帧比开场更远，把人物关系和完整空间带出来。',
  pan: '运镜是平移：结束帧的视线落点移到新出现的信息上，起幅和落幅是同一个连续摇 process。',
  tilt: '运镜是俯仰：结束帧跟着人物抬头或俯身走到叙事焦点上。',
  orbit: '运镜是环绕：结束帧换到弧线运动落点的角度，仍是同一批人物和同一处空间。',
  static: '机位固定：结束帧保持和开场一致的机位、焦段和构图，只有人物动作、表情和道具状态推进。'
}

/**
 * 把「起始快照 → 本镜可见变化 → 末态」拆成开场状态和结束状态两段。
 * 拆不出来就用可见画面兜底，结束状态再额外强调「动作已完成」。
 */
function splitShotContinuity(shot: Shot): { start: string; end: string } {
  const raw = String(shot.continuity || '').trim()
  const segs = raw
    .split(/\s*(?:→|->|-->|—>|=>|⇒|\|)\s*/)
    .map((item) => item.replace(/^(?:起始快照|本镜可见变化|末态|结束状态)\s*[：:]?\s*/, '').trim())
    .filter(Boolean)
  const visual = String(shot.visualPrompt || '').trim()
  if (segs.length >= 2) {
    return { start: segs[0], end: segs[segs.length - 1] }
  }
  return { start: segs[0] || visual, end: segs[0] || visual }
}

/** 首尾帧专用画面词：起始帧画开场那一瞬，结束帧画动作完成后的末态。 */
export function defaultShotFramePrompts(shot: Shot, project: Project): { start: string; end: string } {
  const look = lookFromScript(project.script)
  const scene = sceneForShot(shot, project)
  const place = resolveShotPlace(shot, scene)
  const cast = subjectsForShot(shot, project)
  const { start, end } = splitShotContinuity(shot)
  const ar = project.settings?.aspectRatio || '16:9'
  const visual = String(shot.visualPrompt || '').trim()
  const performance = String(shot.videoPrompt || '')
    .replace(/<d>[\s\S]*?<\/d>/gi, '')
    .trim()
  const common = [
    look.style ? `整体影像风格：${look.style}。` : '',
    place.name ? `场景：${place.name}。` : '',
    place.lighting ? `光线：${place.lighting}。` : '',
    cast.length
      ? `画面里的人：${cast.map((item) => (item.description ? `${item.name}（${item.description}）` : item.name)).join('、')}。`
      : '',
    shot.shotSize ? `景别：${shot.shotSize}。` : '',
    shot.blocking ? `站位：${shot.blocking}。` : '',
    shot.propFocus && shot.propFocus !== '无' ? `关键道具：${shot.propFocus}。` : '',
    `画面比例必须是 ${ar}，整张图按这个画幅输出，禁止另一种比例。`
  ].filter(Boolean)
  const still = '只输出一张完整的单画面剧照：不要宫格、不要拼贴、不要编号、不要任何文字和对白字幕。'
  const startPrompt = [
    `这是第 ${shot.index + 1} 镜「${shot.title || '本镜'}」的起始帧，镜头开始的第一格画面，动作还没发生。`,
    start ? `开场状态：${start}。` : '',
    visual ? `画面依据：${visual}。` : '',
    ...common,
    '人物处在动作起点，表情和身体还是进入这一镜时的初始状态，画面要能直接作为视频的第一帧开始运动。',
    still
  ]
    .filter(Boolean)
    .join('\n')
  const endPrompt = [
    `这是第 ${shot.index + 1} 镜「${shot.title || '本镜'}」的结束帧：同一个镜头、同一批人物、同一处场景、同一种光线，只是动作已经走完，停在结束状态。`,
    end ? `结束状态（末态）：${end}。` : '',
    performance && performance !== visual ? `这一镜的动作过程：${performance}。` : '',
    ...common,
    CAMERA_END_TEXT[shot.cameraMovement || 'static'] || CAMERA_END_TEXT.static,
    shot.firstFrameAssetId && '参考图里有本镜的起始帧：必须和它保持同一机位、同一焦段、同一服装、同一光线，只允许人物动作、位置、表情、道具状态和环境细节往前推进；不要换场景、不要换人、不要改变时间。',
    still
  ]
    .filter(Boolean)
    .join('\n')
  return { start: startPrompt, end: endPrompt }
}

export function shotFrameSendPrompt(
  shot: Shot,
  project: Project,
  which: 'start' | 'end'
): string {
  return shotImagePromptDraft(shot, project, which === 'start' ? 'startFramePrompt' : 'endFramePrompt').text
}

/** Resolve pinned inputs for the editor just as the renderer does when it takes its snapshot. */
export function shotPromptSource(project: Project, shot: Shot, field: ShotImagePromptField) {
  const type = field === 'boardPrompt' ? 'shotBoard' : field === 'imagePrompt' ? 'shotImage' : 'shotFrames'
  if (!project.resourcePins?.[type + ':' + shot.id]) return { project, shot }
  const source = resourceInputProject(project, { type, id: shot.id })
  return { project: source, shot: source.shots.find(item => item.id === shot.id)! }
}

export function shotImagePromptDraft(shot: Shot, project: Project, field: ShotImagePromptField, actualIds?: string[]) {
  const bundle = field === 'boardPrompt' ? collectShotBoardRefIds(shot, project) : collectShotRefIds(shot, project)
  let continuity: string | undefined
  if (field === 'startFramePrompt') {
    const ordered = [...project.shots].sort((a, b) => a.index - b.index)
    continuity = ordered[ordered.findIndex(item => item.id === shot.id) - 1]?.lastFrameAssetId
  } else if (field === 'endFramePrompt') continuity = shot.firstFrameAssetId
  const ids = actualIds ?? (continuity && !bundle.ids.includes(continuity) ? [...bundle.ids, continuity] : bundle.ids)
  const rows = ids.map((id, i) => {
    const owner = shotRefOwner(id, shot, project)
    let purpose: string
    if (id === continuity) purpose = field === 'startFramePrompt' ? '衔接上一镜结束时的构图、机位和光线' : '保持本镜首帧的机位、服装和光线'
    else if (owner.kind === 'character') {
      const subject = project.subjects!.find(item => castImage(shot, item) === id)!
      const name = shot.subjectLooks?.[subject.id]?.label || subject.name
      purpose = name + (subject.kind === 'animal' ? '的体型、毛色与外观参考' : '的外观与本镜造型参考')
    } else if (owner.kind === 'scene') purpose = owner.name + '的空间布局与光线参考'
    else if (owner.kind === 'prop') purpose = owner.name + '的道具形状、材质与配色参考'
    else if (owner.kind === 'board' || owner.kind === 'keyframe') purpose = owner.name + '的构图、站位与动作顺序参考'
    else if (bundle.labels[i]?.includes('user product photo')) purpose = '产品外形、包装、标识与颜色参考'
    else purpose = '补充画面细节与风格参考'
    return { id, number: i + 1, kind: 'image' as const, purpose }
  })
  const previous = shot.imagePromptInputs?.[field]
  let text = shot[field] ?? (field === 'boardPrompt' ? defaultBoardPrompt(shot, project)
    : field === 'imagePrompt' ? defaultShotImagePrompt(shot, project)
    : defaultShotFramePrompts(shot, project)[field === 'startFramePrompt' ? 'start' : 'end'])
  // Replace the former generated roster on first open, keeping the rest of a saved draft.
  if (!previous) text = text.replace(/^参考图对照（严格按这个编号理解；这些图只做身份和空间锁定，不是要照抄的成片）：\n(?:图\d+：[^\n]*(?:\n|$))+/m, '')
  syncPrompt({ promptReferenceIds: previous }, rows, false, () => text, value => { text = value }, ids, false)
  return { text, ids }
}

export function shotImagePromptEdit(shot: Shot, field: ShotImagePromptField, text: string, ids: string[]) {
  return { [field]: text, imagePromptInputs: { ...shot.imagePromptInputs, [field]: ids } }
}

function hasStoredPrompt(value: string | undefined): boolean {
  return value != null
}

export function videoSendPrompt(shot: Shot, project: Project): string {
  void project
  // 单一数据源：文本框字段就是接口参数。禁止清洗、补映射、迁移或自动改写。
  return shot.compiledVideoPrompt ?? ''
}

export function rebuildGeneratePrompt(
  kind: 'subject' | 'prop' | 'scene' | 'sceneProps' | 'shotBoard' | 'shotImage' | 'shotVideo',
  project: Project,
  target: Subject | StoryProp | Scene | Shot
): Record<string, string> {
  if (kind === 'subject') {
    return { sheetPrompt: defaultSubjectSheetPrompt(target as Subject, project) }
  }
  if (kind === 'prop') {
    const prop = target as StoryProp
    return { sheetPrompt: defaultPropSheetPrompt(prop, project) }
  }
  if (kind === 'scene') {
    return { platePrompt: defaultScenePlatePrompt(target as Scene, project) }
  }
  if (kind === 'sceneProps') {
    return { propSheetPrompt: defaultScenePropPrompt(target as Scene, project) }
  }
  const shot = target as Shot
  if (kind === 'shotBoard') return { boardPrompt: defaultBoardPrompt(shot, project) }
  if (kind === 'shotImage') return { imagePrompt: defaultShotImagePrompt(shot, project) }
  return { compiledVideoPrompt: defaultVideoSendPrompt(shot, project) }
}

export function fillEmptyGeneratePrompt(
  kind: 'subject' | 'prop' | 'scene' | 'sceneProps' | 'shotBoard' | 'shotImage' | 'shotVideo',
  project: Project,
  target: Subject | StoryProp | Scene | Shot
): Record<string, string> | null {
  if (kind === 'subject') {
    const subject = target as Subject
    if (subject.visualDesignPending) return null
    if (hasStoredPrompt(subject.sheetPrompt)) return null
    return { sheetPrompt: defaultSubjectSheetPrompt(subject, project) }
  }
  if (kind === 'prop') {
    const prop = target as StoryProp
    if (prop.visualDesignPending) return null
    if (hasStoredPrompt(prop.sheetPrompt)) return null
    return { sheetPrompt: defaultPropSheetPrompt(prop, project) }
  }
  if (kind === 'scene') {
    const scene = target as Scene
    if (hasStoredPrompt(scene.platePrompt)) return null
    return { platePrompt: defaultScenePlatePrompt(scene, project) }
  }
  if (kind === 'sceneProps') {
    const scene = target as Scene
    if (hasStoredPrompt(scene.propSheetPrompt)) return null
    return { propSheetPrompt: defaultScenePropPrompt(scene, project) }
  }
  const shot = target as Shot
  if (kind === 'shotBoard') {
    if (hasStoredPrompt(shot.boardPrompt)) return null
    return { boardPrompt: defaultBoardPrompt(shot, project) }
  }
  if (kind === 'shotImage') {
    if (hasStoredPrompt(shot.imagePrompt)) return null
    return { imagePrompt: defaultShotImagePrompt(shot, project) }
  }
  // 视频框永不自动初始化、迁移或回填。只有用户主动点“按分镜重铺”才改它。
  return null
}
