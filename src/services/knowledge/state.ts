import {filteredVersion} from './revisions'
import {applyDecisions} from './productionState'
import {latestMemories} from './workMemories'
import type { Work, Cursor, StoryEvent, SourceRef, Entity, Relation } from './types'

/** Treat an unresolved source boundary as unavailable. Time and reveal are independent. */
export function visibleSource(ref: SourceRef | undefined, at: Cursor) {
  return !ref || ref.chapter < at.chapter || (ref.chapter === at.chapter && (!at.paragraph || ref.paragraph <= at.paragraph))
}
export const newId = () => crypto.randomUUID()
export const copy = <T>(item:T):T => JSON.parse(JSON.stringify(item))
export const defaultCursor = ():Cursor => ({time:1, reveal:1, chapter:1, branch:'主线'})
export function entityName(work:Work,id:string) {return work.entities.find(e=>e.id===id)?.name || '未关联'}
export function visibleTo(ids?:string[],viewer?:string) {return !ids?.length || Boolean(viewer && ids.includes(viewer))}
export function availableAt(e:{source?:SourceRef;reveal:number;time?:number;inferred?:boolean;rejected?:boolean},at:Cursor){
  return !e.inferred&&!e.rejected&&e.reveal<=at.reveal&&(e.time??0)<=at.time&&visibleSource(e.source,at)
}
export function eventAvailable(e:StoryEvent,at:Cursor,has:(id:string)=>boolean,viewerId?:string){
  return availableAt(e,at)&&e.branch===at.branch&&visibleTo(e.knownBy,viewerId)&&e.entityIds.every(id=>has(id))
}
type Values = Record<string,Record<string,string>>
type Snapshot = { rows:StoryEvent[]; entities:Entity[]; relations:Relation[]; values:Values; decisions:Work['decisions'] }
// An immutable saved revision is a cache boundary. Draft callers can force a fresh computation.
const snapshots=new Map<string,Snapshot>()
export function clearSnapshots(){snapshots.clear()}
export function resolveState(work:Work,at:Cursor,viewerId?:string,fresh=false,sourceVersion?:number) {
  const key=JSON.stringify([work.id,work.revision,work.updatedAt,filteredVersion.get(work),sourceVersion,at.time,at.reveal,at.chapter,at.paragraph,at.branch,viewerId])
  let snap=!fresh ? snapshots.get(key) : undefined
  if(!snap || snap.decisions!==work.decisions) {
    const entities=work.entities.filter(e=>availableAt(e,at))
    const ids=new Set(entities.map(e=>e.id))
    const has=(id:string)=>ids.has(id)
    const rows=work.events.filter(e=>eventAvailable(e,at,has,viewerId))
      .sort((a,b)=>a.time-b.time)
      .map(e=>({...e,changes:e.changes.filter(c=>ids.has(c.entityId)&&visibleTo(c.knownBy,viewerId))}))
    const relations=work.relations.filter(r=>availableAt(r,at)&&ids.has(r.from)&&ids.has(r.to)&&r.branch===at.branch&&
      (r.end==null||r.end>at.time))
    const values:Values=Object.create(null)
    for(const row of rows) for(const change of row.changes) {
      if(change.end!=null && change.end<=at.time) continue
      const state=values[change.entityId]??=Object.create(null)
      if(change.value)state[change.key]=change.value
      else delete state[change.key]
    }
    applyDecisions(work,at,ids,values)
    snap={entities,rows,relations,values,decisions:work.decisions}
    if(!fresh) {
      if(snapshots.size>=24) snapshots.delete(snapshots.keys().next().value!)
      snapshots.set(key,snap)
    }
  }
  return {events:snap.rows,entities:snap.entities,relations:snap.relations,values:snap.values}
}

export function mergeEntities(work:Work,from:string,to:string){
  const references=(b:{holderId:string;entityId:string})=>b.holderId===from||b.entityId===from
  if(work.beliefs?.some(references)||work.eventBranches?.some(branch=>
    branch.beliefRevisions?.some(revision=>revision.records.some(references))))
    throw Error('该档案有关联认知记录，请保留原身份以便核对历史。')
  const a=work.entities.find(e=>e.id===from), b=work.entities.find(e=>e.id===to)
  if(!a||!b||a===b||a.kind!==b.kind)throw Error('请选择同类的两份档案')
  if(latestMemories(work).some(m=>m.entityId===from&&m.status!=='archived'))
    throw Error('该档案仍关联作品记忆，请先调整对应记忆的关联或停用。')
  if(work.assets.some(e=>e.entityId===from))throw Error('该档案已发布定稿。请保留原身份，避免改变旧版归属。')
  if(work.designs?.looks.some(x=>x.entityId===from) || work.designs?.skills.some(x=>x.owner===from||x.skill===from)
    ||work.stages?.places.some(x=>x.entityId===from||x.parentId===from||x.links.some(link=>link.to===from))
    ||work.decisions?.some(d=>d.entityId===from))throw Error('该档案关联了设计方案，需先核对引用，避免误改历史。')
  const ids=(list:string[])=>Array.from(new Set(list.map(id=>id===from?to:id)))
  for(const e of work.events){
    e.entityIds=ids(e.entityIds)
    if(e.knownBy)e.knownBy=ids(e.knownBy)
    for(const c of e.changes){
      if(c.entityId===from)c.entityId=to
      if(c.knownBy)c.knownBy=ids(c.knownBy)
    }
  }
  for(const r of work.relations){if(r.from===from)r.from=to;if(r.to===from)r.to=to}
  for(const project of Object.values(work.bindings))for(const binding of Object.values(project)){
    if(binding.entityIds)binding.entityIds=ids(binding.entityIds)
    if(binding.viewerId===from)binding.viewerId=to
  }
  // A later identity is never added to an earlier public list of aliases.
  if(a.reveal===b.reveal && a.time===b.time && a.source?.chapter===b.source?.chapter && a.source?.paragraph===b.source?.paragraph)
    b.aliases=Array.from(new Set([...b.aliases,a.name,...a.aliases])).filter(s=>s!==b.name)
  b.edited=true
  work.entities=work.entities.filter(e=>e.id!==from)
}
