import { getPromptTarget, getPromptHistory, writePromptTarget } from '@/services/canvas/promptHistory'
import { shotImagePromptDraft, shotImagePromptEdit, shotPromptSource } from '@/utils/nodePrompt'
import { validatePromptTranslation } from '@/services/ai/promptAssistance'
import { callLLM, getAIMode } from '@/services/ai/client'
import { useProjectStore } from '@/stores/project'
import { isNodeRunning } from '@/services/canvas/jobs'
import type { Project, ShotImagePromptField } from '@/types'
import { budgetPacket, localInputs, projectWork, verifyHandoff, formatPacket, type ContextPacket, KNOWLEDGE_RULES } from './context'
import {verifySharedInputs} from './grantsApi'
import { sourceInfo } from './api'
import {priorShot} from './continuity'
import {adoptedImageInput} from './imageEvidence'

interface Target { text:string; ids?:string[]; field?: ShotImagePromptField; shotId?:string }
export function editableDraft(p:Project,id:string):Target|undefined {
  if(id==='script' && p.script) return {text:p.script.content || ''}
  const node=p.canvas?.nodes.find(n=>n.id===id)
  const shot=node?.data.shotId && p.shots.find(s=>s.id===node.data.shotId)
  if(shot && node && ['shotImage','shotBoard'].includes(node.type)) {
    const field=node.type==='shotImage'?'imagePrompt':'boardPrompt'
    const source=shotPromptSource(p,shot,field)
    return {...shotImagePromptDraft(source.shot,source.project,field),field,shotId:shot.id}
  }
  return getPromptTarget(p,id)
}
export function draftKey(project:Project,id:string) {
  const {node,pins,owners,refIds,shot}=localInputs(project,id)
  const prev=priorShot(project,shot)
  return JSON.stringify([project.id,id,node?.data,editableDraft(project,id),pins,owners,refIds,
    prev&&[prev.id,prev.endState,project.canvas?.nodes.filter(n=>n.data.shotId===prev.id).map(n=>n.id)],
    shot,getPromptHistory(project,id)?.activeVersionId,
    project.canvas?.edges.filter(e=>e.target===id).map(e=>project.canvas?.nodes.find(n=>n.id===e.source)?.data)])
}

export interface RevisionPreview {
  nodeId:string
  projectId:string
  original:string
  result:string
  beforeKey:string
  evidence:string
  instruction:string
  range:[number,number]
}
async function currentWorkForEdit(packet:ContextPacket,signal:AbortSignal) {
  signal.throwIfAborted()
  const w=await projectWork(packet.projectId)
  const info=w?await sourceInfo(w.id):null
  if(!w || w.id!==packet.workId || w.revision!==packet.workRevision ||
    packet.sourceVersion!==info?.version || !await verifyHandoff(packet,w,info)) {
    throw Error('作品关联或知识库已更新，请重新打开本次引用。')
  }
  await verifySharedInputs(w.id,packet.projectId,packet.nodeId,budgetPacket(packet).payload.map(r=>r.id))
  signal.throwIfAborted()
  return w
}
export async function previewEdit(packet:ContextPacket,instruction:string,range:[number,number],signal:AbortSignal) {
  if(!instruction.trim()) throw Error('请先写明想改哪里。')
  const p=useProjectStore().current
  const {nodeId,projectId}=packet
  if(!p || p.id!==projectId) throw Error('项目已切换，请重新打开引用。')
  const original=editableDraft(p,nodeId)?.text
  if(!original?.trim()) throw Error('节点没有可修改的文字。')
  const [start,end]=range
  const passage=original.slice(start,end)
  if(start<0 || end>original.length || !passage.trim()) throw Error('请重新选择一段完整内容。')
  if(passage.length>14000) throw Error('范围超过 14000 字，请选中需要修改的段落。')
  if(getAIMode()==='mock') throw Error('请先在设置中配置文字模型，再生成改稿。')
  const evidence=formatPacket(packet)
  const beforeKey=draftKey(p,nodeId)
  await currentWorkForEdit(packet,signal)
  if(useProjectStore().current!==p || draftKey(p,nodeId)!==beforeKey) throw Error('项目、参考或原稿已变化，请重新检索。')
  const result=await callLLM({
    signal,skipProjectContext:true,maxTokens:8000,temperature:0.25,
    messages:[
      {role:'system',content:KNOWLEDGE_RULES+'\n你负责局部改稿。仅返回替换指定文字的正文，不添加围栏、解释或额外段落。保持原稿排版。保留所有 @ 引用及编号、顺序和 [[ref:...]] 标记。除非指定改写剧本台词，原样保留对白。'
        +'只改用户点名的细节，其余面容、发型、服装、道具、环境、光线、构图和机位按原稿保留。生效的制作决定优先于原著和过往事件。核对上一镜末态与本镜起点，资料缺失时不编造人物动机或过渡。'},
      {role:'user',content:evidence+'\n'+JSON.stringify({
        kind:nodeId==='script'?'剧本片段':'生成提示词',
        precedingContext:packet.restricted?undefined:original.slice(Math.max(0,start-500),start),
        passage,followingContext:packet.restricted?undefined:original.slice(end,end+500),instruction
      })}
    ]
  })
  signal.throwIfAborted()
  if(useProjectStore().current!==p || draftKey(p,nodeId)!==beforeKey) throw Error('项目、参考或原稿已经变化，未写入旧结果。')
  const replacement=result.content.trim()
  if(!replacement || result.finishReason==='length') throw Error('模型未返回完整正文。请缩小选区重试。')
  const revised=original.slice(0,start)+replacement+original.slice(end)
  if(nodeId!=='script') validatePromptTranslation(original,revised,'知识库改稿')
  return {nodeId,projectId,original,result:revised,beforeKey,evidence,instruction,range} satisfies RevisionPreview
}

