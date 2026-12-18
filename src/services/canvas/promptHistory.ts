import { withOperation } from '@/services/taskActivity'
import { withProductionTask } from '@/services/assistant/productionTask'
import { subjectSendPrompt, propSendPrompt, sceneSendPrompt } from '@/utils/nodePrompt'
import { useProjectStore } from '@/stores/project'
import { explicitSkillPrompt, type Skill } from '@/skills'
import { skillOptions } from '@/skills/projectSkills'
import type { AssetBase, GenerationRecord, Project } from '@/types'
import type { NodePromptHistory, PromptHistoryEvent, PromptSkillSnapshot, PromptVersion } from '@/types/promptHistory'
import { isAbortError, isTimeoutAbort, friendlyAiError } from '@/services/ai/abort'

const newId = () => crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16).padStart(8, '0')).join('')

function optimizationState(project: Project, nodeId: string) {
  const target = getPromptTarget(project, nodeId)
  const node = project.canvas?.nodes.find(item => item.id === nodeId)
  const shot = target?.shotId ? project.shots.find(item => item.id === target.shotId) : undefined
  const asset = node?.type === 'subject' ? project.subjects?.find(item=>item.id===node.data.subjectId) : node?.type === 'prop' ? project.props?.find(item=>item.id===node.data.propId) : node?.type === 'scene' ? project.scenes?.find(item=>item.id===node.data.sceneId) : undefined
  return JSON.stringify([target, node?.data, shot, asset, asset ? project.script : undefined])
}

export function getPromptHistory(project: Project | null | undefined, nodeId: string): NodePromptHistory | undefined {
  const histories = project?.promptHistories
  if (!histories || !Object.hasOwn(histories, nodeId)) return
  const history = histories[nodeId]
  return Array.isArray(history?.versions) && Array.isArray(history.events) ? history : undefined
}

export function getPromptTarget(project: Project | null | undefined, nodeId: string) {
  const node = project?.canvas?.nodes.find(item => item.id === nodeId)
  const shotId = node?.type === 'shotVideo' ? node.data.shotId
    : !node && nodeId.startsWith('shotVideo:') ? nodeId.slice('shotVideo:'.length) : undefined
  const shot = shotId ? project?.shots.find(item => item.id === shotId) : undefined
  if (shot) return { text: shot.compiledVideoPrompt ?? '', shotId: shot.id }
  if (node?.type === 'subject' && project) {
    const asset = project.subjects?.find(item=>item.id===node.data.subjectId)
    if (asset) return {text:subjectSendPrompt(asset,project),shotId:undefined,subjectId:asset.id}
  }
  if (node?.type === 'prop' && project) {
    const asset = project.props?.find(item=>item.id===node.data.propId)
    if (asset) return {text:propSendPrompt(asset,project),shotId:undefined,propId:asset.id}
  }
  if (node?.type === 'scene' && project) {
    const scene = project.scenes?.find(item=>item.id===node.data.sceneId)
    if (scene) return {text:sceneSendPrompt(scene,project),shotId:undefined,sceneId:scene.id}
  }
  if (node?.type === 'imageGen' || node?.type === 'videoGen') return { text: node.data.prompt ?? '', shotId: undefined }
}

export function selectedPromptSkills(nodeId: string): Skill[] {
  const project = useProjectStore().current
  const selected = getPromptHistory(project, nodeId)?.selectedSkillId
  const skill = selected && skillOptions(project?.agentState?.skills).find(item => item.id === selected)
  return skill ? [skill] : []
}

export async function selectPromptSkill(nodeId: string, skillId: string) {
  const store = useProjectStore()
  const project = store.current
  if (!project || !getPromptTarget(project, nodeId)) return
  await store.savePromptHistory(project.id, nodeId, history => { history.selectedSkillId = skillId || undefined })
}

function recordDraft(history: NodePromptHistory, text: string): PromptVersion {
  const current = history.versions.find(version => version.id === history.activeVersionId)
  if (current?.text === text) return current
  const version: PromptVersion = { id: newId(), text, createdAt: Date.now(), source: 'draft', parentId: current?.id }
  history.versions.push(version)
  history.activeVersionId = version.id
  return version
}

