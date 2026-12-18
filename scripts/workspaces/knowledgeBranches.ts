import {randomUUID} from 'node:crypto'
import {digest,validId} from './files'
import {conflict} from './knowledgeDomain'
import {branchBaseline,branchBeliefAffects,branchBeliefHolder,branchChanges,branchCommit,branchConflictEvents,keepBranchBeliefs,type EventBranch} from '../../src/services/knowledge/eventBranches'
import {beliefEntry,beliefIdentity,recordedBeliefs,validateBeliefDetails,validateBeliefSequence,type BeliefTimelineEntry,type CharacterBelief} from '../../src/services/knowledge/beliefs'
import {applyEventMerge,branchEqual,forkAtEvent,previewEventMerge,undoEventMerge,type BranchChoice,type BranchCommit} from '../../src/services/knowledge/eventBranchMerge'
import type {Work,SourceInfo,StoryEvent} from '../../src/services/knowledge/types'
import {needsReview} from '../../src/services/knowledge/revisions'

export type EventBranchAction=
  {kind:'fork';name:string;parent:string;eventId:string}|
  {kind:'merge';id:string;preview:string;choices:Record<string,BranchChoice>}|
  {kind:'undo';id:string}

function getBranch(work:Work,id:unknown){
  validId(id)
  const branch=work.eventBranches?.find(row=>row.fork.id===id)
  if(!branch)throw Error('找不到所选剧情分支。')
  return branch
}

export function branchPreview(work:Work,info:SourceInfo|null,id:string){
  const branch=getBranch(work,id)
  const preview=branchChanges(work,branch)
  const conflicts=branchConflictEvents(work,branch,preview.changes)
  const mapping=new Map(branch.links)
  const changed=new Set(conflicts)
  const events=new Map(work.events.map(e=>[e.id,e]))
  const entities=new Map(work.entities.map(e=>[e.id,e.name]))
  const beliefs=preview.changes.flatMap(change=>{
    const holder=branchBeliefHolder(change)
    return holder?[{holder,change}]:[]
  })
  for(const change of preview.changes){
    if(change.key==='order')continue
    const [kind,logical]=JSON.parse(change.key) as [string,string]
    if(kind==='event')changed.add(mapping.get(logical)||logical)
  }
  const affected=work.episodes.filter(ep=>ep.branch===branch.name&&(ep.eventIds.some(id=>changed.has(id))||
    beliefs.some(({holder,change})=>ep.eventIds.some(id=>events.get(id)?.entityIds.includes(holder))&&
      branchBeliefAffects(change,ep,info?.version||0))))
    .map(ep=>({id:ep.id,order:ep.order,title:ep.title,projectId:ep.projectId}))
  return {...preview,token:digest([work.revision,info?.version||0,preview]),affected,changes:preview.changes.map(change=>{
    if(change.key==='order')return {...change,label:'事件顺序'}
    const [kind,logical]=JSON.parse(change.key) as [string,string]
    if(kind==='belief'){
      const [holder,subject,field]=JSON.parse(logical) as [string,string,string]
      return {...change,label:`角色认知 · ${entities.get(holder)||holder} · ${entities.get(subject)||subject} · ${field}`}
    }
    return {...change,label:events.get(mapping.get(logical)||logical)?.title||events.get(logical)?.title||logical}
  })}
}

const validTime=(n:unknown)=>typeof n==='number'&&Number.isFinite(n)&&n>=0
const ids=(v:unknown,allowed:ReadonlySet<string>):v is string[]=>Array.isArray(v)&&
  new Set(v).size===v.length&&v.every(id=>typeof id==='string'&&allowed.has(id))

