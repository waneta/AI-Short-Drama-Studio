import type {Project} from '@/types'
import {budgetPacket,formatPacket,projectWork,verifyHandoff,type ContextPacket,type Evidence} from './context'
import {sourceInfo,saveWork} from './api'
import {verifySharedInputs} from './grantsApi'
import {appendMemory} from './workMemories'
import {causalIndex} from './traceImpact'
import type {Work} from './types'

export const storyActions=['getStoryContext','getCharacterState','traceStoryCause','searchReferences','getEvidence','analyzeChangeImpact','proposeKnowledge'] as const
export const storyGuide='当前节点的知识工具只读取本轮可见依据。getStoryContext 无参数，getCharacterState 用 entityId，traceStoryCause 用 eventId，searchReferences 用 query，getEvidence 和 analyzeChangeImpact 用 id（完整依据编号）。proposeKnowledge 只在用户明确要求记录时传 text，须确认后才保存为待审创意。不得指定其他作品、视角和时间。没有依据时回答未知。'

/** The model can narrow a packet, never supply a work, select a different
 * node, re-enable omitted evidence, or query the author's global index. */
export function storyAnswer(w:Work,p:ContextPacket,name:string,args:Record<string,unknown>){
  if(w.id!==p.workId||w.revision!==p.workRevision||p.blocked.length)throw Error('引用范围已变化，请重新打开。')
  const {payload,overflow}=budgetPacket(p)
  if(overflow)throw Error('请精简固定约束。')
  const rows=payload.map(({source,...r}):Evidence=>p.restricted||p.memoryBranch?r:{...r,source})
  const param=(key:string)=>{
    const value=args[key]
    if(Object.keys(args).length!==1||typeof value!=='string'||!value.trim()||value.length>600)
      throw Error('请只提供当前引用中的查询参数。')
    return value.trim()
  }
  switch(name){
    case 'getStoryContext':
      if(Object.keys(args).length)throw Error('本次视角由已保存的节点决定。')
      return rows
    case 'getCharacterState':{
      const id=param('entityId')
      return rows.filter(r=>['entity:','state:','look:','levels:'].some(prefix=>r.id===prefix+id))
    }
    case 'searchReferences':{
      const terms=param('query').normalize('NFKC').toLowerCase().split(/\s+/)
      return rows.filter(r=>{
        const full=(r.title+' '+r.text).normalize('NFKC').toLowerCase()
        return terms.every(t=>full.includes(t))
      }).slice(0,10)
    }
    case 'getEvidence':{
      const id=param('id')
      return rows.find(r=>r.id===id)??null
    }
    case 'traceStoryCause':{
      const id=param('eventId')
      const visible=new Map(rows.filter(r=>r.id.startsWith('event:')).map(r=>[r.id.slice(6),r]))
      if(!visible.has(id))return null
      const scoped=causalIndex(w.events.filter(e=>visible.has(e.id)))
      const queue=[id],seen=new Set(queue),links:{from:string;to:string}[]=[]
      for(let i=0;i<queue.length;i++){
        for(const earlier of scoped.before.get(queue[i])||[]){
          if(links.length===40)return {links,truncated:true}
          links.push({from:'event:'+earlier.id,to:'event:'+queue[i]})
          if(!seen.has(earlier.id)){seen.add(earlier.id);queue.push(earlier.id)}
        }
      }
      return {links,truncated:false}
    }
    case 'analyzeChangeImpact':{
      const id=param('id')
      if(!rows.some(r=>r.id===id)||p.restricted||p.memoryBranch)return null
      const clips=[]
      for(const r of w.screenReleases||[]){
        if(r.episodeId!==p.episodeId||r.projectId!==p.projectId)continue
        for(const c of r.clips){
          const inputs=c.inputs.filter(i=>i.key===id&&i.nodeId===p.nodeId)
          if(!inputs.length)continue
          if(clips.length===40)return {clips,truncated:true}
          clips.push({version:r.version,start:c.start,end:c.end,inputRevisions:[...new Set(inputs.map(i=>i.revision))]})
        }
      }
      return {clips,truncated:false,scope:'仅当前分集和节点。没有发布依据时无法判断。'}
    }
    default:throw Error('未知知识查询。')
  }
}

export async function runStoryAction(project:Project,p:ContextPacket,name:string,args:Record<string,unknown>,
  approve:((description:string)=>Promise<boolean>)|undefined,guard:()=>void){
  guard()
  if(project.id!==p.projectId||!args||typeof args!=='object'||Array.isArray(args))throw Error('请核对节点关联。')
  formatPacket(p)
  const w=await projectWork(p.projectId)
  const info=w?await sourceInfo(w.id):null
  if(!w||w.id!==p.workId||w.revision!==p.workRevision||p.sourceVersion!==info?.version||!await verifyHandoff(p,w,info))
    throw Error('本次引用已经变化，请重新查询。')
  await verifySharedInputs(w.id,p.projectId,p.nodeId,budgetPacket(p).payload.map(r=>r.id))
  guard()
  if(name!=='proposeKnowledge')return storyAnswer(w,p,name,args)
  if(p.restricted||p.memoryBranch||!approve||Object.keys(args).length!==1||typeof args.text!=='string'||
    !args.text.trim()||args.text.length>600)throw Error('请在作品记忆中核对创意草稿。')
  const text=args.text.trim()
  const row={id:crypto.randomUUID(),branch:p.cursor.branch,start:p.cursor.time,reveal:p.cursor.reveal,createdAt:Date.now(),
    kind:'idea' as const,status:'draft' as const,text,version:1,evidence:'画布助手提案 · 分集 '+p.episodeId+' · 节点 '+p.nodeId}
  const next=appendMemory(w,info,row)
  if(!await approve('保存为《'+w.title+'》的创意草稿？\n'+text))return {saved:false}
  guard()
  await verifySharedInputs(w.id,p.projectId,p.nodeId,budgetPacket(p).payload.map(r=>r.id))
  guard()
  const result=await saveWork(next,p.sourceVersion||0)
  return {saved:true,id:row.id,status:'draft',revision:result.revision}
}
