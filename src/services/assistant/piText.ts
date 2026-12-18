import { recoveredTextRequest } from './runRecovery'
import type { LLMRequest, LLMResponse } from '@/services/ai/client'
import { getLlmConfig } from '@/services/ai/runtime'
import { modelContextWindow, publishContextUsage } from '@/services/ai/contextUsage'
import { controlledSignal } from '@/services/ai/abort'
import { useProjectStore } from '@/stores'
import { parseJsonRobust } from '@/utils/jsonRepair'
import { browserClientId } from './transport'
import { runPiAgent } from './piTransport'

/** Independent text buttons and production tools do not inherit the main Agent conversation. */
export async function callPiText(req: LLMRequest): Promise<LLMResponse> {
  const config = getLlmConfig(), model = req.model?.trim() || config.model
  const control = controlledSignal(req.signal, req.timeoutMs ?? 120_000)
  try {
    req.signal?.throwIfAborted()
    const images = req.messages.flatMap(m=>typeof m.content === 'string' ? [] : m.content.flatMap(part=>part.type==='image_url' ? [part.image_url.url] : []))
    const messages = req.messages.map(m=>({role:m.role,content:typeof m.content==='string' ? m.content : m.content.filter(p=>p.type==='text').map(p=>p.text).join('\n')}))
    for(let attempt=0;attempt<3;attempt++) {
    const result = await runPiAgent({...await recoveredTextRequest({...req,messages},model),kind:'text',clientId:browserClientId,projectId:useProjectStore().current?.id || 'text-only',conversationId:crypto.randomUUID(),
      model:{baseUrl:config.baseUrl,apiKey:config.apiKey,model,contextWindow:modelContextWindow(model) || 128000,reasoningEffort:req.reasoningEffort},
      systemPrompt:'你正在执行独立文本任务。只完成 messages 中的要求，返回最终正文。\n'+messages.filter(m=>m.role==='system').map(m=>m.content).join('\n'),
      prompt:JSON.stringify(messages.filter(m=>m.role!=='system')),images,maxTokens:req.maxTokens ?? 6000,timeoutMs:req.timeoutMs,jsonMode:req.jsonMode,temperature:req.temperature ?? 0.7},
      {signal:control.signal,onUsage:event=>publishContextUsage(req.signal,{input:event.input,output:event.output,total:event.total,model:event.model})})
    let content = result.content
    if(req.jsonMode) {
      try { content=JSON.stringify(parseJsonRobust(content)) } catch(error) {
        if(req.singleAttempt||attempt===2)throw error
        messages.push({role:'assistant',content:result.content},{role:'user',content:'上一次未返回有效 JSON。请修正为完整 JSON，保留原始字段、数值和约束，只输出 JSON。'})
        continue
      }
    }
    return {content,model:result.model,
      usage:result.tokenUsage && {promptTokens:result.tokenUsage.input,completionTokens:result.tokenUsage.output,totalTokens:result.tokenUsage.input+result.tokenUsage.output}}
    }
    throw Error('未返回有效文本结果')
  } finally {control.cleanup()}
}