export async function adoptEdit(item:RevisionPreview,packet:ContextPacket,signal:AbortSignal) {
  const store=useProjectStore()
  const {nodeId,projectId,result,original}=item
  const p=store.current
  if(!p || p.id!==projectId || projectId!==packet.projectId || nodeId!==packet.nodeId) throw Error('当前项目不匹配。')
  if(item.evidence!==formatPacket(packet)) throw Error('引用已变化，请重新生成改稿。')
  const w=await currentWorkForEdit(packet,signal)
  if(store.current!==p || draftKey(p,nodeId)!==item.beforeKey || isNodeRunning(nodeId)) throw Error('节点在执行或已被修改，未覆盖当前稿。')
  const target=editableDraft(p,nodeId)!
  const now=Date.now()
  const promptVersionId=nodeId==='script'?undefined:crypto.randomUUID()
  if(nodeId==='script' && p.script) {
    store.setScript({...p.script,content:result})
    store.setPlayApproved(false)
  } else if(target.field && target.shotId && target.ids) {
    const shot=p.shots.find(s=>s.id===target.shotId)!
    store.updateShot(shot.id,shotImagePromptEdit(shot,target.field,result,target.ids))
    store.invalidateShotAssets(shot.id,'image')
  } else writePromptTarget(nodeId,result)
  if(promptVersionId){
    const knowledgeInput=adoptedImageInput(p,packet,budgetPacket(packet).payload,promptVersionId,now)
    store.editPromptHistory(p,nodeId,history=>{
      let prior=history.versions.find(v=>v.id===history.activeVersionId)
      if(prior?.text!==original) {
        prior={id:crypto.randomUUID(),createdAt:now,text:original,source:'draft',parentId:prior?.id}
        history.versions.push(prior)
      }
      const versionId=promptVersionId
      history.versions.push({id:versionId,text:result,createdAt:now,source:'optimize',parentId:prior.id,knowledgeInput})
      history.events.push({id:crypto.randomUUID(),kind:'optimize',status:'success',versionId,createdAt:now,finishedAt:now})
      history.activeVersionId=versionId
    })
  }
  p.knowledgeEdits=[...(p.knowledgeEdits||[]),{createdAt:now,nodeId,workId:w.id,revision:w.revision,promptVersionId,
    range:item.range,instruction:item.instruction,original,result,evidence:item.evidence}].slice(-20)
  store.markDirty()
  await store.save()
}
