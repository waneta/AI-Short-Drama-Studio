import type { AgentChatMessage, AgentWorkspaceState } from '@/types'
import type { PiHistoryMessage } from './piProtocol'

/** The active conversation is the history boundary; a model/endpoint change is not a new chat. */
export function apiConversationMessages(messages: readonly AgentChatMessage[]) {
  return messages.filter(m=>(m.workflow || m.engine!=='codex') && (m.role==='user'||m.role==='assistant'))
}
export function apiHistoryMessage(message: AgentChatMessage): PiHistoryMessage {
  return {id:message.id,role:message.role==='assistant'?'assistant':'user',
    content:[message.content,...(message.role==='user'?message.sourceFiles||[]:[]).map(a=>'【附件 '+a.name+'】\n'+a.content)].join('\n'),
    createdAt:message.createdAt,...(message.decision?{decision:true}:{})}
}
export function activeApiHistory(state: AgentWorkspaceState): AgentWorkspaceState {
  return {...state,conversations:[],messages:apiConversationMessages(state.messages)}
}
