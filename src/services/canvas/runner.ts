import { imageInput } from '@/services/knowledge/imageEvidence'
import { mergeProjectChanges } from '@/services/executor/merge'
import { shouldDelegate, remoteWorkflow } from '@/services/executor/client'
import { withRecoverableExtraction, savedExtractions } from './extractRecovery'
import { extractionInput } from '@/services/assistant/runRecovery'
import { withProductionTask, assertProductionProject } from '@/services/assistant/productionTask'
import { workflowScope } from '@/services/assistant/workflowScope'
import { withResourceRun, publishGeneratedResource, captureResourceRunInput } from './resourceVersionActions'
import { resourceInputProject, resourceOutputs, assignResourceOutputs, allResourceTargets, writeResourceOutputs } from './resourceVersions'
import { mergePlannedShotAssets } from '@/utils/storyboardPlanning'
import { optimizeSceneImagePrompt } from '@/services/ai/scenePromptOptimization'
import { assetStyleBrief } from '@/utils/assetSheetPrompt'
import { optimizeAssetImagePrompt } from '@/services/ai/assetPromptOptimization'
import { VIDEO_H3_V5_10S_WORKFLOW_ID } from '@/services/ai/env'
import { autodlWorkflowForProfile, autodlVideoResolution } from '@/services/ai/autodl'
import { shotSpeechPolicy, speechPolicyIssue } from '@/services/ai/videoSpeechPolicy'
import { optimizeImagePrompt, validatePromptTranslation } from '@/services/ai/promptAssistance'
import { optimizeNodePrompt } from '@/services/ai/promptCoach'
import type { VideoGenInput } from '@/services/ai/video'
import type { Skill } from '@/skills'
import { selectedPromptSkills, withPromptOptimization, withPromptGeneration, type PromptGenerationTrace } from './promptHistory'
import { videoNodeCapabilities, videoNodeMode, videoNodeDuration, videoNodeInputIssue, videoNodeReferenceIds, videoBatchCount } from '@/services/ai/videoNodeCapabilities'
import {
  useProjectStore,
  useAssetsStore,
  useSettingsStore,
  useLibraryStore,
  useScriptsStore
} from '@/stores'
import {
  generateImage,
  generateVideo,
  generateSpeech,
  generateStoryboard,
  generatePlay,
  storyboardToShots,
  applyAestheticToScript,
  isPlayReady,
  buildH3ImageSlots,
  spokenTextOnly,
  compileH3OfficialPrompt,
  extractSpokenFromNotes,
  spokenCueLines,
  enrichVideoPerformance,
  reviewImageQuality,
  reviewVideoQuality,
  reviewSpeechQuality,
  analyzeRemakeVideo,
  remakeShotsFromAnalysis,
  extractTargetDurationSec,
  bindShotVoiceHints,
  FALLBACK_VOICE_PROMPT,
  DIGITAL_HUMAN_VISUAL_LOCK,
  DIGITAL_HUMAN_AESTHETIC,
  DIGITAL_HUMAN_AUDIO_DESCRIPTION,
  DIGITAL_HUMAN_SPEAKER_HINT,
  DIGITAL_HUMAN_SPEAKER_NAME,
  DIGITAL_HUMAN_SCENE_NAME,
  DIGITAL_HUMAN_SCENE_DESCRIPTION,
  DIGITAL_HUMAN_SCENE_ANCHOR,
  DIGITAL_HUMAN_IMAGE_ASSIGNMENT,
  cloneVoiceFromSample,
  synthesizeClonedSpeech
} from '@/services/ai'
import { modelAcceptsReferenceAudio, VOICE_CLONE_MODEL } from '@/services/ai/voiceClone'
import { blobToChatImageUrl } from '@/services/ai/client'
import { isDashScopeEndpoint } from '@/services/ai/dashscopeMedia'
import { getTtsConfig, getVideoPromptStyle, getVideoConfig, autodlVideoProfileId } from '@/services/ai/runtime'
import { sheetBindings } from './assetBindings'
import { shotVideoImageIds, castImage, collectShotRefIds, collectShotBoardRefIds, collectShotKeyframeRefIds, collectShotVideoEntries, packVideoRefEntries, boundSubjectIds, sceneAssetForShot, sceneForShot, subjectsForShot, sceneHasKeyProps } from '@/utils/consistency'
import { resolveShotPlace } from '@/utils/shotPlace'
import { videoRequiresStoryboard } from '@/utils/storyboardGate'
import { stillModeForShot, shotsMissingKeyframe, shotsMissingStoryboard, needsShotFrames, shotUsesFrames } from '@/utils/videoStill'
import {
  extractPlayDirectives,
  extractSceneSlice
} from '@/utils/scriptMarkdown'
import { countAddedPlayScenes } from '@/utils/playContinue'
import {
  needsExternalTts,
  pushHistory,
  resolveH3VoiceMode
} from '@/utils/shot'
import { imageBatchCount, imageModelCapabilities } from '@/services/ai/imageModelCapabilities'
import { rebuildCanvasGraph, absoluteCanvasPosition, nextFreeformPosition, NODE_W } from './layout'
import { emitCanvasActivity, revealCanvas, selectCanvasNode } from './canvasBridge'
import { extractStageLabel, extractStageNoun, nextExtractStage, type ExtractStage } from './pipeline'
import { friendlyAiError, isAbortError, isTimeoutAbort } from '@/services/ai/abort'
import { lookFromScript, lookFromTexts, styleLabel, inferVisualStyleFromText } from '@/utils/visualStyle'
import { aspectToSize } from '@/utils/aspect'
import {
  defaultSubjectPropPrompt,
  boardSendPrompt,
  fillEmptyGeneratePrompt,
  rebuildGeneratePrompt,
  scenePropSendPrompt,
  sceneSendPrompt,
  shotImageSendPrompt,
  shotImagePromptDraft,
  shotVoiceBlock,
  shotH3PromptInput,
  subjectSendPrompt,
  propSendPrompt,
  shotDirectorBrief
} from '@/utils/nodePrompt'
import { playTitleOf, topicFromBrief } from '@/utils/storyBrief'
import { isNodeRunning, mapPool, withNodeJob, VIDEO_GEN_CONCURRENCY } from './jobs'
import { isPlayApproved, PLAY_GATE_MSG } from './playGate'
import { generateFinalCut } from './exportFinal'
import { toDigitalHumanWav, extractVideoLastFrame } from '@/services/ffmpeg'
import { referenceAudioIds, shotVideoInputs, videoReferenceBindings } from './videoReferences'
import { bindLegacyVideoReferences, compileVideoReferenceTokens, displayVideoReferenceTokens } from '@/services/ai/videoReferenceTokens'
import type { Asset, StoryProp, AspectRatio, CanvasNode, GenerationRecord, ID, Project, Scene, Shot, Subject, VideoGenModel, VideoResolution } from '@/types'
import {
  isH3VideoFamily,
  normalizeH3GenMode,
  normalizeVideoGenModel,
  normalizeVideoResolution,
  videoMaxRefImages,
  videoMaxSeconds,
  videoMinSeconds
} from '@/types'
import { canvasReferenceSlotEntries, resolvedCanvasReferenceAssetIds } from '@/services/canvas/references'
import { isNativeH3VideoProfile, isH3WritingProfile, normalizeNativeH3Resolution } from '@/services/ai/nativeH3VideoSettings'

import { h3ImageNodeInput } from '@/services/ai/comfyH3Image'
import { nodeImageResolution } from './nodeGeneration'

function imageNodeInput(type: CanvasNode['type'], entityId: string) {
  const node = useProjectStore().current?.canvas?.nodes.find(n => n.type === type &&
    (n.data.propId === entityId || n.data.subjectId === entityId || n.data.sceneId === entityId || n.data.shotId === entityId))
  return imageSettingsForNode(node)
}
function imageSettingsForNode(node?: CanvasNode) {
  const settings = useSettingsStore().config
  const profile = node?.data.imageProfileId ? settings.images.find(p => p.id === node.data.imageProfileId) : settings.image
  return { ...h3ImageNodeInput(node?.data), h3Resolution: nodeImageResolution(node?.data, profile),
    imageProfileId: node?.data.imageProfileId, model: node?.data.imageModel || profile?.model, seed: imageModelCapabilities(profile, node?.data.imageModel || profile?.model).seed ? node?.data.generationSeed : undefined, quality: node?.data.imageQuality }
}

export type RunProgress = (nodeId: string, msg: string) => void
export type NodeRunOpts = { hd?: boolean }

let pendingRun: NodeRunOpts = {}

function evenPx(n: number) {
  const v = Math.max(2, Math.round(n))
  return v % 2 === 0 ? v : v + 1
}

function imageGenSize(kind: 'shot' | 'sheet' | 'scene', aspectRatio?: AspectRatio) {
  const project = useProjectStore()
  const hd = Boolean(pendingRun.hd)
  if (kind === 'sheet') {
    return hd ? { width: 2560, height: 1440 } : { width: 1792, height: 1024 }
  }
  const base = aspectRatio
    ? aspectToSize(aspectRatio)
    : {
        width: project.current?.settings.width ?? 1280,
        height: project.current?.settings.height ?? 720
      }
  const w = base.width
  const h = base.height
  if (!hd) return { width: w, height: h }
  const scale = Math.max(1, 2048 / Math.max(w, h))
  return { width: evenPx(w * scale), height: evenPx(h * scale) }
}

function canvasNodeAspect(node: CanvasNode | undefined, fallback: AspectRatio): AspectRatio {
  return node?.data.aspectRatio ?? fallback
}

function shotNodeAspect(
  project: NonNullable<ReturnType<typeof useProjectStore>['current']>,
  shotId: string,
  type: 'shotBoard' | 'shotImage' | 'shotVideo'
): AspectRatio {
  return canvasNodeAspect(
    project.canvas?.nodes.find((node) => node.type === type && node.data.shotId === shotId),
    project.settings.aspectRatio
  )
}

function ensureNotCancelled(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('任务已取消', 'AbortError')
}

function patchNode(
  project: ReturnType<typeof useProjectStore>,
  nodeId: string,
  status: CanvasNode['status'],
  error?: string
) {
  const node = project.current?.canvas?.nodes.find((n) => n.id === nodeId)
  if (!node) return
  node.status = status
  node.error = error
}

function resolveLlmModel(override?: string): string | undefined {
  const picked = override?.trim()
  if (picked) return picked
  return useSettingsStore().config.llm.model?.trim() || undefined
}


function nodeActivityLabel(node: CanvasNode, p: NonNullable<ReturnType<typeof useProjectStore>['current']>) {
  const subjects = p.subjects ?? []
  const scenes = p.scenes ?? []
  const shots = p.shots ?? []
  const shotNo = (id?: string) => {
    const shot = shots.find((item) => item.id === id)
    return shot ? `第${shot.index + 1}镜` : '分镜'
  }
  switch (node.type) {
    case 'script':
      return '写完整剧本'
    case 'subject':
      return `四视图「${subjects.find((s) => s.id === node.data.subjectId)?.name || '角色'}」`
    case 'subjectProps':
      return `资产图「${subjects.find((s) => s.id === node.data.subjectId)?.name || '角色'}」`
    case 'prop':
      return `道具多角度「${node.data.label || '道具'}」`
    case 'scene':
      return `场景锚点「${scenes.find((s) => s.id === node.data.sceneId)?.name || '场景'}」`
    case 'sceneProps':
      return `关键道具「${scenes.find((s) => s.id === node.data.sceneId)?.name || '场景'}」`
    case 'shotBoard':
      return `故事看板 ${shotNo(node.data.shotId)}`
    case 'shotImage':
      return `分镜配图 ${shotNo(node.data.shotId)}`
    case 'shotVideo':
      return `分镜视频 ${shotNo(node.data.shotId)}`
    case 'audio':
      return `口播 ${shotNo(node.data.shotId)}`
    case 'export':
    case 'final':
      return '合成成片'
    default:
      return node.data.label || node.type
  }
}

function scriptActivityLabel(kind: 'play' | 'extract' | 'continue', stage?: ExtractStage) {
  if (kind === 'extract') {
    if (stage) return `提炼${extractStageNoun(stage)}`
    return extractStageLabel(useProjectStore().current)
  }
  if (kind === 'continue') return '续写剧本'
  return '写完整剧本'
}

function trackActivity(
  nodeId: string,
  label: string,
  source: 'canvas' | 'agent',
  report?: (msg: string) => void
) {
  emitCanvasActivity({ kind: 'start', nodeId, label, source })
  return {
    progress(msg: string) {
      report?.(msg)
      emitCanvasActivity({ kind: 'progress', nodeId, label, message: msg, source })
    },
    done(message?: string) {
      emitCanvasActivity({ kind: 'done', nodeId, label, message, source })
    },
    fail(e: unknown) {
      emitCanvasActivity({
        kind: 'error',
        nodeId,
        label,
        message: friendlyAiError(e),
        source
      })
    }
  }
}

async function extraRefBlobs(ids: string[] | undefined, label: string) {
  const assets = useAssetsStore()
  const library = useLibraryStore()
  const blobs: Blob[] = []
  const labels: string[] = []
  const seen = new Set<string>()
  for (const id of ids ?? []) {
    if (!id || seen.has(id)) continue
    seen.add(id)
    const b = (await assets.getBlob(id)) || (await library.getBlob(id))
    if (!b) throw new Error(`参考素材 ${id} 无法读取，请重新选择；不会自动替换参考版本`)
    blobs.push(b)
    labels.push(label)
  }
  return { blobs, labels }
}


export async function sheetReferenceInput(project: Project, entity: Subject | Scene) {
  const rows = sheetBindings(project, entity)
  const { blobs } = await extraRefBlobs(rows.map(row => row.id), '')
  return { rows, referenceImages: blobs.length ? blobs : undefined }
}

async function generateSubjectSheetUnversioned(sub: Subject, onProgress?: (msg: string) => void, signal?: AbortSignal) {
  ensureNotCancelled(signal)
  const project = useProjectStore()
  const assets = useAssetsStore()
  if (!project.current) throw new Error('没有打开的项目')
  const source = resourceInputProject(project.current, { type: 'subject', id: sub.id })
  const latest = (source.subjects ?? []).find((s) => s.id === sub.id) || sub
  if (latest.visualDesignPending) throw Error('角色美术设定尚未完成，请先重试提炼角色')
  const generationSettings = imageNodeInput('subject', latest.id)
  const look = lookFromScript(source.script)
  const style = look.style
  const refs = await sheetReferenceInput(source, latest)
  const prompt = subjectSendPrompt(latest, source)
  if (prompt !== (latest.sheetPrompt || '')) {
    project.updateSubject(latest.id, { sheetPrompt: prompt })
  }
  onProgress?.(refs.rows.length ? `生成四视图（${refs.rows.length} 张参考）...` : '生成四视图...')
  const size = imageGenSize('sheet')
  if (project.current?.id === source.id) captureResourceRunInput(project.current, { type: 'subject', id: latest.id })
  const result = await generateImage(
    {
      prompt,
      style,
      ...generationSettings,
      width: size.width,
      height: size.height,
      aspectRatio: '16:9',
      outputBackground: 'white',
      referenceImages: refs.referenceImages,
      signal
    },
    onProgress,
    imageInput(source, { type: 'subject', id: latest.id }, prompt)
  )
  const asset = await assets.add(result.blob, 'image', 'ai-generated', {
    generation: result.generation,
    filename: `turnaround_${latest.name}_${Date.now().toString(36)}`,
    prompt,
    projectId: source.id
  })
  onProgress?.('校验人设图片文件...')
  const quality = await reviewImageQuality(result.blob, prompt, signal)
  if (!quality.passed) throw new Error(`四视图文件无效：${quality.issues.join('；')}`)
  await publishGeneratedResource(source.id, { type: 'subject', id: latest.id }, { output: asset.id })
  await project.save()
  return asset
}

async function generatePropSheetUnversioned(prop: StoryProp, onProgress?: (msg: string) => void, signal?: AbortSignal) {
  ensureNotCancelled(signal)
  const project = useProjectStore()
  const assets = useAssetsStore()
  const current = project.current && resourceInputProject(project.current, { type: 'prop', id: prop.id })
  const latest = current?.props?.find(item => item.id === prop.id)
  if (!current || !latest) throw new Error('找不到道具')
  if (latest.visualDesignPending) throw Error('道具美术设定尚未完成，请先重试提炼角色')
  const node = current.canvas?.nodes.find(item => item.type === 'prop' && item.data.propId === latest.id)
  const prompt = propSendPrompt(latest, current)
  const generationSettings = imageNodeInput('prop', latest.id)
  const refs = await extraRefBlobs(latest.referenceAssetIds, `道具「${latest.name}」参考，外观保持一致`)
  const size = imageGenSize('sheet')
  onProgress?.('生成道具多角度图…')
  if (project.current?.id === current.id) captureResourceRunInput(project.current, { type: 'prop', id: latest.id })
  const result = await generateImage({
    prompt,
    style: lookFromScript(current.script).style,
    ...generationSettings,
    ...size,
    aspectRatio: '16:9',
    outputBackground: 'white',
    referenceImages: refs.blobs.length ? refs.blobs : undefined,
    referenceLabels: refs.labels.length ? refs.labels : undefined,
    signal
  }, onProgress, imageInput(current, { type: 'prop', id: latest.id }, prompt))
  const quality = await reviewImageQuality(result.blob, prompt, signal)
  if (!quality.passed) throw new Error(`道具图片无效：${quality.issues.join('；')}`)
  ensureNotCancelled(signal)
  const asset = await assets.add(result.blob, 'image', 'ai-generated', {
    generation: result.generation,
    filename: `prop_${latest.name}_${Date.now().toString(36)}`,
    prompt,
    projectId: current.id
  })
  await publishGeneratedResource(current.id, { type: 'prop', id: latest.id }, { output: asset.id })
  return asset
}

async function generateScenePropSheetUnversioned(
  scn: Scene,
  onProgress?: (msg: string) => void,
  signal?: AbortSignal
) {
  ensureNotCancelled(signal)
  const project = useProjectStore()
  const assets = useAssetsStore()
  if (!project.current) throw new Error('没有打开的项目')
  const source = resourceInputProject(project.current, { type: 'sceneProps', id: scn.id })
  const latest = (source.scenes ?? []).find((s) => s.id === scn.id) || scn
  if (!sceneHasKeyProps(latest)) throw new Error('当前场景没有关键道具；请先填写 1—4 件明显或推动剧情的道具')
  const generationSettings = imageNodeInput('sceneProps', latest.id)
  const look = lookFromScript(source.script)
  const style = look.style
  const prompt = scenePropSendPrompt(latest, source)
  if (!latest.propSheetPrompt?.trim()) {
    project.updateScene(latest.id, { propSheetPrompt: prompt })
  }
  const refs: Blob[] = []
  const labels: string[] = []
  if (latest.plateAssetId) {
    const plate = await assets.getBlob(latest.plateAssetId)
    if (plate) {
      refs.push(plate)
      labels.push(`场景锚点「${latest.name}」，关键道具的时代、材质与配色必须匹配这个场景`)
    }
  }
  const extras = await extraRefBlobs(latest.propReferenceAssetIds, `关键道具补充参考，物件外观必须一致`)
  refs.push(...extras.blobs)
  labels.push(...extras.labels)
  const clippedRefs = refs.slice(0, 10)
  const clippedLabels = labels.slice(0, 10)
  onProgress?.(clippedRefs.length ? `生成关键道具图（${clippedRefs.length} 张参考）...` : '生成关键道具图...')
  const size = imageGenSize('sheet')
  if (project.current?.id === source.id) captureResourceRunInput(project.current, { type: 'sceneProps', id: latest.id })
  const result = await generateImage(
    {
      prompt,
      style,
      ...generationSettings,
      width: size.width,
      height: size.height,
      aspectRatio: '16:9',
      referenceImages: clippedRefs.length ? clippedRefs : undefined,
      referenceLabels: clippedLabels.length ? clippedLabels : undefined,
      signal
    },
    onProgress
  )
  const asset = await assets.add(result.blob, 'image', 'ai-generated', {
    generation: result.generation,
    filename: `scene_props_${latest.name}_${Date.now().toString(36)}`,
    prompt,
    projectId: source.id
  })
  onProgress?.('校验关键道具图文件...')
  const quality = await reviewImageQuality(result.blob, prompt, signal)
  if (!quality.passed) throw new Error(`关键道具图文件无效：${quality.issues.join('；')}`)
  await publishGeneratedResource(source.id, { type: 'sceneProps', id: latest.id }, { output: asset.id })
  await project.save()
  return asset
}

async function generateScenePlateUnversioned(scn: Scene, onProgress?: (msg: string) => void, signal?: AbortSignal) {
  ensureNotCancelled(signal)
  const project = useProjectStore()
  const assets = useAssetsStore()
  if (!project.current) throw new Error('没有打开的项目')
  const source = resourceInputProject(project.current, { type: 'scene', id: scn.id })
  const latest = (source.scenes ?? []).find((s) => s.id === scn.id) || scn
  const generationSettings = imageNodeInput('scene', latest.id)
  const look = lookFromScript(source.script)
  const style = look.style
  const refs = await sheetReferenceInput(source, latest)
  const prompt = sceneSendPrompt(latest, source)
  if (!latest.platePrompt?.trim()) {
    project.updateScene(latest.id, { platePrompt: prompt })
  }
  onProgress?.(refs.rows.length ? `生成场景锚点图（${refs.rows.length} 张参考）...` : '生成场景锚点图...')
  const size = imageGenSize('sheet')
  if (project.current?.id === source.id) captureResourceRunInput(project.current, { type: 'scene', id: latest.id })
  const result = await generateImage(
    {
      prompt,
      style,
      ...generationSettings,
      width: size.width,
      height: size.height,
      aspectRatio: '16:9',
      referenceImages: refs.referenceImages,
      signal
    },
    onProgress,
    imageInput(source, { type: 'scene', id: latest.id }, prompt)
  )
  const asset = await assets.add(result.blob, 'image', 'ai-generated', {
    generation: result.generation,
    filename: `anchors_${latest.name}_${Date.now().toString(36)}`,
    prompt,
    projectId: source.id
  })
  onProgress?.('校验场景图片文件...')
  const quality = await reviewImageQuality(result.blob, prompt, signal)
  if (!quality.passed) throw new Error(`场景锚点图文件无效：${quality.issues.join('；')}`)
  await publishGeneratedResource(source.id, { type: 'scene', id: latest.id }, { output: asset.id })
  await project.save()
  return asset
}

