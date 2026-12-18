// Author-only audit projection. Never pass this cross-time, cross-viewer
// history to the canvas, retrieval context or a model.
import type {Work, SourceInfo, SourceRef, StoryEvent} from './types'
import {graphKey, type GraphNode} from './graphTypes'
import {memoryKinds, type WorkMemory} from './memoryTypes'
import {latestMemories} from './workMemories'
import {needsReview} from './revisions'

type ClaimType='entity'|'relation'|'event'|'change'|'memory'
export type ClaimState='confirmed'|'review'|'draft'|'superseded'|'archived'
export interface Claim {
  id:string
  type:ClaimType
  origin:string
  originTitle:string
  subject:string
  predicate:string
  object:{type:'node'|'literal';value:string}
  /** Undefined branch means the assertion belongs to all branches. */
  branch?:string
  start:number
  end?:number
  reveal:number
  /** null = public; [] = no common viewer between the event and change. */
  knownBy:string[]|null
  source?:SourceRef
  sourceState:'current'|'changed'|'removed'|'none'
  state:ClaimState
  /** Revision containing this observation. Legacy facts have no creation revision. */
  recordedRevision:number
  memory?:Pick<WorkMemory,'version'|'createdAt'|'evidence'|'status'>
}
export type AuditFocus=Pick<GraphNode,'kind'|'id'>
export type ClaimTime={branch:string; time:number; reveal:number; viewerId?:string; through?:{chapter:number;paragraph?:number}}
type Fact={source?:SourceRef;inferred?:boolean;rejected?:boolean}
const entity=(id:string)=>graphKey('entity',id)
const literal=(value:string)=>({type:'literal' as const,value})
const audience=(outer?:string[],inner?:string[])=>{
  if(!outer?.length)return inner?.length?[...new Set(inner)]:null
  const accepted=new Set(outer)
  return inner?.length?[...new Set(inner)].filter(id=>accepted.has(id)):[...accepted]
}
function evidence(ref:SourceRef|undefined,info:SourceInfo|null):Claim['sourceState']{
  if(!ref)return 'none'
  if(!info||ref.version<(info.firstVersion??1))return 'removed'
  return needsReview(ref,info)||!info.chapters[ref.chapter-1]?'changed':'current'
}

/** Stable keys use business identifiers, never names, ordering or the current
 * work revision. Existing changes have no UUID; retain a per-field occurrence
 * number only to distinguish repeated assignments inside one event. */
export function projectClaims(work:Work,info:SourceInfo|null,focus?:AuditFocus):Claim[]{
  const rows:Claim[]=[]
  const people=new Map(work.entities.map(p=>[p.id,p]))
  const usable=(fact?:Fact)=>{
    if(!fact||fact.inferred||fact.rejected)return false
    const status=evidence(fact.source,info)
    return status==='none'||status==='current'
  }
  const record=(type:ClaimType,id:string,originTitle:string,source?:SourceRef)=>({
    id:JSON.stringify([work.id,type,id]),type,origin:graphKey(type==='change'?'event':type,id),
    originTitle,source,sourceState:evidence(source,info),recordedRevision:work.revision
  })
  const target=focus?.kind==='entity'?focus.id:undefined
  // Event inspection also needs the other assignments of these attributes.
  const selected=focus?.kind==='event'?work.events.find(e=>e.id===focus.id):undefined
  const keys=new Set(selected?.changes.map(c=>JSON.stringify([c.entityId,c.key])))
  if(!focus||target)for(const p of people.values()){
    if(p.inferred||p.rejected||target&&target!==p.id)continue
    rows.push({...record('entity',p.id,p.name,p.source),subject:entity(p.id),predicate:'类别',
      object:literal(p.kind),start:p.time??0,reveal:p.reveal,knownBy:null,state:usable(p)?'confirmed':'review'})
  }
  if(!focus||target||focus.kind==='relation')for(const r of work.relations){
    if(r.inferred||r.rejected||focus&&(target?r.from!==target&&r.to!==target:r.id!==focus.id))continue
    rows.push({...record('relation',r.id,r.label,r.source),subject:entity(r.from),predicate:r.label,
      object:{type:'node',value:entity(r.to)},branch:r.branch,start:r.time,end:r.end,reveal:r.reveal,knownBy:null,
      state:usable(r)&&usable(people.get(r.from))&&usable(people.get(r.to))?'confirmed':'review'})
  }
  if(!focus||target||selected)for(const e of work.events){
    if(e.inferred||e.rejected)continue
    const included=!focus||selected===e||!!target&&e.entityIds.includes(target)
    const accept=(c:StoryEvent['changes'][number])=>!focus||c.entityId===target||
      !!selected&&keys.has(JSON.stringify([c.entityId,c.key]))
    if(!included&&!e.changes.some(accept))continue
    const ok=usable(e)&&e.entityIds.every(id=>usable(people.get(id)))
    const common={branch:e.branch,start:e.time,reveal:e.reveal}
    if(included)rows.push({...record('event',e.id,e.title,e.source),...common,
      subject:graphKey('event',e.id),predicate:'发生',object:literal(e.title),knownBy:audience(e.knownBy),
      state:ok?'confirmed':'review'})
    const seen=new Map<string,number>()
    for(const c of e.changes){
      if(!accept(c))continue
      const key=JSON.stringify([work.id,'change',e.id,c.entityId,c.key])
      const index=seen.get(key)||0
      seen.set(key,index+1)
      rows.push({...record('change',e.id,e.title,e.source),...common,id:key+'#'+index,
        subject:entity(c.entityId),predicate:c.key,object:literal(c.value),end:c.end,
        knownBy:audience(e.knownBy,c.knownBy),state:ok&&usable(people.get(c.entityId))?'confirmed':'review'})
    }
  }
  if(!focus||target||focus.kind==='memory'){
    const latest=new Map(latestMemories(work).map(row=>[row.id,row.version]))
    for(const m of work.memories||[]){
      if(focus&&(target?m.entityId!==target:focus.id!==m.id))continue
      const state=latest.get(m.id)!==m.version?'superseded':m.status==='confirmed'&&m.entityId&&
        !usable(people.get(m.entityId))?'review':m.status
      rows.push({...record('memory',m.id,memoryKinds[m.kind]),id:JSON.stringify([work.id,'memory',m.id,m.version]),
        subject:m.entityId?entity(m.entityId):'work:'+work.id,predicate:memoryKinds[m.kind],
        object:literal(m.text),branch:m.branch,start:m.start,end:m.end,reveal:m.reveal,knownBy:null,state,
        memory:{version:m.version,createdAt:m.createdAt,evidence:m.evidence,status:m.status}})
    }
  }
  return rows
}

