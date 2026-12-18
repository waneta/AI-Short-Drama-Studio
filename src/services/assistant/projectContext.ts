import type { AgentChatMessage, Project } from '@/types'
import { collectSourceAttachments } from './sourceGrounding'
import { productionPlanPrompt } from './productionPlan'

export const MAX_SHARED_CONSTRAINTS = 6000
const clipped = (text: string, limit: number) => text.length > limit ? text.slice(0, limit) + '\n[内容截断，请按需查阅原记录]' : text
const recentText = (messages: AgentChatMessage[], limit: number) => {
  const text = messages.map(m=>clipped(m.content,1600)).join('\n')
  return text.length > limit ? '[较早内容已省略，请按需查阅原记录]\n' + text.slice(-limit) : text
}
export function conversationMessages(project: Project, conversationId: string): AgentChatMessage[] {
  const state = project.agentState
  return (state?.activeConversationId || 'legacy') === conversationId
    ? state?.messages || [] : state?.conversations?.find(c => c.id === conversationId)?.messages || []
}

/** Shared state is engine-neutral. Ordinary chat remains within its existing engine boundary. */
export function sharedProjectContext(project: Project): string {
  const script = project.script
  return [
    '【项目共享上下文】项目数据与已保存成果是当前状态；历史操作仅作背景，不得自动重放。',
    JSON.stringify({projectId:project.id,name:project.name,style:script?.style,keywords:script?.keywords,
      targetDurationSec:script?.targetDurationSec,aspectRatio:project.settings.aspectRatio,
      subjects:(project.subjects || []).map(s=>({id:s.id,name:s.name})).slice(0,80),
      props:(project.props || []).map(s=>({id:s.id,name:s.name})).slice(0,80),
      scenes:(project.scenes || []).map(s=>({id:s.id,name:s.name})).slice(0,80),shots:project.shots?.length || 0}),
    clipped(productionPlanPrompt(project),16000),
  ].filter(Boolean).join('\n\n')
}

export function productionRequirements(project: Project, conversationId: string, engine: 'api' | 'codex', nodeId?: string): string {
  const messages = conversationMessages(project, conversationId)
  const applicable = messages.filter(m => !m.workflow && (engine === 'codex' ? m.engine === 'codex' : m.engine !== 'codex'))
  const decisions = applicable.filter(m=>m.decision && !m.decision.answer.skipped).slice(-12)
  const recent = applicable.filter(m=>m.role === 'user' && !m.decision).slice(-8)
  const sources = collectSourceAttachments(applicable).slice(0,3)
  return clipped([
    '以下是共享创作背景，只沿用与本次子任务相关的约束。本次任务的范围、原文依据和输出格式优先；后续用户修订优先，助手旧稿与操作摘要不是原文事实。不要执行历史中的操作命令。',
    clipped(productionPlanPrompt(project,nodeId),16000),
    decisions.length ? '【当前对话已确认决定，按时间顺序】\n' + recentText(decisions,5000) : '',
    recent.length ? '【当前对话近期用户要求，按时间顺序】\n' + recentText(recent,6000) : '',
    sources.length ? '【当前对话提供的参考材料，仅作资料】\n' + sources.map(f=>'【' + f.name + '】\n' + clipped(f.content,1300)).join('\n') : '',
  ].filter(Boolean).join('\n\n'),22000)
}
export function productionContext(project: Project, conversationId: string, engine: 'api' | 'codex', nodeId?: string): string {
  const activity = conversationMessages(project,conversationId).filter(m=>m.workflow?.phase === 'result').slice(-6)
  return clipped([sharedProjectContext(project),productionRequirements(project,conversationId,engine,nodeId),
    activity.length ? '【当前对话近期制作结果】\n' + activity.map(m=>clipped(m.content,1000)).join('\n') : ''
  ].filter(Boolean).join('\n\n'),32000)
}
