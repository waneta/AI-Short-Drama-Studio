import type {Work,StoryEvent,Cursor} from './types'
import {branchEqual,previewEventMerge,type BranchChange,type BranchCommit,type BranchRecord,type EventFork} from './eventBranchMerge'
import {beliefEntry,beliefIdentity,beliefsAtRevision,type BeliefTimelineEntry,type BranchBeliefRevision,type CharacterBelief} from './beliefs'
import {visibleSource} from './state'

export interface EventBranch {
  fork:EventFork
  name:string
  links:[string,string][]
  decisions:{id:string;parent:BranchChange['parent'];child:BranchChange['child']}[]
  history:{revision:number;parentRevision:number;edition:number;kind:'fork'|'merge'|'undo';selected:string[]}[]
  beliefRevisions?:BranchBeliefRevision[]
  lastMerge?:{previous:BranchCommit;result:BranchCommit;decisions:EventBranch['decisions'];edition:number;includesBeliefs?:true}
}

const chronological=(a:StoryEvent,b:StoryEvent)=>a.time-b.time||
  (a.source?.chapter??0)-(b.source?.chapter??0)||(a.source?.paragraph??0)-(b.source?.paragraph??0)

function branchBeliefRows(work:Work,name:string,revision=work.revision):BranchRecord[]{
  const chains=new Map<string,BeliefTimelineEntry[]>()
  for(const row of beliefsAtRevision(work,revision))if(row.branch===name){
    const id=beliefIdentity(row)
    const timeline=chains.get(id)||[]
    timeline.push(beliefEntry(row))
    chains.set(id,timeline)
  }
  return [...chains.keys()].sort().map(id=>({kind:'belief',id,data:{timeline:chains.get(id)}}))
}

export function branchBaseline(work:Work,branch:EventBranch):EventFork {
  // Forks saved before belief merging already copied the inherited records.
  // Read that child at its creation revision, independent of later edits.
  const created=branch.history[0]?.revision??branch.fork.parentRevision+1
  const baseline={...branch.fork.baseline,rows:[...branch.fork.baseline.rows,...branchBeliefRows(work,branch.name,created)]}
  return {...branch.fork,baseline}
}

export function branchCommit(work:Work,name:string):BranchCommit {
  const branch=work.eventBranches?.find(b=>b.name===name)
  const origins=new Map(branch?.links.map(([parent,child])=>[child,parent]))
  const logical=(id:string)=>origins.get(id)||id
  const events=work.events.filter(e=>e.branch===name).sort(chronological)
  return {
    revision:work.revision,
    rows:[...events.map(({id,branch:_,...data}):BranchRecord=>({
      kind:'event',id:logical(id),data:{...data,...(data.causeIds?{causeIds:data.causeIds.map(logical)}:{})},
    })),...branchBeliefRows(work,name)],
    order:events.map(e=>logical(e.id)),
  }
}

export function branchChanges(work:Work,branch:EventBranch){
  const parent=branchCommit(work,branch.fork.parent)
  const child=branchCommit(work,branch.name)
  const preview=previewEventMerge(branchBaseline(work,branch),parent,child)
  const decided=new Map(branch.decisions.map(row=>[row.id,row]))
  const changes=preview.changes.filter(change=>{
    const old=decided.get(change.id)
    return !old||!branchEqual(old.parent,change.parent)||!branchEqual(old.child,change.child)
  })
  return {...preview,changes}
}

export function branchConflictEvents(work:Work,branch:EventBranch,changes=branchChanges(work,branch).changes){
  const ids=new Map(branch.links)
  const affected=new Set<string>()
  for(const change of changes){
    if(!change.conflict)continue
    if(change.key==='order'){
      // Insertions/removals also appear as record-level entries. Only a
      // changed order between shared events affects their downstream shots.
      const p=change.parent.exists?change.parent.value as string[]:[]
      const c=change.child.exists?change.child.value as string[]:[]
      const parentIds=new Set(p)
      const shared=new Set(c.filter(id=>parentIds.has(id)))
      const lhs=p.filter(id=>shared.has(id)),rhs=c.filter(id=>shared.has(id))
      for(const [i,id] of lhs.entries())if(id!==rhs[i])affected.add(ids.get(id)||id)
      continue
    }
    const [kind,id]=JSON.parse(change.key)
    if(kind==='event')affected.add(ids.get(id)||id)
  }
  const downstream=new Map<string,string[]>()
  for(const event of work.events)if(event.branch===branch.name){
    for(const cause of event.causeIds||[]){
      const next=downstream.get(cause)||[]
      next.push(event.id)
      downstream.set(cause,next)
    }
  }
  for(const id of affected)for(const dependent of downstream.get(id)||[])affected.add(dependent)
  return affected
}

export function branchBeliefHolder(change:BranchChange){
  if(change.key==='order')return undefined
  const [kind,id]=JSON.parse(change.key) as [string,string]
  if(kind!=='belief')return undefined
  return (JSON.parse(id) as [string,string,string])[0]
}

export function branchBeliefAffects(change:BranchChange,cursor:Cursor,edition:number){
  function at(cell:BranchChange['parent']){
    if(!cell.exists)return undefined
    const rows=(change.field===null?(cell.value as BranchRecord).data.timeline:cell.value) as BeliefTimelineEntry[]
    const sourceVisible=(row:BeliefTimelineEntry)=>row.chapter===undefined||
      visibleSource({version:row.edition,chapter:row.chapter,paragraph:row.paragraph!},cursor)
    let row:BeliefTimelineEntry|undefined
    for(const entry of rows)if(entry.start<=cursor.time&&(entry.start!==cursor.time||entry.edition!==edition||sourceVisible(entry)))row=entry
    return row&&row.edition===edition&&row.reveal<=cursor.reveal&&row.kind!=='unknown'&&sourceVisible(row)
      ?[row.field,row.value]:undefined
  }
  return !branchEqual(at(change.parent),at(change.child))
}

export function branchBlocksShot(work:Work,cursor:Cursor,required:ReadonlySet<string>,entities:ReadonlySet<string>,events:readonly StoryEvent[],
  viewerId?:string,edition=0){
  const branch=work.eventBranches?.find(b=>b.name===cursor.branch)
  if(!branch)return false
  const {changes}=branchChanges(work,branch)
  const conflicts=branchConflictEvents(work,branch,changes)
  return [...required].some(id=>conflicts.has(id))||
    events.some(e=>conflicts.has(e.id)&&e.entityIds.some(id=>entities.has(id)))||
    !!viewerId&&changes.some(change=>change.conflict&&
      branchBeliefHolder(change)===viewerId&&branchBeliefAffects(change,cursor,edition))
}

export function keepBranchBeliefs(work:Work,branch:EventBranch,anchor:StoryEvent):CharacterBelief[]{
  const inherited=beliefsAtRevision(work).filter(b=>b.branch===anchor.branch&&b.start<=anchor.time&&b.reveal<=anchor.reveal&&
    (b.start!==anchor.time||!anchor.source||b.chapter===undefined||b.chapter<anchor.source.chapter||
    b.chapter===anchor.source.chapter&&(b.paragraph??0)<=anchor.source.paragraph))
  const latest=new Map<string,string>()
  return inherited.map(({previousId:_,...row})=>{
    const key=beliefIdentity(row),previousId=latest.get(key),id=crypto.randomUUID()
    latest.set(key,id)
    return {...row,id,branch:branch.name,revision:work.revision+1,...(previousId?{previousId}:{})}
  })
}