/** A field can legitimately change over time. Select the most recent still
 * applicable assignment per field, preserving ties rather than picking a winner. */
export function activeClaims(rows:Claim[],at:ClaimTime):Claim[]{
  const latest=new Map<string,number>()
  const field=(c:Claim)=>JSON.stringify([c.subject,c.predicate])
  const active=rows.filter(c=>c.state==='confirmed'&&(!c.branch||c.branch===at.branch)&&
    c.start<=at.time&&(c.end==null||at.time<c.end)&&c.reveal<=at.reveal&&
    (!at.through||!c.source||c.source.chapter<at.through.chapter||c.source.chapter===at.through.chapter&&
      (at.through.paragraph===undefined||c.source.paragraph<=at.through.paragraph))&&
    (c.knownBy===null||!!at.viewerId&&c.knownBy.includes(at.viewerId)))
  for(const c of active)if(c.type==='change'){
    const key=field(c)
    latest.set(key,Math.max(latest.get(key)??-Infinity,c.start))
  }
  const now=active.filter(c=>c.type!=='change'||latest.get(field(c))===c.start)
  if(!at.through)return now
  // Only an explicit reading cursor imposes paragraph order. Narrative order
  // may differ from story time, especially for flashbacks or mixed editions.
  const last=new Map<string,number>()
  const group=(c:Claim)=>JSON.stringify([field(c),c.source?.version,c.source?.chapter])
  for(const c of now)if(c.type==='change'&&c.source){
    const key=group(c)
    last.set(key,Math.max(last.get(key)||0,c.source.paragraph))
  }
  return now.filter(c=>c.type!=='change'||!c.source||last.get(group(c))===c.source.paragraph)
}

const disputeKey=(c:Claim)=>JSON.stringify([c.subject,c.predicate,c.branch,c.start])

/** Retain only direct contradictions of the focused event. Other assignments
 * are needed during time filtering but may disagree among themselves. */
export function eventClaims(rows:Claim[],origin:string,disputed:Set<string>):Claim[]{
  const own=new Map<string,Claim[]>()
  for(const c of rows)if(c.origin===origin&&disputed.has(c.id)){
    const key=disputeKey(c)
    if(!own.has(key))own.set(key,[])
    own.get(key)!.push(c)
  }
  return rows.filter(c=>c.origin===origin||disputed.has(c.id)&&own.get(disputeKey(c))?.some(a=>
    a.object.value!==c.object.value&&(!a.knownBy||!c.knownBy||a.knownBy.some(id=>c.knownBy!.includes(id)))))
}

/** Parallel facts only conflict where their audiences overlap. Index each
 * private audience separately, so a private contradiction cannot be inferred
 * from two disjoint viewers. Author-only; activeClaims narrows to one moment. */
export function disputedClaims(rows:Claim[]):Set<string>{
  const groups=new Map<string,{public:Set<string>;all:Set<string>;private:Map<string,Set<string>>}>()
  const changes=rows.filter(c=>c.type==='change'&&c.state==='confirmed'&&(c.end==null||c.start<c.end)&&
    (c.knownBy===null||c.knownBy.length))
  for(const c of changes){
    const k=disputeKey(c)
    if(!groups.has(k))groups.set(k,{public:new Set(),all:new Set(),private:new Map()})
    const group=groups.get(k)!
    group.all.add(c.object.value)
    if(c.knownBy===null)group.public.add(c.object.value)
    else for(const id of c.knownBy){
      if(!group.private.has(id))group.private.set(id,new Set())
      group.private.get(id)!.add(c.object.value)
    }
  }
  const result=new Set<string>()
  for(const c of changes){
    const g=groups.get(disputeKey(c))!
    if(c.knownBy===null?g.all.size>1:g.public.size>1||g.public.size===1&&!g.public.has(c.object.value)||
      c.knownBy.some(id=>g.private.get(id)!.size>1))result.add(c.id)
  }
  return result
}
