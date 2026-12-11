import { useAssetsStore,useProjectStore } from '@/stores'
import { beginOperation } from '@/services/taskActivity'
import {
  cloneVoiceFromSample,
  generateVideo,
  synthesizeClonedSpeech,
  DIGITAL_HUMAN_VISUAL_LOCK,
  DIGITAL_HUMAN_AESTHETIC,
  DIGITAL_HUMAN_AUDIO_DESCRIPTION,
  DIGITAL_HUMAN_SPEAKER_HINT,
  DIGITAL_HUMAN_SPEAKER_NAME,
  DIGITAL_HUMAN_SCENE_NAME,
  DIGITAL_HUMAN_SCENE_DESCRIPTION,
  DIGITAL_HUMAN_SCENE_ANCHOR,
  DIGITAL_HUMAN_IMAGE_ASSIGNMENT
} from '@/services/ai'
import { detectSpeechWindow, toDigitalHumanWav } from '@/services/ffmpeg'
import type { SpeechWindow } from '@/services/ffmpeg'
import {
  DIGITAL_HUMAN_CONCURRENCY,
  durationFromSpeechText,
  planDigitalSpeechShots,
  runPool
} from '@/utils/digitalSpeech'
import type {
  AspectRatio,
  SpeechWorkflow,
  SpeechWorkflowMode,
  SpeechWorkflowOptions,
  TimelineClip,
  Shot
} from '@/types'

