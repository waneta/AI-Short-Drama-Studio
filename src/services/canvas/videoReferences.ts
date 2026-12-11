import { subjectsForShot, shotVideoImageIds } from '@/utils/consistency'
import { shotUsesFrames } from '@/utils/videoStill'
import { videoNodeCapabilities, videoNodeMode } from '@/services/ai/videoNodeCapabilities'
import type { VideoEndpoint } from '@/stores/settings'
import type { CanvasNode, Project, Shot, Subject } from '@/types'
import type { VideoReferenceBinding } from '@/services/ai/videoReferenceTokens'
export function referenceAudioIds(data?: CanvasNode['data']): string[] {
  return [...new Set(data?.referenceAudioAssetIds ?? (data?.referenceAudioAssetId ? [data.referenceAudioAssetId] : []))]
}
export function videoReferenceBindings(images: string[], audios: string[], order: string[] = []): VideoReferenceBinding[] {
  const refs = [...images.map(id => ({ id, kind: 'image' as const })), ...audios.map(id => ({ id, kind: 'audio' as const }))]
  const visibleIds = [...new Set([...order.filter(id => refs.some(item => item.id === id)), ...refs.map(item => item.id)])]
  // Keep actual image/audio upload order intact while carrying the visible mixed index.
  return refs.map(item => ({ ...item, number: visibleIds.indexOf(item.id) + 1 }))
}

export function shotCastVoices(project: Project, shot: Shot) {
  return subjectsForShot(shot, project).filter((s): s is Subject & {voiceRefAssetId: string} => !!s.voiceRefAssetId)
}

export function shotVideoInputs(project: Project, shot: Shot, data: CanvasNode['data'], profile?: Partial<VideoEndpoint>) {
  const caps = videoNodeCapabilities(data, profile)
  const voices = shotCastVoices(project, shot).filter(s => !shot.omittedVoiceAssetIds?.includes(s.voiceRefAssetId))
  const manual = referenceAudioIds(data)
  const combined = [...new Set([...manual, ...voices.map(s => s.voiceRefAssetId)])]
  const mode = data.videoGenerationMode ?? (caps.modes.length === 1 ? caps.modes[0]
    : shotUsesFrames(shot, project) && caps.modes.includes('first-last') ? 'first-last'
    : combined.length && caps.modes.includes('omni') ? 'omni' : videoNodeMode(data, caps))
  const first = shot.firstFrameAssetId || shot.imageAssetId
  const frames = mode === 'image' || mode === 'first-last' || mode === 'audio-sync'
  const images = mode === 'text' ? [] : frames ? [first, mode === 'first-last' && shot.lastFrameAssetId].filter((id): id is string => !!id)
    : shotVideoImageIds(shot, project, profile)
  const audios = mode === 'omni' ? combined : mode === 'audio-sync' ? manual : []
  const order = data.videoReferenceOrder || []
  const rank = (id: string) => order.includes(id) ? order.indexOf(id) : order.length
  const sorted = [...audios].sort((a, b) => rank(a) - rank(b))
  return { mode, caps, images, audios: sorted, voices, frames }
}