async function generateShotBoardUnversioned(shot: Shot, onProgress?: (msg: string) => void, signal?: AbortSignal) {
  ensureNotCancelled(signal)
  const project = useProjectStore()
  if (project.current && !videoRequiresStoryboard(project.current)) {
    return generateShotImage(shot, onProgress, signal)
  }
  const assets = useAssetsStore()
  if (!project.current) throw new Error('没有打开的项目')
  const rebound = boundSubjectIds(shot, project.current.subjects ?? [])
  if (rebound.length) {
    project.updateShot(shot.id, { subjectIds: rebound })
    shot = project.current.shots.find((s) => s.id === shot.id) || { ...shot, subjectIds: rebound }
  }
  const source = resourceInputProject(project.current!, { type: 'shotBoard', id: shot.id })
  shot = source.shots.find(s => s.id === shot.id) || shot
  captureResourceRunInput(source, { type: 'shotBoard', id: shot.id })
  const generationSettings = imageNodeInput('shotBoard', shot.id)
  const look = lookFromScript(source.script)
  const style = look.style
  const bundle = collectShotBoardRefIds(shot, source)
  const blobs: Blob[] = []
  const labels: string[] = []
  for (let i = 0; i < bundle.ids.length; i++) {
    const b = (await assets.getBlob(bundle.ids[i])) || (await useLibraryStore().getBlob(bundle.ids[i]))
    if (!b) throw new Error(`参考素材 ${bundle.ids[i]} 无法读取，请重新选择；不会自动替换参考版本`)
    blobs.push(b)
    labels.push(bundle.labels[i])
  }
  const prompt = boardSendPrompt(shot, source)
  onProgress?.(blobs.length ? `画故事看板（${blobs.length} 张参考）...` : '画故事看板...')
  const aspectRatio = shotNodeAspect(source, shot.id, 'shotBoard')
  const size = imageGenSize('shot', aspectRatio)
  if (project.current?.id === source.id) captureResourceRunInput(project.current, { type: 'shotBoard', id: shot.id })
  const result = await generateImage(
    {
      prompt,
      style,
      ...generationSettings,
      width: size.width,
      height: size.height,
      aspectRatio,
      referenceImages: blobs.length ? blobs : undefined,
      referenceLabels: labels.length ? labels : undefined,
      signal
    },
    onProgress,
    imageInput(source, { type: 'shotBoard', id: shot.id }, prompt)
  )
  const asset = await assets.add(result.blob, 'image', 'ai-generated', {
    generation: result.generation && { ...result.generation, promptReferences: bundle.ids.map((assetId, i) => ({ assetId, kind: 'image' as const, number: i + 1 })) },
    filename: `board_${shot.index + 1}_${Date.now().toString(36)}`,
    prompt,
    projectId: source.id,
    shotId: shot.id
  })
  onProgress?.('校验故事看板文件...')
  const quality = await reviewImageQuality(result.blob, prompt, signal)
  if (!quality.passed) throw new Error(`故事看板文件无效：${quality.issues.join('；')}`)
  await publishGeneratedResource(source.id, { type: 'shotBoard', id: shot.id }, { output: asset.id })
  await project.save()
  return asset
}

async function generateShotImageUnversioned(shot: Shot, onProgress?: (msg: string) => void, signal?: AbortSignal) {
  ensureNotCancelled(signal)
  const project = useProjectStore()
  const assets = useAssetsStore()
  if (!project.current) throw new Error('没有打开的项目')
  const ownerId = project.current.id
  const checkOwner = () => { if (project.current?.id !== ownerId) throw new Error('已切换项目，请返回原项目继续生成') }
  const rebound = boundSubjectIds(shot, project.current.subjects ?? [])
  if (rebound.length) {
    project.updateShot(shot.id, { subjectIds: rebound })
    shot = project.current.shots.find((s) => s.id === shot.id) || { ...shot, subjectIds: rebound }
  }
  if (videoRequiresStoryboard(project.current) && !shot.boardAssetId) {
    await generateShotBoard(shot, onProgress, signal)
    checkOwner()
    shot = project.current.shots.find((s) => s.id === shot.id) || shot
  } else {
    for (const sub of subjectsForShot(shot, project.current)) {
      const latest = (project.current.subjects ?? []).find((item) => item.id === sub.id) || sub
      if (castImage(shot, latest)) continue
      onProgress?.(`先补「${latest.name}」角色设计图…`)
      await generateSubjectSheet(latest, onProgress, signal)
      checkOwner()
    }
    const scene = sceneAssetForShot(shot, project.current)
    if (scene && !scene.plateAssetId) {
      onProgress?.(`先补场景「${scene.name}」…`)
      await generateScenePlate(scene, onProgress, signal)
      checkOwner()
    }
    shot = project.current.shots.find((s) => s.id === shot.id) || shot
  }
  const source = resourceInputProject(project.current!, { type: 'shotImage', id: shot.id })
  shot = source.shots.find(s => s.id === shot.id) || shot
  captureResourceRunInput(source, { type: 'shotImage', id: shot.id })
  const generationSettings = imageNodeInput('shotImage', shot.id)
  const look = lookFromScript(source.script)
  const style = look.style
  const bundle = videoRequiresStoryboard(source)
    ? collectShotRefIds(shot, source)
    : collectShotKeyframeRefIds(shot, source)
  const blobs: Blob[] = []
  const labels: string[] = []
  const library = useLibraryStore()
  for (let i = 0; i < bundle.ids.length; i++) {
    const b = (await assets.getBlob(bundle.ids[i])) || (await library.getBlob(bundle.ids[i]))
    if (!b) throw new Error(`参考素材 ${bundle.ids[i]} 无法读取，请重新选择；不会自动替换参考版本`)
    blobs.push(b)
    labels.push(bundle.labels[i])
  }
  const prompt = shotImageSendPrompt(shot, source)
  onProgress?.(blobs.length ? `画四宫格关键帧（${blobs.length} 张人物/场景参考）...` : '画四宫格关键帧...')
  const aspectRatio = shotNodeAspect(source, shot.id, 'shotImage')
  const size = imageGenSize('shot', aspectRatio)
  if (project.current?.id === source.id) captureResourceRunInput(project.current, { type: 'shotImage', id: shot.id })
  const result = await generateImage(
    {
      prompt,
      style,
      ...generationSettings,
      width: size.width,
      height: size.height,
      aspectRatio,
      referenceImages: blobs.length ? blobs : undefined,
      referenceLabels: labels.length ? labels : undefined,
      signal
    },
    onProgress,
    imageInput(source, { type: 'shotImage', id: shot.id }, prompt)
  )
  const asset = await assets.add(result.blob, 'image', 'ai-generated', {
    generation: result.generation && { ...result.generation, promptReferences: bundle.ids.map((assetId, i) => ({ assetId, kind: 'image' as const, number: i + 1 })) },
    filename: `shot_${shot.index + 1}_${Date.now().toString(36)}`,
    prompt,
    projectId: source.id,
    shotId: shot.id
  })
  onProgress?.('校验关键帧文件...')
  const quality = await reviewImageQuality(result.blob, prompt, signal)
  if (!quality.passed) throw new Error(`关键帧文件无效：${quality.issues.join('；')}`)
  await publishGeneratedResource(source.id, { type: 'shotImage', id: shot.id }, { output: asset.id })
  await project.save()
  return asset
}

function refreshShot(shotId: string): Shot {
  const shot = useProjectStore().current?.shots.find((item) => item.id === shotId)
  if (!shot) throw new Error('找不到分镜')
  return shot
}

/** 本镜出场人物 + 所在场景的参考图，用来合成首尾帧。看板模式再带上故事看板。 */
async function collectFrameRefBlobs(
  shot: Shot,
  project: Project,
  onProgress?: (msg: string) => void
): Promise<{ blobs: Blob[]; labels: string[]; ids: string[] }> {
  const assets = useAssetsStore()
  const library = useLibraryStore()
  // 帧图要的是「这一格画面长什么样」，所以用完整参考包（四视图 + 道具 + 场景底板），
  // 不用四宫格关键帧 —— 那是网格版式，拿来当首尾帧会把宫格画进去。
  const bundle = collectShotRefIds(shot, project)
  const blobs: Blob[] = []
  const labels: string[] = []
  for (let i = 0; i < bundle.ids.length; i++) {
    const blob = (await assets.getBlob(bundle.ids[i])) || (await library.getBlob(bundle.ids[i]))
    if (!blob) throw new Error(`参考素材 ${bundle.ids[i]} 无法读取，请重新选择；不会自动替换参考版本`)
    blobs.push(blob)
    labels.push(bundle.labels[i])
  }
  if (!blobs.length) {
    onProgress?.('没有人物/场景参考图，先按分镜描述直接画帧。')
  }
  return { blobs, labels, ids: bundle.ids }
}

/** 画一张帧图并落到资源库 */
async function renderShotFrame(
  shot: Shot,
  which: 'start' | 'end',
  blobs: Blob[],
  labels: string[],
  onProgress?: (msg: string) => void,
  signal?: AbortSignal,
  sourceOverride?: Project,
  referenceIds?: string[]
) {
  const project = useProjectStore()
  const assets = useAssetsStore()
  if (!project.current) throw new Error('没有打开的项目')
  const source = sourceOverride || resourceInputProject(project.current, { type: 'shotFrames', id: shot.id })
  const prompt = shotImagePromptDraft(shot, source, which === 'start' ? 'startFramePrompt' : 'endFramePrompt', referenceIds).text
  const look = lookFromScript(source.script)
  const frameNode = source.canvas?.nodes.find(n => n.type === 'shotFrames' && n.data.shotId === shot.id)
  const aspectRatio = frameNode ? canvasNodeAspect(frameNode, source.settings.aspectRatio)
    : shotNodeAspect(source, shot.id, 'shotImage')
  const size = imageGenSize('shot', aspectRatio)
  const word = which === 'start' ? '起始帧' : '结束帧'
  onProgress?.(`画这一镜的${word}（${blobs.length} 张人物/场景参考）...`)
  const fail = (e: any) => {
    const reason = friendlyAiError(e) || e?.message || '未知原因'
    // 把失败定位到「第几镜的哪一张帧」，否则节点上只显示一句笼统的失败
    return new Error(`第 ${shot.index + 1} 镜${word}没画出来：${reason}`)
  }
  let result
  try {
    result = await generateImage(
      {
        prompt,
        style: look.style,
        ...imageSettingsForNode(frameNode),
        width: size.width,
        height: size.height,
        aspectRatio,
        referenceImages: blobs.length ? blobs : undefined,
        referenceLabels: labels.length ? labels : undefined,
        signal
      },
      onProgress
    )
  } catch (e: any) {
    throw fail(e)
  }
  onProgress?.(`校验${word}文件...`)
  const quality = await reviewImageQuality(result.blob, prompt, signal)
  if (!quality.passed) throw fail(new Error(`${word}文件无效：${quality.issues.join('；')}`))
  try {
    const asset = await assets.add(result.blob, 'image', 'ai-generated', {
      generation: result.generation && { ...result.generation, promptReferences: referenceIds?.map((assetId, i) => ({ assetId, kind: 'image' as const, number: i + 1 })) },
      filename: `shot${shot.index + 1}_${which}frame_${Date.now().toString(36)}`,
      prompt,
      projectId: source.id,
      shotId: shot.id
    })
    return asset
  } catch (e: any) {
    throw fail(e)
  }
}

/**
 * 首尾帧：用本镜的人物 + 场景，专门合成「开始这一帧」和「结束这一帧」。
 * 结束帧把刚画好的起始帧也当参考图，保证同一镜内脸、服装、机位、光线一致；
 * 起始帧则把上一镜的结束帧带上，让镜与镜之间接着走。
 */
async function generateShotFramePairUnversioned(
  shot: Shot,
  onProgress?: (msg: string) => void,
  signal?: AbortSignal
) {
  ensureNotCancelled(signal)
  const project = useProjectStore()
  const assets = useAssetsStore()
  if (!project.current) throw new Error('没有打开的项目')
  const ownerId = project.current.id
  const checkOwner = () => { if (project.current?.id !== ownerId) throw new Error('已切换项目，请返回原项目继续生成') }
  const rebound = boundSubjectIds(shot, project.current.subjects ?? [])
  if (rebound.length) {
    project.updateShot(shot.id, { subjectIds: rebound })
    shot = refreshShot(shot.id)
  }
  // 补依赖只为了让帧图更准，不是画帧的前提：哪一张没补上都只记一笔，照常画帧。
  // 以前这里一失败整对帧就没了，界面上表现为「点了生成、什么都没出来」。
  // 首尾帧镜头不补故事看板——视频吃的就是这两张帧，看板在这条链路里是多余的。
  try {
    if (videoRequiresStoryboard(project.current) && !shotUsesFrames(shot, project.current) && !shot.boardAssetId) {
      await generateShotBoard(shot, onProgress, signal)
      checkOwner()
      shot = refreshShot(shot.id)
    } else {
      for (const sub of subjectsForShot(shot, project.current)) {
        const latest = (project.current.subjects ?? []).find((item) => item.id === sub.id) || sub
        if (castImage(shot, latest)) continue
        onProgress?.(`先补「${latest.name}」角色设计图…`)
        await generateSubjectSheet(latest, onProgress, signal)
        checkOwner()
      }
      const scene = sceneAssetForShot(shot, project.current)
      if (scene && !scene.plateAssetId) {
        onProgress?.(`先补场景「${scene.name}」…`)
        await generateScenePlate(scene, onProgress, signal)
        checkOwner()
      }
      shot = refreshShot(shot.id)
    }
  } catch (e: any) {
    checkOwner()
    onProgress?.(`依赖没补齐（${friendlyAiError(e) || e?.message || '未知原因'}），先按现有参考画帧。`)
    shot = refreshShot(shot.id)
  }
  const source = resourceInputProject(project.current!, { type: 'shotFrames', id: shot.id })
  shot = source.shots.find(s => s.id === shot.id) || shot
  captureResourceRunInput(source, { type: 'shotFrames', id: shot.id })
  const { blobs, labels, ids } = await collectFrameRefBlobs(shot, source, onProgress)

  // 起始帧：带上上一镜的结束帧，衔接从上一镜的画面接着走
  const ordered = [...source.shots].sort((a, b) => a.index - b.index)
  const pos = ordered.findIndex((item) => item.id === shot.id)
  const prevShot = pos > 0 ? ordered[pos - 1] : undefined
  const prevTailId = pos > 0 ? prevShot?.lastFrameAssetId : undefined
  const startBlobs = [...blobs]
  const startLabels = [...labels]
  const startIds = [...ids]
  if (prevTailId && !ids.includes(prevTailId)) {
    const tail = await tryLoadRefImageBlob(prevTailId)
    if (tail) {
      startBlobs.push(tail)
      startIds.push(prevTailId)
      startLabels.push('the last frame of the previous shot; continue from this exact framing and lighting')
    }
  }
  const startAsset = await renderShotFrame(shot, 'start', startBlobs, startLabels, onProgress, signal, source, startIds)
  await publishGeneratedResource(source.id, { type: 'shotFrames', id: shot.id }, { first: startAsset.id }, true)
  shot = { ...shot, firstFrameAssetId: startAsset.id }

  // 结束帧：把刚画好的起始帧放进去，锁住同一镜的人物、机位和光线
  const startBlob = await assets.getBlob(startAsset.id)
  if (!startBlob) throw new Error('刚生成的首帧无法读取，已保留首帧候选，请重试')
  const endBlobs = [...blobs, startBlob]
  const endLabels = [
    ...labels,
    'the first frame of this same shot; keep identical camera, lens, outfit and lighting'
  ]
  const endAsset = await renderShotFrame(shot, 'end', endBlobs, endLabels, onProgress, signal, source, [...ids, startAsset.id])
  await publishGeneratedResource(source.id, { type: 'shotFrames', id: shot.id }, { first: startAsset.id, last: endAsset.id })
  onProgress?.('起始帧和结束帧都已生成，可以直接出视频了。')
  return { first: startAsset, last: endAsset }
}

/** 只重画一张帧（起始帧或结束帧） */
async function regenerateShotFrameUnversioned(
  shot: Shot,
  which: 'start' | 'end',
  onProgress?: (msg: string) => void,
  signal?: AbortSignal
) {
  ensureNotCancelled(signal)
  const project = useProjectStore()
  const assets = useAssetsStore()
  if (!project.current) throw new Error('没有打开的项目')
  const source = resourceInputProject(project.current, { type: 'shotFrames', id: shot.id })
  shot = source.shots.find(s => s.id === shot.id) || shot
  const { blobs, labels, ids } = await collectFrameRefBlobs(shot, source, onProgress)
  if (which === 'end') {
    const firstId = shot.firstFrameAssetId
    const first = firstId ? await tryLoadRefImageBlob(firstId) : undefined
    if (first && !ids.includes(firstId!)) {
      blobs.push(first)
      ids.push(firstId!)
      labels.push('the first frame of this same shot; keep identical camera, lens, outfit and lighting')
    }
  } else {
    const ordered = [...source.shots].sort((a, b) => a.index - b.index)
    const pos = ordered.findIndex((item) => item.id === shot.id)
    const prevTailId = pos > 0 ? ordered[pos - 1]?.lastFrameAssetId : undefined
    const tail = prevTailId ? await tryLoadRefImageBlob(prevTailId) : undefined
    if (tail && !ids.includes(prevTailId!)) {
      blobs.push(tail)
      ids.push(prevTailId!)
      labels.push('the last frame of the previous shot; continue from this exact framing and lighting')
    }
  }
  const asset = await renderShotFrame(shot, which, blobs, labels, onProgress, signal, source, ids)
  const outputs = { ...resourceOutputs(source, { type: 'shotFrames', id: shot.id }), [which === 'start' ? 'first' : 'last']: asset.id }
  await publishGeneratedResource(source.id, { type: 'shotFrames', id: shot.id }, outputs, !(outputs.first && outputs.last))
  return asset
}

async function ensureShotVideoRefs(shot: Shot, onProgress?: (msg: string) => void, signal?: AbortSignal) {
  const project = useProjectStore()
  if (!project.current) throw new Error('没有打开的项目')
  const ownerId = project.current.id
  const checkOwner = () => { if (project.current?.id !== ownerId) throw new Error('已切换项目，请返回原项目继续生成') }
  for (const sub of subjectsForShot(shot, project.current)) {
    const latest = (project.current.subjects ?? []).find((item) => item.id === sub.id) || sub
    if (castImage(shot, latest)) continue
    onProgress?.(`先补「${latest.name}」角色设计图…`)
    await generateSubjectSheet(latest, onProgress, signal)
    checkOwner()
  }
  const scene = sceneAssetForShot(shot, project.current)
  if (scene) {
    if (shot.sceneId !== scene.id) {
      project.updateShot(shot.id, { sceneId: scene.id })
    }
    const latestScene = (project.current.scenes ?? []).find((item) => item.id === scene.id) || scene
    if (!latestScene.plateAssetId) {
      onProgress?.(`先补场景「${latestScene.name}」…`)
      await generateScenePlate(latestScene, onProgress, signal)
      checkOwner()
    }
  }
  shot = refreshShot(shot.id)
  // 走首尾帧的镜头视频直接吃起始帧/结束帧，出片前不再补关键帧/看板
  const stillMode = stillModeForShot(shot, project.current)
  if (!shotUsesFrames(shot, project.current) && stillMode === 'storyboard' && !shot.boardAssetId) {
    onProgress?.('先补本镜故事看板…')
    await generateShotBoard(shot, onProgress, signal)
  } else if (!shotUsesFrames(shot, project.current) && stillMode === 'keyframe' && !shot.imageAssetId) {
    onProgress?.('先生成本镜四宫格关键帧…')
    await generateShotImage(shot, onProgress, signal)
  }
  checkOwner()
  return refreshShot(shot.id)
}

/**
 * 智能口播单镜重做：只允许项目上传的人物图作为唯一视觉参考。
 * 不能走电影分镜的“人设图 + 场景图 + 故事看板”收集器，否则会丢掉原人物并随机造人。
 */
async function regenerateDigitalHumanShot(
  shot: Shot,
  trace: PromptGenerationTrace,
  onProgress?: (msg: string) => void,
  signal?: AbortSignal,
  source?: Project
) {
  const project = useProjectStore()
  const assets = useAssetsStore()
  const p = source || (project.current && resourceInputProject(project.current, { type: 'shotVideo', id: shot.id }))
  const flow = p?.speechWorkflow
  if (!p || p.pipelineMode !== 'smart-speech' || flow?.mode !== 'digital-human') {
    throw new Error('当前不是数字人口播项目')
  }
  const aspectRatio = shotNodeAspect(p, shot.id, 'shotVideo')
  const videoSize = aspectToSize(aspectRatio)
  const referenceId = flow.imageAssetId
  if (!referenceId) {
    throw new Error('数字人口播人物参考图已丢失，已阻止随机生成人物。请重新上传人物图后再生成。')
  }
  const referenceBlob = await assets.getBlob(referenceId)
  if (!referenceBlob) {
    throw new Error('数字人口播人物参考图文件读取失败，已阻止提交生成任务。')
  }
  const spoken = spokenTextOnly(shot.voiceover || '')
  if (!spoken) throw new Error('该镜头没有口播原文')
  let cloned = flow.clonedVoiceId
    ? { voiceId: flow.clonedVoiceId, model: flow.clonedVoiceModel || 'qwen3-tts-vc-2026-01-22' }
    : null
  if (!cloned) {
    const sampleId = flow.voiceSampleAssetId || flow.audioAssetId
    const sampleBlob = sampleId ? await assets.getBlob(sampleId) : undefined
    if (!sampleBlob) throw new Error('缺少声音样本，无法克隆音色后再按台词合成')
    onProgress?.('正在用上传音频克隆音色…')
    cloned = await cloneVoiceFromSample(sampleBlob, `aicut${p.id.replace(/[^a-z0-9]/gi, '').slice(-8)}`, signal)
    const voice = cloned
    await project.mutateResourceProject(p.id, latest => {
      if (latest.speechWorkflow) latest.speechWorkflow = { ...latest.speechWorkflow, clonedVoiceId: voice.voiceId, clonedVoiceModel: voice.model, updatedAt: Date.now() }
    })
  }
  if (project.current?.id !== p.id) throw new Error('已切换项目，已停止提交新的口播请求')
  const voice = cloned
  let speechBlob!: Blob
  const speechAsset = await withResourceRun({ type: 'audio', id: shot.id }, signal, async () => {
    onProgress?.('正在用克隆音色按台词合成人声…')
    const rawSpeech = await synthesizeClonedSpeech(spoken, voice.voiceId, voice.model, signal)
    speechBlob = (await toDigitalHumanWav(rawSpeech, onProgress)).blob
    const asset = await assets.add(speechBlob, 'audio', 'ai-generated', {
      generation: { version: 1, kind: 'audio', createdAt: Date.now(), model: voice.model, prompt: spoken, voice: voice.voiceId,
        promptReferences: (flow.voiceSampleAssetId || flow.audioAssetId) ? [{ assetId: (flow.voiceSampleAssetId || flow.audioAssetId)!, kind: 'audio', number: 1 }] : [] },
      filename: `口播_${String(shot.index + 1).padStart(2, '0')}_${Date.now().toString(36)}.wav`, prompt: spoken, projectId: p.id, shotId: shot.id
    })
    await publishGeneratedResource(p.id, { type: 'audio', id: shot.id }, { output: asset.id })
    return asset
  })
  if (project.current?.id !== p.id) throw new Error('口播已保存到原项目；项目已切换，已停止提交视频请求')

  onProgress?.('已锁定项目人物图（唯一参考），正在生成同人物口播…')
  const result = await generateTrackedVideo(trace,
    {
      imageBlob: referenceBlob,
      referenceBindings: videoReferenceBindings([referenceId], [speechAsset.id]),
      prompt: DIGITAL_HUMAN_VISUAL_LOCK,
      aesthetic: DIGITAL_HUMAN_AESTHETIC,
      audioDescription: DIGITAL_HUMAN_AUDIO_DESCRIPTION,
      voiceover: spoken,
      voiceMode: 'dialogue',
      speakerHint: DIGITAL_HUMAN_SPEAKER_HINT,
      speakerName: DIGITAL_HUMAN_SPEAKER_NAME,
      onScreenNames: [DIGITAL_HUMAN_SPEAKER_NAME],
      sceneName: DIGITAL_HUMAN_SCENE_NAME,
      sceneDescription: DIGITAL_HUMAN_SCENE_DESCRIPTION,
      sceneAnchor: DIGITAL_HUMAN_SCENE_ANCHOR,
      shotTitle: 'Locked single-person talking head',
      imageAssignments: [DIGITAL_HUMAN_IMAGE_ASSIGNMENT],
      duration: Math.min(15, Math.max(5, Math.ceil(shot.duration))),
      width: videoSize.width,
      height: videoSize.height,
      aspectRatio,
      cameraMovement: 'static',
      audioBlob: speechBlob,
      audioSync: true,
      promptAsIs: true,
      mode: 'I2VA',
      videoProfileId: canvasVideoProfileForShot(shot, p),
      signal,
      resumeTaskId: shot.videoTaskId,
      onTaskSubmitted: async (taskId) => {
        await project.mutateResourceProject(p.id, latest => { const item = latest.shots.find(s => s.id === shot.id); if (item) item.videoTaskId = taskId })
      }
    },
    onProgress
  )
  ensureNotCancelled(signal)
  const quality = await reviewVideoQuality(result.blob, result.prompt, signal)
  if (!quality.passed) throw new Error(`视频文件无效：${quality.issues.join('；')}`)
  const asset = await assets.add(result.blob, 'video', 'ai-generated', {
    generation: result.generation,
    filename: `digital_human_${shot.index + 1}_${Date.now().toString(36)}.mp4`,
    prompt: result.prompt,
    projectId: p.id,
    shotId: shot.id
  })
  await trace.result(asset)
  await publishGeneratedResource(asset.projectId!, { type: 'shotVideo', id: shot.id }, { output: asset.id })
  await project.mutateResourceProject(p.id, latest => {
    const item = latest.shots.find(s => s.id === shot.id)
    if (item) item.videoTaskId = undefined
  })
  return asset
}