export function writePromptTarget(nodeId: string, text: string) {
  const store = useProjectStore(), node = store.current?.canvas?.nodes.find(item=>item.id===nodeId)
  if (node?.type === 'subject' && node.data.subjectId) store.updateSubject(node.data.subjectId,{sheetPrompt:text})
  else if (node?.type === 'prop' && node.data.propId) store.updateProp(node.data.propId,{sheetPrompt:text})
  else if (node?.type === 'scene' && node.data.sceneId) store.updateScene(node.data.sceneId,{platePrompt:text})
  else if (node?.type === 'shotVideo' && node.data.shotId) store.setShotVideoPrompt(node.data.shotId,text)
  else store.setCanvasNodePrompt(nodeId,text)
}

export async function restorePromptVersion(nodeId: string, versionId: string) {
  const store = useProjectStore()
  const project = store.current
  const target = getPromptTarget(project, nodeId)
  const selected = getPromptHistory(project, nodeId)?.versions.find(version => version.id === versionId)
  if (!project || !target || !selected) return
  store.editPromptHistory(project, nodeId, history => {
    recordDraft(history, target.text)
    history.activeVersionId = selected.id
    history.events.push({ id: newId(), kind: 'restore', status: 'success', versionId, createdAt: Date.now() })
  })
  if (target.shotId && !project.canvas?.nodes.some(node=>node.id===nodeId)) store.setShotVideoPrompt(target.shotId,selected.text)
  else writePromptTarget(nodeId, selected.text)
  await store.save()
}

async function skillSnapshots(skills: readonly Skill[]): Promise<PromptSkillSnapshot[]> {
  return Promise.all(skills.map(async skill => {
    const digest = await crypto.subtle?.digest('SHA-256', new TextEncoder().encode(skill.body))
    return {
      skillId: skill.skillId || skill.id, name: skill.name, version: skill.version,
      bodyHash: digest ? Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('') : undefined
    }
  }))
}

function failureStatus(error: unknown, signal?: AbortSignal): 'failed' | 'cancelled' {
  return !isTimeoutAbort(error, signal) && (signal?.aborted || isAbortError(error)) ? 'cancelled' : 'failed'
}

async function withPromptOptimizationInternal(
  nodeId: string,
  skills: readonly Skill[],
  signal: AbortSignal | undefined,
  optimize: (draft: string, skillPrompt: string, signal?: AbortSignal) => Promise<string>
) {
  const store = useProjectStore()
  const project = store.current
  const target = getPromptTarget(project, nodeId)
  if (!project || !target) throw new Error('找不到可优化提示词的节点')
  const baseState = optimizationState(project, nodeId)
  const snapshots = await skillSnapshots(skills)
  signal?.throwIfAborted()
  if (store.current !== project || optimizationState(project, nodeId) !== baseState) {
    throw new Error('开始优化前节点提示词已变化，请重新操作')
  }
  const event: PromptHistoryEvent = {
    id: newId(), kind: 'optimize', versionId: '', createdAt: Date.now(), status: 'pending', skills: snapshots
  }
  store.editPromptHistory(project, nodeId, history => {
    event.versionId = recordDraft(history, target.text).id
    history.events.push(event)
  })
  try {
    await store.savePromptHistory(project.id, nodeId, history => {
      if (!history.events.some(item => item.id === event.id)) history.events.push(event)
    })
    const changed = () => store.current !== project || optimizationState(project, nodeId) !== baseState ||
      getPromptHistory(project, nodeId)?.activeVersionId !== event.versionId
    if (changed()) throw new Error('节点内容、版本、参数或素材已变化，请重新优化')
    const text = await optimize(target.text, explicitSkillPrompt(skills), signal)
    signal?.throwIfAborted()
    const latest = getPromptTarget(store.current, nodeId)
    if (!latest || changed()) {
      throw new Error('节点提示词已变化，请重新优化')
    }
    const version: PromptVersion = {
      id: newId(), text, createdAt: Date.now(), source: 'optimize', parentId: event.versionId, skills: snapshots
    }
    if (latest.shotId && !project.canvas?.nodes.some(node=>node.id===nodeId)) store.setShotVideoPrompt(latest.shotId,text)
    else writePromptTarget(nodeId, text)
    store.editPromptHistory(project, nodeId, history => {
      history.versions.push(version)
      history.activeVersionId = version.id
      const entry = history.events.find(item => item.id === event.id)
      if (entry) { entry.versionId = version.id; entry.status = 'success'; entry.finishedAt = Date.now(); entry.error = undefined }
    })
    await store.save()
    return text
  } catch (error) {
    const markFailure = (history: NodePromptHistory) => {
      const entry = history.events.find(item => item.id === event.id)
      const failure = { status: failureStatus(error, signal), error: friendlyAiError(error).slice(0, 4000), finishedAt: Date.now() }
      if (!entry) history.events.push({ ...event, ...failure })
      else if (entry.status === 'pending' || entry.status === 'failed' || entry.status === 'cancelled') Object.assign(entry, failure)
    }
    // Keep the reason visible even if writing the failure record to disk also fails.
    store.editPromptHistory(project, nodeId, markFailure)
    try {
      await store.savePromptHistory(project.id, nodeId, markFailure)
    } catch (saveError) {
      throw new Error(`${friendlyAiError(error)}（失败记录保存失败：${friendlyAiError(saveError)}）`)
    }
    throw error
  }
}

