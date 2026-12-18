import type { AgentChatMessage, AgentWorkspaceState, ProductionDecision, Project } from '@/types'
import { decisionSummary } from './decision'

const limit = (value: unknown, n = 1600) => String(value ?? '').trim().slice(0, n)
const speculative = /[?？]|如果|假如|也许|要不要|能不能|是不是|考虑一下|例如|比如|建议采用/
const localReference = /第[一二三四五六七八九十百\d]+(?:个)?(?:镜|场)|这个(?:镜头|节点|角色|场景)|这张图|该节点/
const operationLabel = /是否(?:开始|生成|执行|删除)|立即生成|下一步|执行范围|操作确认|是否继续|生成授权|提交生成|删除确认/
const categories: Array<[string, string, RegExp]> = [
  ['duration', '目标时长', /时长|片长|duration/i], ['aspectRatio', '画幅', /画幅|比例|横竖屏|\baspect\b|\bratio\b/i],
  ['style', '影像风格', /画风|风格|真人|动画|visualStyle|visual_style/i],
  ['dialogue', '对白要求', /对白|台词|dialogue/i], ['ending', '结局要求', /结局|ending/i],
  ['adaptation', '改编边界', /改编|原著|忠实|adaptation/i], ['wardrobe', '服装造型', /服装|穿着|造型|wardrobe/i],
  ['audience', '目标观众', /受众|观众|audience/i], ['tone', '叙事基调', /基调|情绪|氛围|tone/i],
  ['world', '世界设定', /时代|年代|世界观|背景设定|world/i], ['palette', '色彩', /色彩|色调|palette/i],
  ['lighting', '光线', /光线|照明|lighting/i], ['sound', '声音要求', /配音|声音|配乐|sound/i],
  ['camera', '镜头语言', /镜头语言|运镜|机位|camera/i], ['character', '人物设定', /人物设定|角色关系|人设|character/i]
]
function category(label: string) { return categories.find(([key]) => key === label) || categories.find(([, , pattern]) => pattern.test(label)) }
export function planMessages(state?: AgentWorkspaceState): AgentChatMessage[] {
  const all = [...(state?.conversations || []).flatMap(c => c.messages || []), ...(state?.messages || [])]
  return [...new Map(all.map(m => [m.id, m])).values()].sort((a, b) => a.createdAt - b.createdAt)
}
function sourceText(message: AgentChatMessage): string {
  if (message.decision?.answer.skipped) return ''
  return message.decision?.question ? decisionSummary(message.decision.question, message.decision.answer) : message.content
}
function localNode(project: Project, text: string): string | undefined {
  const match = text.match(/第([一二三四五六七八九十百\d]+)(?:个)?(?:镜头|镜)/)
  if (match) {
    const chinese = (s:string):number => {
      if (/^\d+$/.test(s)) return Number(s)
      let total=0, digit=0
      for (const c of s) { const n='零一二三四五六七八九'.indexOf(c); if (n>=0) digit=n; else {total+=(digit||1)*(c==='百'?100:10);digit=0} }
      return total+digit
    }
    const shot = project.shots?.[chinese(match[1]) - 1]
    return project.canvas?.nodes.find(n => n.data.shotId === shot?.id && !!shot)?.id
  }
  return project.canvas?.nodes.find(n => text.includes(n.id))?.id
}
function makeDecision(message: AgentChatMessage, key: string, label: string, value: string, nodeId?: string): ProductionDecision {
  return {id:'plan:' + (nodeId || 'project') + ':' + key, key, label, value:limit(value),
    scope:nodeId ? 'node' : 'project', ...(nodeId ? {nodeId} : {}), active:true,
    source:{kind:message.decision ? 'answer' : 'chat',id:message.id,excerpt:limit(sourceText(message),500)},updatedAt:message.createdAt}
}
function plainDecisions(project: Project, message: AgentChatMessage, text: string): ProductionDecision[] {
  const result: ProductionDecision[] = []
  // Do not turn screenplay bodies, uploaded files, questions or assistant suggestions into user requirements.
  if (text.length > 2000) return result
  for (const clause of text.split(/[。；;\n]/).map(t => t.trim()).filter(Boolean)) {
    if (speculative.test(clause)) continue
    const resolvedNode = localNode(project,clause)
    const local = localReference.test(clause) || !!resolvedNode, nodeId = resolvedNode
    if (local && !nodeId) continue
    const add = (key:string, label:string, value:string) => {
      const decision=makeDecision(message,key,label,value,nodeId)
      decision.source.excerpt=limit(clause,500)
      result.push(decision)
    }
    const durations = [...clause.matchAll(/(\d+(?:\.\d+)?)\s*(秒|分钟|分)/g)]
    const duration = durations.length === 1 && !/(?:不要|不做|取消).{0,8}\d/.test(clause) ? durations[0] : undefined
    if (duration && (/时长|全片|成片|短片|短剧|控制在|改成|定为|总共|约|镜/.test(clause) || /^\d+(?:\.\d+)?\s*(秒|分钟)$/.test(clause))) {
      add('duration','目标时长',String(Number(duration[1]) * (duration[2] === '秒' ? 1 : 60)) + ' 秒')
    }
    const ratio = clause.match(/(?:\d{1,2}[:：]\d{1,2})/)
    if (ratio && /画幅|比例|横屏|竖屏|用|改成|做成|保持|全片/.test(clause)) add('aspectRatio','画幅',ratio[0].replace('：',':'))
    for (const style of clause.matchAll(/真人写实|真人|写实|动画|动漫|水墨|3D|三维|二维/g)) {
      const before = clause.slice(Math.max(0,style.index! - 5),style.index)
      if (/不要|不做|别用|不采用|不是/.test(before)) continue
      if (/风格|画风|短剧|短片|做成|改成|采用|就用|确定|拍成|保持/.test(clause) || clause === style[0]) add('style','影像风格',style[0])
    }
    if (/保留.{0,8}(?:对白|台词)|(?:不改|不要改|不得改).{0,8}(?:对白|台词)/.test(clause)) add('dialogue','对白要求',clause)
    if (/保留.{0,8}结局|(?:不改|不要改|不得改).{0,8}结局|重写结局|修改结局|改掉结局/.test(clause)) add('ending','结局要求',clause)
    if (/(?:服装|穿着|造型).{0,8}(?:保持|统一|朴素|华丽|米白|红色|蓝色|不要|改为|改成)/.test(clause)) add('wardrobe','服装造型',clause)
  }
  return result
}
/** Deterministic capture for common dialogue and creative question cards; no extra model request. */
export function collectProductionDecisions(project: Project): ProductionDecision[] {
  const entries = new Map((project.agentState?.productionDecisions || []).map(d => [d.id,d]))
  const apply = (decision:ProductionDecision) => {
    const old = entries.get(decision.id)
    // A semantic update/withdrawal on the same source must survive subsequent history scans.
    if (!old || decision.updatedAt > old.updatedAt) entries.set(decision.id,decision)
  }
  for (const message of planMessages(project.agentState)) {
    if (message.role !== 'user' || message.workflow || message.decision?.answer.skipped) continue
    const q = message.decision?.question, a = message.decision?.answer
    if (q && a) {
      const questionLabel = q.title || q.question
      const nodeId = localReference.test(questionLabel) ? localNode(project,questionLabel) : undefined
      if (localReference.test(questionLabel) && !nodeId) continue
      for (const field of q.fields || []) {
        const value = a.values?.[field.field]
        if (value === undefined || value === '' || (Array.isArray(value) && !value.length) || operationLabel.test(field.title)) continue
        const matched = category(field.title + ' ' + field.field)
        if (!matched) continue
        const fieldContext=[questionLabel,field.title].join(' ')
        const fieldNode=localNode(project,fieldContext) || nodeId
        if (localReference.test(fieldContext) && !fieldNode) continue
        const decision=makeDecision(message,matched[0],field.title,Array.isArray(value) ? value.join('、') : String(value),fieldNode)
        decision.source.excerpt=limit(field.title+'：'+decision.value,500)
        apply(decision)
      }
      const matched = category(questionLabel)
      if (a.choice && matched && !operationLabel.test(questionLabel)) apply(makeDecision(message,matched[0],matched[1],a.choice,nodeId))
      if (a.supplement) for (const d of plainDecisions(project,message,a.supplement)) apply(d)
    } else if (!message.decision) for (const d of plainDecisions(project,message,message.content)) apply(d)
  }
  return [...entries.values()].sort((a,b) => a.updatedAt - b.updatedAt || a.id.localeCompare(b.id))
}
export function syncProductionPlan(project: Project): AgentWorkspaceState | undefined {
  const state = project.agentState
  if (!state) return state
  const decisions = collectProductionDecisions(project)
  return JSON.stringify(decisions) === JSON.stringify(state.productionDecisions || []) ? state : {...state,productionDecisions:decisions}
}
/** Used by the director for requirements beyond the common automatic recognizers. Quotes are verified. */
export function updateProductionPlan(project: Project, args: Record<string,unknown>): ProductionDecision {
  if (args.action !== 'set' && args.action !== 'unset') throw Error('制作要求的 action 必须为 set 或 unset')
  const scope = args.scope || 'project'
  if (scope !== 'project' && scope !== 'node') throw Error('制作要求的范围必须为 project 或 node')
  const nodeId = scope === 'node' ? limit(args.nodeId,150) : undefined
  if (scope === 'node' && !project.canvas?.nodes.some(n => n.id === nodeId)) throw Error('局部要求必须指向真实节点')
  const rawKey = limit(args.key,64), label = limit(args.label,80), value = limit(args.value)
  const key = category(rawKey)?.[0] || category(label)?.[0] || rawKey
  if (!/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/.test(key) || !label || (!value && args.action !== 'unset')) throw Error('请提供制作要求的 key、label 和 value')
  const messages = planMessages(project.agentState).filter(m => m.role === 'user' && !m.workflow && !m.decision?.answer.skipped)
  const message = args.sourceMessageId ? messages.find(m => m.id === args.sourceMessageId) : messages.at(-1)
  const excerpt = limit(args.excerpt,800)
  if (!message || !excerpt || !sourceText(message).includes(excerpt)) throw Error('制作要求必须引用用户实际表达或已回答的原话')
  if (speculative.test(excerpt) || operationLabel.test(excerpt) || /^(?:生成|执行|删除|继续|确认通过|同意生成|好的|可以)[。！!\s]*$/.test(excerpt)) throw Error('疑问、提议及操作授权不能写为制作要求')
  const sourceClause = sourceText(message).split(/[。；;\n]/).find(c => c.includes(excerpt)) || excerpt
  const sourceScope = [sourceClause,message.decision?.question.title || message.decision?.question.question || ''].join(' ')
  const resolvedNode = localNode(project,sourceScope)
  if (scope === 'node' && resolvedNode && resolvedNode !== nodeId) throw Error('要求中的节点与指定节点不一致')
  if (scope === 'project' && (localReference.test(sourceScope) || resolvedNode)) throw Error('单个镜头/节点的要求不能扩展为全片要求')
  const decision = {...makeDecision(message,key,label,value,nodeId),active:args.action !== 'unset',source:{kind:message.decision ? 'answer' as const : 'chat' as const,id:message.id,excerpt}}
  const entries = new Map(collectProductionDecisions(project).map(d => [d.id,d]))
  const previous = entries.get(decision.id)
  if (previous && previous.updatedAt > decision.updatedAt) throw Error('已有更新的用户决定，不能用旧记录覆盖')
  return decision
}
export interface ProductionPlanItem { id:string; label:string; value:string; scope:'project'|'node'; nodeId?:string; source:string; confirmed:boolean }
/** Current script/node fields are read live, rather than summarized into a second editable copy. */
export function productionPlanItems(project: Project, nodeId?: string, allNodes = false): ProductionPlanItem[] {
  const decisions = collectProductionDecisions(project).filter(d => d.scope === 'project' || allNodes || d.nodeId === nodeId)
  const items: ProductionPlanItem[] = decisions.map(d => ({id:d.id,label:d.label,value:d.active ? d.value : '已取消固定要求，按当前任务需要决定。',scope:d.scope,nodeId:d.nodeId,
    source:(d.source.kind === 'answer' ? '创作问答' : '导演对话') + ' · ' + d.source.excerpt,confirmed:true}))
  const add = (key:string,label:string,value:unknown,source:string,local?:string) => {
    if (value === undefined || value === null || value === '') return
    items.push({id:'live:'+(local || 'project')+':'+key,label,value:limit(value),scope:local?'node':'project',nodeId:local,source,confirmed:false})
  }
  const script = project.script
  if (!decisions.some(d => d.scope === 'project' && d.key === 'aspectRatio')) add('aspectRatio','画幅',project.settings?.aspectRatio,'当前项目设置')
  if (script) {
    if (!decisions.some(d=>d.scope === 'project' && d.key === 'duration')) add('duration','目标时长',script.targetDurationSec ? script.targetDurationSec+' 秒' : '', '当前剧本')
    const heading = script.content?.split('\n').slice(0,35).map(line=>line.replace(/[*#>]/g,'').trim()).find(line=>/^(?:影像风格|影像|风格|画风)[：:]/.test(line))?.replace(/^[^：:]+[：:]\s*/,'')
    if (!decisions.some(d=>d.scope === 'project' && d.key === 'style')) add('style','影像风格',heading || ({cinematic:'电影质感',photorealistic:'真人写实',anime:'动画','3d-render':'三维渲染','ink-wash':'水墨'} as Record<string,string>)[script.style] || script.style,'当前剧本')
    for (const [key,label,value] of [['brief','创作方向',script.styleBrief],['aesthetic','整体氛围',script.aesthetic],['palette','色彩',script.colorPalette],['lighting','光线',script.lightingNote]]) add(key!,label!,value,'当前剧本')
  }
  if (project.agentState?.sharedConstraints?.trim()) add('legacy','早期保存的要求',project.agentState.sharedConstraints,'历史配置（保留）')
  for (const node of project.canvas?.nodes || []) {
    if (!allNodes && node.id !== nodeId) continue
    const subject = project.subjects?.find(s=>s.id === node.data.subjectId)
    const prop = project.props?.find(s=>s.id === node.data.propId)
    const scene = project.scenes?.find(s=>s.id === node.data.sceneId)
    const shot = project.shots?.find(s=>s.id === node.data.shotId)
    const source = '当前节点 · ' + (node.data.label || subject?.name || prop?.name || scene?.name || node.id)
    add('description','当前设定',subject?.description || prop?.description || scene?.description || shot?.visualPrompt,source,node.id)
    add('prompt','当前提示词',node.data.prompt || subject?.sheetPrompt || prop?.sheetPrompt || scene?.platePrompt,source,node.id)
    add('voice','角色音色',subject?.voicePrompt,source,node.id)
    add('lighting','场景光线',scene?.lighting,source,node.id)
    add('dialogue','当前台词',shot?.voiceover,source,node.id)
    add('sound','当前声音',shot?.audioDescription,source,node.id)
    add('camera','当前运镜',shot?.cameraMovement,source,node.id)
    add('duration','镜头时长',node.data.duration || shot?.duration,source,node.id)
    add('aspectRatio','节点画幅',node.data.aspectRatio,source,node.id)
  }
  return items
}
export function productionPlanPrompt(project: Project, nodeId?: string): string {
  const items = productionPlanItems(project,nodeId)
  if (!items.length) return ''
  return '【自动同步的制作方案】用户已确定的要求跨对话、跨引擎共用；当前剧本和节点字段为现状参考，不是额外的用户确认。只沿用与本次任务相关的要求；局部设定只适用于对应节点。用户后续修订优先，当前节点字段反映编辑后的状态；冲突不明时询问，不把操作授权或AI提议当成创作决定。\n' + JSON.stringify(items)
}
export const productionPlanGuide = `制作方案随创作自动维护，不让用户手填或重复确认。常见时长、风格、画幅和创作问答已自动记录；其他稳定创作决定用 updateProductionPlan（Codex 用 juliu_action 的 tool:"productionPlan", args）同步。参数 action:"set"或"unset", key（同一事项沿用原key）, label, value, scope:"project"或"node", nodeId（局部必须有）, excerpt（用户原话）, sourceMessageId（可选，默认最近用户输入）。先记录新决定再执行依赖它的制作任务。只记录明确的用户要求或已回答的创作问题，不能保存助手提案、疑问、文件正文或本次生成/删除授权；用户明确撤销时 unset。剧本与节点的当前设定自动读取，不要把整份作品复制成全片硬约束。`