async function loadRefImageBlob(id: ID, label: string): Promise<Blob> {
  const assets = useAssetsStore()
  const library = useLibraryStore()
  const blob = (await assets.getBlob(id)) || (await library.getBlob(id))
  if (!blob) throw new Error(`${label}读取失败`)
  return blob
}

/** 软读取参考图：图丢了/读不出来就当没有，不抛错。用于「有就用、没有就降级」的场景。 */
async function tryLoadRefImageBlob(id: ID): Promise<Blob | undefined> {
  const assets = useAssetsStore()
  const library = useLibraryStore()
  try {
    return (await assets.getBlob(id)) || (await library.getBlob(id)) || undefined
  } catch {
    return undefined
  }
}

function canvasVideoNodeForShot(shot: Shot, source = useProjectStore().current) {
  return source?.canvas?.nodes.find(
    (n) => n.type === 'shotVideo' && n.data.shotId === shot.id
  )
}

function canvasVideoProfileForShot(shot: Shot, source = useProjectStore().current) {
  return canvasVideoNodeForShot(shot, source)?.data.videoProfileId || shot.videoProfileId
}

function canvasVideoModelForShot(shot: Shot, source = useProjectStore().current): VideoGenModel {
  const nodeModel = canvasVideoNodeForShot(shot, source)?.data.videoModel
  if (nodeModel) return normalizeVideoGenModel(nodeModel)
  // 节点没单独选过时，跟「创作偏好」里选的默认视频模型走
  const preferred = useSettingsStore().config.defaultVideoModel
  if (preferred) return normalizeVideoGenModel(preferred)
  return normalizeVideoGenModel(undefined)
}

function canvasVideoResolutionForShot(shot: Shot, videoModel: VideoGenModel, source = useProjectStore().current): VideoResolution {
  const node = canvasVideoNodeForShot(shot, source)
  const workflow = videoModel === 'wan-prime' ? undefined : autodlWorkflowForProfile(getVideoConfig(node?.data.videoProfileId || shot.videoProfileId))
  if (workflow) return autodlVideoResolution(node?.data.videoResolution, workflow)
  if (videoModel === 'h3' && isNativeH3VideoProfile(getVideoConfig(node?.data.videoProfileId || shot.videoProfileId))) {
    return normalizeNativeH3Resolution(node?.data.videoResolution)
  }
  return node?.data.videoResolution || normalizeVideoResolution(undefined, videoModel)
}

function clampVideoDuration(raw: number | undefined, videoModel: VideoGenModel, fallback = 5) {
  const min = videoMinSeconds(videoModel)
  const max = videoMaxSeconds(videoModel)
  return Math.min(max, Math.max(min, Math.round(raw || fallback)))
}

function storyboardVideoModel(): VideoGenModel {
  const p = useProjectStore().current
  const existing = p?.canvas?.nodes.find((node) => node.type === 'shotVideo')
  if (existing?.data.videoModel) return normalizeVideoGenModel(existing.data.videoModel)
  const preferred = useSettingsStore().config.defaultVideoModel
  if (preferred) return normalizeVideoGenModel(preferred)
  const cfg = useSettingsStore().config.video
  const marker = `${cfg.provider || ''} ${cfg.workflowId || ''} ${cfg.adapter?.type || ''}`.toLowerCase()
  if (isDashScopeEndpoint(cfg) && !cfg.adapter?.type) return 'h3'
  if (/wan/.test(marker)) return 'wan-prime'
  if (/h3.*v5/.test(marker) && !/15s/.test(marker)) return 'h3-v5'
  return 'h3'
}

function storyboardVideoDurations() {
  const node=useProjectStore().current?.canvas?.nodes.find(node=>node.type==='shotVideo')
  const model=storyboardVideoModel()
  const caps=videoNodeCapabilities({...node?.data,videoModel:model},getVideoConfig(node?.data.videoProfileId))
  return {minShotDuration:Math.max(5,caps.min),maxShotDuration:caps.max,allowedShotDurations:caps.durations}
}

function shotUsesFl2va(shot: Shot, videoModel: VideoGenModel): boolean {
  return videoModel !== 'wan-prime' && normalizeH3GenMode(shot.h3GenMode) === 'fl2va'
}

/**
 * 项目级「首尾帧链」是否开启。
 * 这个模式下第 N 镜的首帧来自第 N-1 镜视频的末帧，所以镜头之间必须串行：
 * 并发提交时上一镜还没出片，首帧只能落回本镜配图，连续性直接断掉。
 */
export function isFl2vaChainActive(project?: { settings?: { h3ShotChainMode?: 'auto' | 'fl2va' } } | null): boolean {
  return (project?.settings?.h3ShotChainMode || 'auto') === 'fl2va'
}

/** 首尾帧链：本镜出片成功后，把末帧固化成下一镜的首帧（不覆盖用户手动指定的首帧）。 */
async function chainLastFrameToNextShot(
  shot: Shot,
  videoAssetId: ID,
  onProgress?: (msg: string) => void
) {
  const project = useProjectStore()
  const assets = useAssetsStore()
  const p = project.current
  if (!p) return
  const ordered = [...p.shots].sort((a, b) => a.index - b.index)
  const next = ordered.find((s) => s.index === shot.index + 1)
  if (!next) return
  // 用户自己挑过的首帧保留；重新抽取只新增候选，不替换已有采用版本
  const existing = next.firstFrameAssetId
  if (existing) {
    const meta = assets.getMeta(existing)
    const autoChained = Boolean(meta && /^shot\d+_lastframe_/.test(meta.filename || ''))
    if (!autoChained) return
    // Keep the previous automatic frame while it may be used by a retained result.
  }
  const blob = await assets.getBlob(videoAssetId)
  if (!blob) return
  try {
    onProgress?.('截取本镜末帧，接到下一镜首帧…')
    const frame = await extractVideoLastFrame(blob)
    const asset = await assets.add(frame, 'image', 'ai-generated', {
      filename: `shot${shot.index + 1}_lastframe_${Date.now().toString(36)}`,
      projectId: p.id,
      shotId: shot.id
    })
    await publishGeneratedResource(p.id, { type: 'shotFrames', id: next.id }, { ...resourceOutputs(p, { type: 'shotFrames', id: next.id }), first: asset.id }, !next.lastFrameAssetId)
    await project.save()
    onProgress?.(`第 ${next.index + 1} 镜首帧候选已保存，采用后生效；自动链仍按已采用视频衔接。`)
  } catch (e: any) {
    // 抽帧失败不影响本镜结果，下一镜仍会实时从上一镜视频里截
    onProgress?.(`末帧固化失败，下一镜出片时会实时截取：${e?.message || e}`)
  }
}

/** 把画布节点按镜号排序，保证首尾帧链从第一镜开始依次推进 */
function sortNodeIdsByShotIndex(p: Project, ids: string[]): string[] {
  const indexByShot = new Map(p.shots.map((s) => [s.id, s.index]))
  const rank = (id: string) => {
    const node = p.canvas?.nodes?.find((n) => n.id === id)
    const sid = node?.data?.shotId
    const idx = sid ? indexByShot.get(sid) : undefined
    return idx ?? Number.MAX_SAFE_INTEGER
  }
  return [...ids].sort((a, b) => rank(a) - rank(b))
}

/**
 * 截取视频最后一帧，在视频节点旁边落一个图片节点。
 * 这张图可以当下一段的首帧、当参考图继续生图，也可以单独下载再加工。
 * 同一个视频重复截取时只刷新那一个节点，不会堆出一串重复节点。
 */
async function grabVideoLastFrameNodeLocal(
  nodeId: string,
  onProgress?: (msg: string) => void
): Promise<ID> {
  const project = useProjectStore()
  const assets = useAssetsStore()
  const p = project.current
  if (!p?.canvas) throw new Error('画布还没有准备好')
  const node = p.canvas.nodes.find((n) => n.id === nodeId)
  if (!node) throw new Error('找不到这个视频节点')
  if (!['videoGen', 'shotVideo', 'final', 'export'].includes(node.type)) throw new Error('请选择视频节点截取尾帧')
  const shot = node.data.shotId ? p.shots.find((s) => s.id === node.data.shotId) : undefined
  const videoId = node.type === 'videoGen' ? node.data.outputAssetId
    : node.type === 'final' || node.type === 'export' ? p.finalVideoAssetId : shot?.videoAssetId
  if (!videoId) throw new Error('这个节点还没有视频，先生成视频再截取尾帧')
  const blob = (await assets.getBlob(videoId)) || (await useLibraryStore().getBlob(videoId))
  if (!blob) throw new Error('视频读取失败')
  onProgress?.('截取最后一帧…')
  const frame = await extractVideoLastFrame(blob)
  const assertSourcePresent = () => {
    if (project.current !== p || !p.canvas?.nodes.includes(node)) throw new Error('项目或视频节点已变更，请重新截取尾帧')
  }
  assertSourcePresent()
  const asset = await assets.add(frame, 'image', 'extracted', {
    filename: `lastframe_${shot ? `shot${shot.index + 1}_` : ''}${Date.now().toString(36)}`,
    projectId: p.id,
    shotId: shot?.id
  })

  assertSourcePresent()
  const frameNodeId = `lastFrame:${node.id}`
  const label = node.type === 'videoGen' ? `${node.data.label || '视频'} · 尾帧`
    : shot ? `第 ${shot.index + 1} 镜 · 尾帧` : '成片尾帧'
  const existing = p.canvas.nodes.find((n) => n.id === frameNodeId)
  if (existing) {
    const old = existing.data.outputAssetId
    await publishGeneratedResource(p.id, { type: 'imageGen', id: existing.id }, { output: asset.id })
    existing.data = { ...existing.data, label }
    existing.status = 'success'
    existing.error = undefined

  } else {
    // 落在自由创作区最右侧，纵向跟这个视频对齐——一眼看出是哪一镜截出来的，
    // 又不会压到右边的口播/合成分组上。
    const abs = absoluteCanvasPosition(p.canvas.nodes, node)
    const groups = p.canvas.nodes.filter((n) => n.type === 'groupFrame')
    const right = groups.length
      ? Math.max(...groups.map((g) => g.position.x + (Number(g.data.width) || NODE_W)))
      : abs.x + NODE_W
    const pos = nextFreeformPosition(p.canvas.nodes, { click: { x: right + 48, y: abs.y } })
    p.canvas.nodes = [
      ...p.canvas.nodes,
      {
        id: frameNodeId,
        type: 'imageGen',
        position: { x: pos.x, y: pos.y },
        data: {
          label,
          prompt: '',
          referenceAssetIds: [],
          referenceSourceNodeIds: [],
          aspectRatio: node.data.aspectRatio || p.settings.aspectRatio,
          outputAssetId: asset.id
        },
        status: 'success'
      }
    ]
    const edgeId = `e-${node.id}-${frameNodeId}`
    if (!p.canvas.edges.some((e) => e.id === edgeId)) {
      p.canvas.edges = [
        ...p.canvas.edges,
        {
          id: edgeId,
          source: node.id,
          target: frameNodeId,
          sourceHandle: 'out',
          targetHandle: 'in'
        }
      ]
    }
  }
  await project.save()
  selectCanvasNode(frameNodeId)
  revealCanvas(frameNodeId, { preserveZoom: true })
  onProgress?.('尾帧已放进视频旁边的图片节点')
  return frameNodeId
}

export function rebindShotScenes() {
  const project = useProjectStore()
  const p = project.current
  if (!p) return
  for (const shot of p.shots) {
    const scene = sceneAssetForShot(shot, p)
    if (scene && shot.sceneId !== scene.id) {
      project.updateShot(shot.id, { sceneId: scene.id })
    }
  }
}

async function generateShotVideoUnversioned(shot: Shot, onProgress?: (msg: string) => void, signal?: AbortSignal) {
  const source = { ...refreshShot(shot.id) }
  return withPromptGeneration(`shotVideo:${source.id}`, source.compiledVideoPrompt ?? '', signal,
    trace => generateTrackedShotVideo(source, trace, onProgress, signal))
}

async function generateTrackedVideo(
  trace: PromptGenerationTrace,
  input: VideoGenInput,
  progress?: (msg: string) => void,
  referenceOverride?: GenerationRecord['promptReferences']
) {
  const draft=trace.knowledgeDraft
  const adopted=draft&&!input.audioSync&&!input.resumeTaskId&&input.promptAsIs&&
    bindLegacyVideoReferences(draft.text,input.referenceBindings||[])===bindLegacyVideoReferences(input.prompt,input.referenceBindings||[])
    ?draft.input:undefined
  if(adopted){
    const {verifySharedInputs}=await import('@/services/knowledge/grantsApi')
    await verifySharedInputs(adopted.workId,adopted.projectId,adopted.nodeId,adopted.used)
  }
  const result = await generateVideo({
    ...input,
    onTaskSubmitted: async taskId => {
      await trace.submitted(taskId)
      await input.onTaskSubmitted?.(taskId)
    }
  }, progress)
  const references = referenceOverride ?? input.referenceBindings?.map(({ id, kind, number }, index) => ({ assetId: id, kind, number: number ?? index + 1 }))
  const generation=trace.tag(result.generation,references)
  if(adopted&&generation&&!generation.parametersUnknown&&generation.promptVersionId===adopted.promptVersionId&&
    generation.userPrompt===displayVideoReferenceTokens(input.prompt,input.referenceBindings||[]))
    generation.knowledgeInput=adopted
  return { ...result, generation }
}

