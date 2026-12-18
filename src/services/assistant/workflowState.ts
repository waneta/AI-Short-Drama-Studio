import type { AgentChatMessage, AgentWorkflowRun, AgentWorkspaceState } from '@/types'

/** Update the originating transcript without changing the user's current conversation. */
function updateTranscript(state: AgentWorkspaceState, conversationId: string, update: (messages: AgentChatMessage[]) => AgentChatMessage[]): AgentWorkspaceState {
  if ((state.activeConversationId || 'legacy') === conversationId) return {...state, messages:update(state.messages)}
  return {...state, conversations:state.conversations?.map(c=>c.id === conversationId
    ? {...c, messages:update(c.messages), updatedAt:Date.now()} : c)}
}
export function beginWorkflowState(state: AgentWorkspaceState, run: AgentWorkflowRun): AgentWorkspaceState {
  const existing = state.workflows?.find(r=>r.id === run.id)
  if (existing) {
    if (existing.status === 'running') return state
    return updateTranscript({...state,workflows:state.workflows?.map(r=>r.id === run.id ? run : r)},run.conversationId,
      messages=>messages.map(m=>m.id === run.id + '-result' ? {...m,content:'正在恢复' + run.label + '，沿用原任务的创作上下文。'} : m))
  }
  const message = (phase: 'request' | 'result', role: 'user' | 'assistant', content: string): AgentChatMessage => ({
    id:run.id + '-' + phase, role, content, engine:run.engine, model:run.model,
    workflow:{id:run.id,phase},createdAt:run.startedAt
  })
  const runs = [...(state.workflows || []),run]
  const running = runs.filter(r=>r.status === 'running')
  const completedSlots = Math.max(0,60-running.length)
  const completed = completedSlots ? runs.filter(r=>r.status !== 'running').slice(-completedSlots) : []
  const keep = new Set([...running,...completed].map(r=>r.id))
  const next = {...state,workflows:runs.filter(r=>keep.has(r.id))}
  return updateTranscript(next,run.conversationId,messages=>[...messages,
    message('request','user','画布操作：' + run.label + '。使用当前项目成果和共享创作约束。'),
    message('result','assistant','正在' + run.label + '；完成后会将结果保存到画布并回传到本对话。')])
}
export function finishWorkflowState(state: AgentWorkspaceState, run: AgentWorkflowRun, summary: string, canvasResults: AgentChatMessage['canvasResults'] = []): AgentWorkspaceState {
  const next = {...state, workflows:(state.workflows || []).map(r=>r.id === run.id ? {...run,summary} : r)}
  return updateTranscript(next,run.conversationId,messages=>messages.map(m=>m.id === run.id + '-result'
    ? {...m,content:summary,canvasResults} : m))
}