function materialize(work:Work,branch:EventBranch,head:BranchCommit,info:SourceInfo|null){
  const map=new Map(branch.links)
  const logical=new Set(head.order)
  const other=work.events.filter(e=>e.branch!==branch.name)
  const occupied=new Set(other.map(e=>e.id))
  const entities=new Set(work.entities.map(e=>e.id))
  const saved=new Map(work.events.filter(e=>e.branch===branch.name).map(e=>[e.id,e]))
  const records=new Map(head.rows.filter(row=>row.kind==='event').map(row=>[row.id,row.data]))
  // Reserve IDs for copied events and carry existing child-only IDs through
  // later merges. Deleted IDs stay reserved so a restored event keeps its key.
  for(const id of head.order)if(!map.has(id)){
    const target=saved.has(id)?id:'fork-'+digest([branch.fork.id,id]).slice(0,32)
    if(occupied.has(target))throw Error('事件编号已在其他剧情线使用。')
    map.set(id,target)
  }
  const events=head.order.map(id=>{
    const data=records.get(id)
    if(!data)throw Error('事件顺序与记录不一致。')
    const e={...data,id:map.get(id)!,branch:branch.name} as unknown as StoryEvent
    if(typeof e.title!=='string'||!e.title.trim()||e.title.length>300||typeof e.description!=='string'||
      !validTime(e.time)||!validTime(e.reveal)||!ids(e.entityIds,entities)||
      e.knownBy!==undefined&&!ids(e.knownBy,entities)||e.causeIds!==undefined&&!ids(e.causeIds,logical)||
      !Array.isArray(e.changes)||e.changes.some(c=>!c||!entities.has(c.entityId)||
        typeof c.key!=='string'||!c.key.trim()||typeof c.value!=='string'||
        c.end!==undefined&&(!validTime(c.end)||c.end<=e.time)||c.knownBy!==undefined&&!ids(c.knownBy,entities)))
      throw Error('采用的事件标题、时刻、认知范围或引用无效。')
    if(e.source&&!branchEqual(e.source,saved.get(e.id)?.source)){
      const ref=e.source
      if(!info||!Number.isSafeInteger(ref.chapter)||ref.chapter<1||!Number.isSafeInteger(ref.paragraph)||
        ref.paragraph<1||ref.paragraph>(info.chapters[ref.chapter-1]?.paragraphs??0)||
        !Number.isSafeInteger(ref.version)||ref.version<(info.firstVersion??1)||ref.version>info.version||needsReview(ref,info))
        throw Error('事件出处需要先按当前原著校对。')
    }
    return e.causeIds?{...e,causeIds:e.causeIds.map(c=>map.get(c)!)}:e
  })
  const positions=new Map(events.map((e,i)=>[e.id,i]))
  for(const [i,e] of events.entries()){
    if(i&&e.time<events[i-1].time||e.causeIds?.some(id=>(positions.get(id)??Infinity)>=i))
      throw Error('事件顺序与故事时刻或因果引用冲突，请一同采用顺序。')
  }
  const available=new Set(events.map(e=>e.id))
  if(work.episodes.some(ep=>ep.branch===branch.name&&ep.eventIds.some(id=>saved.has(id)&&!available.has(id))))
    throw Error('事件仍被子线分集引用，请先核对分集。')
  return {events:[...other,...events],branch:{...branch,links:[...map]}}
}

const beliefFields=new Set(['field','value','kind','evidence','start','reveal','chapter','paragraph','edition'])

function recordBeliefChanges(work:Work,info:SourceInfo|null,branch:EventBranch,before:BranchCommit,after:BranchCommit):EventBranch{
  const old=new Map(before.rows.filter(row=>row.kind==='belief').map(row=>[row.id,row.data]))
  const planned=new Map(after.rows.filter(row=>row.kind==='belief').map(row=>[row.id,row.data]))
  const revisions=[...branch.beliefRevisions||[]]
  const edition=info?.version||0
  const revision=work.revision+1
  for(const id of new Set([...old.keys(),...planned.keys()])){
    const data=planned.get(id)
    if(branchEqual(old.get(id),data))continue
    if(data&&(!Array.isArray(data.timeline)||!data.timeline.length||Object.keys(data).length!==1))
      throw Error('请保留有效的角色认知时序。')
    const [holderId,entityId]=JSON.parse(id) as [string,string,string]
    const subjectName=work.entities.find(e=>e.id===entityId)?.name||''
    const records:CharacterBelief[]=[]
    for(const input of (data?.timeline||[]) as BeliefTimelineEntry[]){
      if(!input||typeof input.field!=='string'||Object.keys(input).some(key=>!beliefFields.has(key))||
        beliefIdentity({holderId,entityId,field:input.field})!==id)throw Error('人工改写需保留原认知的角色、对象和事项。')
      const prior=records.at(-1)
      const row:CharacterBelief={...input,holderId,entityId,subjectName,id:randomUUID(),branch:branch.name,revision,
        ...(prior?{previousId:prior.id}:{})}
      if(input.edition===edition)validateBeliefDetails(row,prior,work,info)
      else{
        // An already recorded old-source entry may survive a merge. A manual
        // edit cannot create or revise an entry under an obsolete source.
        const known=recordedBeliefs(work).find(candidate=>beliefIdentity(candidate)===id&&
          branchEqual(beliefEntry(candidate),input))
        if(!known)throw Error('请按当前原著版本核对这条认知。')
        row.subjectName=known.subjectName
        validateBeliefSequence(row,prior)
      }
      records.push(row)
    }
    revisions.push({key:id,revision,records})
  }
  return revisions.length?{...branch,beliefRevisions:revisions}:branch
}