async function generateTrackedShotVideo(
  shot: Shot,
  trace: PromptGenerationTrace,
  onProgress?: (msg: string) => void,
  signal?: AbortSignal
) {
  ensureNotCancelled(signal)
  const draft = shot.compiledVideoPrompt
  const project = useProjectStore()
  const assets = useAssetsStore()
  const liveOwner = project.current
  if (!liveOwner) throw new Error('没有打开的项目')
  let owner = resourceInputProject(liveOwner, { type: 'shotVideo', id: shot.id })
  shot = owner.shots.find(s => s.id === shot.id) || shot
  const videoNode = () => owner.canvas?.nodes.find(n => n.type === 'shotVideo' && n.data.shotId === shot.id)
  const ensureOwner = () => {
    if (project.current?.id !== liveOwner.id) throw new Error('已切换项目，停止回填分镜生成结果')
  }
  const setTask = (taskId?: string) => project.mutateResourceProject(owner.id, p => {
    const item = p.shots.find(s => s.id === shot.id)
    if (item) item.videoTaskId = taskId
  })
  const syncProfile = getVideoConfig(videoNode()?.data.videoProfileId || shot.videoProfileId)
  const videoModel = canvasVideoModelForShot(shot, owner)
  const workflow = videoModel === 'wan-prime' ? undefined : autodlWorkflowForProfile(syncProfile)
  const audioSyncWorkflow = workflow?.mode === 'audio-sync'
  const speechPolicy = shotSpeechPolicy(shot, owner, audioSyncWorkflow)
  const speechIssue = speechPolicyIssue(speechPolicy, isNativeH3VideoProfile(syncProfile) && videoNode()?.data.videoAudioEnabled === false)
  if (speechIssue) throw new Error(speechIssue)
  const requestSpeech = speechPolicy ? { shotAudioMode: speechPolicy.mode,
    voiceover: speechPolicy.speech || '', voiceMode: speechPolicy.mode === 'h3-dialogue' ? 'dialogue' as const : speechPolicy.mode === 'h3-voiceover' ? 'voiceover' as const : 'none' as const,
    suppressSpeech: speechPolicy.mode === 'tts' } : {}
  if (!audioSyncWorkflow && !(shot.compiledVideoPrompt || '').trim()) {
    throw new Error('图生视频提示词为空。请自己填写，或主动点击“优化提示词 / 按分镜重铺”；系统不会自动回填。')
  }
  const aspectRatio = shotNodeAspect(owner, shot.id, 'shotVideo')
  const videoSize = aspectToSize(aspectRatio)
  if (
    owner.pipelineMode === 'smart-speech' &&
    owner.speechWorkflow?.mode === 'digital-human'
  ) {
    if (referenceAudioIds(videoNode()?.data).length) throw new Error('数字人口播模式使用已生成的口播音频；请移除参考声音，或改用普通H3参考图模式。')
    return regenerateDigitalHumanShot(shot, trace, onProgress, signal, owner)
  }
  const boundProfile = videoNode()?.data.videoProfileId || shot.videoProfileId
  if (boundProfile) shot = { ...shot, videoProfileId: boundProfile }
  const data = videoNode()?.data || {videoModel}
  const inputs = shotVideoInputs(owner, shot, data, syncProfile)
  if (!inputs.caps.modes.includes(inputs.mode)) throw Error(inputs.caps.reasons[inputs.mode] || '请重新选择当前模型支持的视频生成模式。')
  const audioInput = await videoReferenceAudioInput(videoNode(), inputs.audios, inputs.caps.maxAudios)
  const cloudConfig = getVideoConfig(canvasVideoProfileForShot(shot, owner))
  if (audioSyncWorkflow) {
    const node = videoNode()
    if (referenceAudioIds(node?.data).length !== 1 || !audioInput.referenceAudioBlob) throw new Error('数字人口播需要且仅支持一段驱动音频')
    const frameId = node?.data.firstFrameAssetId || shot.firstFrameAssetId || shot.imageAssetId
    const imageBlob = frameId ? await tryLoadRefImageBlob(frameId) : undefined
    if (!imageBlob) throw new Error('数字人口播需要一张可读取的人物图片')
    const result = await generateTrackedVideo(trace, {
      audioSync: true, audioBlob: audioInput.referenceAudioBlob, referenceAudio: audioInput.referenceAudio, referenceAudios: audioInput.referenceAudios,
      imageBlob, referenceBindings: videoReferenceBindings(frameId ? [frameId] : [], referenceAudioIds(node?.data)),
      prompt: '数字人口播（上传音频驱动）', promptAsIs: true, videoGenerationMode: 'audio-sync',
      duration: shot.duration, width: videoSize.width, height: videoSize.height, aspectRatio,
      videoModel, videoProfileId: canvasVideoProfileForShot(shot, owner), videoResolution: canvasVideoResolutionForShot(shot, videoModel, owner),
      ...requestSpeech, signal, resumeTaskId: shot.videoTaskId,
      onTaskSubmitted: taskId => setTask(taskId)
    }, onProgress)
    const quality = await reviewVideoQuality(result.blob, result.prompt, signal)
    if (!quality.passed) throw new Error(`视频文件无效：${quality.issues.join('；')}`)
    const asset = await assets.add(result.blob, 'video', 'ai-generated', { generation: result.generation, filename: `video_${shot.index + 1}_${Date.now().toString(36)}`, prompt: result.prompt, projectId: owner.id, shotId: shot.id })
    await trace.result(asset)
    await publishGeneratedResource(asset.projectId!, { type: 'shotVideo', id: shot.id }, { output: asset.id }); await setTask()
    return asset
  }
  const dashscope = videoModel !== 'wan-prime' && videoModel !== 'h3-v5' && isDashScopeEndpoint(cloudConfig) && !cloudConfig.adapter?.type
  if (dashscope || inputs.mode === 'text' || inputs.mode === 'image') {
    const ids = inputs.images
    if (inputs.mode === 'first-last' && (!(shot.firstFrameAssetId || shot.imageAssetId) || !shot.lastFrameAssetId)) throw Error('首尾帧模式需要首帧和尾帧。')
    if (inputs.mode === 'image' && !ids.length) throw Error('图生视频需要选择首帧图片。')
    const blobs = await Promise.all(ids.map((id, i) => loadRefImageBlob(id, '参考图 ' + (i + 1))))
    if (cloudConfig.workflowId.includes('i2v') && !blobs.length) throw new Error('请先生成或选用本镜单幅配图作为万相首帧')
    const result = await generateTrackedVideo(trace, {
      ...audioInput,
      referenceBindings: videoReferenceBindings(ids, inputs.audios, inputs.frames ? [] : data.videoReferenceOrder),
      imageBlob: blobs[0], referenceImages: inputs.mode === 'first-last' ? [] : blobs.slice(1),
      lastFrameBlob: inputs.mode === 'first-last' ? blobs[1] : undefined, videoGenerationMode: inputs.mode,
      h3GenMode: inputs.mode === 'first-last' ? 'fl2va' : 'reference',
      prompt: draft ?? '', promptAsIs: true,
      duration: shot.duration, width: videoSize.width, height: videoSize.height,
      aspectRatio, videoAspectAuto: videoNode()?.data.videoAspectAuto,
      videoModel, videoProfileId: canvasVideoProfileForShot(shot, owner), videoResolution: canvasVideoResolutionForShot(shot, videoModel, owner), ...requestSpeech, signal, resumeTaskId: shot.videoTaskId,
      onTaskSubmitted: taskId => setTask(taskId)
    }, onProgress)
    const quality = await reviewVideoQuality(result.blob, result.prompt, signal)
    if (!quality.passed) throw new Error(`视频文件无效：${quality.issues.join('；')}`)
    const asset = await assets.add(result.blob, 'video', 'ai-generated', {
      generation: result.generation,
      filename: `video_${shot.index + 1}_${Date.now().toString(36)}`, prompt: result.prompt,
      projectId: owner.id, shotId: shot.id
    })
    await trace.result(asset)
    await publishGeneratedResource(asset.projectId!, { type: 'shotVideo', id: shot.id }, { output: asset.id })
    await setTask()
    return asset
  }
  const chainFl2va = !data.videoGenerationMode &&
    (!autodlWorkflowForProfile(cloudConfig) || autodlWorkflowForProfile(cloudConfig)?.mode === 'fl2va') &&
    videoModel !== 'wan-prime' &&
    (owner.settings.h3ShotChainMode || 'auto') === 'fl2va'
  const perShotFl2va = inputs.mode === 'first-last' && !chainFl2va
  // 链模式凑不齐首尾帧时降级出片，但首帧（上一镜末帧）仍然要带进常规流程，
  // 否则「首尾帧链」一降级就断成互不相干的镜头。
  let chainFirstBlob: Blob | undefined
  if (perShotFl2va || chainFl2va) {
    const ordered = [...owner.shots].sort((a, b) => a.index - b.index)
    // 按真实位置找前后镜与首尾，别拿 index 硬算：删过镜头后 index 可能不连续。
    const pos = ordered.findIndex((item) => item.id === shot.id)
    const prevShot = pos > 0 ? ordered[pos - 1] : undefined
    const nextShot = pos >= 0 && pos + 1 < ordered.length ? ordered[pos + 1] : undefined
    const isFirstShot = pos === 0
    // 首帧优先级：手动选的首帧 > 上一镜视频末帧（链模式，保证镜头连续） > 本镜配图
    // 读图一律用软读取：图丢了只当没有这张图，不能让「资源缺失」变成整条链路的阻断。
    let firstBlob: Blob | undefined
    let firstSource: { assetId: string; kind: 'image' | 'video' } | undefined
    if (shot.firstFrameAssetId) {
      firstBlob = await tryLoadRefImageBlob(shot.firstFrameAssetId)
      if (firstBlob) firstSource = { assetId: shot.firstFrameAssetId, kind: 'image' }
    }
    if (!firstBlob && chainFl2va && !isFirstShot) {
      const prevVideoId = prevShot?.videoAssetId
      const prevVideoBlob = prevVideoId ? await assets.getBlob(prevVideoId) : undefined
      if (prevVideoBlob) {
        onProgress?.('截取上一镜视频末帧作为本镜首帧…')
        firstBlob = await extractVideoLastFrame(prevVideoBlob).catch(() => undefined)
        if (firstBlob && prevVideoId) firstSource = { assetId: prevVideoId, kind: 'video' }
      } else {
        onProgress?.('上一镜还没有视频，先落回本镜配图作为首帧。')
      }
    }
    if (!firstBlob && shot.imageAssetId) {
      firstBlob = await tryLoadRefImageBlob(shot.imageAssetId)
      if (firstBlob) firstSource = { assetId: shot.imageAssetId, kind: 'image' }
    }
    if (!firstBlob) {
      // 手动模式是用户在这一镜上明说的意图，缺首帧必须拦住并说清怎么解决。
      // 项目级「首尾帧链」只是出片增强：缺帧就安静退回常规出片，
      // 绝不能因为没有首帧就把整个项目锁成「一个视频都出不了」。
      if (perShotFl2va) {
        throw new Error(
          '这一镜手动开了首尾帧模式，还缺首帧。请在节点上选一张首帧图，或把生成模式改回「参考图」。'
        )
      }
      onProgress?.(
        isFirstShot
          ? '第 1 镜没有首帧也没有配图：首尾帧链在这一镜起不了头，先用常规方式出片。'
          : '本镜没有可用首帧（上一镜还没出视频、本镜也没配图）：先用常规方式出片。'
      )
    }
    // 尾帧优先级：手动选的尾帧 > 下一镜配图（链模式，给下一镜留衔接落点）
    let lastBlob: Blob | undefined
    let lastSourceId: string | undefined
    if (shot.lastFrameAssetId) {
      lastBlob = await tryLoadRefImageBlob(shot.lastFrameAssetId)
      if (lastBlob) lastSourceId = shot.lastFrameAssetId
    }
    if (!lastBlob && chainFl2va) {
      // 下一镜的配图、或下一镜已经被链固化过的首帧，都能当作本镜尾帧的落点
      const tailId = nextShot?.imageAssetId || nextShot?.firstFrameAssetId
      if (tailId) {
        lastBlob = await tryLoadRefImageBlob(tailId)
        if (lastBlob) lastSourceId = tailId
      }
    }
    if (!lastBlob) {
      if (perShotFl2va) {
        throw new Error(
          '这一镜手动开了首尾帧模式，还缺尾帧。请在节点上选一张尾帧图，或把生成模式改回「参考图」。'
        )
      }
      if (firstBlob) onProgress?.('没有可用尾帧（下一镜还没配图）：本镜用首帧按常规方式出片。')
    }
    if (firstBlob && lastBlob) {
      onProgress?.('读取首帧和尾帧…')
      const promptStyle = getVideoPromptStyle()
      const cast = subjectsForShot(shot, owner)
      const scene = sceneForShot(shot, owner)
      const place = resolveShotPlace(shot, scene)
      const spoken = spokenTextOnly(shot.voiceover || '')
      const visibleSpeaker = (shot.voiceover || '').match(/^([^：:\n]{1,12})[：:]/)?.[1]?.trim()
      const onScreenNames = cast.map((subject) => subject.name)
      const voiceMode = spoken ? resolveH3VoiceMode(shot, onScreenNames) : 'none'
      shot = owner.shots.find(s => s.id === shot.id) || shot
      const officialPrompt = draft ?? ''
      onProgress?.('使用节点上的完整提示词出视频（首尾帧）…')
      const result = await generateTrackedVideo(trace,
        {
          ...audioInput,
          referenceBindings: videoReferenceBindings([firstSource!.assetId, lastSourceId!], []),
          imageBlob: firstBlob,
          lastFrameBlob: lastBlob,
          prompt: officialPrompt,
          promptAsIs: true,
          aesthetic: owner.script?.h3Aesthetic || owner.script?.aesthetic,
          audioDescription: shot.audioDescription,
          voiceover: spoken,
          voiceMode,
          speakerHint: shot.speakerHint,
          speakerVoice: resolveShotSpeakerVoice(shot, owner),
          speakerName: visibleSpeaker,
          onScreenNames,
          sceneName: place.name,
          sceneLighting: place.lighting,
          shotTitle: shot.title,
          duration: clampVideoDuration(shot.duration, videoModel),
          width: videoSize.width,
          height: videoSize.height,
          aspectRatio,
          cameraMovement: shot.cameraMovement,
          promptStyle,
          videoModel: 'h3',
          videoProfileId: canvasVideoProfileForShot(shot, owner),
          videoResolution: canvasVideoResolutionForShot(shot, videoModel, owner),
          videoAudioEnabled: videoNode()?.data.videoAudioEnabled,
          h3GenMode: 'fl2va',
          mode: 'I2VA',
          ...requestSpeech, signal,
          resumeTaskId: shot.videoTaskId,
          onTaskSubmitted: taskId => setTask(taskId)
        },
        onProgress,
        [
          ...(firstSource ? [{ ...firstSource, number: 1 }] : []),
          ...(lastSourceId ? [{ assetId: lastSourceId, kind: 'image' as const, number: 2 }] : [])
        ]
      )
      onProgress?.('校验视频文件...')
      const quality = await reviewVideoQuality(result.blob, result.prompt, signal)
      if (!quality.passed) throw new Error(`视频文件无效：${quality.issues.join('；')}`)
      const asset = await assets.add(result.blob, 'video', 'ai-generated', {
        generation: result.generation,
        filename: `video_${shot.index + 1}_${Date.now().toString(36)}`,
        prompt: result.prompt,
        projectId: owner.id,
        shotId: shot.id
      })
      await trace.result(asset)
      await publishGeneratedResource(asset.projectId!, { type: 'shotVideo', id: shot.id }, { output: asset.id })
      await setTask()
      if (chainFl2va && project.current?.id === owner.id && project.current.shots.find(s => s.id === shot.id)?.videoAssetId === asset.id) await chainLastFrameToNextShot(shot, asset.id, onProgress)
      return asset
    }
    // 链模式这里没走成首尾帧：把已经拿到的首帧留给常规流程，别让衔接断掉
    if (chainFl2va && firstBlob) chainFirstBlob = firstBlob
  }
  await ensureShotVideoRefs(shot, onProgress, signal)
  ensureOwner()
  const supplemented = resourceInputProject(liveOwner, { type: 'shotVideo', id: shot.id })
  for (const target of allResourceTargets(owner)) {
    const before = resourceOutputs(owner, target), after = resourceOutputs(supplemented, target)
    if (!Object.keys(before).length && Object.keys(after).length) writeResourceOutputs(owner, target, after)
  }
  shot = owner.shots.find(s => s.id === shot.id) || shot
  captureResourceRunInput(owner, { type: 'shotVideo', id: shot.id })

  const stillMode = stillModeForShot(shot, owner)
  const allEntries = collectShotVideoEntries(shot, owner)
  let packed = packVideoRefEntries(allEntries, 9, videoNode()?.data.videoReferenceOrder)
  if (chainFirstBlob) {
    // 把上一镜末帧固化成一张参考图并排在最前，常规出片也从它起手
    try {
      const chained = await assets.add(chainFirstBlob, 'image', 'ai-generated', {
        filename: `shot${shot.index + 1}_chainstart_${Date.now().toString(36)}`,
        projectId: owner.id,
        shotId: shot.id
      })
      packed = [
        {
          id: chained.id,
          kind: 'extra',
          name: '上一镜末帧',
          label: 'starting frame of [Shot 1]; the exact image this shot must begin from'
        },
        ...packed.filter((entry) => entry.id !== chained.id)
      ]
      onProgress?.('已把上一镜末帧作为首位参考图，保持镜头衔接。')
    } catch {
      // 固化失败就算了，常规流程照常出片
    }
  }
  if (stillMode === 'keyframe' && !packed.some((entry) => entry.kind === 'keyframe') && shot.imageAssetId) {
    packed = [
      {
        id: shot.imageAssetId,
        kind: 'keyframe',
        name: 'keyframe',
        label: '2x2 four-panel keyframe for [Shot 1]; exactly 4 cells'
      },
      ...packed.filter((entry) => entry.id !== shot.imageAssetId)
    ]
  }
  if (stillMode === 'storyboard' && !packed.some((entry) => entry.kind === 'board')) {
    throw new Error('没有本镜故事看板，无法出视频。看板是这一镜的整体故事架构。')
  }
  if (stillMode === 'keyframe' && !packed.some((entry) => entry.kind === 'keyframe')) {
    throw new Error('没有本镜四宫格关键帧，无法出视频。当前模型需要分镜关键帧。')
  }
  if ((owner.scenes ?? []).length && !packed.some((entry) => entry.kind === 'scene')) {
    const scene = sceneAssetForShot(shot, owner)
    throw new Error(
      scene
        ? `没有场景「${scene.name}」的场景图，无法出视频。请先生成该场景图。`
        : '没有场景图，无法出视频。请先做场景图，或把本镜绑到场景。'
    )
  }
  if (!packed.length) {
    throw new Error(
      stillMode === 'identity'
        ? '没有参考图，无法出视频。请先做角色设计图和场景图，或给这一镜加参考图。'
        : '没有参考图，无法出视频。请先做人设、场景、配图，或给这一镜加参考图。'
    )
  }
  const blobs: Blob[] = []
  const library = useLibraryStore()
  for (const entry of packed) {
    const blob = (await assets.getBlob(entry.id)) || (await library.getBlob(entry.id))
    if (!blob) throw new Error(`${entry.name || entry.kind} 参考图读取失败`)
    blobs.push(blob)
  }
  const extraChars = allEntries.filter((entry) => entry.kind === 'character').length
    - packed.filter((entry) => entry.kind === 'character').length
  const extraDropped = allEntries.filter((entry) => entry.kind === 'extra').length
    - packed.filter((entry) => entry.kind === 'extra').length
  if (extraChars > 0 || extraDropped > 0) {
    onProgress?.(`参考图已按最多 9 张打包：角色设计图、场景${stillMode === 'keyframe' ? '、四宫格关键帧' : stillMode === 'storyboard' ? '、故事看板' : ''}，再加你补充的参考`)
  }

  const promptStyle = getVideoPromptStyle()
  const cast = subjectsForShot(shot, owner)
  const scene = sceneForShot(shot, owner)
  const place = resolveShotPlace(shot, scene)
  const spoken = spokenTextOnly(shot.voiceover || '')
  const visibleSpeaker = (shot.voiceover || '').match(/^([^：:\n]{1,12})[：:]/)?.[1]?.trim()
  const onScreenNames = cast.map((subject) => subject.name)
  const voiceMode = spoken ? resolveH3VoiceMode(shot, onScreenNames) : 'none'
  const imageSlots = buildH3ImageSlots(packed)
  const imageAssignments = imageSlots.map((slot) => slot.job)
  shot = owner.shots.find(s => s.id === shot.id) || shot
  const officialPrompt = draft ?? ''
  onProgress?.('使用节点上的完整提示词出视频…')
  const slotNames = packed.map((entry, index) =>
    entry.kind === 'character'
      ? `图${index + 1}「${entry.name}」人设`
      : entry.kind === 'scene'
        ? `图${index + 1}场景`
        : entry.kind === 'extra'
          ? `图${index + 1}补充参考`
            : entry.kind === 'keyframe'
            ? `图${index + 1}四宫格关键帧`
            : `图${index + 1}故事看板`
  )
  onProgress?.(`生成视频（${slotNames.join('、')}）…`)
  const result = await generateTrackedVideo(trace,
    {
      ...audioInput,
      referenceBindings: videoReferenceBindings(packed.map(item => item.id), inputs.audios, videoNode()?.data.videoReferenceOrder),
      imageBlob: blobs[0],
      referenceImages: blobs.slice(1),
      prompt: officialPrompt,
      promptAsIs: true,
      aesthetic: owner.script?.h3Aesthetic || owner.script?.aesthetic,
      audioDescription: shot.audioDescription,
      voiceover: spoken,
      voiceMode,
      speakerHint: shot.speakerHint,
      speakerVoice: resolveShotSpeakerVoice(shot, owner),
      speakerName: visibleSpeaker,
      onScreenNames,
      sceneName: place.name,
      sceneLighting: place.lighting,
      shotTitle: shot.title,
      imageAssignments,
      imageSlots,
      duration: clampVideoDuration(shot.duration, videoModel),
      width: videoSize.width,
      height: videoSize.height,
      aspectRatio,
      cameraMovement: shot.cameraMovement,
      promptStyle,
      videoModel,
      videoProfileId: canvasVideoProfileForShot(shot, owner),
      videoResolution: canvasVideoResolutionForShot(shot, videoModel, owner),
      videoAudioEnabled: videoNode()?.data.videoAudioEnabled,
      h3GenMode: 'reference',
      mode: 'R2VA', videoGenerationMode: inputs.mode,
      ...requestSpeech, signal,
      resumeTaskId: shot.videoTaskId,
      onTaskSubmitted: taskId => setTask(taskId)
    },
    onProgress
  )
  onProgress?.('校验视频文件...')
  const quality = await reviewVideoQuality(result.blob, result.prompt, signal)
  if (!quality.passed) throw new Error(`视频文件无效：${quality.issues.join('；')}`)
  const asset = await assets.add(result.blob, 'video', 'ai-generated', {
    generation: result.generation,
    filename: `video_${shot.index + 1}_${Date.now().toString(36)}`,
    prompt: result.prompt,
    projectId: owner.id,
    shotId: shot.id
  })
  await trace.result(asset)
  await publishGeneratedResource(asset.projectId!, { type: 'shotVideo', id: shot.id }, { output: asset.id })
  await setTask()
  return asset
}

/** 按本镜场记和章节剧本，用导演口吻重写视频内容表现。 */
async function rewriteShotPerformanceLocal(shot: Shot, signal?: AbortSignal): Promise<string> {
  const project = useProjectStore()
  if (!project.current) throw new Error('没有打开的项目')
  const shots = project.current.shots
  const shotIndex = shots.findIndex((item) => item.id === shot.id)
  const scene = sceneForShot(shot, project.current)
  const scoped=!!workflowScope(signal)?.knowledge
  const play = scoped ? '' : project.current.script?.content || ''
  const performance = await enrichVideoPerformance({
    shot,
    force: true,
    prevShot: !scoped && shotIndex > 0 ? shots[shotIndex - 1] : undefined,
    nextShot: !scoped && shotIndex >= 0 ? shots[shotIndex + 1] : undefined,
    subjects: subjectsForShot(shot, project.current),
    scene,
    chapterNotes: extractPlayDirectives(play),
    sceneExcerpt: extractSceneSlice(play, scene?.name),
    signal
  })
  project.updateShot(shot.id, { videoPrompt: performance })
  return optimizeShotVideoPrompt({ ...shot, videoPrompt: performance }, signal)
}

/** 把节点上现有的提示词编成 H3 官方格式。以框里的原文为准，不拿空口播栏覆盖台词。 */
function optimizeShotVideoPromptLocal(shot: Shot, signal?: AbortSignal, skills?: readonly Skill[]): Promise<string> {
  const nodeId = `shotVideo:${shot.id}`
  const selected = skills ?? selectedPromptSkills(nodeId)
  return optimizeCoachedCanvasPrompt(nodeId, selected, signal)
}

async function compileShotVideoPrompt(shot: Shot, signal?: AbortSignal, skillPrompt?: string): Promise<string> {
  const project = useProjectStore()
  if (!project.current) throw new Error('没有打开的项目')
  shot = refreshShot(shot.id)
  const p = project.current
  const aspectRatio = shotNodeAspect(p, shot.id, 'shotVideo')
  const videoSize = aspectToSize(aspectRatio)
  const input = shotH3PromptInput(shot, p, shot.compiledVideoPrompt?.trim() || shot.videoPrompt || shot.visualPrompt || shot.title)
  if (!input) throw new Error('当前分镜没有使用 H3 视频接入')
  const cast = subjectsForShot(shot, p)
  const scene = sceneForShot(shot, p)
  const place = resolveShotPlace(shot, scene)
  const onScreenNames = cast.map(item => item.name)
  const policy = shotSpeechPolicy(shot, p)
  const issue = speechPolicyIssue(policy)
  if (issue) throw new Error(issue)
  const voiceMode = policy?.mode === 'h3-dialogue' ? 'dialogue' : policy?.mode === 'h3-voiceover' ? 'voiceover' : 'none'
  const trustedVoiceover = voiceMode === 'none' ? '' : policy?.speech || ''
  const visibleSpeaker = (shot.voiceover || '').match(/^([^：:\n]{1,12})[：:]/)?.[1]?.trim()
  const compiled = await compileH3OfficialPrompt({
    ...input, skillPrompt,
    productionNotes: [shotDirectorBrief(shot, p), shot.videoPrompt,
      ...cast.map(item => [item.name, item.role, item.description].filter(Boolean).join(' · '))].filter(Boolean).join('\n'),
    aesthetic: p.script?.h3Aesthetic || p.script?.aesthetic,
    audioDescription: shot.audioDescription,
    voiceover: trustedVoiceover,
    voiceMode,
    speakerHint: shot.speakerHint,
    speakerVoice: resolveShotSpeakerVoice(shot, project.current),
    voiceRoster: shotVoiceBlock(shot, project.current),
    speakerName: visibleSpeaker,
    onScreenNames,
    sceneName: place.name,
    sceneDescription: scene?.description,
    sceneLighting: place.lighting,
    sceneAnchor: scene?.mainAnchor,
    shotTitle: shot.title,
    width: videoSize.width,
    height: videoSize.height,
    aspectRatio,
    cameraMovement: shot.cameraMovement,
    shotSize: shot.shotSize,
    blocking: shot.blocking,
    eyeline: shot.eyeline,
    continuity: shot.continuity,
    purpose: shot.purpose,
    promptStyle: getVideoPromptStyle(),
    signal
  })
  return compiled
}

/**
 * 本镜说话角色的音色描述。人物卡上的 voicePrompt 优先（用户改了音色立刻生效），
 * 卡上没有时退回拆分镜时绑定的 shot.speakerVoice。生成视频一定带上它。
 */
function resolveShotSpeakerVoice(shot: Shot, p: Project): string | undefined {
  const fromCard = speakerSubject(shot, p)?.voicePrompt?.trim()
  if (fromCard) return fromCard
  return shot.speakerVoice?.trim() || undefined
}

/** 口播「名字：台词」里的说话人 → 匹配角色卡（有语音设置的角色） */
function speakerSubject(shot: Shot, p: Project): Subject | undefined {
  const speaker = (shot.voiceover || '').match(/^([^：:\n]{1,12})[：:]/)?.[1]?.trim()
  if (!speaker) return undefined
  const subjects = p.subjects ?? []
  const exact = subjects.find((s) => s.name.trim() === speaker)
  if (exact) return exact
  return subjects.find((s) => {
    const name = s.name.trim()
    return name && (speaker.includes(name) || name.includes(speaker))
  })
}

