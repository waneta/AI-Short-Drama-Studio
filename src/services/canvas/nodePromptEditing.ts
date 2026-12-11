import { shotImagePromptDraft, shotImagePromptEdit, shotPromptSource } from '@/utils/nodePrompt'
import { useProjectStore } from '@/stores'
import type { CanvasNode, Project } from '@/types'

export type PromptFrame = 'start' | 'end'

/** Resolve the same editable field used by the node editor, including entity-backed nodes. */
export function nodePromptEditor(p: Project, n: CanvasNode, frame?: PromptFrame) {
  const store = useProjectStore()
  const data = n.data
  if (frame && n.type !== 'shotFrames') return
  if (['imageGen', 'videoGen', 'audioGen'].includes(n.type)) {
    return { text: data.prompt ?? '', write: (text: string) => store.setCanvasNodePrompt(n.id, text) }
  }
  if (n.type === 'subjectProps') return { text: data.prompt ?? '', write: (text: string) => store.setCanvasNodePrompt(n.id, text) }
  if (n.type === 'subject') {
    const item = p.subjects?.find(s => s.id === data.subjectId)
    if (item) return { text: item.sheetPrompt ?? '', write: (text: string) => store.updateSubject(item.id, { sheetPrompt:text }) }
  }
  if (n.type === 'prop') {
    const item = p.props?.find(s => s.id === data.propId)
    if (item) return { text: item.sheetPrompt ?? '', write: (text: string) => store.updateProp(item.id, { sheetPrompt:text }) }
  }
  if (n.type === 'scene' || n.type === 'sceneProps') {
    const item = p.scenes?.find(s => s.id === data.sceneId)
    const field = n.type === 'scene' ? 'platePrompt' : 'propSheetPrompt'
    if (item) return { text: item[field] ?? '', write: (text: string) => store.updateScene(item.id, { [field]:text }) }
  }
  const shot = p.shots.find(s => s.id === data.shotId)
  if (!shot) return
  if (n.type === 'shotVideo') return { text: shot.compiledVideoPrompt ?? '', write: (text: string) => store.setShotVideoPrompt(shot.id, text) }
  const field = n.type === 'shotBoard' ? 'boardPrompt' : n.type === 'shotImage' ? 'imagePrompt'
    : n.type === 'audio' ? 'voiceover' : n.type === 'shotFrames' && frame ? (frame === 'start' ? 'startFramePrompt' : 'endFramePrompt') : undefined
  if (field === 'voiceover') return { text: shot.voiceover ?? '', write: (text: string) => store.updateShot(shot.id, { voiceover: text }) }
  if (field) {
    const source = shotPromptSource(p, shot, field)
    const draft = shotImagePromptDraft(source.shot, source.project, field)
    return { text: draft.text, write: (text: string) => store.updateShot(shot.id, shotImagePromptEdit(shot, field, text, draft.ids)) }
  }
}