export function eventBranchUpdate(work:Work,info:SourceInfo|null,action:EventBranchAction):Work{
  if(!action||!['fork','merge','undo'].includes(action.kind))throw Error('剧情分支操作无效。')
  const revision=work.revision+1,edition=info?.version||0
  const branches=work.eventBranches||[]
  if(action.kind==='fork'){
    const {parent,eventId}=action
    const name=typeof action.name==='string'?action.name.trim():''
    if(!name||name.length>80||/[\x00-\x1f]/.test(name)||name===parent||[
      ...work.events.map(e=>e.branch),...work.episodes.map(e=>e.branch),...branches.map(b=>b.name),
      ...(work.memoryBranches||[]).map(b=>b.name),
    ].includes(name))throw Error('请填写未使用的剧情线名称。')
    const anchor=work.events.find(e=>e.id===eventId&&e.branch===parent&&!e.inferred&&!e.rejected)
    if(!anchor)throw Error('请选择已确认的分叉事件。')
    const all=branchCommit(work,parent)
    const parentBranch=branches.find(b=>b.name===parent)
    const logical=parentBranch?.links.find(([,id])=>id===eventId)?.[0]||eventId
    const prefix=all.order.slice(0,all.order.indexOf(logical)+1)
    const inherited=new Set(prefix)
    const head={...all,order:prefix,rows:all.rows.filter(r=>r.kind==='event'&&inherited.has(r.id))}
    const fork=forkAtEvent(randomUUID(),parent,head,logical)
    const branch:EventBranch={fork,name,links:[],decisions:[],history:[{revision,parentRevision:work.revision,edition,kind:'fork',selected:[]}]}
    const next=materialize(work,branch,head,info)
    const beliefs=keepBranchBeliefs(work,branch,anchor)
    return {...work,events:next.events,eventBranches:[...branches,next.branch],
      ...(beliefs.length?{beliefs:[...work.beliefs||[],...beliefs]}:{})}
  }
  const branch=getBranch(work,action.id)
  const baseline=branchBaseline(work,branch)
  const child=branchCommit(work,branch.name)
  const parent=branchCommit(work,branch.fork.parent)
  let next:ReturnType<typeof materialize>
  let selected:string[]=[]
  if(action.kind==='merge'){
    const preview=branchPreview(work,info,branch.fork.id)
    if(action.preview!==preview.token)conflict('父线、子线或原著已有新修订，请重新预览。')
    if(!action.choices||typeof action.choices!=='object'||Array.isArray(action.choices))
      throw Error('请选择要采用的项目。')
    const options=new Map(preview.changes.map(change=>[change.id,change]))
    selected=Object.keys(action.choices)
    if(selected.some(key=>!options.has(key)))throw Error('采用决定已失效。')
    const merged=applyEventMerge(baseline,parent,child,preview,action.choices)
    const decisions=new Map(branch.decisions.map(row=>[row.id,row]))
    const following=previewEventMerge(baseline,parent,merged.result)
    const remaining=new Map(following.changes.map(change=>[change.id,change]))
    for(const id of selected){
      const change=remaining.get(id)
      if(change)decisions.set(id,{id,parent:change.parent,child:change.child})
      else decisions.delete(id)
    }
    const updated=recordBeliefChanges(work,info,branch,child,merged.result)
    next=materialize(work,{...updated,decisions:[...decisions.values()],
      lastMerge:{previous:merged.previous,result:merged.result,decisions:branch.decisions,edition,includesBeliefs:true}},merged.result,info)
  }else{
    const merge=branch.lastMerge
    if(!merge||merge.edition!==edition)conflict('原著已换版或没有可撤销的合并，请重新核对。')
    const restored=undoEventMerge(merge.includesBeliefs?child:{...child,rows:child.rows.filter(row=>row.kind==='event')},merge)
    const {lastMerge:_,...without}=branch
    const updated=merge.includesBeliefs?recordBeliefChanges(work,info,without,child,restored):without
    next=materialize(work,{...updated,decisions:merge.decisions},restored,info)
  }
  const saved={...next.branch,history:[...branch.history,{revision,parentRevision:parent.revision,edition,kind:action.kind,selected}]}
  return {...work,events:next.events,eventBranches:branches.map(b=>b===branch?saved:b)}
}