async function generateShotAudioUnversioned(shot: Shot, onProgress?: (msg: string) => void, signal?: AbortSignal) {
  ensureNotCancelled(signal)
  const project = useProjectStore()
  const assets = useAssetsStore()
  if (!project.current) throw new Error('没有打开的项目')
  if (!needsExternalTts(shot, project.current)) throw new Error('该分镜未选择后期 TTS，不需要生成独立配音')
  const text = spokenTextOnly(shot.voiceover || '')
  if (!text) throw new Error('该分镜没有口播文案')
  const p = resourceInputProject(project.current, { type: 'audio', id: shot.id })
  shot = p.shots.find(s => s.id === shot.id) || shot
  const speaker = speakerSubject(shot, p)
  const audioFacts: GenerationRecord = { version: 1, kind: 'audio', createdAt: Date.now(), model: getTtsConfig().model, prompt: text, voice: p.settings.ttsVoice }
  let blob: Blob
  if (speaker?.voiceRefAssetId || speaker?.clonedVoiceId) {
    // 角色卡带了参考音频：走声音复刻（百炼 Qwen3-TTS-VC），首次自动复刻并回填音色 ID
    let voiceId = speaker.clonedVoiceId
    let voiceModel = speaker.clonedVoiceModel || 'qwen3-tts-vc-2026-01-22'
    if (!voiceId) {
      onProgress?.(`复刻「${speaker.name}」的音色...`)
      const sampleBlob = await assets.getBlob(speaker.voiceRefAssetId!)
      if (!sampleBlob) throw new Error(`「${speaker.name}」的参考音频读取失败，请在角色卡上重新上传`)
      const cloned = await cloneVoiceFromSample(
        sampleBlob,
        `subj${speaker.id.replace(/[^a-z0-9]/gi, '').slice(-10) || 'voice'}`,
        signal
      )
      voiceId = cloned.voiceId
      voiceModel = cloned.model
      await project.mutateResourceProject(p.id, latest => { const item = latest.subjects?.find(s => s.id === speaker.id); if (item) { item.clonedVoiceId = voiceId; item.clonedVoiceModel = voiceModel } })
    }
    audioFacts.model = voiceModel; audioFacts.voice = voiceId
    if (speaker.voiceRefAssetId) audioFacts.promptReferences = [{ assetId: speaker.voiceRefAssetId, kind: 'audio', number: 1 }]
    onProgress?.(`用「${speaker.name}」的音色合成口播...`)
    blob = await synthesizeClonedSpeech(text, voiceId, voiceModel, signal)
  } else {
    onProgress?.('合成口播...')
    const instruction = [
      speaker?.voicePrompt?.trim(),
      `自然、克制的中文短视频旁白；语速按 ${shot.duration} 秒内说完；标点处真实停顿，不要播音腔，不要夸张情绪。`
    ]
      .filter(Boolean)
      .join('；')
    audioFacts.voiceInstruction = instruction
    const result = await generateSpeech({
      text,
      voice: p.settings.ttsVoice,
      language: 'Chinese',
      instruction,
      signal
    })
    blob = result.blob
  }
  const quality = await reviewSpeechQuality(blob, text, shot.duration)
  if (!quality.passed) throw new Error(`配音文件或时长校验未通过：${quality.issues.join('；')}。${quality.retryHint || ''}`)
  const asset = await assets.add(blob, 'audio', 'ai-generated', {
    generation: audioFacts,
    filename: `voice_${shot.index + 1}_${Date.now().toString(36)}`,
    prompt: text,
    projectId: p.id,
    shotId: shot.id
  })
  await publishGeneratedResource(asset.projectId!, { type: 'audio', id: shot.id }, { output: asset.id })
  await project.save()
  return asset
}

async function generateFreeformAudioUnversioned(nodeId: string, onProgress?: (msg: string) => void, signal?: AbortSignal) {
  ensureNotCancelled(signal)
  const project = useProjectStore()
  const assets = useAssetsStore()
  const current = project.current && resourceInputProject(project.current, { type: 'audioGen', id: nodeId })
  const node = current?.canvas?.nodes.find(item => item.id === nodeId)
  if (!current || node?.type !== 'audioGen') throw new Error('找不到音频节点')
  const text = spokenTextOnly(node.data.prompt || '')
  if (!text) throw new Error('先写下可朗读的文案')
  const model = node.data.ttsModel || useSettingsStore().config.tts.model
  const audioFacts: GenerationRecord = { version: 1, kind: 'audio', createdAt: Date.now(), model, prompt: text, voice: current.settings.ttsVoice }
  let blob: Blob
  if (modelAcceptsReferenceAudio(model)) {
    let voiceId = node.data.clonedVoiceId
    let voiceModel = node.data.clonedVoiceModel || VOICE_CLONE_MODEL
    if (!voiceId) {
      const sample = node.data.referenceAudioAssetId ? await assets.getBlob(node.data.referenceAudioAssetId) : undefined
      if (!sample) throw new Error('请先上传参考音频')
      onProgress?.('复刻参考音色…')
      const cloned = await cloneVoiceFromSample(sample, node.id.slice(-10), signal)
      voiceId = cloned.voiceId
      voiceModel = cloned.model
      ensureNotCancelled(signal)
      await project.mutateResourceProject(current.id, latest => {
        const item = latest.canvas?.nodes.find(n => n.id === nodeId)
        if (item) Object.assign(item.data, { clonedVoiceId: voiceId, clonedVoiceModel: voiceModel })
      })
    }
    audioFacts.model = voiceModel; audioFacts.voice = voiceId
    if (node.data.referenceAudioAssetId) audioFacts.promptReferences = [{ assetId: node.data.referenceAudioAssetId, kind: 'audio', number: 1 }]
    onProgress?.('按参考音色合成…')
    blob = await synthesizeClonedSpeech(text, voiceId, voiceModel, signal)
  } else {
    onProgress?.('合成音频…')
    blob = (await generateSpeech({ text, model, voice: current.settings.ttsVoice, signal })).blob
  }
  ensureNotCancelled(signal)
  if (!blob.size || !blob.type.startsWith('audio/')) throw new Error('配音服务返回的音频无效')
  const asset = await assets.add(blob, 'audio', 'ai-generated', {
    generation: audioFacts,
    filename: `audio_${Date.now().toString(36)}`,
    prompt: text,
    projectId: current.id
  })
  await publishGeneratedResource(current.id, { type: 'audioGen', id: nodeId }, { output: asset.id })
  return asset
}

/**
 * 把刚写好的剧本存成一份本地 Markdown，并登记进资源库的「剧本」。
 * 归档失败不能影响生成流程，所以这里只提示不抛错。
 */
async function archivePlayToScriptLibraryLocal(
  project: Project,
  options: {
    mode?: 'write' | 'continue'
    prompt?: string
    onLog?: (msg: string) => void
  } = {}
): Promise<void> {
  try {
    const scripts = useScriptsStore()
    await scripts.saveFromProject(project, {
      mode: options.mode ?? 'write',
      prompt: options.prompt
    })
    options.onLog?.('剧本已存入剧本库（本地 Markdown）')
  } catch (e: any) {
    console.warn('[script-library] 归档剧本失败', e)
    options.onLog?.(`剧本没能写入剧本库：${e?.message ?? String(e)}`)
  }
}

function ensurePlayNode() {
  const project = useProjectStore()
  if (project.current && !project.current.canvas?.nodes.some(n => n.id === 'script')) {
    project.addCanvasNode({ id: 'script', type: 'script', position: { x: 24, y: 24 }, data: { label: project.current.script?.topic || '剧本', kind: 'scriptDoc' }, status: 'success' })
  }
}

