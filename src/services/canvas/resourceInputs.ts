import { shotVideoInputs } from './videoReferences'
import { useSettingsStore } from '@/stores/settings'
import { sheetBindings } from './assetBindings'
import type { Project } from '@/types'
import type { ResourceInputSnapshot, ResourceReference, ResourceTarget } from '@/types/resourceVersion'
import { allResourceTargets, nodeResourceTarget, resourceInputProject, resourceKey, resourceNode, resourceOutputs } from './resourceVersions'
import { resolvedCanvasReferenceAssetIds } from './references'
import { collectShotBoardRefIds, collectShotKeyframeRefIds, collectShotRefIds, collectShotVideoEntries } from '@/utils/consistency'
import { defaultSubjectPropPrompt, subjectSendPrompt, propSendPrompt, sceneSendPrompt, boardSendPrompt, shotImageSendPrompt, shotFrameSendPrompt, scenePropSendPrompt } from '@/utils/nodePrompt'
import { timelineClipAssetId } from '@/utils/timeline'
import { videoRequiresStoryboard } from '@/utils/storyboardGate'

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value))
function settings(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(settings)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).filter(([key]) => !/AssetId(s)?$|HistoryIds$/.test(key) && !['status', 'error', 'videoTaskId', 'width', 'height', 'label', 'rating', 'clonedVoiceId', 'clonedVoiceModel', 'visualDesign', 'sheetPrompt', 'platePrompt', 'propSheetPrompt', 'boardPrompt', 'imagePromptInputs', 'imagePrompt', 'startFramePrompt', 'endFramePrompt', 'compiledVideoPrompt', 'videoPrompt'].includes(key)).map(([key, item]) => [key, settings(item)]))
}
export function resourceInputSnapshot(project: Project, target: ResourceTarget): ResourceInputSnapshot {
  const p = resourceInputProject(project, target), node = resourceNode(p, target)
  const sub = p.subjects?.find(s => s.id === target.id), scene = p.scenes?.find(s => s.id === target.id)
  const prop = p.props?.find(s => s.id === target.id), shot = p.shots.find(s => s.id === target.id)
  let ids: string[] = [], prompt = node?.data.prompt || '', content: unknown
  if (target.type === 'subject' && sub) {
    prompt = subjectSendPrompt(sub, p); content = settings(sub)
    ids = sheetBindings(p, sub).map(row => row.id)
  } else if (target.type === 'subjectProps' && sub) {
    prompt = node?.data.prompt?.trim() || defaultSubjectPropPrompt(sub, p); content = settings(sub); ids = [...(sub.designSheetAssetId ? [sub.designSheetAssetId] : []), ...(sub.propReferenceAssetIds || [])]
  } else if (target.type === 'prop' && prop) {
    prompt = propSendPrompt(prop, p); content = settings(prop); ids = (prop.referenceAssetIds || []).slice(0, 10)
  } else if (target.type === 'scene' && scene) {
    prompt = sceneSendPrompt(scene, p); content = settings(scene); ids = sheetBindings(p, scene).map(row => row.id)
  } else if (target.type === 'sceneProps' && scene) {
    prompt = scenePropSendPrompt(scene, p); content = settings(scene)
    ids = [...(scene.plateAssetId ? [scene.plateAssetId] : []), ...(scene.propReferenceAssetIds || [])].slice(0, 10)
  } else if (shot) {
    content = settings(shot)
    if (target.type === 'shotBoard') { prompt = boardSendPrompt(shot, p); ids = collectShotBoardRefIds(shot, p).ids }
    else if (target.type === 'shotImage') { prompt = shotImageSendPrompt(shot, p); ids = (videoRequiresStoryboard(p) ? collectShotRefIds(shot, p) : collectShotKeyframeRefIds(shot, p)).ids }
    else if (target.type === 'shotFrames') {
      prompt = `${shotFrameSendPrompt(shot, p, 'start')}\n${shotFrameSendPrompt(shot, p, 'end')}`
      ids = collectShotRefIds(shot, p).ids
      const ordered = [...p.shots].sort((a, b) => a.index - b.index), i = ordered.findIndex(s => s.id === shot.id)
      if (i > 0 && ordered[i - 1]?.lastFrameAssetId) ids.push(ordered[i - 1].lastFrameAssetId!)
    } else if (target.type === 'shotVideo') {
      prompt = shot.compiledVideoPrompt || shot.videoPrompt || ''
      const data = node?.data || {}, config = useSettingsStore().config
      const id = data.videoProfileId || shot.videoProfileId
      const inputs = shotVideoInputs(p,shot,data,id ? config.videos.find(v => v.id === id) : config.video)
      ids = [...inputs.images,...inputs.audios]
      if (p.speechWorkflow?.mode === 'digital-human') ids = [p.speechWorkflow.imageAssetId, p.speechWorkflow.voiceSampleAssetId || p.speechWorkflow.audioAssetId].filter((id): id is string => Boolean(id))
    } else if (target.type === 'audio') {
      prompt = shot.voiceover || ''
      const name = (shot.voiceover || '').match(/^([^：:\n]{1,12})[：:]/)?.[1]?.trim()
      const speaker = name ? p.subjects?.find(s => s.name.trim() === name) || p.subjects?.find(s => s.name.trim() && (name.includes(s.name.trim()) || s.name.trim().includes(name))) : undefined
      if (speaker?.voiceRefAssetId) ids.push(speaker.voiceRefAssetId)
      content = { shot: content, voice: speaker?.voicePrompt, clonedVoiceModel: speaker?.voiceRefAssetId || speaker?.clonedVoiceId ? speaker.clonedVoiceModel || 'qwen3-tts-vc-2026-01-22' : undefined }
    }
  } else if (target.type === 'final' || target.type === 'export') {
    ids = p.timeline.filter(c => c.enabled).flatMap(c => { const id = timelineClipAssetId(p, c); return id ? [id] : [] })
    ids.push(...p.shots.flatMap(s => s.audioAssetId ? [s.audioAssetId] : []), ...(p.bgmAssetId ? [p.bgmAssetId] : []))
    content = { timeline: p.timeline, captionSrt: p.captionSrt, textOverlays: p.textOverlays, bgmClip: p.bgmClip, voices: p.shots.map(s => [s.id, s.voiceover, s.audioMode]) }
  } else if (node) {
    ids = resolvedCanvasReferenceAssetIds(p, node)
    ids.push(...(node.data.referenceAudioAssetIds || (node.data.referenceAudioAssetId ? [node.data.referenceAudioAssetId] : [])))
    if (node.data.firstFrameAssetId) ids.push(node.data.firstFrameAssetId)
    if (node.data.lastFrameAssetId) ids.push(node.data.lastFrameAssetId)
  }
  const explicit = (node?.data.referenceSourceNodeIds || []).flatMap(id => { const n = p.canvas?.nodes.find(n => n.id === id); const t = n && nodeResourceTarget(p, n); return t ? [t] : [] })
  const sources = [...explicit, ...allResourceTargets(p)].filter(t => resourceKey(t) !== resourceKey(target))
  const references: ResourceReference[] = ids.map(assetId => {
    for (const source of sources) for (const [slot, id] of Object.entries(resourceOutputs(p, source))) {
      if (id === assetId) return { assetId, sourceKey: resourceKey(source), slot: slot as ResourceReference['slot'], label: resourceNode(p, source)?.data.label || `${source.type} · ${source.id}` }
    }
    return { assetId, sourceKey: `asset:${assetId}`, slot: 'output', label: '手动参考' }
  })
  return {
    state: JSON.stringify({ prompt, content, node: settings(node?.data), settings: p.settings, style: p.script && { style: p.script.style, aesthetic: p.script.aesthetic, workflowMode: p.script.workflowMode }, references: references.map(r => r.assetId) }),
    references: clone(references), capturedAt: Date.now()
  }
}