export async function buildSpeechWorkflow(parentSignal?:AbortSignal,onProgress?:(message:string)=>void){
const project=useProjectStore(),assets=useAssetsStore(),building={value:false},generationController:{value:AbortController|null}={value:null}
const notify=(message:string)=>onProgress?.(message)
const toast={info:notify,warn:notify,error:notify,success:notify}
function srtTime(seconds: number) {
  const ms = Math.max(0, Math.round(seconds * 1000))
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  const s = Math.floor((ms % 60_000) / 1000)
  const rest = ms % 1000
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(rest).padStart(3, '0')}`
}

function captionPhrases(text: string) {
  const sentences = text
    .replace(/\s+/g, '')
    .split(/(?<=[，。！？；：])/)
    .map((part) => part.trim())
    .filter(Boolean)
  const phrases: string[] = []
  for (const sentence of sentences) {
    if (sentence.length <= 22) phrases.push(sentence)
    else {
      for (let i = 0; i < sentence.length; i += 18) phrases.push(sentence.slice(i, i + 18))
    }
  }
  return phrases.length ? phrases : [text.trim()]
}

function approximateSrt(text: string, duration: number) {
  const phrases = captionPhrases(text)
  const weights = phrases.map((item) => Math.max(1, item.replace(/[，。！？；：]/g, '').length))
  const total = weights.reduce((sum, item) => sum + item, 0)
  let cursor = 0
  return phrases
    .map((phrase, index) => {
      const partDuration = index === phrases.length - 1 ? duration - cursor : duration * (weights[index] / total)
      const end = Math.min(duration, cursor + Math.max(0.6, partDuration))
      const cue = `${index + 1}\n${srtTime(cursor)} --> ${srtTime(end)}\n${phrase}`
      cursor = end
      return cue
    })
    .join('\n\n')
}

function writeFlow(flow: SpeechWorkflow) {
  const p = project.current
  if (!p) return
  p.pipelineMode = 'smart-speech'
  p.speechWorkflow = { ...flow, updatedAt: Date.now() }
}

async function buildBaseline() {
  if (building.value) {
    toast.info('正在生成，请稍候')
    return
  }
  const p = project.current
  if (!p) {
    toast.warn('没有打开的项目。请先创建口播项目。')
    return
  }
  const flow = p.speechWorkflow
  if (!flow) {
    toast.warn('口播素材状态丢失。请点右上角「新建口播项目」重新上传素材。')
    return
  }
  const finishOperation = beginOperation('数字人口播与基础工程')
  building.value = true
  writeFlow({
    ...flow,
    progress: flow.mode === 'digital-human' ? '开始克隆音色并按台词生成口播…' : '正在生成可编辑基础工程…',
    error: undefined
  })
  generationController.value = new AbortController()
  const abort=()=>generationController.value?.abort(parentSignal?.reason);parentSignal?.addEventListener('abort',abort,{once:true});if(parentSignal?.aborted)abort()
  try {
    await assets.refresh()
    const digital = flow.mode === 'digital-human'
    if (digital) {
      await buildDigitalHumanVideo(p, flow, generationController.value.signal)
      return
    }
    const primaryId =
      flow.videoAssetIds?.[0] ||
      assets.all.find((item) => item.kind === 'video' && item.projectId === p.id)?.id
    if (!primaryId) throw new Error('找不到主视频素材，请重新创建项目并重新上传口播原片')
    const primary = assets.getMeta(primaryId)
    const audio = flow.audioAssetId ? assets.getMeta(flow.audioAssetId) : undefined
    const duration = Math.max(
      1,
      digital && audio?.kind === 'audio'
        ? audio.duration || 8
        : primary?.kind === 'video'
          ? primary.duration || 8
          : 8
    )
    const shotId = `speech_${Date.now().toString(36)}`
    const shot: Shot = {
      id: shotId,
      index: 0,
      title: digital ? '数字人口播主镜头' : '真人口播主镜头',
      visualPrompt: digital
        ? '保持上传人物形象、机位和背景稳定，人物自然面向镜头口播。'
        : '保留真人原片，后续根据逐字识别结果完成卡顿和气口清理。',
      audioDescription: '清晰人声，背景音乐不盖过口播。',
      voiceover: p.script?.content || '',
      audioMode: digital ? 'h3-dialogue' : 'none',
      duration,
      cameraMovement: 'static',
      imageAssetId: digital ? primaryId : undefined,
      videoAssetId: digital ? undefined : primaryId,
      audioAssetId: digital ? flow.audioAssetId : undefined,
      referenceAssetIds: flow.referenceAssetIds,
      status: digital ? 'image-generated' : 'video-generated'
    }
    const clip: TimelineClip = {
      id: `clip_${Date.now().toString(36)}`,
      shotId,
      startTime: 0,
      duration,
      sourceIn: 0,
      transitionIn: 'none',
      transitionDuration: 0,
      speed: 1,
      volume: 1,
      enabled: true
    }
    project.setShots([shot])
    project.setTimeline([clip])
    if (flow.options?.captions && p.script?.content) {
      project.setCaptionSrt(approximateSrt(p.script.content, duration))
    }
    p.speechWorkflow = {
      ...flow,
      stage: 'editing',
      progress: digital
        ? '基础图像口播工程已生成；接入数字人 Provider 后可替换动态主镜头。'
        : '真人主轨已生成；接入 ASR / VAD 后可写入精剪区间。',
      updatedAt: Date.now()
    }
    await project.save()
    toast.success('可编辑基础工程已生成')
  } catch (error: any) {
    const cancelled = generationController.value?.signal.aborted
    const remoteTaskFinishedWithoutVideo = /生成失败|任务完成但没有视频|任务已过期|status.*failed/i.test(
      error?.message || ''
    )
    if (p.speechWorkflow) {
      p.speechWorkflow = {
        ...p.speechWorkflow,
        stage: cancelled ? 'ready' : 'failed',
        progress: cancelled
          ? `已暂停，完成的 ${p.speechWorkflow.generatedVideoAssetIds?.length || 0} 段已保存，下次从断点继续。`
          : p.speechWorkflow.progress,
        activeVideoTaskId: remoteTaskFinishedWithoutVideo ? undefined : p.speechWorkflow.activeVideoTaskId,
        activeVideoTaskSegmentIndex: remoteTaskFinishedWithoutVideo
          ? undefined
          : p.speechWorkflow.activeVideoTaskSegmentIndex,
        error: cancelled ? undefined : error?.message || String(error),
        updatedAt: Date.now()
      }
      await project.save().catch(() => undefined)
    }
    if (cancelled) toast.info('生成已暂停，已完成片段不会丢失')
    else toast.error(error?.message || '基础工程生成失败')
    throw error
  } finally {
    parentSignal?.removeEventListener('abort',abort)
    building.value = false
    generationController.value = null
    finishOperation()
  }
}

function cancelGeneration() {
  generationController.value?.abort()
}

async function updateFlowProgress(message: string) {
  const p = project.current
  if (!p?.speechWorkflow) return
  p.speechWorkflow = { ...p.speechWorkflow, progress: message, updatedAt: Date.now() }
  await project.save()
}

async function buildDigitalHumanVideo(
  p: NonNullable<typeof project.current>,
  flow: SpeechWorkflow,
  signal: AbortSignal
) {
  const imageId = flow.imageAssetId
  const sampleId = flow.voiceSampleAssetId || flow.audioAssetId
  if (!imageId || !sampleId) throw new Error('缺少人物图片或声音样本，请重新创建项目')
  const personImageId: string = imageId
  const imageBlob = await assets.getBlob(imageId)
  const sampleBlob = await assets.getBlob(sampleId)
  if (!imageBlob || !sampleBlob) throw new Error('人物图片或声音样本读取失败')
  const planned = planDigitalSpeechShots(p.script?.content || '')
  if (!planned.length) throw new Error('没有可生成的口播文案')
  const cloned = flow.clonedVoiceId
    ? { voiceId: flow.clonedVoiceId, model: flow.clonedVoiceModel || 'qwen3-tts-vc-2026-01-22' }
    : await (async () => {
        await updateFlowProgress('正在用上传音频克隆音色，之后按文案念词，不会直接用参考音频当口播…')
        return cloneVoiceFromSample(sampleBlob, `aicut${p.id.replace(/[^a-z0-9]/gi, '').slice(-8)}`, signal)
      })()
  if (!p.speechWorkflow) throw new Error('口播流程状态丢失')
  p.speechWorkflow = {
    ...p.speechWorkflow,
    clonedVoiceId: cloned.voiceId,
    clonedVoiceModel: cloned.model,
    progress: `音色已克隆，开始按台词合成 ${planned.length} 段人声…`,
    updatedAt: Date.now()
  }
  await project.save()
  await updateFlowProgress(`音色已克隆，正在按台词合成 ${planned.length} 段人声（1688 会念成一六八八）…`)

  const parts = planned.map((item) => item.text)
  const existingVideos = [...(flow.generatedVideoAssetIds || [])]
  const existingSpeech = [...(flow.generatedSpeechAssetIds || [])]
  const videoIds: Array<string | undefined> = Array.from(
    { length: parts.length },
    (_, i) => existingVideos[i] || undefined
  )
  const speechIds: Array<string | undefined> = Array.from(
    { length: parts.length },
    (_, i) => existingSpeech[i] || undefined
  )
  const slotAssetIds = (ids: Array<string | undefined>): string[] =>
    ids.map((id) => id || '')
  const speechBlobs = new Map<number, Blob>()
  const speechDurations = new Map<number, number>()
  const speechWindows = new Map<string, SpeechWindow>()
  const trimPauses = flow.options?.removePauses !== false
  const shotIds = parts.map((_, index) => {
    const videoId = videoIds[index]
    const speechId = speechIds[index]
    const videoAsset = videoId ? assets.getMeta(videoId) : undefined
    const speechAsset = speechId ? assets.getMeta(speechId) : undefined
    return videoAsset?.shotId || speechAsset?.shotId || `speech_${Date.now().toString(36)}_${index}`
  })

  function isComplete(index: number) {
    const videoId = videoIds[index]
    const speechId = speechIds[index]
    const videoAsset = videoId ? assets.getMeta(videoId) : undefined
    const speechAsset = speechId ? assets.getMeta(speechId) : undefined
    return videoAsset?.kind === 'video' && speechAsset?.kind === 'audio'
  }

  async function measureSpeechWindow(videoId: string) {
    if (!trimPauses || speechWindows.has(videoId)) return
    const blob = await assets.getBlob(videoId)
    if (!blob) return
    try {
      speechWindows.set(videoId, await detectSpeechWindow(blob))
    } catch {
      /* 切气口失败时仍用整段，避免挡住生成 */
    }
  }

  function rebuildTimeline() {
    const shots = []
    const timeline = []
    let cursor = 0
    const spoken = []
    for (let index = 0; index < parts.length; index++) {
      if (!isComplete(index)) continue
      const videoId = videoIds[index]
      const speechId = speechIds[index]
      if (!videoId || !speechId) continue
      const videoAsset = assets.getMeta(videoId)
      const speechAsset = assets.getMeta(speechId)
      if (!videoAsset || !speechAsset || videoAsset.kind !== 'video' || speechAsset.kind !== 'audio') continue
      const win = speechWindows.get(videoAsset.id)
      const full = Math.max(
        0.1,
        videoAsset.duration || speechDurations.get(index) || speechAsset.duration || 8
      )
      const sourceIn = win?.sourceIn ?? 0
      const duration = Math.max(0.1, win?.duration ?? full)
      const shotId = shotIds[index]
      const text = parts[index]
      if (!shotId || !text) continue
      shots.push(makeDigitalShot(index, shotId, text, duration, personImageId, videoAsset.id, speechAsset.id))
      timeline.push(makeDigitalClip(index, shotId, cursor, duration, sourceIn))
      spoken.push(text)
      cursor += duration
    }
    project.setShots(shots)
    project.setTimeline(timeline)
    if (flow.options.captions && spoken.length) {
      project.setCaptionSrt(approximateSrt(spoken.join(''), cursor))
    }
  }

  let persistChain = Promise.resolve()
  const persistFlow = (
    patch: Record<string, unknown> | ((flow: NonNullable<typeof p.speechWorkflow>) => Record<string, unknown>),
    progress: string
  ) => {
    const write = async () => {
      if (!p.speechWorkflow) return
      const next = typeof patch === 'function' ? patch(p.speechWorkflow) : patch
      p.speechWorkflow = { ...p.speechWorkflow, ...next, progress, updatedAt: Date.now() }
      await project.save()
    }
    persistChain = persistChain.then(write, write)
    return persistChain
  }

  const restored = parts.filter((_, index) => isComplete(index)).length
  if (restored) {
    for (let index = 0; index < parts.length; index++) {
      const videoId = videoIds[index]
      if (isComplete(index) && videoId) await measureSpeechWindow(videoId)
    }
    rebuildTimeline()
    await updateFlowProgress(`已恢复 ${restored}/${parts.length} 段，准备并发提交剩余任务…`)
  }

  for (let index = 0; index < parts.length; index++) {
    if (signal.aborted) throw new DOMException('生成已取消', 'AbortError')
    const existingSpeechId = speechIds[index]
    if (isComplete(index) && existingSpeechId) {
      const blob = await assets.getBlob(existingSpeechId)
      if (blob) {
        const prepared = await toDigitalHumanWav(blob)
        speechBlobs.set(index, prepared.blob)
        speechDurations.set(index, prepared.duration)
      }
      continue
    }
    const shotId = shotIds[index]
    const text = parts[index]
    await updateFlowProgress(`正在用克隆音色念第 ${index + 1}/${parts.length} 段台词…`)
    const raw = await synthesizeClonedSpeech(text, cloned.voiceId, cloned.model, signal)
    const prepared = await toDigitalHumanWav(raw, (message) =>
      void updateFlowProgress(`第 ${index + 1}/${parts.length} 段：${message}`)
    )
    if (prepared.duration > 15) {
      throw new Error(`第 ${index + 1} 段音频为 ${prepared.duration.toFixed(1)} 秒，超过 H3 单镜 15 秒限制，请把该句拆短后重试`)
    }
    const speechAsset = existingSpeechId
      ? assets.getMeta(existingSpeechId)
      : await assets.add(prepared.blob, 'audio', 'ai-generated', {
          filename: `口播_${String(index + 1).padStart(2, '0')}.wav`,
          prompt: text,
          projectId: p.id,
          shotId
        })
    if (!speechAsset || speechAsset.kind !== 'audio') throw new Error(`第 ${index + 1} 段音频落库失败`)
    speechIds[index] = speechAsset.id
    speechBlobs.set(index, prepared.blob)
    speechDurations.set(index, prepared.duration)
    await persistFlow(
      {
        generatedSpeechAssetIds: slotAssetIds(speechIds),
        pendingSegmentIndex: undefined,
        pendingSpeechAssetId: undefined
      },
      `音频已备齐 ${speechIds.filter(Boolean).length}/${parts.length} 段`
    )
  }

  for (let index = 0; index < parts.length; index++) {
    const existingVideoId = videoIds[index]
    if (!isComplete(index) || !existingVideoId) continue
    const blob = await assets.getBlob(existingVideoId)
    if (!blob || blob.size < 80_000) videoIds[index] = undefined
  }

  const todo = parts.map((_, index) => index).filter((index) => !isComplete(index))
  const parallel = Math.min(DIGITAL_HUMAN_CONCURRENCY, todo.length)
  if (todo.length) {
    await updateFlowProgress(`同时提交 ${parallel} 路音画同步（共 ${todo.length} 段待生成）…`)
  }

  const running = new Set<number>()
  const failures: Array<{ index: number; message: string }> = []
  const legacyTaskId = String(flow.error || '').match(/task_id=([^\s]+)/i)?.[1]?.trim()

  await runPool(
    todo,
    DIGITAL_HUMAN_CONCURRENCY,
    async (index) => {
      if (signal.aborted) throw new DOMException('生成已取消', 'AbortError')
      const speechBlob = speechBlobs.get(index)
      const speechAssetId = speechIds[index]
      const speechDuration = speechDurations.get(index) || planned[index]?.duration || durationFromSpeechText(parts[index])
      if (!speechBlob || !speechAssetId) throw new Error(`第 ${index + 1} 段音频未就绪`)
      running.add(index)
      const resumeTaskId =
        (p.speechWorkflow?.activeVideoTasks || []).find((item) => item.index === index)?.taskId ||
        (p.speechWorkflow?.activeVideoTaskSegmentIndex === index ? p.speechWorkflow.activeVideoTaskId : undefined) ||
        (todo[0] === index ? legacyTaskId : undefined)
      try {
        const generated = await generateVideo(
          {
            imageBlob,
            prompt: DIGITAL_HUMAN_VISUAL_LOCK,
            aesthetic: DIGITAL_HUMAN_AESTHETIC,
            audioDescription: DIGITAL_HUMAN_AUDIO_DESCRIPTION,
            voiceover: parts[index],
            voiceMode: 'dialogue',
            speakerHint: DIGITAL_HUMAN_SPEAKER_HINT,
            speakerName: DIGITAL_HUMAN_SPEAKER_NAME,
            onScreenNames: [DIGITAL_HUMAN_SPEAKER_NAME],
            sceneName: DIGITAL_HUMAN_SCENE_NAME,
            sceneDescription: DIGITAL_HUMAN_SCENE_DESCRIPTION,
            sceneAnchor: DIGITAL_HUMAN_SCENE_ANCHOR,
            shotTitle: 'Locked single-person talking head',
            imageAssignments: [DIGITAL_HUMAN_IMAGE_ASSIGNMENT],
            duration: Math.min(15, Math.max(5, Math.ceil(speechDuration))),
            width: p.settings.width,
            height: p.settings.height,
            aspectRatio: p.settings.aspectRatio,
            cameraMovement: 'static',
            audioBlob: speechBlob,
            audioSync: true,
            promptAsIs: true,
            mode: 'I2VA',
            signal,
            resumeTaskId,
            onTaskSubmitted: async (taskId) => {
              await persistFlow((current) => {
                const activeVideoTasks = [
                  ...(current.activeVideoTasks || []).filter((item) => item.index !== index),
                  { index, taskId }
                ].sort((a, b) => a.index - b.index)
                return {
                  activeVideoTasks,
                  activeVideoTaskId: taskId,
                  activeVideoTaskSegmentIndex: index
                }
              }, `已提交任务，完成 ${videoIds.filter(Boolean).length}/${parts.length}`)
            }
          },
          (message) =>
            void updateFlowProgress(
              `并发生成中：完成 ${videoIds.filter(Boolean).length}/${parts.length}，进行中 ${running.size} 路。第 ${index + 1} 段：${message}`
            )
        )
        const videoAsset = await assets.add(generated.blob, 'video', 'ai-generated', {
          filename: `数字人口播_${String(index + 1).padStart(2, '0')}.mp4`,
          prompt: generated.prompt,
          projectId: p.id,
          shotId: shotIds[index]
        })
        videoIds[index] = videoAsset.id
        await measureSpeechWindow(videoAsset.id)
        rebuildTimeline()
        await persistFlow((current) => ({
          generatedVideoAssetIds: slotAssetIds(videoIds),
          generatedSpeechAssetIds: slotAssetIds(speechIds),
          activeVideoTasks: (current.activeVideoTasks || []).filter((item) => item.index !== index),
          activeVideoTaskId: undefined,
          activeVideoTaskSegmentIndex: undefined,
          pendingSegmentIndex: undefined,
          pendingSpeechAssetId: undefined
        }), `并发生成中：已完成 ${videoIds.filter(Boolean).length}/${parts.length}`)
      } catch (error: unknown) {
        const err = error as { name?: string; message?: string }
        if (signal.aborted || err?.name === 'AbortError') throw error
        failures.push({ index, message: err?.message || String(error) })
      } finally {
        running.delete(index)
      }
    },
    signal
  )

  for (let index = 0; index < parts.length; index++) {
    const videoId = videoIds[index]
    if (isComplete(index) && videoId) await measureSpeechWindow(videoId)
  }
  rebuildTimeline()
  const completed = videoIds.filter(Boolean).length
  if (signal.aborted) throw new DOMException('生成已取消', 'AbortError')
  if (failures.length) {
    throw new Error(`第 ${failures.map((item) => item.index + 1).join('、')} 段失败。${failures[0].message}`)
  }
  if (completed < parts.length) {
    throw new Error(`只完成了 ${completed}/${parts.length} 段，请继续生成剩余片段`)
  }

  p.speechWorkflow = {
    ...p.speechWorkflow,
    stage: 'editing',
    generatedVideoAssetIds: slotAssetIds(videoIds),
    generatedSpeechAssetIds: slotAssetIds(speechIds),
    activeVideoTasks: [],
    activeVideoTaskId: undefined,
    activeVideoTaskSegmentIndex: undefined,
    progress: `数字人口播已生成：${parts.length} 段音画同步视频，已按台词顺序拼进时间线。`,
    error: undefined,
    updatedAt: Date.now()
  }
  await project.save()
  toast.success('数字人口播视频已生成')
}

function makeDigitalShot(
  index: number,
  shotId: string,
  text: string,
  duration: number,
  imageId: string,
  videoId: string,
  speechId: string,
  videoPrompt?: string
): Shot {
  return {
    id: shotId,
    index,
    title: `数字人口播 ${index + 1}`,
    visualPrompt: '保持人物身份、服装、背景和机位稳定，自然面向镜头口播。',
    videoPrompt,
    audioDescription: '克隆音色按台词合成的口播，H3 对口型。',
    voiceover: text,
    audioMode: 'h3-dialogue',
    duration,
    cameraMovement: 'static',
    imageAssetId: imageId,
    videoAssetId: videoId,
    audioAssetId: speechId,
    status: 'video-generated'
  }
}

function makeDigitalClip(
  index: number,
  shotId: string,
  startTime: number,
  duration: number,
  sourceIn = 0
): TimelineClip {
  return {
    id: `clip_${shotId}`,
    shotId,
    startTime,
    duration,
    sourceIn,
    transitionIn: 'none',
    transitionDuration: 0,
    speed: 1,
    volume: 1,
    enabled: true
  }
}


return buildBaseline()
}