/** Persist a finished draft verbatim. The caller must supply the user's confirmed text. */
async function runSavePlayLocal(text: string, onProgress?: (message: string) => void, signal?: AbortSignal) {
  ensureNotCancelled(signal)
  const project = useProjectStore(), current = project.current
  const content = text.trim()
  if (!current) throw Error('请先创建项目')
  if (content.length < 80 || !/(?:^#{1,4}\s+.*(?:场景|场次|第.+场)|^\d+-\d+\s|^(?:内景|外景|内[／/]外景))/m.test(content)) {
    throw Error('请提供已完成的分场剧本正文；创作要求或梗概请使用 generate_play')
  }
  const topic = playTitleOf({ content }) || current.script?.topic || current.name
  project.setScript({
    id: current.script?.id || `s_${Date.now().toString(36)}`, keywords: [], style: 'cinematic',
    aspectRatio: current.settings.aspectRatio, shotDuration: current.settings.defaultShotDuration || 5, createdAt: Date.now(),
    ...current.script, topic, content, playReady: true
  })
  ensurePlayNode()
  project.setCanvas(rebuildCanvasGraph(current))
  if (current.pipelineMode !== 'img2video') project.setPlayApproved(false)
  ensureNotCancelled(signal)
  await project.save()
  await archivePlayToScriptLibrary(current, { mode: 'write', onLog: onProgress })
  onProgress?.('已保存完整剧本原文，无需重新生成')
}

async function runGeneratePlayLocal(
  onProgress?: (msg: string) => void,
  signal?: AbortSignal,
  model?: string,
  opts?: { mode?: 'write' | 'continue'; hint?: string; brief?: string; skillPrompt?: string }
) {
  const label = opts?.mode === 'continue' ? '续写剧本' : '创作剧本'
  return withProductionTask({key:opts?.mode === 'continue'?'continue-play':'write-play',nodeId:'script',label,hint:opts?.hint || opts?.brief,
    summarize:p=>({content:label + '已保存到剧本节点。下一步可确认剧本并分阶段提炼角色、场景和分镜。',
      canvasResults:p.canvas?.nodes.filter(n=>n.type === 'script').map(n=>({nodeId:n.id,label:n.data.label || '剧本',detail:'查看已保存的完整剧本'}))})
  }, scoped=>performGeneratePlay(onProgress,scoped,model,opts),signal)
}

async function performGeneratePlay(
  onProgress?: (msg: string) => void,
  signal?: AbortSignal,
  model?: string,
  opts?: { mode?: 'write' | 'continue'; hint?: string; brief?: string; skillPrompt?: string }
) {
  ensureNotCancelled(signal)
  const project = useProjectStore()
  const continueMode = opts?.mode === 'continue'
  const brief = opts?.brief?.trim()
  if (continueMode && !isPlayReady(project.current?.script)) {
    throw new Error('请先写好完整剧本，再续写')
  }
  // brief 只是本次生成输入。模型失败前绝不能先把已有完整剧本覆盖成一句聊天消息。
  const requestTopic =
    brief && !continueMode
      ? topicFromBrief(brief) || project.current?.script?.topic || project.current?.name || ''
      : project.current?.script?.topic || project.current?.name || ''
  const requestContent = brief && !continueMode ? brief : project.current?.script?.content || ''
  const requestStyle =
    (brief && !continueMode ? inferVisualStyleFromText(brief) : undefined) ||
    project.current?.script?.style ||
    'cinematic'
  if (
    !continueMode &&
    project.current?.pipelineMode === 'remake' &&
    project.current.sourceVideoAssetId &&
    !isPlayReady(project.current.script)
  ) {
    return rerunVideoRemake(onProgress, signal)
  }
  const assets = useAssetsStore()
  if (!project.current?.script) throw new Error('请先填写文案')
  const productImages: string[] = []
  for (const id of (project.current.script.referenceAssetIds ?? []).slice(0, 5)) {
    const blob = await assets.getBlob(id)
    if (!blob) continue
    try {
      productImages.push(await blobToChatImageUrl(blob))
    } catch {
      /* skip */
    }
  }
  const look = lookFromTexts(
    requestStyle,
    requestTopic,
    requestContent,
    project.current.script.keywords
  )
  if (look.matched && look.matched !== project.current.script.style) {
    onProgress?.(`已按你的原话锁定画风：${styleLabel(look.matched)}`)
    project.setScript({ ...project.current.script, style: look.matched })
  } else if (!look.matched && look.userNamed) {
    onProgress?.(`已按你的原话锁定画风：${look.medium}`)
  }
  const previousPlay = project.current.script.content || ''
  const originalScript = JSON.stringify(project.current.script)
  onProgress?.(continueMode ? '续写剧本…' : '写完整剧本…')
  const run = await generatePlay(
    {
      topic: requestTopic,
      content: requestContent,
      style: look.style,
      shotDuration: project.current.script.shotDuration,
      maxShotDuration: videoMaxSeconds(storyboardVideoModel()),
      aspectRatio: project.current.settings.aspectRatio,
      productImages,
      keywords: project.current.script.keywords,
      targetDurationSec: resolveTargetDurationSec(project.current.script, requestTopic, requestContent),
      model: resolveLlmModel(model),
      playMode: continueMode ? 'continue' : 'write',
      continueHint: opts?.hint,
      skillPrompt: opts?.skillPrompt,
      workflowMode: project.current.script.workflowMode
    },
    onProgress,
    signal
  )
  assertProductionProject(signal)
  if (JSON.stringify(project.current.script) !== originalScript) throw Error('生成期间剧本已变化，保留当前稿，请重新生成。')
  if (!continueMode) {
    project.setShots([])
    project.setSubjects([])
    project.setScenes([])
  }
  // 存住时长预算：后面拆分镜要用它算镜数，不能只靠当时那一句话。
  const playTargetSec = resolveTargetDurationSec(project.current.script, requestTopic, requestContent)
  project.setScript({
    ...project.current.script,
    topic: run.result.topic || requestTopic || project.current.script.topic,
    content: run.result.playMarkdown,
    playReady: true,
    ...(playTargetSec ? { targetDurationSec: playTargetSec } : {}),
    ...(look.matched ? { style: look.matched } : {}),
    ...(run.result.aesthetic ? { aesthetic: run.result.aesthetic } : {}),
    ...(run.result.styleBrief ? { styleBrief: run.result.styleBrief } : {}),
    ...(run.result.colorPalette ? { colorPalette: run.result.colorPalette } : {}),
    ...(run.result.lightingNote ? { lightingNote: run.result.lightingNote } : {})
  })
  ensurePlayNode()
  if (!continueMode) {
    project.setCanvas(rebuildCanvasGraph(project.current, false))
  }
  if (project.current.pipelineMode !== 'img2video') project.setPlayApproved(false)
  await project.save()
  await archivePlayToScriptLibrary(project.current, {
    mode: continueMode ? 'continue' : 'write',
    prompt: brief || opts?.hint,
    onLog: onProgress
  })
  if (continueMode) {
    const added = countAddedPlayScenes(previousPlay, run.result.playMarkdown)
    onProgress?.(
      added > 0
        ? `已续写 ${added} 场。已有人物和场景未动，要同步新场请在「分镜关键帧」分组点重新提取。`
        : '剧本已更新。已有节点未动，要同步请在对应分组点重新提取。'
    )
  }
  return run
}

/**
 * 成片目标时长：优先用项目里显式设的值，其次从用户原话里认（「约 40 秒」这类）。
 * 它是剧本规模和分镜数量的硬预算，拿不到就返回 undefined 让流程按内容自然走。
 */
function resolveTargetDurationSec(
  script: { targetDurationSec?: number; topic?: string; content?: string } | undefined,
  ...extraTexts: Array<string | undefined>
): number | undefined {
  const explicit = Number(script?.targetDurationSec) || 0
  if (explicit >= 10) return explicit
  const parsed = extractTargetDurationSec(script?.topic, script?.content, ...extraTexts)
  return parsed || undefined
}

function normExtractName(name: string) {
  return String(name || '').replace(/\s+/g, '').toLowerCase()
}

function mergeByName<T extends { id: string; name: string }>(
  next: T[],
  prev: T[],
  prefix: string,
  take: (fresh: T, old: T) => T
): T[] {
  const leftover = [...prev]
  const out: T[] = []
  for (const item of next) {
    const idx = leftover.findIndex((row) => normExtractName(row.name) === normExtractName(item.name))
    if (idx >= 0) out.push(take(item, leftover.splice(idx, 1)[0]))
    else out.push(item)
  }
  const seen = new Set<string>()
  return out.map((item) => {
    if (!seen.has(item.id)) {
      seen.add(item.id)
      return item
    }
    let i = 1
    while (seen.has(`${prefix}_${i}`)) i += 1
    const id = `${prefix}_${i}`
    seen.add(id)
    return { ...item, id }
  })
}

function mergeSubjectAssets(next: Subject[], prev: Subject[]): Subject[] {
  return mergeByName(next, prev, 'sub', (fresh, old) => ({
    ...fresh,
    // 模型这次没真给音色（拿到的是兜底句）时，保留用户之前手填的那条，别覆盖掉。
    voicePrompt:
      fresh.voicePrompt && fresh.voicePrompt !== FALLBACK_VOICE_PROMPT
        ? fresh.voicePrompt
        : old.voicePrompt || fresh.voicePrompt,
    id: old.id,
    sheetPrompt: old.sheetPrompt?.trim() ? old.sheetPrompt : fresh.sheetPrompt,
    designSheetAssetId: old.designSheetAssetId,
    designSheetHistoryIds: old.designSheetHistoryIds,
    propSheetAssetId: old.propSheetAssetId,
    propSheetHistoryIds: old.propSheetHistoryIds,
    referenceAssetIds: old.referenceAssetIds,
    promptReferenceIds: old.promptReferenceIds,
    referencePurposes: old.referencePurposes,
    propReferenceAssetIds: old.propReferenceAssetIds
  }))
}

function mergeSceneAssets(next: Scene[], prev: Scene[]): Scene[] {
  return mergeByName(next, prev, 'scn', (fresh, old) => ({
    ...fresh,
    id: old.id,
    platePrompt: old.platePrompt?.trim() ? old.platePrompt : fresh.platePrompt,
    propSheetPrompt: old.propSheetPrompt?.trim() ? old.propSheetPrompt : fresh.propSheetPrompt,
    plateAssetId: old.plateAssetId,
    plateHistoryIds: old.plateHistoryIds,
    propSheetAssetId: old.propSheetAssetId,
    propSheetHistoryIds: old.propSheetHistoryIds,
    referenceAssetIds: old.referenceAssetIds,
    promptReferenceIds: old.promptReferenceIds,
    referencePurposes: old.referencePurposes,
    propReferenceAssetIds: old.propReferenceAssetIds
  }))
}

function mergeShotAssets(next: Shot[], prev: Shot[]): Shot[] {
  return mergePlannedShotAssets(next, prev)
}

/** 第二步：从完整剧本提炼人物 / 场景 / 分镜。可指定只重提其中一组，角色/场景按名字保留，分镜按原文身份与内容匹配素材。 */
async function runExtractStoryboardLocal(
  onProgress?: (msg: string) => void,
  signal?: AbortSignal,
  model?: string,
  stage?: ExtractStage,
  skillPrompt?: string
) {
  const project = useProjectStore().current
  const actualStage = stage || (project && nextExtractStage(project))
  const label = actualStage === 'subjects' ? '提炼角色' : actualStage === 'scenes' ? '提炼场景' : '提炼分镜'
  return withProductionTask({key:actualStage || 'extract',nodeId:'script',label,summarize:p=>{
    const rows = actualStage === 'subjects' ? p.subjects || [] : actualStage === 'scenes' ? p.scenes || [] : p.shots || []
    const names = rows.map((row:any)=>row.name || row.title).filter(Boolean).slice(0,20)
    const noun = actualStage === 'subjects' ? '角色' : actualStage === 'scenes' ? '场景' : '分镜'
    const next = actualStage === 'subjects' ? '下一步可提炼场景。' : actualStage === 'scenes' ? '下一步可提炼分镜。' : '可在画布中检查分镜与角色、场景的关联。'
    const groupId = actualStage === 'subjects' ? 'group-subjects' : actualStage === 'scenes' ? 'group-scenes' : 'group-shots'
    const group = p.canvas?.nodes.find(n=>n.id === groupId)
    return {content:`${label}完成，已保存 ${rows.length} 个${noun}${names.length ? '（' + names.join('、') + (rows.length > 20 ? '等' : '') + '）' : ''}。` +
      (actualStage === 'subjects' ? `同时保存 ${(p.props || []).length} 个道具。` : '') + next,
      canvasResults:group ? [{nodeId:group.id,label:group.data.label || noun,detail:`查看已保存的${noun}节点`}] : []}
  }},scoped=>performExtractStoryboard(onProgress,scoped,model,stage,skillPrompt),signal)
}

async function performExtractStoryboard(
  onProgress?: (msg: string) => void,
  signal?: AbortSignal,
  model?: string,
  stage?: ExtractStage,
  skillPrompt?: string
) {
  ensureNotCancelled(signal)
  const project = useProjectStore()
  const assets = useAssetsStore()
  if (!project.current?.script) throw new Error('请先填写文案')
  if (!isPlayReady(project.current.script) && !project.current.script.content?.trim()) {
    throw new Error('请先写完整剧本，再提炼节点')
  }
  const existingSubjects = project.current.subjects ?? []
  const existingScenes = project.current.scenes ?? []
  const extractStartAt = stage || nextExtractStage(project.current)
  if (!extractStartAt) {
    throw new Error('人物、场景和分镜都已提炼。要改某一组，请在对应分组上点「重新提取」。')
  }
  if (extractStartAt === 'shots' && !existingSubjects.length) {
    throw new Error('请先提取人物，再拆分镜')
  }
  if (extractStartAt === 'shots' && !existingScenes.length) {
    throw new Error('请先提取场景描点，再拆分镜')
  }
  const productImages: string[] = []
  for (const id of (project.current.script.referenceAssetIds ?? []).slice(0, 5)) {
    const blob = await assets.getBlob(id)
    if (!blob) continue
    try {
      productImages.push(await blobToChatImageUrl(blob))
    } catch {
      /* skip */
    }
  }
  const look = lookFromScript(project.current.script)
  const keepApproved = Boolean(stage && isPlayApproved(project.current))
  if (extractStartAt === 'shots') {
    // Initialize the same visible drafts that mounted asset nodes would create.
    for (const subject of project.current.subjects || []) {
      const patch = fillEmptyGeneratePrompt('subject',project.current,subject)
      if (patch) project.updateSubject(subject.id,patch)
    }
    for (const prop of project.current.props || []) {
      const patch = fillEmptyGeneratePrompt('prop',project.current,prop)
      if (patch) project.updateProp(prop.id,patch)
    }
    for (const scene of project.current.scenes || []) {
      for (const kind of ['scene','sceneProps'] as const) {
        const latest = project.current.scenes?.find(s=>s.id===scene.id) || scene
        const patch = fillEmptyGeneratePrompt(kind,project.current,latest)
        if (patch) project.updateScene(scene.id,patch)
      }
    }
  }
  const extractionProject = project.current
  const initialShotPool = new Map(project.current.shots.map(shot => [shot.id, shot]))
  const extractionState = () => JSON.stringify({
    id: project.current?.id, content:project.current?.script?.content, topic:project.current?.script?.topic,
    style:project.current?.script?.style, keywords:project.current?.script?.keywords,
    target:project.current?.script?.targetDurationSec, duration:project.current?.script?.shotDuration,
    aspect:project.current?.settings.aspectRatio, subjects:project.current?.subjects,
    scenes:project.current?.scenes, props:project.current?.props, direction:project.current?.script?.assetArtDirection,
    videoDurations:storyboardVideoDurations()
  })
  const baseExtractionState = extractionState()
  let expectedShotState = JSON.stringify(project.current.shots)
  const assertExtractionCurrent = () => {
    ensureNotCancelled(signal)
    if (project.current?.id !== extractionProject.id) throw Error('项目已切换，旧提炼结果未写入当前项目；此前结果已保留。')
    if(extractStartAt === 'shots' && (project.current !== extractionProject || extractionState() !== baseExtractionState || JSON.stringify(project.current?.shots) !== expectedShotState)) {
      throw Error('提炼分镜期间剧本、资产、时长或已有分镜已变化；已保留当前修改，请重新提炼')
    }
  }
  const resumeCount = project.current.script.shotPlanCheckpoint && !project.current.script.shotPlanCheckpoint.reviewed
    ? Object.keys(project.current.script.shotPlanCheckpoint.details).length : 0
  onProgress?.(
    extractStartAt === 'subjects'
      ? `${stage ? '重新提取人物' : '先拆人物'}；已有场景和分镜会保留…`
      : extractStartAt === 'scenes'
        ? `${stage ? '重新提取场景描点' : '人物已保存；继续拆场景'}；已有人物和分镜会保留…`
        : resumeCount
          ? `${stage ? '重新提取分镜' : '继续拆分镜'}；发现 ${resumeCount} 个已完成镜头，将核对计划后续用…`
          : `${stage ? '重新提取分镜' : '人物和场景已保存；继续拆分镜'}；将按原文身份和内容匹配已有素材…`
  )
  const cloneAssets = () => JSON.parse(JSON.stringify({subjects:project.current?.subjects||[],props:project.current?.props||[]}))
  let assetBaseline = cloneAssets()
  const initialPromptProject = JSON.parse(JSON.stringify(project.current))
  let finalStagePersisted = false
  const persistStage = async (
    done: ExtractStage,
    partial: import('@/services/ai/storyboard').StoryboardResult,
    meta?: { partial?: boolean; completed?: number; total?: number; phase?: 'roster' | 'design' }
  ) => {
    assertExtractionCurrent()
    if (!project.current) return
    if (done === 'subjects') {
      if (partial.assetArtDirection && project.current.script) project.setScript({...project.current.script,assetArtDirection:partial.assetArtDirection})
      if (partial.assetExtractionCheckpoint && project.current.script) {
        project.setScript({...project.current.script,assetExtractionCheckpoint:partial.assetExtractionCheckpoint})
      }
      // Resolve ids against the last published baseline, so renames/deletions made while
      // the model runs cannot accidentally resurrect a second copy of an asset.
      const subjects = mergeSubjectAssets(partial.subjects ?? [], assetBaseline.subjects)
      const known = new Map<string, StoryProp>(assetBaseline.props.map((item:StoryProp) => [item.name.trim(), item]))
      for (const prop of partial.props || []) {
        const existing = known.get(prop.name.trim())
        known.set(prop.name.trim(), existing ? {...existing,...prop,id:existing.id,
          sheetPrompt:existing.sheetPrompt,referenceAssetIds:existing.referenceAssetIds,
          designSheetAssetId:existing.designSheetAssetId,designSheetHistoryIds:existing.designSheetHistoryIds}
          : {...prop,id:`prop_${crypto.randomUUID()}`})
      }
      const desired = {subjects,props:[...known.values()]}
      if (meta?.phase !== 'roster') {
        for (const kind of ['subject','prop'] as const) {
          for (const asset of kind === 'subject' ? desired.subjects : desired.props) {
            if (asset.visualDesignPending) continue
            const old = (kind === 'subject' ? assetBaseline.subjects : assetBaseline.props).find((a:Subject|StoryProp)=>a.id===asset.id)
            const original = (kind === 'subject' ? initialPromptProject.subjects : initialPromptProject.props || []).find((a:Subject|StoryProp)=>a.id===asset.id)
            const oldDefault = original && rebuildGeneratePrompt(kind,initialPromptProject,original).sheetPrompt
            const generated = asset.sheetPrompt == null || (old?.sheetPrompt && (old.sheetPrompt===old.visualDesignCache?.generatedSheetPrompt || old.sheetPrompt===oldDefault))
            if (generated) {
              const patch = rebuildGeneratePrompt(kind,project.current,asset)
              if (patch) {
                asset.sheetPrompt=patch.sheetPrompt
                if (asset.visualDesignCache) asset.visualDesignCache={...asset.visualDesignCache,generatedSheetPrompt:patch.sheetPrompt}
              }
            }
          }
        }
      }
      const merged = mergeProjectChanges(assetBaseline,desired,cloneAssets())
      project.setSubjects(merged.subjects)
      project.setProps(merged.props)
      assetBaseline = JSON.parse(JSON.stringify(desired))
    } else if (done === 'scenes') {
      project.setScenes(mergeSceneAssets(partial.scenes ?? [], project.current.scenes ?? []))
      if (project.current.script) {
        const script = { ...project.current.script }
        if (!script.assetArtDirection && partial.assetArtDirection) script.assetArtDirection = partial.assetArtDirection
        // Scene refinement must not replace the film direction already established by roles or the user.
        for (const key of ['aesthetic','h3Aesthetic','styleBrief','colorPalette','lightingNote'] as const) {
          if (!script[key] && partial[key]) script[key] = partial[key]
        }
        project.setScript(script)
      }
    } else {
      finalStagePersisted = !meta?.partial
      const stageShots = storyboardToShots(partial)
      if (project.current.pipelineMode === 'remake') {
        for (const shot of stageShots) shot.audioMode = shot.voiceover?.trim() ? 'tts' : 'none'
      }
      // 用项目里真实的人物卡再绑一次音色：只重提分镜时，模型侧拿不到完整人物表。
      const voiceBound = bindShotVoiceHints(stageShots, project.current.subjects ?? [])
      if (voiceBound) {
        onProgress?.(`✓ 已把 ${voiceBound} 个镜头的说话音色绑到人物卡`)
      }
      for (const shot of project.current.shots) initialShotPool.set(shot.id,shot)
      const mergedShots = mergeShotAssets(stageShots, [...initialShotPool.values()])
      for (const shot of mergedShots) initialShotPool.set(shot.id,shot)
      project.setShots(mergedShots)
      if (!stageShots.every(shot=>shot.sourceKey)) rebindShotScenes()
      for (const shot of project.current.shots) {
        for (const kind of ['shotBoard','shotImage'] as const) {
          const latest = project.current.shots.find(s=>s.id===shot.id) || shot
          const patch = fillEmptyGeneratePrompt(kind,project.current,latest)
          if (patch) project.updateShot(shot.id,patch)
        }
      }
      for (const shot of project.current.shots) initialShotPool.set(shot.id,shot)
      expectedShotState = JSON.stringify(project.current.shots)
    }
    project.setCanvas(rebuildCanvasGraph(project.current, true))
    const landed =
      done === 'subjects'
        ? meta?.phase === 'roster'
          ? `名单已上画布：${partial.subjects?.length || 0} 个角色、${partial.props?.length || 0} 个道具，美术设定正在完善…`
          : `✓ 角色与道具美术设定已保存，本步完成`
        : done === 'scenes'
          ? `✓ 场景已上画布（${project.current.scenes?.length || 0} 个），本步完成`
          : meta?.partial
            ? `✓ 分镜小组 ${meta.completed || 0}/${meta.total || 0} 已上画布（累计 ${project.current.shots.length} 镜）`
            : `✓ 分镜已上画布（${project.current.shots.length} 镜），本步完成`
    onProgress?.(landed)
    await project.save()
  }
  const run = await generateStoryboard(
    extractionInput(signal, {
      topic: project.current.script.topic,
      content: project.current.script.content,
      style: look.style,
      shotDuration: project.current.script.shotDuration,
      ...storyboardVideoDurations(),
      aspectRatio: project.current.settings.aspectRatio,
      productImages,
      keywords: project.current.script.keywords,
      targetDurationSec: resolveTargetDurationSec(project.current.script),
      mode: 'extract',
      model: resolveLlmModel(model),
      extractStartAt,
      extractStopAfter: extractStartAt,
      existingSubjects: JSON.parse(JSON.stringify(project.current.subjects || [])),
      sharedContextKey:workflowScope(signal)?.contextKey,
      existingAssetArtDirection: project.current.script.assetArtDirection,
      existingAssetExtraction: project.current.script.assetExtractionCheckpoint,
      existingProps: JSON.parse(JSON.stringify(project.current.props || [])),
      existingScenes: JSON.parse(JSON.stringify(project.current.scenes || [])),
      workflowMode: project.current.script.workflowMode,
      skillPrompt,
      resumeShotPlan: project.current.script.shotPlanCheckpoint,
      onShotPlanCheckpoint: async checkpoint => {
        assertExtractionCurrent()
        if (!project.current?.script) throw Error('当前项目已关闭')
        project.setScript({...project.current.script,shotPlanCheckpoint:checkpoint})
        await project.save()
      },
      onExtractStage: persistStage
    }),
    onProgress,
    signal
  )
  if (extractStartAt === 'shots' && !finalStagePersisted) {
    const shots = storyboardToShots(run.result)
    if (project.current.pipelineMode === 'remake') {
      for (const shot of shots) shot.audioMode = shot.voiceover?.trim() ? 'tts' : 'none'
    }
    project.setShots(mergeShotAssets(shots, project.current.shots))
    rebindShotScenes()
  }
  if (project.current.script) {
    project.setScript({
      ...project.current.script,
      playReady: true,
      // 全部小组都已落库，断点标记完成使命，清掉避免旧标记污染下次改稿。
      shotBatches: undefined,
      ...(look.matched ? { style: look.matched } : {}),
      ...(run.result.aesthetic && (extractStartAt !== 'scenes' || !project.current.script.aesthetic) ? { aesthetic: run.result.aesthetic } : {}),
      ...(run.result.h3Aesthetic && (extractStartAt !== 'scenes' || !project.current.script.h3Aesthetic) ? { h3Aesthetic: run.result.h3Aesthetic } : {}),
      ...(run.result.styleBrief && (extractStartAt !== 'scenes' || !project.current.script.styleBrief) ? { styleBrief: run.result.styleBrief } : {}),
      ...(run.result.colorPalette && (extractStartAt !== 'scenes' || !project.current.script.colorPalette) ? { colorPalette: run.result.colorPalette } : {}),
      ...(run.result.lightingNote && (extractStartAt !== 'scenes' || !project.current.script.lightingNote) ? { lightingNote: run.result.lightingNote } : {})
    })
  }
  if (!finalStagePersisted || extractStartAt !== 'shots') {
    project.setCanvas(rebuildCanvasGraph(project.current, true))
  }
  if (!keepApproved) project.setPlayApproved(false)
  if (project.dirty) await project.save()
  return run
}

const GROUP_GEN_TYPES = new Set([
  'subject',
  'prop',
  'scene',
  'shotBoard',
  'shotImage',
  'shotFrames',
  'sceneProps',
  'shotVideo'
])
const IMAGE_GEN_CONCURRENCY = 3

export function groupGenerateJobId(groupId: string) {
  return `${groupId}:gen`
}

function groupChildNodeIds(groupId: string): string[] {
  const nodes = useProjectStore().current?.canvas?.nodes ?? []
  return nodes.filter((n) => n.parentGroupId === groupId && GROUP_GEN_TYPES.has(n.type)).map((n) => n.id)
}

/** 分组标题栏「一键生成」：并行跑这一组下面的全部出图节点。 */
async function runGenerateGroupLocal(
  groupId: string,
  onProgress?: RunProgress,
  signal?: AbortSignal
) {
  if (
    groupId !== 'group-subjects' &&
    groupId !== 'group-props' &&
    groupId !== 'group-scenes' &&
    groupId !== 'group-shots' &&
    groupId !== 'group-frames' &&
    groupId !== 'group-videos'
  ) {
    throw new Error('这个分组不能一键生成')
  }
  const project = useProjectStore()
  const p = project.current
  if (!p?.canvas) throw new Error('画布为空')
  // 人物和场景资产可以在分镜失败前先生成；验收只拦截镜头/视频下游。
  if (
    (groupId === 'group-shots' || groupId === 'group-frames' || groupId === 'group-videos') &&
    !isPlayApproved(p)
  ) {
    throw new Error(PLAY_GATE_MSG)
  }
  const ids = groupChildNodeIds(groupId)
  if (!ids.length) throw new Error('这一组还没有可生成的节点')
  const pending = ids.filter((id) => !isNodeRunning(id))
  if (!pending.length) throw new Error('这一组已在生成中')
  return withNodeJob(groupGenerateJobId(groupId), async () => {
    ensureNotCancelled(signal)
    const source = onProgress ? 'agent' : 'canvas'
    const noun =
      groupId === 'group-subjects'
        ? '人物四视图'
        : groupId === 'group-props'
          ? '道具多角度图'
        : groupId === 'group-scenes'
          ? '场景锚点图'
          : groupId === 'group-videos'
            ? '分镜视频'
            : groupId === 'group-frames'
              ? '首尾帧'
              : '分镜关键帧'
    const activity = trackActivity(groupId, `一键生成${noun}`, source, (msg) => onProgress?.(groupId, msg))
    try {
      // 点「分镜视频」一键生成时，首尾帧模式先把帧补齐：视频吃的就是这两张图，
      // 不补就变成跳过首尾帧列直接出片。
      if (groupId === 'group-videos') {
        await ensureShotFrames((msg) => onProgress?.(groupId, msg), signal)
      }
      // 必须串行的两种情况：
      // 1) 视频首尾帧链：下一镜首帧取自上一镜末帧；
      // 2) 画首尾帧：这一镜的起始帧要参考上一镜的结束帧，并发会把衔接丢掉。
      const chain =
        groupId === 'group-frames' || (groupId === 'group-videos' && isFl2vaChainActive(p))
      const ordered = chain ? sortNodeIdsByShotIndex(p, pending) : pending
      activity.progress(
        groupId === 'group-frames'
          ? `按镜号串行画 ${ordered.length} 镜的首尾帧（这一镜起始帧接着上一镜结束帧）…`
          : chain
            ? `首尾帧链模式：按镜号串行生成 ${ordered.length} 镜（下一镜首帧取自上一镜末帧）…`
            : `同时生成 ${ordered.length} 个节点…`
      )
      await mapPool(
        ordered,
        chain ? 1 : groupId === 'group-videos' ? VIDEO_GEN_CONCURRENCY : IMAGE_GEN_CONCURRENCY,
        (id) => runCanvasNode(id, (nid, msg) => onProgress?.(nid, msg), signal)
      )
      activity.done(chain ? `${noun}已按镜号顺序全部生成` : `${noun}已全部提交`)
    } catch (e: any) {
      activity.fail(e)
      throw e
    }
  })
}

/** 分组标题栏「重新提取」：只重提这一组，不清空其它组。 */
async function runExtractGroupLocal(
  groupId: string,
  onProgress?: RunProgress,
  signal?: AbortSignal,
  model?: string
) {
  const stage: ExtractStage | undefined =
    groupId === 'group-subjects'
      ? 'subjects'
      : groupId === 'group-scenes'
        ? 'scenes'
        : groupId === 'group-shots' || groupId === 'group-videos'
          ? 'shots'
          : undefined
  if (!stage) throw new Error('这个分组不能重新提取')
  return withRecoverableExtraction(groupId, {stage,model,group:true}, async signal => {
    ensureNotCancelled(signal)
    const project = useProjectStore()
    const source = onProgress ? 'agent' : 'canvas'
    const label = `重新提取${extractStageNoun(stage)}`
    const activity = trackActivity(groupId, label, source, (msg) => onProgress?.(groupId, msg))
    patchNode(project, groupId, 'running')
    try {
      await runExtractStoryboard(activity.progress, signal, model, stage)
      patchNode(project, groupId, 'success')
      activity.done(`${extractStageNoun(stage)}已重新写入画布`)
    } catch (e: any) {
      patchNode(project, groupId, 'failed', e?.message ?? String(e))
      activity.fail(e)
      throw e
    }
  }, signal)
}

/** 剧本节点动作：默认只写剧本，提炼必须显式传入 extract */
async function runScriptNodeLocal(
  kind: 'play' | 'extract' | 'continue' = 'play',
  onProgress?: RunProgress,
  signal?: AbortSignal,
  model?: string,
  continueHint?: string,
  extractStage?: ExtractStage
) {
  const runJob = kind === 'extract' ? <T>(fn:(signal:AbortSignal)=>Promise<T>) => withRecoverableExtraction('script',{stage:extractStage,model},fn,signal) : <T>(fn:(signal:AbortSignal)=>Promise<T>) => withNodeJob('script',fn,signal)
  return runJob(async signal => {
    ensureNotCancelled(signal)
    const project = useProjectStore()
    const source = onProgress ? 'agent' : 'canvas'
    const label = scriptActivityLabel(kind, extractStage)
    const activity = trackActivity('script', label, source, (msg) => onProgress?.('script', msg))
    patchNode(project, 'script', 'running')
    try {
      if (kind === 'extract') {
        await runExtractStoryboard(activity.progress, signal, model, extractStage)
      } else if (kind === 'continue') {
        await runGeneratePlay(activity.progress, signal, model, { mode: 'continue', hint: continueHint })
      } else {
        await runGeneratePlay(activity.progress, signal, model)
      }
      patchNode(project, 'script', 'success')
      activity.done(
        kind === 'extract'
          ? `${label}已写入画布`
          : kind === 'continue'
            ? '续写已保存到左侧剧本'
            : '完整剧本已写到画布左侧'
      )
    } catch (e: any) {
      patchNode(project, 'script', 'failed', e?.message ?? String(e))
      activity.fail(e)
      throw e
    }
  })
}

/** Reattach unfinished extraction work after a page refresh, without replaying paid media calls. */
export async function recoverExtractionTasks() {
  const projectId = useProjectStore().current?.id
  if (!projectId) return
  await Promise.all(savedExtractions(projectId).map(async run => {
    try {
      if (run.group) await runExtractGroup(run.nodeId, undefined, undefined, run.model)
      else await runScriptNode('extract', undefined, undefined, run.model, undefined, run.stage)
    } catch { /* The node retains the explicit interruption/failure reason. */ }
  }))
}

/** @deprecated 兼容旧名：始终只走第一步写剧本，避免一步拆出全部节点 */
async function runStoryboardLocal(onProgress?: (msg: string) => void, signal?: AbortSignal) {
  return runGeneratePlay(onProgress, signal)
}

/** 视频复刻：存参考视频 + 产品图 → 分析镜头 → 写剧本并提炼节点 */
async function runVideoRemakeLocal(
  input: {
    videoFile: File | Blob
    productFiles?: File[]
    productIds?: string[]
    skipSaveAssets?: boolean
    onProgress?: (msg: string) => void
    signal?: AbortSignal
  }
) {
  ensureNotCancelled(input.signal)
  const project = useProjectStore()
  const assets = useAssetsStore()
  if (!project.current) throw new Error('没有打开的项目')
  if (!input.videoFile) throw new Error('请上传要复刻的参考视频')

  project.current.pipelineMode = 'remake'
  const topic = project.current.script?.topic?.trim() || '视频复刻'
  let productIds = [...(input.productIds ?? [])]

  if (!input.skipSaveAssets) {
    if (!input.productFiles?.length) throw new Error('视频复刻必须上传至少一张产品图')
    input.onProgress?.('保存参考视频…')
    const videoAsset = await assets.add(input.videoFile, 'video', 'uploaded', {
      filename:
        (input.videoFile instanceof File && input.videoFile.name) ||
        `remake_source_${Date.now().toString(36)}`,
      projectId: project.current.id
    })
    project.current.sourceVideoAssetId = videoAsset.id

    input.onProgress?.('保存产品图…')
    productIds = []
    for (const file of input.productFiles.slice(0, 8)) {
      const asset = await assets.add(file, 'image', 'uploaded', {
        filename: file.name || `product_${Date.now().toString(36)}`,
        projectId: project.current.id
      })
      productIds.push(asset.id)
    }
  }

  if (!productIds.length) throw new Error('视频复刻必须上传至少一张产品图')
  if (!project.current.script) throw new Error('请先填写项目主题')

  project.setScript({
    ...project.current.script,
    topic,
    referenceAssetIds: productIds,
    playReady: false
  })
  await project.save()

  try {
    input.onProgress?.('分析参考视频…')
    const analysis = await analyzeRemakeVideo({
      videoBlob: input.videoFile,
      topic,
      aspectRatio: project.current.settings.aspectRatio,
      style: project.current.script.style,
      productCount: productIds.length,
      signal: input.signal,
      onProgress: input.onProgress
    })
    const shots = remakeShotsFromAnalysis(analysis)
    for (const shot of shots) {
      shot.referenceAssetIds = productIds
      shot.audioMode = shot.voiceover?.trim() ? 'tts' : 'none'
    }
    project.setShots(shots)
    project.setSubjects(analysis.result.subjects ?? [])
    project.setScenes(analysis.result.scenes ?? [])
    rebindShotScenes()
    project.setScript({
      ...project.current.script,
      topic: analysis.topic || topic,
      content: analysis.playMarkdown,
      playReady: true,
      ...(analysis.aesthetic ? { aesthetic: analysis.aesthetic } : {}),
      ...(analysis.result.h3Aesthetic ? { h3Aesthetic: analysis.result.h3Aesthetic } : {}),
      ...(analysis.result.styleBrief ? { styleBrief: analysis.result.styleBrief } : {}),
      ...(analysis.result.colorPalette ? { colorPalette: analysis.result.colorPalette } : {}),
      ...(analysis.result.lightingNote ? { lightingNote: analysis.result.lightingNote } : {})
    })
    project.setCanvas(rebuildCanvasGraph(project.current, false))
    project.setPlayApproved(false)
    await project.save()
    return analysis
  } catch (e) {
    await project.save()
    throw e
  }
}

/** 用项目里已保存的参考视频和产品图重新分析 */
async function rerunVideoRemakeLocal(
  onProgress?: (msg: string) => void,
  signal?: AbortSignal
) {
  const project = useProjectStore()
  const assets = useAssetsStore()
  if (!project.current?.sourceVideoAssetId) {
    throw new Error('没有参考视频，请重新创建视频复刻项目')
  }
  const videoBlob = await assets.getBlob(project.current.sourceVideoAssetId)
  if (!videoBlob) throw new Error('参考视频读取失败')
  const productIds = [...(project.current.script?.referenceAssetIds ?? [])]
  if (!productIds.length) throw new Error('没有产品图，请先上传产品图再分析')
  return runVideoRemake({
    videoFile: videoBlob,
    productIds,
    skipSaveAssets: true,
    onProgress,
    signal
  })
}

async function videoReferenceAudioInput(node?: CanvasNode, ids = referenceAudioIds(node?.data), max = 3) {
  if (!ids.length) return {}
  if (ids.length > max) throw new Error(`当前接入最多支持 ${max} 条参考声音，请在本镜移除多余音频。`)
  const assets = useAssetsStore(), library = useLibraryStore()
  const blobs: Blob[] = [], metadata: Array<{ assetId: string; filename: string }> = []
  for (const id of ids) {
    const meta = assets.getMeta(id) || library.getMeta(id)
    if (meta?.kind !== 'audio') throw new Error('参考声音不存在或不是音频，请重新选择。')
    const blob = (await assets.getBlob(id)) || (await library.getBlob(id))
    if (!blob) throw new Error('参考声音无法读取，请重新上传或选择；不会忽略声音继续生成。')
    blobs.push(blob); metadata.push({ assetId: id, filename: meta.filename })
  }
  return { referenceAudioBlobs: blobs, referenceAudios: metadata, referenceAudioBlob: blobs[0], referenceAudio: metadata[0] }
}

async function generateFreeformImageUnversioned(
  nodeId: string,
  onProgress?: (msg: string) => void,
  signal?: AbortSignal
) {
  ensureNotCancelled(signal)
  const project = useProjectStore()
  const p = project.current && resourceInputProject(project.current, { type: 'imageGen', id: nodeId })
  if (!p) throw new Error('没有打开的项目')
  const node = p.canvas?.nodes.find((n) => n.id === nodeId)
  if (!node) throw new Error('找不到节点')
  const snapshot = { ...node, data: { ...node.data } }
  return withPromptGeneration(nodeId, snapshot.data.prompt ?? '', signal,
    trace => generateTrackedFreeformImage(p, snapshot, trace, onProgress, signal))
}

async function generateTrackedFreeformImage(
  p: Project, node: CanvasNode, trace: PromptGenerationTrace,
  onProgress?: (msg: string) => void, signal?: AbortSignal
) {
  const project = useProjectStore()
  const assets = useAssetsStore()
  const nodeId = node.id
  const prompt = node.data.prompt ?? ''
  const refs = resolvedCanvasReferenceAssetIds(p, node)
  const references: GenerationRecord['promptReferences'] = refs.map((assetId, index) => ({ assetId, kind: 'image', number: index + 1 }))
  if (!prompt.trim()) throw new Error('请先写提示词')
  onProgress?.('准备参考图...')
  const library = useLibraryStore()
  const blobs: Blob[] = []
  for (const [index, id] of refs.entries()) {
    const b = (await assets.getBlob(id)) || (await library.getBlob(id))
    if (!b) throw new Error(`参考图 @${index + 1} 无法读取，请重新上传或选择这张图片；后续参考图不会自动前移。`)
    blobs.push(b)
  }
  const look = lookFromScript(p.script)
  const aspectRatio = canvasNodeAspect(node, p.settings.aspectRatio)
  const size = imageGenSize('shot', aspectRatio)
  // Snapshot this batch: node edits must not change the remaining submissions.
  const settings = { ...imageSettingsForNode(node) }
  const count = imageBatchCount(node.data.imageCount)
  const label = node.data.label || '图片'
  const outputs: string[] = []
  let lastAsset: Awaited<ReturnType<typeof assets.add>> | undefined
  for (let index = 0; index < count; index++) {
    ensureNotCancelled(signal)
    if (project.current?.id !== p.id) throw new Error('已切换项目，停止后续图片生成。')
    if (!project.current?.canvas?.nodes.some(n => n.id === nodeId)) throw new Error('图片节点已删除，停止后续生成。')
    onProgress?.(count > 1 ? `正在生成第${index + 1}/${count}张…` : '正在出图...')
    const result = await generateImage({
      prompt, style: look.style, ...settings,
      seed: settings.seed == null ? undefined : settings.seed + index,
      width: size.width, height: size.height, aspectRatio,
      referenceImages: blobs.length ? blobs : undefined, n: 1, signal
    }, undefined, imageInput(p, { type: 'imageGen', id: nodeId }, prompt))
    const asset = await assets.add(result.blob, 'image', 'ai-generated', {
      generation: trace.tag(result.generation, references), filename: `${label}${count > 1 ? `-${index + 1}` : ''}.png`, prompt, projectId: p.id
    })
    outputs.push(asset.id)
    await publishGeneratedResource(p.id, { type: 'imageGen', id: nodeId }, { output: asset.id })
    if (project.current?.id === p.id) project.patchCanvasNode(nodeId, { outputAssetIds: [...outputs] })
    await trace.result(asset)
    lastAsset = asset
  }
  return lastAsset!

}

/** Scene optimization shares history/stale-edit guards but uses environment-specific art direction. */
function optimizeScenePlatePromptLocal(nodeId: string, signal?: AbortSignal, skills: readonly Skill[] = selectedPromptSkills(nodeId), hint?: string) {
  return withPromptOptimization(nodeId, skills, signal, async (draft, skillPrompt, signal) => {
    const p = useProjectStore().current
    const node = p?.canvas?.nodes.find(item => item.id === nodeId)
    const scene = node?.type === 'scene' ? p?.scenes?.find(item => item.id === node.data.sceneId) : undefined
    if (!p || !node || !scene) throw Error('请选择场景节点')
    const context = {model:imageSettingsForNode(node).model || '当前图片模型',aspectRatio:'16:9',
      references:(scene.referenceAssetIds || []).slice(0,10).map((id,index)=>({number:index+1,label:`场景参考 ${id}`}))}
    return optimizeSceneImagePrompt(draft || sceneSendPrompt(scene,p),
      {scene,script:workflowScope(signal)?.knowledge ? '' : p.script?.content || '',style:assetStyleBrief(p.script),direction:p.script?.assetArtDirection,context},signal,skillPrompt,hint)
  },hint)
}

/** Explicit asset design optimization; history guards preserve edits made while the model runs. */
function optimizeAssetSheetPromptLocal(nodeId: string, signal?: AbortSignal, skills: readonly Skill[] = selectedPromptSkills(nodeId), hint?: string) {
  return withPromptOptimization(nodeId, skills, signal, async (draft, skillPrompt, signal) => {
    const p = useProjectStore().current
    const node = p?.canvas?.nodes.find(item => item.id === nodeId)
    const asset = node?.type === 'subject' ? p?.subjects?.find(item => item.id === node.data.subjectId)
      : node?.type === 'prop' ? p?.props?.find(item => item.id === node.data.propId) : undefined
    if (!p || !node || !asset) throw Error('请选择角色或道具节点')
    if (asset.visualDesignPending) throw Error('美术设定尚未完成，请先重试提炼角色')
    const referenceIds = resolvedCanvasReferenceAssetIds(p,node)
    const slots = canvasReferenceSlotEntries(p,node)
    const context = {model:imageSettingsForNode(node).model || '当前图片模型',aspectRatio:'16:9',
      references:referenceIds.map((_id,index)=>({number:index+1,label:slots[index]?.name || `参考图${index+1}`}))}
    return optimizeAssetImagePrompt(draft || (node.type === 'subject' ? subjectSendPrompt(asset as Subject,p) : propSendPrompt(asset as StoryProp,p)),
      {assetType:node.type as 'subject'|'prop',asset,script:workflowScope(signal)?.knowledge ? '' : p.script?.content || '',style:assetStyleBrief(p.script),direction:p.script?.assetArtDirection,context},signal,skillPrompt,hint)
  },hint)
}

/** Optimize a still-image prompt without changing references, settings or submitting generation. */
function optimizeFreeformImagePromptLocal(nodeId: string, signal?: AbortSignal, skills?: readonly Skill[], hint?: string) {
  return withPromptOptimization(nodeId, skills ?? selectedPromptSkills(nodeId), signal,
    (_draft, skillPrompt, signal) => compileFreeformImagePrompt(nodeId, signal, skillPrompt, hint),hint)
}

async function compileFreeformImagePrompt(nodeId: string, signal?: AbortSignal, skillPrompt?: string, hint?: string) {
  ensureNotCancelled(signal)
  const project = useProjectStore()
  const p = project.current
  const node = p?.canvas?.nodes.find(item => item.id === nodeId)
  if (!p || !node || node.type !== 'imageGen') throw new Error('找不到图片节点')
  const prompt = node.data.prompt || ''
  if (!prompt.trim()) throw new Error('请先写提示词')
  const contextFor = (target: CanvasNode) => {
    const ids = resolvedCanvasReferenceAssetIds(p, target)
    const slots = canvasReferenceSlotEntries(p, target)
    return {
      model: imageSettingsForNode(target).model || '当前图片模型',
      aspectRatio: canvasNodeAspect(target, p.settings.aspectRatio),
      references: ids.map((_id, index) => ({ number: index + 1, label: slots[index]?.name || `参考图${index + 1}` }))
    }
  }
  const stateFor = (target: CanvasNode) => JSON.stringify([target.data, resolvedCanvasReferenceAssetIds(p, target), contextFor(target)])
  const before = stateFor(node)
  const result = await optimizeImagePrompt(prompt, contextFor(node), signal, skillPrompt, hint)
  ensureNotCancelled(signal)
  const latest = project.current?.canvas?.nodes.find(item => item.id === nodeId)
  if (project.current?.id !== p.id || !latest || stateFor(latest) !== before) throw new Error('节点内容、模型、画幅或参考图已变化，请重新优化；未覆盖当前提示词。')
  return result
}

async function generateFreeformVideoUnversioned(
  nodeId: string,
  onProgress?: (msg: string) => void,
  signal?: AbortSignal
) {
  ensureNotCancelled(signal)
  const project = useProjectStore()
  const p = project.current && resourceInputProject(project.current, { type: 'videoGen', id: nodeId })
  if (!p) throw new Error('没有打开的项目')
  const node = p.canvas?.nodes.find((n) => n.id === nodeId)
  if (!node) throw new Error('找不到节点')
  const snapshot = { ...node, data: { ...node.data } }
  return withPromptGeneration(nodeId, snapshot.data.prompt ?? '', signal,
    trace => generateTrackedFreeformVideo(p, snapshot, trace, onProgress, signal))
}

async function generateTrackedFreeformVideo(
  p: Project, node: CanvasNode, trace: PromptGenerationTrace,
  onProgress?: (msg: string) => void, signal?: AbortSignal
) {
  const project = useProjectStore()
  const assets = useAssetsStore()
  const nodeId = node.id
  const prompt = node.data.prompt ?? ''
  // Snapshot mode, parameters and selected references for the entire batch.
  const data = { ...node.data }
  const profile = getVideoConfig(data.videoProfileId)
  const caps = videoNodeCapabilities(data, profile)
  if (!caps.audioSync && !prompt.trim()) throw new Error('请先写提示词')
  const mode = videoNodeMode(data, caps)
  const allIds = resolvedCanvasReferenceAssetIds(p, node)
  const allAudioIds = referenceAudioIds(data)
  const issue = videoNodeInputIssue(data, caps, allIds, allAudioIds)
  if (issue) throw new Error(issue)
  const audioIds = mode === 'omni' || caps.audioSync ? allAudioIds : []
  const audioMeta = mode === 'omni' || caps.audioSync ? await videoReferenceAudioInput(node, audioIds, caps.maxAudios) : {}
  const audioInput = caps.audioSync ? { audioSync: true, audioBlob: audioMeta.referenceAudioBlob, referenceAudio: audioMeta.referenceAudio, referenceAudios: audioMeta.referenceAudios } : audioMeta
  const videoModel = normalizeVideoGenModel(data.videoModel)
  const useFl2va = mode === 'first-last'
  const selectedRefs = videoNodeReferenceIds(data, caps, allIds, allAudioIds)
  const ids = selectedRefs.images
  const bindings = videoReferenceBindings(ids, audioIds, useFl2va || mode === 'image' ? [] : data.videoReferenceOrder)
  const visibleBindings = mode === 'reference' || mode === 'omni' ? videoReferenceBindings(allIds, allAudioIds, data.videoReferenceOrder) : bindings
  const submittedPrompt = caps.audioSync ? '数字人口播（上传音频驱动）' : bindLegacyVideoReferences(prompt, visibleBindings)
  if (!caps.audioSync) compileVideoReferenceTokens(submittedPrompt, bindings, caps.nativeReferences)
  onProgress?.(useFl2va ? '读取首帧和尾帧...' : '读取参考素材...')
  const blobs: Blob[] = []
  const library = useLibraryStore()
  for (const [index, id] of ids.entries()) {
    const blob = (await assets.getBlob(id)) || (await library.getBlob(id))
    if (!blob) throw new Error(`参考图 @${index + 1} 无法读取，请重新上传或选择这张图片；后续参考图不会自动前移。`)
    blobs.push(blob)
  }
  const duration = videoNodeDuration(data.duration, caps)
  const aspectRatio = canvasNodeAspect(node, p.settings.aspectRatio)
  const videoSize = aspectToSize(aspectRatio)
  if (caps.aspectControl && !caps.ratios.includes(aspectRatio)) throw new Error('当前模型不支持此比例，请在视频参数中重新选择。')
  const imageSlots = buildH3ImageSlots(blobs.map((_, i) => ({ kind: 'extra' as const, name: `reference ${i + 1}` })))
  const count = videoBatchCount(data.videoCount)
  const outputs: string[] = []
  let lastAsset: Awaited<ReturnType<typeof assets.add>> | undefined
  async function persist(patch: Partial<CanvasNode['data']>) {
    await project.mutateResourceProject(p.id, latest => {
      const source = latest.canvas?.nodes.find(n => n.id === nodeId)
      if (source) source.data = { ...source.data, ...patch }
    })
  }

  for (let index = 0; index < count; index++) {
    ensureNotCancelled(signal)
    if (project.current?.id !== p.id) throw new Error('已切换项目，停止后续视频生成。')
    if (!project.current?.canvas?.nodes.some(n => n.id === nodeId)) throw new Error('视频节点已删除，停止后续生成。')
    onProgress?.(count > 1 ? `正在生成第${index + 1}/${count}条视频…` : '正在出视频…')
    const result = await generateTrackedVideo(trace, {
      ...audioInput,
      referenceBindings: bindings,
      prompt: submittedPrompt, promptAsIs: true,
      imageBlob: blobs[0], referenceImages: useFl2va ? [] : blobs.slice(1), lastFrameBlob: useFl2va ? blobs[1] : undefined,
      imageSlots, duration, width: videoSize.width, height: videoSize.height,
      aspectRatio, videoAspectAuto: caps.adaptiveAspect && data.videoAspectAuto,
      voiceMode: 'none', promptStyle: 'scene-narrative', videoModel, videoProfileId: data.videoProfileId,
      seed: data.generationSeed == null ? undefined : data.generationSeed + index,
      videoResolution: caps.native ? normalizeNativeH3Resolution(data.videoResolution) : data.videoResolution,
      videoAudioEnabled: data.videoAudioEnabled,
      videoGenerationMode: mode,
      h3GenMode: useFl2va ? 'fl2va' : mode === 'image' ? undefined : 'reference',
      mode: mode === 'text' ? 'T2VA' : mode === 'image' || useFl2va ? 'I2VA' : 'R2VA',
      signal, resumeTaskId: index === 0 ? data.videoTaskId : undefined,
      onTaskSubmitted: async taskId => { await persist({ videoTaskId: taskId }) }
    }, onProgress)
    ensureNotCancelled(signal)
    const asset = await assets.add(result.blob, 'video', 'ai-generated', {
      generation: result.generation, filename: `${data.label || '视频'}${count > 1 ? `-${index + 1}` : ''}.mp4`, prompt: result.prompt, projectId: p.id
    })
    outputs.push(asset.id)
    await publishGeneratedResource(p.id, { type: 'videoGen', id: nodeId }, { output: asset.id })
    await persist({ outputAssetIds: [...outputs], videoTaskId: undefined })
    await trace.result(asset)
    onProgress?.(`已保存${outputs.length}/${count}条视频`)
    lastAsset = asset
  }
  return lastAsset!
}

function optimizeFreeformVideoPromptLocal(nodeId: string, signal?: AbortSignal, skills?: readonly Skill[]): Promise<string> {
  const selected = skills ?? selectedPromptSkills(nodeId)
  return optimizeCoachedCanvasPrompt(nodeId, selected, signal)
}

function optimizeCoachedCanvasPromptLocal(nodeId: string, skills: readonly Skill[], signal?: AbortSignal, hint?: string, onProgress?: (msg: string) => void) {
  return withPromptOptimization(nodeId, skills, signal, async (draft, skillPrompt, signal) => {
    const project = useProjectStore().current
    const node = project?.canvas?.nodes.find(item => item.id === nodeId)
    const shotId = node?.data.shotId || (nodeId.startsWith('shotVideo:') ? nodeId.slice('shotVideo:'.length) : undefined)
    const shot = project?.shots.find(item => item.id === shotId)
    const image = node?.type === 'imageGen'
    const videoModel = shot ? canvasVideoModelForShot(shot) : node?.data.videoModel
    const profileId = (shot ? canvasVideoProfileForShot(shot) : node?.data.videoProfileId) ||
      (videoModel === 'h3-v5' ? autodlVideoProfileId(VIDEO_H3_V5_10S_WORKFLOW_ID) : undefined)
    const profile = image ? undefined : getVideoConfig(profileId)
    const mode = node?.type === 'videoGen' ? videoNodeMode(node.data, videoNodeCapabilities(node.data, profile))
      : autodlWorkflowForProfile(profile)?.mode || shot?.h3GenMode
    if (!image && videoModel !== 'wan-prime' && isH3WritingProfile(profile) && mode !== 'audio-sync') {
      const guidance = [skillPrompt, hint].filter(Boolean).join('\n')
      return shot ? compileShotVideoPrompt(shot, signal, guidance) : compileFreeformVideoPrompt(nodeId, signal, guidance)
    }
    const nodeLabel = [node?.data.label || shot?.title || nodeId, profile?.workflowId, mode].filter(Boolean).join(' · ')
    const result = await optimizeNodePrompt({
      kind: image ? 'image' : 'video',
      nodeLabel,
      currentPrompt: draft, userHint: hint,
      skillPrompt, script: workflowScope(signal)?.knowledge ? '' : project?.script?.content || '',
      duration: node?.data.duration ?? shot?.duration, signal
    }, onProgress)
    if (skills.length && draft.trim()) validatePromptTranslation(draft, result.prompt, '优化')
    return result.prompt
  },hint)
}

async function compileFreeformVideoPrompt(nodeId: string, signal?: AbortSignal, skillPrompt?: string): Promise<string> {
  ensureNotCancelled(signal)
  const project = useProjectStore()
  const p = project.current
  if (!p) throw new Error('没有打开的项目')
  const node = p.canvas?.nodes.find((n) => n.id === nodeId)
  if (!node || node.type !== 'videoGen') throw new Error('找不到图生视频节点')
  const sourceState = JSON.stringify(node.data)
  const caps = videoNodeCapabilities(node.data, getVideoConfig(node.data.videoProfileId))
  const mode = videoNodeMode(node.data, caps)
  const ids = resolvedCanvasReferenceAssetIds(p, node), audioIds = referenceAudioIds(node.data)
  const active = videoNodeReferenceIds(node.data, caps, ids, audioIds)
  const frameMode = mode === 'image' || mode === 'first-last'
  const bindings = videoReferenceBindings(active.images, active.audios, frameMode ? [] : node.data.videoReferenceOrder)
  const visible = frameMode ? bindings : videoReferenceBindings(ids, audioIds, node.data.videoReferenceOrder)
  const source = compileVideoReferenceTokens(bindLegacyVideoReferences((node.data.prompt || '').trim(), visible), bindings, true)
  if (!source) throw new Error('请先写提示词')
  const aspectRatio = canvasNodeAspect(node, p.settings.aspectRatio)
  const videoSize = aspectToSize(aspectRatio)
  const imageSlots = buildH3ImageSlots(active.images.map((_, i) => ({ kind: 'extra' as const, name: `reference ${i + 1}` })))
  const duration = videoNodeDuration(node.data.duration, caps)
  const cueLines = extractSpokenFromNotes(source)
  const hasSpeech = cueLines.length > 0
  const compiled = await compileH3OfficialPrompt({
    prompt: source,
    aesthetic: p.script?.h3Aesthetic || p.script?.aesthetic,
    voiceover: cueLines.join('\n'),
    voiceMode: hasSpeech ? (/says in an off-screen voiceover/i.test(source) ? 'voiceover' : 'dialogue') : 'none',
    imageAssignments: imageSlots.map((slot) => slot.job),
    imageSlots,
    duration: duration,
    width: videoSize.width,
    height: videoSize.height,
    aspectRatio,
    cameraMovement: 'static',
    promptStyle: getVideoPromptStyle(),
    mode: mode === 'first-last' ? 'FL2VA' : mode === 'image' ? 'I2VA' : mode === 'text' ? 'T2VA' : 'R2VA',
    audioReferenceCount:active.audios.length, skillPrompt,
    signal
  })
  ensureNotCancelled(signal)
  const latest = project.current?.canvas?.nodes.find(n => n.id === nodeId)
  if (project.current?.id !== p.id || !latest || JSON.stringify(latest.data) !== sourceState) throw new Error('节点内容、参数或素材已变化，请重新优化。')
  return compiled
}

async function runCanvasNodeLocal(
  nodeId: string,
  onProgress?: RunProgress,
  signal?: AbortSignal,
  opts?: NodeRunOpts
) {
  return withNodeJob(nodeId, async (signal) => {
    pendingRun = { hd: Boolean(opts?.hd) }
    ensureNotCancelled(signal)
    const project = useProjectStore()
    const p = project.current
    if (!p?.canvas) throw new Error('画布为空')
    const node = p.canvas.nodes.find((n) => n.id === nodeId)
    if (!node) throw new Error('找不到节点')
    const source = onProgress ? 'agent' : 'canvas'
    const label = nodeActivityLabel(node, p)
    const activity = trackActivity(nodeId, label, source, (msg) => onProgress?.(nodeId, msg))
    const report = activity.progress
    if (
      node.type !== 'script' &&
      node.type !== 'export' &&
      node.type !== 'final' &&
      node.type !== 'imageGen' &&
      node.type !== 'videoGen' &&
      node.type !== 'audioGen' &&
      node.type !== 'prop' &&
      node.type !== 'subject' &&
      node.type !== 'scene' &&
      node.type !== 'sceneProps' &&
      !isPlayApproved(p)
    ) {
      throw new Error(PLAY_GATE_MSG)
    }
    patchNode(project, nodeId, 'running')
    if (node.type === 'export' || node.type === 'final') {
      patchNode(project, node.type === 'export' ? 'final' : 'export', 'running')
    }
    try {
      if (node.type === 'script') {
        await runGeneratePlay(report, signal)
      } else if (node.type === 'subject' && node.data.subjectId) {
        const sub = (p.subjects ?? []).find((s) => s.id === node.data.subjectId)
        if (!sub) throw new Error('找不到主体')
        await generateSubjectSheet(sub, report, signal)
      } else if (node.type === 'subjectProps' && node.data.subjectId) {
        const sub = p.subjects?.find(s => s.id === node.data.subjectId)
        if (!sub) throw new Error('找不到角色')
        await generateSubjectPropSheet(sub, report, signal)
      } else if (node.type === 'sceneProps' && node.data.sceneId) {
        const scn = (p.scenes ?? []).find((s) => s.id === node.data.sceneId)
        if (!scn) throw new Error('找不到场景')
        await generateScenePropSheet(scn, report, signal)
      } else if (node.type === 'shotBoard' && node.data.shotId) {
        const shot = p.shots.find((s) => s.id === node.data.shotId)
        if (!shot) throw new Error('找不到分镜')
        await generateShotBoard(shot, report, signal)
      } else if (node.type === 'prop') {
        const prop = p.props?.find(item => item.id === node.data.propId)
        if (!prop) throw new Error('找不到道具')
        await generatePropSheet(prop, report, signal)
      } else if (node.type === 'scene' && node.data.sceneId) {
        const scn = (p.scenes ?? []).find((s) => s.id === node.data.sceneId)
        if (!scn) throw new Error('找不到场景')
        await generateScenePlate(scn, report, signal)
      } else if (node.type === 'shotImage' && node.data.shotId) {
        const shot = p.shots.find((s) => s.id === node.data.shotId)
        if (!shot) throw new Error('找不到分镜')
        await generateShotImage(shot, report, signal)
      } else if (node.type === 'shotFrames' && node.data.shotId) {
        const shot = project.current?.shots.find((s) => s.id === node.data.shotId)
        if (!shot) throw new Error('找不到分镜')
        await generateShotFramePair(shot, report, signal)
      } else if (node.type === 'shotVideo' && node.data.shotId) {
        const shot = project.current?.shots.find((s) => s.id === node.data.shotId)
        if (!shot) throw new Error('找不到分镜')
        await generateShotVideo(shot, report, signal)
      } else if (node.type === 'audio' && node.data.shotId) {
        const shot = p.shots.find((s) => s.id === node.data.shotId)
        if (!shot) throw new Error('找不到分镜')
        await generateShotAudio(shot, report, signal)
      } else if (node.type === 'export' || node.type === 'final') {
        await generateFinalCut(report)
      } else if (node.type === 'imageGen') {
        await generateFreeformImage(node.id, report, signal)
      } else if (node.type === 'videoGen') {
        await generateFreeformVideo(node.id, report, signal)
      } else if (node.type === 'audioGen') {
        await generateFreeformAudio(node.id, report, signal)
      } else {
        throw new Error(`未知节点类型：${node.type}`)
      }
      ensureNotCancelled(signal)
      patchNode(project, nodeId, 'success')
      if (node.type === 'export') patchNode(project, 'final', 'success')
      if (node.type === 'final') patchNode(project, 'export', 'success')
      activity.done(`${label}已完成`)
    } catch (e: any) {
      const cancelled = !isTimeoutAbort(e, signal) && (signal.aborted || isAbortError(e))
      const status = cancelled ? 'cancelled' : 'failed'
      if (project.current?.id === p.id) {
        patchNode(project, nodeId, status, e?.message ?? String(e))
        if (node.type === 'export') patchNode(project, 'final', status, e?.message ?? String(e))
        if (node.type === 'final') patchNode(project, 'export', status, e?.message ?? String(e))
        if (cancelled) {
          // A deliberate retry must never resume a cancelled cloud task.
          project.patchCanvasNode(nodeId, { videoTaskId: undefined })
          if (node.data.shotId) project.updateShot(node.data.shotId, { videoTaskId: undefined })
          await project.save()
        }
      }
      activity.fail(e)
      throw e
    } finally {
      pendingRun = {}
    }
  }, signal)
}

async function generateMissingSheetsLocal(onProgress?: (msg: string) => void, signal?: AbortSignal) {
  const p = useProjectStore().current
  if (!p) return
  const four = (p.subjects ?? [])
    .filter((s) => !s.designSheetAssetId)
    .map((s) => `subject:${s.id}`)
  await mapPool(four, 3, (id) => runCanvasNode(id, (_nid, msg) => onProgress?.(msg), signal))
}

async function generateMissingPropSheetsLocal(onProgress?: (msg: string) => void, signal?: AbortSignal) {
  const p = useProjectStore().current
  if (!p) return
  const props = (p.scenes ?? [])
    .filter((s) => sceneHasKeyProps(s) && !s.propSheetAssetId)
    .map((s) => `sceneProps:${s.id}`)
  await mapPool(props, 3, (id) => runCanvasNode(id, (_nid, msg) => onProgress?.(msg), signal))
}

async function generateMissingBoardsLocal(onProgress?: (msg: string) => void, signal?: AbortSignal) {
  const p = useProjectStore().current
  if (!p) return
  const boardIds = shotsMissingStoryboard(p).map((s) => `shotBoard:${s.id}`)
  if (boardIds.length) {
    await mapPool(boardIds, 3, (id) => runCanvasNode(id, (_nid, msg) => onProgress?.(msg), signal))
  }
  await generateMissingImages(onProgress, signal)
}

async function generateMissingPlatesLocal(onProgress?: (msg: string) => void, signal?: AbortSignal) {
  const p = useProjectStore().current
  if (!p) return
  const ids = (p.scenes ?? []).filter((s) => !s.plateAssetId).map((s) => `scene:${s.id}`)
  await mapPool(ids, 3, (id) => runCanvasNode(id, (_nid, msg) => onProgress?.(msg), signal))
}

async function generateMissingImagesLocal(onProgress?: (msg: string) => void, signal?: AbortSignal) {
  const p = useProjectStore().current
  if (!p) return
  const ids = shotsMissingKeyframe(p).map((s) => `shotImage:${s.id}`)
  if (!ids.length) return
  await mapPool(ids, 3, (id) => runCanvasNode(id, (_nid, msg) => onProgress?.(msg), signal))
}

/**
 * 首尾帧模式下出片前的补帧：视频吃的就是这两张帧，缺了必须先按镜号画出来，
 * 否则整列首尾帧会被跳过，这个模式等于白开。画不成的镜头只记一笔、照常出片，绝不拦流程。
 */
async function ensureShotFramesLocal(
  onProgress?: (msg: string) => void,
  signal?: AbortSignal
): Promise<number> {
  const p = useProjectStore().current
  if (!p || !needsShotFrames(p)) return 0
  // 只给真正走首尾帧的镜头补帧，混合模式下普通镜头不浪费出图额度
  const missing = [...(p.shots ?? [])]
    .filter((s) => shotUsesFrames(s, p) && (!s.firstFrameAssetId || !s.lastFrameAssetId))
    .sort((a, b) => a.index - b.index)
  if (!missing.length) return 0
  onProgress?.(`首尾帧模式：先按镜号画 ${missing.length} 镜的起始帧和结束帧…`)
  let done = 0
  for (const shot of missing) {
    ensureNotCancelled(signal)
    try {
      await generateShotFramePair(shot, (msg) => onProgress?.(msg), signal)
      done += 1
    } catch (e: any) {
      onProgress?.(`第 ${shot.index + 1} 镜首尾帧没画成（${e?.message || '未知原因'}），这一镜照常出片。`)
    }
  }
  return done
}

async function generateMissingVideosLocal(onProgress?: (msg: string) => void, signal?: AbortSignal) {
  const p = useProjectStore().current
  if (!p) return
  await ensureShotFrames(onProgress, signal)
  const ids = p.shots
    .filter((s) => !s.videoAssetId)
    .map((s) => `shotVideo:${s.id}`)
  // 首尾帧链：下一镜首帧取自上一镜末帧，并发会把衔接丢掉，必须按镜号串行。
  const chain = isFl2vaChainActive(p)
  const ordered = chain ? sortNodeIdsByShotIndex(p, ids) : ids
  await mapPool(ordered, chain ? 1 : VIDEO_GEN_CONCURRENCY, (id) =>
    runCanvasNode(id, (_nid, msg) => onProgress?.(msg), signal)
  )
}

async function generateMissingAudioLocal(onProgress?: (msg: string) => void, signal?: AbortSignal) {
  const p = useProjectStore().current
  if (!p) return
  const ids = p.shots.filter((s) => needsExternalTts(s, p) && !s.audioAssetId).map((s) => `audio:${s.id}`)
  await mapPool(ids, 3, (id) => runCanvasNode(id, (_nid, msg) => onProgress?.(msg), signal))
}

async function generateSubjectSheetLocal(sub: Subject, onProgress?: (msg: string) => void, signal?: AbortSignal): Promise<Asset> {
  return withResourceRun({ type: 'subject', id: sub.id }, signal, () => generateSubjectSheetUnversioned(sub, onProgress, signal))
}

async function generatePropSheetLocal(prop: StoryProp, onProgress?: (msg: string) => void, signal?: AbortSignal): Promise<Asset> {
  return withResourceRun({ type: 'prop', id: prop.id }, signal, () => generatePropSheetUnversioned(prop, onProgress, signal))
}

async function generateScenePropSheetLocal(scn: Scene, onProgress?: (msg: string) => void, signal?: AbortSignal): Promise<Asset> {
  return withResourceRun({ type: 'sceneProps', id: scn.id }, signal, () => generateScenePropSheetUnversioned(scn, onProgress, signal))
}

async function generateScenePlateLocal(scn: Scene, onProgress?: (msg: string) => void, signal?: AbortSignal): Promise<Asset> {
  return withResourceRun({ type: 'scene', id: scn.id }, signal, () => generateScenePlateUnversioned(scn, onProgress, signal))
}

async function generateShotBoardLocal(shot: Shot, onProgress?: (msg: string) => void, signal?: AbortSignal): Promise<Asset> {
  return withResourceRun({ type: 'shotBoard', id: shot.id }, signal, () => generateShotBoardUnversioned(shot, onProgress, signal))
}

async function generateShotImageLocal(shot: Shot, onProgress?: (msg: string) => void, signal?: AbortSignal): Promise<Asset> {
  return withResourceRun({ type: 'shotImage', id: shot.id }, signal, () => generateShotImageUnversioned(shot, onProgress, signal))
}

async function generateShotFramePairLocal(shot: Shot, onProgress?: (msg: string) => void, signal?: AbortSignal): Promise<{ first: Asset; last: Asset }> {
  return withResourceRun({ type: 'shotFrames', id: shot.id }, signal, () => generateShotFramePairUnversioned(shot, onProgress, signal))
}

async function generateShotVideoLocal(shot: Shot, onProgress?: (msg: string) => void, signal?: AbortSignal): Promise<Asset> {
  return withResourceRun({ type: 'shotVideo', id: shot.id }, signal, () => generateShotVideoUnversioned(shot, onProgress, signal))
}

async function generateShotAudioLocal(shot: Shot, onProgress?: (msg: string) => void, signal?: AbortSignal): Promise<Asset> {
  return withResourceRun({ type: 'audio', id: shot.id }, signal, () => generateShotAudioUnversioned(shot, onProgress, signal))
}

async function generateFreeformAudioLocal(nodeId: string, onProgress?: (msg: string) => void, signal?: AbortSignal): Promise<Asset> {
  return withResourceRun({ type: 'audioGen', id: nodeId }, signal, () => generateFreeformAudioUnversioned(nodeId, onProgress, signal))
}

async function generateFreeformImageLocal(nodeId: string, onProgress?: (msg: string) => void, signal?: AbortSignal): Promise<Asset> {
  return withResourceRun({ type: 'imageGen', id: nodeId }, signal, () => generateFreeformImageUnversioned(nodeId, onProgress, signal))
}

async function generateFreeformVideoLocal(nodeId: string, onProgress?: (msg: string) => void, signal?: AbortSignal): Promise<Asset> {
  return withResourceRun({ type: 'videoGen', id: nodeId }, signal, () => generateFreeformVideoUnversioned(nodeId, onProgress, signal))
}

async function regenerateShotFrameLocal(shot: Shot, which: 'start' | 'end', onProgress?: (msg: string) => void, signal?: AbortSignal): Promise<Asset> {
  return withResourceRun({ type: 'shotFrames', id: shot.id }, signal, () => regenerateShotFrameUnversioned(shot, which, onProgress, signal))
}

async function generateSubjectPropSheetLocal(subject: Subject, onProgress?: (msg: string) => void, signal?: AbortSignal) {
  return withResourceRun({ type: 'subjectProps', id: subject.id }, signal, async () => {
    const live = useProjectStore().current
    if (!live) throw new Error('没有打开的项目')
    const p = resourceInputProject(live, { type: 'subjectProps', id: subject.id })
    const sub = p.subjects?.find(s => s.id === subject.id)
    if (!sub) throw new Error('找不到角色')
    const node = p.canvas?.nodes.find(n => n.type === 'subjectProps' && n.data.subjectId === sub.id)
    const prompt = node?.data.prompt?.trim() || defaultSubjectPropPrompt(sub, p)
    const parameters = imageSettingsForNode(node)
    const ids = [...(sub.designSheetAssetId ? [sub.designSheetAssetId] : []), ...(sub.propReferenceAssetIds || [])].slice(0, 10)
    const refs = await extraRefBlobs(ids, `角色「${sub.name}」随身物品参考，材质与造型保持一致`)
    const result = await generateImage({ prompt, style: lookFromScript(p.script).style, ...parameters, ...imageGenSize('sheet'), aspectRatio: '16:9', referenceImages: refs.blobs, referenceLabels: refs.labels, signal }, onProgress)
    const quality = await reviewImageQuality(result.blob, prompt, signal)
    if (!quality.passed) throw new Error(`随身物品图无效：${quality.issues.join('；')}`)
    const asset = await useAssetsStore().add(result.blob, 'image', 'ai-generated', { projectId: p.id, filename: `subject_props_${sub.name}_${Date.now().toString(36)}.png`, prompt, generation: result.generation && { ...result.generation, promptReferences: ids.map((assetId, index) => ({ assetId, kind: 'image', number: index + 1 })) } })
    await publishGeneratedResource(p.id, { type: 'subjectProps', id: sub.id }, { output: asset.id })
    return asset
  })
}

export const grabVideoLastFrameNode = (...args: Parameters<typeof grabVideoLastFrameNodeLocal>): ReturnType<typeof grabVideoLastFrameNodeLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.grabVideoLastFrameNode', args) : grabVideoLastFrameNodeLocal(...args)) as ReturnType<typeof grabVideoLastFrameNodeLocal>

export const rewriteShotPerformance = (...args: Parameters<typeof rewriteShotPerformanceLocal>): ReturnType<typeof rewriteShotPerformanceLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.rewriteShotPerformance', args) : rewriteShotPerformanceLocal(...args)) as ReturnType<typeof rewriteShotPerformanceLocal>

export const optimizeShotVideoPrompt = (...args: Parameters<typeof optimizeShotVideoPromptLocal>): ReturnType<typeof optimizeShotVideoPromptLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.optimizeShotVideoPrompt', args) : optimizeShotVideoPromptLocal(...args)) as ReturnType<typeof optimizeShotVideoPromptLocal>

export const archivePlayToScriptLibrary = (...args: Parameters<typeof archivePlayToScriptLibraryLocal>): ReturnType<typeof archivePlayToScriptLibraryLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.archivePlayToScriptLibrary', args) : archivePlayToScriptLibraryLocal(...args)) as ReturnType<typeof archivePlayToScriptLibraryLocal>

export const runSavePlay = (...args: Parameters<typeof runSavePlayLocal>): ReturnType<typeof runSavePlayLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.runSavePlay', args) : runSavePlayLocal(...args)) as ReturnType<typeof runSavePlayLocal>

export const runGeneratePlay = (...args: Parameters<typeof runGeneratePlayLocal>): ReturnType<typeof runGeneratePlayLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.runGeneratePlay', args) : runGeneratePlayLocal(...args)) as ReturnType<typeof runGeneratePlayLocal>

export const runExtractStoryboard = (...args: Parameters<typeof runExtractStoryboardLocal>): ReturnType<typeof runExtractStoryboardLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.runExtractStoryboard', args) : runExtractStoryboardLocal(...args)) as ReturnType<typeof runExtractStoryboardLocal>

export const runGenerateGroup = (...args: Parameters<typeof runGenerateGroupLocal>): ReturnType<typeof runGenerateGroupLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.runGenerateGroup', args) : runGenerateGroupLocal(...args)) as ReturnType<typeof runGenerateGroupLocal>

export const runExtractGroup = (...args: Parameters<typeof runExtractGroupLocal>): ReturnType<typeof runExtractGroupLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.runExtractGroup', args) : runExtractGroupLocal(...args)) as ReturnType<typeof runExtractGroupLocal>

export const runScriptNode = (...args: Parameters<typeof runScriptNodeLocal>): ReturnType<typeof runScriptNodeLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.runScriptNode', args) : runScriptNodeLocal(...args)) as ReturnType<typeof runScriptNodeLocal>

export const runStoryboard = (...args: Parameters<typeof runStoryboardLocal>): ReturnType<typeof runStoryboardLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.runStoryboard', args) : runStoryboardLocal(...args)) as ReturnType<typeof runStoryboardLocal>

export const runVideoRemake = (...args: Parameters<typeof runVideoRemakeLocal>): ReturnType<typeof runVideoRemakeLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.runVideoRemake', args) : runVideoRemakeLocal(...args)) as ReturnType<typeof runVideoRemakeLocal>

export const rerunVideoRemake = (...args: Parameters<typeof rerunVideoRemakeLocal>): ReturnType<typeof rerunVideoRemakeLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.rerunVideoRemake', args) : rerunVideoRemakeLocal(...args)) as ReturnType<typeof rerunVideoRemakeLocal>

export const optimizeScenePlatePrompt = (...args: Parameters<typeof optimizeScenePlatePromptLocal>): ReturnType<typeof optimizeScenePlatePromptLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.optimizeScenePlatePrompt', args) : optimizeScenePlatePromptLocal(...args)) as ReturnType<typeof optimizeScenePlatePromptLocal>

export const optimizeAssetSheetPrompt = (...args: Parameters<typeof optimizeAssetSheetPromptLocal>): ReturnType<typeof optimizeAssetSheetPromptLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.optimizeAssetSheetPrompt', args) : optimizeAssetSheetPromptLocal(...args)) as ReturnType<typeof optimizeAssetSheetPromptLocal>

export const optimizeFreeformImagePrompt = (...args: Parameters<typeof optimizeFreeformImagePromptLocal>): ReturnType<typeof optimizeFreeformImagePromptLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.optimizeFreeformImagePrompt', args) : optimizeFreeformImagePromptLocal(...args)) as ReturnType<typeof optimizeFreeformImagePromptLocal>

export const optimizeFreeformVideoPrompt = (...args: Parameters<typeof optimizeFreeformVideoPromptLocal>): ReturnType<typeof optimizeFreeformVideoPromptLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.optimizeFreeformVideoPrompt', args) : optimizeFreeformVideoPromptLocal(...args)) as ReturnType<typeof optimizeFreeformVideoPromptLocal>

export const optimizeCoachedCanvasPrompt = (...args: Parameters<typeof optimizeCoachedCanvasPromptLocal>): ReturnType<typeof optimizeCoachedCanvasPromptLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.optimizeCoachedCanvasPrompt', args) : optimizeCoachedCanvasPromptLocal(...args)) as ReturnType<typeof optimizeCoachedCanvasPromptLocal>

export const runCanvasNode = (...args: Parameters<typeof runCanvasNodeLocal>): ReturnType<typeof runCanvasNodeLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.runCanvasNode', args) : runCanvasNodeLocal(...args)) as ReturnType<typeof runCanvasNodeLocal>

export const generateMissingSheets = (...args: Parameters<typeof generateMissingSheetsLocal>): ReturnType<typeof generateMissingSheetsLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.generateMissingSheets', args) : generateMissingSheetsLocal(...args)) as ReturnType<typeof generateMissingSheetsLocal>

export const generateMissingPropSheets = (...args: Parameters<typeof generateMissingPropSheetsLocal>): ReturnType<typeof generateMissingPropSheetsLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.generateMissingPropSheets', args) : generateMissingPropSheetsLocal(...args)) as ReturnType<typeof generateMissingPropSheetsLocal>

export const generateMissingBoards = (...args: Parameters<typeof generateMissingBoardsLocal>): ReturnType<typeof generateMissingBoardsLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.generateMissingBoards', args) : generateMissingBoardsLocal(...args)) as ReturnType<typeof generateMissingBoardsLocal>

export const generateMissingPlates = (...args: Parameters<typeof generateMissingPlatesLocal>): ReturnType<typeof generateMissingPlatesLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.generateMissingPlates', args) : generateMissingPlatesLocal(...args)) as ReturnType<typeof generateMissingPlatesLocal>

export const generateMissingImages = (...args: Parameters<typeof generateMissingImagesLocal>): ReturnType<typeof generateMissingImagesLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.generateMissingImages', args) : generateMissingImagesLocal(...args)) as ReturnType<typeof generateMissingImagesLocal>

export const ensureShotFrames = (...args: Parameters<typeof ensureShotFramesLocal>): ReturnType<typeof ensureShotFramesLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.ensureShotFrames', args) : ensureShotFramesLocal(...args)) as ReturnType<typeof ensureShotFramesLocal>

export const generateMissingVideos = (...args: Parameters<typeof generateMissingVideosLocal>): ReturnType<typeof generateMissingVideosLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.generateMissingVideos', args) : generateMissingVideosLocal(...args)) as ReturnType<typeof generateMissingVideosLocal>

export const generateMissingAudio = (...args: Parameters<typeof generateMissingAudioLocal>): ReturnType<typeof generateMissingAudioLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.generateMissingAudio', args) : generateMissingAudioLocal(...args)) as ReturnType<typeof generateMissingAudioLocal>

export const generateSubjectSheet = (...args: Parameters<typeof generateSubjectSheetLocal>): ReturnType<typeof generateSubjectSheetLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.generateSubjectSheet', args) : generateSubjectSheetLocal(...args)) as ReturnType<typeof generateSubjectSheetLocal>

export const generatePropSheet = (...args: Parameters<typeof generatePropSheetLocal>): ReturnType<typeof generatePropSheetLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.generatePropSheet', args) : generatePropSheetLocal(...args)) as ReturnType<typeof generatePropSheetLocal>

export const generateScenePropSheet = (...args: Parameters<typeof generateScenePropSheetLocal>): ReturnType<typeof generateScenePropSheetLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.generateScenePropSheet', args) : generateScenePropSheetLocal(...args)) as ReturnType<typeof generateScenePropSheetLocal>

export const generateScenePlate = (...args: Parameters<typeof generateScenePlateLocal>): ReturnType<typeof generateScenePlateLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.generateScenePlate', args) : generateScenePlateLocal(...args)) as ReturnType<typeof generateScenePlateLocal>

export const generateShotBoard = (...args: Parameters<typeof generateShotBoardLocal>): ReturnType<typeof generateShotBoardLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.generateShotBoard', args) : generateShotBoardLocal(...args)) as ReturnType<typeof generateShotBoardLocal>

export const generateShotImage = (...args: Parameters<typeof generateShotImageLocal>): ReturnType<typeof generateShotImageLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.generateShotImage', args) : generateShotImageLocal(...args)) as ReturnType<typeof generateShotImageLocal>

export const generateShotFramePair = (...args: Parameters<typeof generateShotFramePairLocal>): ReturnType<typeof generateShotFramePairLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.generateShotFramePair', args) : generateShotFramePairLocal(...args)) as ReturnType<typeof generateShotFramePairLocal>

export const generateShotVideo = (...args: Parameters<typeof generateShotVideoLocal>): ReturnType<typeof generateShotVideoLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.generateShotVideo', args) : generateShotVideoLocal(...args)) as ReturnType<typeof generateShotVideoLocal>

export const generateShotAudio = (...args: Parameters<typeof generateShotAudioLocal>): ReturnType<typeof generateShotAudioLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.generateShotAudio', args) : generateShotAudioLocal(...args)) as ReturnType<typeof generateShotAudioLocal>

export const generateFreeformAudio = (...args: Parameters<typeof generateFreeformAudioLocal>): ReturnType<typeof generateFreeformAudioLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.generateFreeformAudio', args) : generateFreeformAudioLocal(...args)) as ReturnType<typeof generateFreeformAudioLocal>

export const generateFreeformImage = (...args: Parameters<typeof generateFreeformImageLocal>): ReturnType<typeof generateFreeformImageLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.generateFreeformImage', args) : generateFreeformImageLocal(...args)) as ReturnType<typeof generateFreeformImageLocal>

export const generateFreeformVideo = (...args: Parameters<typeof generateFreeformVideoLocal>): ReturnType<typeof generateFreeformVideoLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.generateFreeformVideo', args) : generateFreeformVideoLocal(...args)) as ReturnType<typeof generateFreeformVideoLocal>

export const regenerateShotFrame = (...args: Parameters<typeof regenerateShotFrameLocal>): ReturnType<typeof regenerateShotFrameLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.regenerateShotFrame', args) : regenerateShotFrameLocal(...args)) as ReturnType<typeof regenerateShotFrameLocal>

export const generateSubjectPropSheet = (...args: Parameters<typeof generateSubjectPropSheetLocal>): ReturnType<typeof generateSubjectPropSheetLocal> =>
  (shouldDelegate() ? remoteWorkflow('runner.generateSubjectPropSheet', args) : generateSubjectPropSheetLocal(...args)) as ReturnType<typeof generateSubjectPropSheetLocal>
