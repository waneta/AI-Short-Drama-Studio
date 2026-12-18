import { shouldDelegate, remoteWorkflow } from '@/services/executor/client'
import { withResourceRun, publishGeneratedResource, captureResourceRunInput } from './resourceVersionActions'
import { resourceInputProject } from './resourceVersions'
/**
 * 画布内合成最终视频（不跳转经典导出页）
 */

import { exportVideo, parseSRT, buildCuesFromClips, probeMedia, trimTimelineBySpeech } from '@/services/ffmpeg'
import { useAssetsStore, useProjectStore } from '@/stores'
import { canBuildExport, ensureTimelineFromShots, timelineClipAssetId } from '@/utils/timeline'
import { keepShotSourceAudio, isDigitalHumanSpeechProject, needsExternalTts } from '@/utils/shot'

async function generateFinalCutUnversioned(onProgress?: (msg: string) => void, format: 'mp4' | 'webm' = 'mp4') {
  const project = useProjectStore()
  const assets = useAssetsStore()
  const live = project.current
  const p = live && resourceInputProject(live, { type: 'final', id: live.id })
  if (!p) throw new Error('没有打开的项目')
  if (!canBuildExport(p)) {
    throw new Error('还没有可导出的视频或图片，请先生成分镜视频')
  }

  const { built, clips } = ensureTimelineFromShots(p)
  if (built) {
    project.setTimeline(clips)
    p.timeline = clips
  }
  const timeline = p.timeline.filter((c) => c.enabled).map(c => ({ ...c }))
  if (live) captureResourceRunInput(live, { type: 'final', id: live.id })
  if (!timeline.length) {
    throw new Error('时间线为空，无法合成')
  }

  onProgress?.('准备素材...')
  const digitalHuman = isDigitalHumanSpeechProject(p)
  const usedReferences: Array<{ assetId: string; kind: 'video' | 'image' | 'audio'; number: number }> = []
  const useReference = (assetId: string, kind: 'video' | 'image' | 'audio') => { usedReferences.push({ assetId, kind, number: usedReferences.length + 1 }) }
  const mediaMap = new Map<string, { blob: Blob; kind: 'video' | 'image' }>()
  for (const clip of timeline) {
    if (mediaMap.has(clip.id)) continue
    const shot = p.shots.find((s) => s.id === clip.shotId)
    const assetId = timelineClipAssetId(p, clip)
    if (!assetId) throw new Error(`时间线片段 ${clip.label || clip.id} 缺少来源素材`)
    const blob = await assets.getBlob(assetId)
    if (!blob) throw new Error(`时间线片段 ${clip.label || clip.id} 的原文件无法读取，请重新选择版本`)
    const kind = (assets.getMeta(assetId)?.kind || (shot?.videoAssetId ? 'video' : 'image')) as 'video' | 'image'
    useReference(assetId, kind)
    mediaMap.set(clip.id, {
      blob,
      kind
    })
    if (!mediaMap.has(clip.shotId)) mediaMap.set(clip.shotId, mediaMap.get(clip.id)!)
  }
  if (mediaMap.size === 0) throw new Error('没有可用的分镜素材')

  let working = timeline
  if (digitalHuman && p.speechWorkflow?.options.removePauses !== false) {
    onProgress?.('正在切掉句首句尾气口...')
    working = await trimTimelineBySpeech(working, async (shotId, clipId) => mediaMap.get(clipId || shotId)?.blob)
    // Save automatic trimming only when the source timeline is still the one submitted.
    if (project.current?.id === p.id && JSON.stringify(project.current.timeline) === JSON.stringify(p.timeline)) project.setTimeline(working)
  }

  const voiceoverMap = new Map<string, string>()
  for (const clip of working) {
    const shot = p.shots.find((s) => s.id === clip.shotId)
    voiceoverMap.set(clip.shotId, shot?.voiceover ?? '')
  }

  const baseCaptionCues = (() => {
    if (digitalHuman) {
      return buildCuesFromClips(
        working.map((c) => {
          const shot = p.shots.find((s) => s.id === c.shotId)
          return {
            startTime: c.startTime,
            duration: c.duration,
            text: shot?.voiceover ?? ''
          }
        })
      ).filter((c) => c.text.trim())
    }
    const srt = p.captionSrt?.trim()
    if (srt) return parseSRT(srt).filter((c) => c.text.trim())
    return buildCuesFromClips(
      working.map((c) => {
        const shot = p.shots.find((s) => s.id === c.shotId)
        return {
          startTime: c.startTime,
          duration: c.duration,
          text: shot?.voiceover ?? ''
        }
      })
    ).filter((c) => c.text.trim())
  })()
  const captionCues = [
    ...baseCaptionCues,
    ...(p.textOverlays || []).map((item, index) => ({
      id: baseCaptionCues.length + index + 1,
      start: item.startTime,
      end: item.startTime + item.duration,
      text: item.text,
      style: {
        fontFamily: item.fontFamily,
        fontSizeRatio: item.fontSizeRatio,
        color: item.color,
        position: item.position,
        xRatio: item.xRatio,
        yRatio: item.yRatio,
        bold: item.bold
      }
    }))
  ].sort((a, b) => a.start - b.start)

  let bgmBlob: Blob | undefined
  if (p.pipelineMode !== 'smart-speech' && p.bgmAssetId) {
    bgmBlob = await assets.getBlob(p.bgmAssetId)
    if (!bgmBlob) throw new Error('背景音乐原文件无法读取，请重新选择版本')
    useReference(p.bgmAssetId, 'audio')
  }

  const isSpeech = p.pipelineMode === 'smart-speech'
  const voiceoverAudioMap = new Map<string, Blob>()
  const sourceAudioMap = new Map<string, boolean>()
  for (const clip of working) {
    if (voiceoverAudioMap.has(clip.shotId)) continue
    const shot = p.shots.find((s) => s.id === clip.shotId)
    if (!shot) continue
    sourceAudioMap.set(
      clip.shotId,
      keepShotSourceAudio(shot, p, p.settings.keepAmbientAudio !== false)
    )
    if (digitalHuman || !needsExternalTts(shot, p) || !shot.audioAssetId) continue
    const blob = await assets.getBlob(shot.audioAssetId)
    if (!blob) throw new Error('分镜配音原文件无法读取，请重新选择版本')
    voiceoverAudioMap.set(clip.shotId, blob)
    useReference(shot.audioAssetId, 'audio')
  }

  let width = p.settings.width
  let height = p.settings.height
  if (isSpeech) {
    for (const media of mediaMap.values()) {
      if (media.kind !== 'video') continue
      const info = await probeMedia(media.blob).catch(() => ({ width: 0, height: 0 }))
      if ((info.width || 0) >= 16 && (info.height || 0) >= 16) {
        width = info.width % 2 === 0 ? info.width : info.width - 1
        height = info.height % 2 === 0 ? info.height : info.height - 1
        break
      }
    }
  }
  const exportTimeline = isSpeech
    ? working.map((clip) => ({ ...clip, transitionIn: 'none' as const, transitionDuration: 0 }))
    : working

  const keepAmbient = isSpeech ? true : p.settings.keepAmbientAudio !== false
  const clipDurations:Array<{id:string;seconds:number}> = []
  const blob = await exportVideo({
    onClipDuration: (id,seconds) => clipDurations.push({id,seconds}),
    timeline: exportTimeline,
    mediaMap,
    voiceoverMap,
    width,
    height,
    fps: p.settings.fps,
    captionStyle: p.settings.captionStyle,
    burnCaptions: p.settings.burnCaptions !== false,
    captionCues,
    captionBg: p.settings.captionBg,
    captionHighlight: p.settings.captionHighlight,
    captionHighlightColor: p.settings.captionHighlightColor,
    captionHighlightScale: p.settings.captionHighlightScale,
    bgm: bgmBlob,
    bgmVolume: p.settings.bgmVolume,
    bgmStartTime: p.bgmClip?.startTime,
    bgmSourceIn: p.bgmClip?.sourceIn,
    bgmDuration: p.bgmClip?.duration,
    originalVolume: isSpeech ? 1 : p.settings.originalVolume ?? 0.55,
    keepAmbientAudio: keepAmbient,
    sourceAudioMap,
    voiceoverAudioMap,
    format,
    onProgress
  })

  onProgress?.('写入视频...')
  const asset = await assets.add(blob, 'video', 'ai-generated', {
    filename: `final_${p.name || 'cut'}_${Date.now().toString(36)}.${format}`,
    generation: { version: 1, runId: crypto.randomUUID(), kind: 'video', createdAt: Date.now(), model: 'ffmpeg',
      prompt: `视频合成 · ${p.name}`, promptReferences: usedReferences, requestedWidth: width, requestedHeight: height, fps: p.settings.fps,
      composition: { format: blob.type==='video/mp4'?'mp4':format, timeline: exportTimeline, settings: p.settings, captionCues,
        clipDurations: clipDurations.length===exportTimeline.length?clipDurations:undefined,
        shots: p.shots.map(({id,index,title,sourceKey})=>({id,index,title,sourceKey})) } },
    prompt: `视频 · ${p.script?.topic || p.name || ''}`,
    projectId: p.id
  })
  await publishGeneratedResource(p.id, { type: 'final', id: p.id }, { output: asset.id })

  // 刷新画布节点状态
  if (project.current?.id === p.id && project.current.canvas) {
    const nodes = project.current.canvas.nodes.map((n) => {
      if (n.id === 'export' || n.id === 'final' || n.type === 'final') {
        return { ...n, status: 'success' as const, error: undefined }
      }
      return n
    })
    project.setCanvas({ ...project.current.canvas, nodes })
  }
  await project.save()
  return asset
}

async function generateFinalCutLocal(onProgress?: (msg: string) => void, format: 'mp4' | 'webm' = 'mp4') {
  const p = useProjectStore().current
  if (!p) throw new Error('没有打开的项目')
  return withResourceRun({ type: 'final', id: p.id }, undefined, () => generateFinalCutUnversioned(onProgress, format))
}

export const generateFinalCut = (...args: Parameters<typeof generateFinalCutLocal>): ReturnType<typeof generateFinalCutLocal> =>
  (shouldDelegate() ? remoteWorkflow('final.generateFinalCut',args) : generateFinalCutLocal(...args)) as ReturnType<typeof generateFinalCutLocal>
