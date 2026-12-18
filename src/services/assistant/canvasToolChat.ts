import type { LLMMessage } from '@/services/ai/client'
import { getLlmConfig } from '@/services/ai/runtime'
import { modelContextWindow, publishContextUsage } from '@/services/ai/contextUsage'
import {storyActions} from '@/services/knowledge/storyTools'
import { registeredToolNames } from '@/services/canvas/toolRegistry'
import { useProjectStore } from '@/stores'
import { getAgentState } from '@/services/canvas/taskStore'
import type { AgentProgress } from '@/services/canvas/agent'
import { browserClientId } from './transport'
import { runPiAgent } from './piTransport'
import { AssistantTurnStopped } from './decision'
import type { PiHistoryMessage } from './piProtocol'

export function wantsCreativeDiscussion(text:string) {
  return /先(?:跟我|和我|与我|向我|找我|让我|一起)(?:确认|讨论|沟通|商量|对齐)|先问我|先(?:讨论|商量)(?:一下)?(?:故事|题材|设定|创作方向)|先确认.{0,48}(?:再写|再创作|再打磨)|(?:暂不|先别|先不|不要直接)(?:开始)?(?:写剧本|写完整剧本|动笔)/u.test(text)
}


// Kept for the legacy compatibility entry; native API turns now use Pi sessions.
export class ToolsNotSupported extends Error {}
export async function runCanvasToolChat(messages: LLMMessage[], discussion: boolean, onEvent: AgentProgress,
  execute: (action: Record<string,unknown>, signal?: AbortSignal) => Promise<string>, guard: () => void, signal?: AbortSignal,
  reasoningEffort?: 'low' | 'medium' | 'high', followSteering?: () => boolean, canAsk = false,
  transcript?: {history:PiHistoryMessage[];currentMessage:PiHistoryMessage}, recovery?: {requestId:string;serviceInstance:string},linked=false) {
  guard()
  if (followSteering?.()) return {content:'收到补充引导，接下来按新消息继续。',model:getLlmConfig().model,tokenUsage:undefined}
  const project = useProjectStore().current
  if (!project) throw Error('请先打开项目')
  const last = messages.at(-1)
  if (!last || last.role !== 'user') throw Error('API 会话缺少本次需求')
  const parts = typeof last.content === 'string' ? [{type:'text' as const,text:last.content}] : last.content
  const prompt = parts.filter(part=>part.type === 'text').map(part=>part.text).join('\n')
  const images = parts.flatMap(part=>part.type === 'image_url' ? [part.image_url.url] : [])
  const config = getLlmConfig()
  const steering = new AbortController()
  let handedOff = false
  const handoff = () => {
    if (followSteering?.()) { handedOff = true; steering.abort(new AssistantTurnStopped()); return true }
    return false
  }
  try { return await runPiAgent({...recovery,kind:'agent',clientId:browserClientId,projectId:project.id,conversationId:getAgentState().activeConversationId || 'legacy',
    model:{baseUrl:config.baseUrl,apiKey:config.apiKey,model:config.model,reasoningEffort,contextWindow:modelContextWindow(config.model) || 128000},
    systemPrompt:messages.filter(m=>m.role==='system').map(m=>m.content).join('\n'),prompt,images,
    history:messages.slice(0,-1).flatMap(m=>(m.role==='user'||m.role==='assistant')&&typeof m.content==='string' ? [{role:m.role,content:m.content}] : []),
    ...(transcript ? {history:transcript.history,currentMessage:transcript.currentMessage,historyMode:'conversation-v1' as const} : {}),
    historyRevision:getAgentState().apiHistoryRevision ?? 0,toolNames:linked?[...registeredToolNames(),...storyActions]:registeredToolNames(),discussion,canAsk,maxTokens:6000}, {
      signal:signal ? AbortSignal.any([signal,steering.signal]) : steering.signal,onProgress:label=>{if(!handoff())onEvent({kind:'think',label})},
      onUsage:event=>publishContextUsage(signal,{input:event.input,output:event.output,total:event.total,model:event.model}),
      onTool:async(action,toolSignal)=>{guard();if(handoff())throw steering.signal.reason;toolSignal.throwIfAborted();return execute(action,toolSignal)},
    }) } catch(error) {
      if(handedOff && !signal?.aborted) return {content:'收到补充引导，接下来按新消息继续。',model:config.model,tokenUsage:undefined}
      throw error
    }
}
