import type {SourceInfo,SourceRef,StoryEvent,Work} from './types'
import {needsReview} from './revisions'

// Explicit author annotations are independent of a change to story-world state.
// Never put them in the public projection, even if both anchors are public.
export const markKinds={goal:'目标',motive:'动机',obstacle:'阻碍',choice:'选择',result:'后果',seed:'伏笔'}
export type MarkKind=keyof typeof markKinds
export interface MarkInput {
  eventId:string
  kind:MarkKind
  text:string
  entityId?:string
  payoffId?:string
}
export interface StoryMark extends MarkInput {
  id:string
  version:number
  revision:number
  edition:number
  basis:string
  retired:boolean
}

export function storyUsable(item:{source?:SourceRef;inferred?:boolean;rejected?:boolean},info?:SourceInfo|null){
  if(item.inferred||item.rejected)return false
  const s=item.source
  if(!s)return true
  const ch=info?.chapters[s.chapter-1]
  return !!info&&!!ch&&Number.isSafeInteger(s.version)&&s.version>=(info.firstVersion??1)&&s.version<=info.version&&
    Number.isSafeInteger(s.chapter)&&Number.isSafeInteger(s.paragraph)&&s.paragraph>0&&s.paragraph<=ch.paragraphs&&!needsReview(s,info)
}
export function activeMarks(work:Work){
  const rows=new Map<string,StoryMark>()
  for(const row of work.storyMarks||[])rows.set(row.id,row)
  return [...rows.values()].filter(m=>!m.retired)
}

// Payoff follows disclosure, including two beats in a single story moment.
export function laterBeat(anchor:StoryEvent,next:StoryEvent){
  if(anchor.id===next.id||anchor.branch!==next.branch)return false
  if(next.reveal!==anchor.reveal)return next.reveal>anchor.reveal
  if(anchor.source&&next.source){
    const a=anchor.source,b=next.source
    if(b.chapter!==a.chapter)return b.chapter>a.chapter
    if(b.paragraph!==a.paragraph)return b.paragraph>a.paragraph
  }
  return next.time>anchor.time
}

// Store an exact comparison key, independent of object property order after a
// JSONB round trip. The current chapter hash invalidates only that source.
export function beatKey(e:StoryEvent,info?:SourceInfo|null){
  const s=e.source
  return [e.id,e.title,e.description,e.branch,e.time,e.reveal,e.entityIds,e.knownBy,e.causeIds,
    e.changes.map(c=>[c.entityId,c.key,c.value,c.end,c.knownBy]),e.boundary,
    s&&[s.chapter,s.paragraph,s.version,s.chunkId,s.hashAtSource,info?.chapters[s.chapter-1]?.hash]]
}
export function markBasis(event:StoryEvent,payoff:StoryEvent|undefined,info?:SourceInfo|null){
  return JSON.stringify([beatKey(event,info),payoff&&beatKey(payoff,info)])
}
const fields=new Set(['id','version','revision','edition','retired','eventId','entityId','payoffId','kind','text','basis'])
const validText=(s:string,max:number)=>typeof s==='string'&&s.length>0&&s.length<=max&&s===s.trim()&&!s.includes('\0')
function identical(a:StoryMark,b:StoryMark){
  return b&&Object.keys(a).length===Object.keys(b).length&&
    (Object.keys(a) as (keyof StoryMark)[]).every(k=>Object.hasOwn(b,k)&&a[k]===b[k])
}
export function assertStoryMarks(work:Work,previous?:Work,info?:SourceInfo|null){
  const past=previous?.storyMarks||[],rows=work.storyMarks===undefined?[]:work.storyMarks
  if(!Array.isArray(rows)||rows.length<past.length||rows.length>past.length+1||past.some((x,i)=>!identical(x,rows[i])))
    throw Error('一次只能新增或修订一条剧情标记。旧版本必须保留。')
  if(rows.length===past.length)return
  if(!previous||previous.id!==work.id||previous.revision!==work.revision)throw Error('作品已变更，请刷新。')
  const r=rows.at(-1)!
  if(!r||typeof r!=='object'||Array.isArray(r)||Object.keys(r).some(k=>!fields.has(k))||
    typeof r.id!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(r.id)||r.revision!==work.revision+1||
    r.edition!==(info?.version||0)||typeof r.retired!=='boolean'||typeof r.kind!=='string'||!Object.hasOwn(markKinds,r.kind))
    throw Error('剧情标记的编号、类型或版本无效。')
  const last=[...past].reverse().find(m=>m.id===r.id)
  if(last?.retired||r.version!==(last?.version||0)+1||(last&&last.eventId!==r.eventId))
    throw Error('剧情标记已更新或撤回，请刷新。')
  if(r.retired){
    if(!last||!identical({...last,retired:true,revision:r.revision,edition:r.edition,version:r.version},r))
      throw Error('撤回时不能同时改写剧情标记。')
    return
  }
  if(!validText(r.text,250)||!validText(r.eventId,256)||r.entityId!==undefined&&!validText(r.entityId,256)||
    r.payoffId!==undefined&&!validText(r.payoffId,256))throw Error('请输入不超过 250 字的完整标记，检查引用的角色和事件。')
  const check=(book:Work)=>{
    const entities=new Map(book.entities.filter(e=>storyUsable(e,info)).map(e=>[e.id,e]))
    const valid=(id:string)=>book.events.find(e=>e.id===id&&storyUsable(e,info)&&e.entityIds.every(k=>entities.has(k)))
    const e=valid(r.eventId),p=r.payoffId?valid(r.payoffId):undefined
    if(!e||r.payoffId&&(!p||r.kind!=='seed'||!laterBeat(e,p)))
      throw Error('请先核对事件。回收事件应在同一条故事线的伏笔揭示之后。')
    if(r.kind!=='seed'&&!r.entityId||r.entityId&&(!e.entityIds.includes(r.entityId)||entities.get(r.entityId)?.kind!=='角色'))
      throw Error('请选择该事件中的角色。')
    if(r.basis!==markBasis(e,p,info))throw Error('标记依据发生变化，请重新核对。')
  }
  check(previous)
  check(work)
}

export function appendMark(work:Work,info:SourceInfo|null,input:MarkInput,previous?:StoryMark,retired=false):Work{
  const e=work.events.find(e=>e.id===input.eventId)
  const p=work.events.find(e=>e.id===input.payoffId)
  const row:StoryMark={eventId:input.eventId,kind:input.kind,text:input.text.trim(),
    ...(input.entityId?{entityId:input.entityId}:{}),...(input.payoffId?{payoffId:input.payoffId}:{}),
    id:previous?.id||crypto.randomUUID(),version:(previous?.version||0)+1,revision:work.revision+1,
    edition:info?.version||0,retired,basis:retired?previous?.basis||'':e?markBasis(e,p,info):''}
  const next={...work,storyMarks:[...work.storyMarks||[],row]}
  assertStoryMarks(next,work,info)
  return next
}