export interface PromptGenerationTrace {
  /** Local-only link to the draft, never part of the provider request. */
  knowledgeDraft?: {text:string;input:NonNullable<GenerationRecord['knowledgeInput']>}
  tag: (record?: GenerationRecord, references?: GenerationRecord['promptReferences']) => GenerationRecord | undefined
  result: (asset: Pick<AssetBase, 'id' | 'generation'>) => Promise<void>
  submitted: (taskId: string) => Promise<void>
}

export async function withPromptGeneration<T>(
  nodeId: string,
  draft: string,
  signal: AbortSignal | undefined,
  generate: (trace: PromptGenerationTrace) => Promise<T>
): Promise<T> {
  const store = useProjectStore()
  const project = store.current
  if (!project) throw new Error('没有打开的项目')
  const event: PromptHistoryEvent = { id: newId(), kind: 'generate', versionId: '', createdAt: Date.now(), status: 'pending', results: [] }
  let knowledgeDraft:PromptGenerationTrace['knowledgeDraft']
  store.editPromptHistory(project, nodeId, history => {
    const version = recordDraft(history, draft)
    event.versionId = version.id
    const input=version.knowledgeInput
    if(input&&version.source==='optimize'&&input.adoptedAt===version.createdAt&&input.promptVersionId===version.id&&
      input.projectId===project.id&&input.nodeId===nodeId&&/^(videoGen|shotVideo):/.test(input.target))
      knowledgeDraft={text:draft,input:JSON.parse(JSON.stringify(input))}
    history.events.push(event)
  })
  const update = (edit: (entry: PromptHistoryEvent) => void) =>
    store.savePromptHistory(project.id, nodeId, history => {
      let entry = history.events.find(item => item.id === event.id)
      if (!entry) {
        entry = { ...event, results: [] }
        history.events.push(entry)
        entry = history.events[history.events.length - 1]
      }
      edit(entry)
    })
  try {
    await update(() => undefined)
    if (store.current !== project) throw new Error('已切换项目，请重新发起生成')
    const result = await generate({
      knowledgeDraft,
      tag: (record, references) => record && {
        ...record, promptRunId: event.id, promptVersionId: record.parametersUnknown ? undefined : event.versionId,
        promptReferences: record.parametersUnknown ? undefined : references
      },
      result: asset => update(entry => { entry.results?.push({ assetId: asset.id, generation: asset.generation }) }),
      submitted: taskId => update(entry => { entry.submittedTaskId = taskId })
    })
    await update(entry => { entry.status = 'success'; entry.finishedAt = Date.now(); entry.error = undefined })
    return result
  } catch (error) {
    await update(entry => { entry.status = failureStatus(error, signal); entry.error = friendlyAiError(error).slice(0, 4000); entry.finishedAt = Date.now() })
    throw error
  }
}

export const withPromptOptimization = (nodeId: string, skills: readonly Skill[], signal: AbortSignal | undefined,
  optimize: Parameters<typeof withPromptOptimizationInternal>[3], hint?:string) =>
  withProductionTask({hint,key:'optimize-' + nodeId,nodeId,label:'优化节点提示词',summarize:project=>{
    const node = project.canvas?.nodes.find(n=>n.id === nodeId)
    return {content:`已优化并保存「${node?.data.label || nodeId}」的提示词，版本和修改记录可在节点中查看。`,
      canvasResults:node ? [{nodeId,label:node.data.label || nodeId,detail:'查看提示词与版本记录'}] : []}
  }},scoped=>withOperation('提示词优化',()=>withPromptOptimizationInternal(nodeId,skills,scoped,optimize)),signal)
