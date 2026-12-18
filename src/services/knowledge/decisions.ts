import {checkPeriod,type Decision} from './design'
import {copy,entityName,newId,visibleSource,visibleTo} from './state'
import type {Work,SourceInfo,Cursor,StoryEvent,Entity,Relation} from './types'
import {decisionValues} from './productionState'
import {nodeCursor} from './context'
export {decisionValues} from './productionState'
import {affectedFacts,planNeedsReview} from './revisions'

export const blankDecision=():Decision=>({id:newId(),text:'',entityId:'',reason:'',field:'',branch:'主线',start:1,reveal:1,createdAt:Date.now()})
export function putDecision(w:Work,d:Decision) {
  checkPeriod(d)
  const doc=copy(d)
  doc.text=doc.text.trim()
  doc.reason=doc.reason.trim()
  doc.field=doc.field?.trim()
  if(!doc.text||!doc.reason)throw Error('请填写制作决定和理由。')
  if(doc.entityId&&!w.entities.some(e=>e.id===doc.entityId&&!e.inferred&&!e.rejected))throw Error('请先核对目标档案。')
  if(!doc.entityId&&doc.field)throw Error('要裁定具体属性，请先指定档案。')
  const others=(w.decisions||[]).filter(x=>x.id!==doc.id)
  if(doc.field&&others.some(x=>x.branch===doc.branch&&x.entityId===doc.entityId&&x.field===doc.field&&
    Math.max(doc.start,x.start)<Math.min(doc.end??Infinity,x.end??Infinity)))throw Error('同一属性已有重叠的制作决定，请调整时间或编辑原记录。')
  return {...w,decisions:[doc,...others]}
}
// Coalesce simultaneous changes. Different branches and private facts must stay separate.
export function collisions(w:Work){
  const aliases=new Map<string,Set<string>>()
  const rows=new Map<string,{entityId:string;field:string;start:number;branch:string;reveal:number;values:Map<string,string>}>()
  for(const e of w.entities.filter(e=>!e.inferred&&!e.rejected)){
    for(const t of [e.name,...e.aliases]){
      const key=t.trim().normalize('NFKC').toLowerCase()
      if(!key)continue
      if(!aliases.has(key))aliases.set(key,new Set())
      aliases.get(key)!.add(e.id)
    }
  }
  for(const ev of w.events)if(!ev.inferred&&!ev.rejected&&!ev.knownBy?.length){
    for(const change of ev.changes){
      if(change.knownBy?.length)continue
      const {entityId,key:field,value}=change
      const key=JSON.stringify([entityId,field,ev.branch,ev.time])
      const entry=rows.get(key)||{entityId,field,start:ev.time,reveal:ev.reveal,branch:ev.branch,values:new Map<string,string>()}
      entry.values.set(value,ev.title)
      entry.reveal=Math.max(entry.reveal,ev.reveal)
      rows.set(key,entry)
    }
  }
  return {
    names:[...aliases].filter(([,ids])=>ids.size>1).map(([label,ids])=>label+' · '+[...ids].map(id=>entityName(w,id)+' '+id.slice(-5)).join(' / ')),
    changes:[...rows.values()].filter(row=>row.values.size>1).map(row=>({...row,
      resolved:(w.decisions||[]).find(d=>d.entityId===row.entityId&&d.field===row.field&&d.start<=row.start&&
        (d.end==null||row.start<d.end)&&d.branch===row.branch&&d.reveal<=row.reveal)}))
  }
}
export function impacts(w:Work,info:SourceInfo|null){
  const affected=affectedFacts(w,info)
  const ids=new Set(affected.map(e=>e.id))
  const events=new Map(w.events.map(e=>[e.id,e]))
  const changed=new Set(affected.flatMap(r=>'entityIds'in r?r.changes.map(c=>c.entityId):[]))
  const changes=new Map<string,StoryEvent[]>()
  for(const e of w.events)if(!e.inferred&&!e.rejected){
    for(const id of new Set(e.changes.map(c=>c.entityId))){
      if(!changed.has(id))continue
      if(!changes.has(id))changes.set(id,[])
      changes.get(id)!.push(e)
    }
  }
  for(const rows of changes.values())rows.sort((a,b)=>a.time-b.time)
  const direct=new Map<string,(Entity|Relation)[]>()
  for(const r of affected){
    if('entityIds'in r)continue
    for(const id of 'kind'in r?[r.id]:[r.from,r.to]){
      if(!direct.has(id))direct.set(id,[])
      direct.get(id)!.push(r)
    }
  }
  // A later chapter mentioning the same character cannot affect an earlier
  // shot. Follow only a still-active change, relationship or entity.
  function depends(id:string,c:Cursor,viewer?:string){
    if(direct.get(id)?.some(r=>r.reveal<=c.reveal&&(r.time??0)<=c.time&&visibleSource(r.source,c)&&
      ('kind'in r||r.branch===c.branch&&(r.end==null||r.end>c.time))))return true
    if(!changes.has(id))return false
    const latest=new Map<string,boolean>()
    for(const e of changes.get(id)!){
      if(e.time>c.time)break
      if(e.branch!==c.branch||e.reveal>c.reveal||!visibleSource(e.source,c)||!visibleTo(e.knownBy,viewer))continue
      for(const x of e.changes)if(x.entityId===id&&(x.end==null||x.end>c.time)&&visibleTo(x.knownBy,viewer))
        latest.set(x.key,ids.has(e.id))
    }
    for(const d of decisionValues(w,id,c))latest.delete(d.field!)
    return [...latest.values()].some(Boolean)
  }
  return w.episodes.flatMap(ep=>{
    const targets=Object.entries(w.bindings[ep.projectId]||{})
    const old=planNeedsReview(ep,info)
    const linked=ep.eventIds.some(id=>ids.has(id)||events.get(id)?.entityIds.some(x=>depends(x,ep)))
    const nodes=targets.filter(([node,b])=>{
      if(node==='script'&&(old||linked))return true
      const at=nodeCursor(ep,b)
      return [...b.entityIds||[],b.viewerId].some(id=>id&&depends(id,at,b.viewerId))
    }).map(([id])=>id)
    return old||linked||nodes.length?[{ep,nodes,old}]:[]
  })
}
