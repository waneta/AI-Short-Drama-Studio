import type {Cursor, Entity, SourceInfo, Work} from './types'
import {needsReview} from './revisions'
import {availableAt, newId, visibleSource} from './state'

export interface BeliefInput {
  holderId:string
  entityId:string
  field:string
  value:string
  kind:'belief'|'mistake'|'unknown'
  evidence:string
  branch:string
  start:number
  reveal:number
  chapter?:number
  paragraph?:number
  previousId?:string
}
export interface CharacterBelief extends BeliefInput {
  id:string
  /** The name actually used when this record was accepted. */
  subjectName:string
  edition:number
  revision:number
}
export type BeliefTimelineEntry=Pick<CharacterBelief,'field'|'value'|'kind'|'evidence'|'start'|'reveal'|'chapter'|'paragraph'|'edition'>
export interface BranchBeliefRevision {key:string;revision:number;records:CharacterBelief[]}
export const beliefKinds={belief:'相信',mistake:'误信',unknown:'不再确定'}
type ContextRow={id:string;title:string;text:string;why:string;fixed:true}
type BeliefContext={guarded:boolean;rows:ContextRow[];subjects:Set<string>}

const fields=new Set(['id','holderId','entityId','subjectName','field','value','kind','evidence',
  'branch','start','reveal','chapter','paragraph','previousId','edition','revision'])
const text=(value:unknown,max:number)=>typeof value==='string'&&value.trim()===value&&value.length>0&&
  value.length<=max&&!value.includes('\0')
const time=(n:unknown)=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=Number.MAX_SAFE_INTEGER
const ordinal=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>0
const same=(a:CharacterBelief,b:CharacterBelief)=>!!b&&Object.keys(a).length===Object.keys(b).length&&
  (Object.keys(a) as (keyof CharacterBelief)[]).every(k=>Object.hasOwn(b,k)&&a[k]===b[k])
export function beliefIdentity(row:Pick<BeliefInput,'holderId'|'entityId'|'field'>){
  return JSON.stringify([row.holderId,row.entityId,row.field.normalize('NFKC').toLowerCase()])
}
const key=(row:BeliefInput)=>JSON.stringify([row.branch,beliefIdentity(row)])

export function beliefEntry(row:CharacterBelief):BeliefTimelineEntry {
  const {field,value,kind,evidence,start,reveal,chapter,paragraph,edition}=row
  return {field,value,kind,evidence,start,reveal,...(chapter===undefined?{}:{chapter,paragraph}),edition}
}

export function recordedBeliefs(work:Work){
  return [...work.beliefs||[],...(work.eventBranches||[]).flatMap(branch=>
    (branch.beliefRevisions||[]).flatMap(revision=>revision.records))]
}

/** Materialize the timeline chosen for each chain at a saved work revision. */
export function beliefsAtRevision(work:Work,revision=work.revision){
  if(!work.eventBranches?.length)return (work.beliefs||[]).filter(row=>row.revision<=revision)
  const branchStarts=new Map<string,number>()
  const snapshots=new Map<string,BranchBeliefRevision>()
  for(const branch of work.eventBranches){
    branchStarts.set(branch.name,branch.history[0]?.revision||0)
    for(const snapshot of branch.beliefRevisions||[]){
      const identity=JSON.stringify([branch.name,snapshot.key])
      if(snapshot.revision<=revision)snapshots.set(identity,snapshot)
    }
  }
  const other=(work.beliefs||[]).filter(row=>row.revision<=revision&&(branchStarts.get(row.branch)||0)<=revision&&
    row.revision>(snapshots.get(key(row))?.revision||0))
  return [...[...snapshots.values()].flatMap(snapshot=>snapshot.records),...other]
}
export function beliefTarget(e:Entity|undefined,info?:SourceInfo|null):e is Entity {
  if(!e||e.inferred||e.rejected)return false
  const ref=e.source
  return !ref||!!info&&ref.version>=(info.firstVersion??1)&&ref.version<=info.version&&
    !!info.chapters[ref.chapter-1]&&!needsReview(ref,info)
}

export function latestBeliefs(work:Work){
  const latest=new Map<string,CharacterBelief>()
  for(const row of beliefsAtRevision(work))latest.set(key(row),row)
  return [...latest.values()].reverse()
}

// Each correction appends to one chain, closing the preceding interval without
// rewriting the earlier revision. Editing an old record in place is forbidden.
export function validateBeliefAppend(previous:Work,next:Work,info:SourceInfo|null):void{
  if(previous.id!==next.id||previous.revision!==next.revision)throw Error('作品已切换或修订已更新，请刷新。')
  const old=previous.beliefs||[],rows=next.beliefs===undefined?[]:next.beliefs
  if(!Array.isArray(rows)||rows.length<old.length||rows.length>old.length+1||
    old.some((r,i)=>!same(r,rows[i])))throw Error('认知只能逐条追加，不能改写已有记录。')
  if(rows.length===old.length)return
  const row=rows[old.length]
  if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).some(k=>!fields.has(k))||
    typeof row.id!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(row.id)||recordedBeliefs(previous).some(r=>r.id===row.id)||
    typeof row.field!=='string'||row.revision!==previous.revision+1||row.edition!==(info?.version||0))
    throw Error('认知编号、类型或版本不符，请刷新后重试。')
  validateBeliefDetails(row,latestBeliefs(previous).find(r=>key(r)===key(row)),previous,info,next)
}

export function validateBeliefDetails(row:CharacterBelief,prior:CharacterBelief|undefined,previous:Work,info:SourceInfo|null,next=previous){
  if(typeof row.kind!=='string'||!Object.hasOwn(beliefKinds,row.kind))throw Error('认知类型无效。')
  if(!text(row.holderId,256)||!text(row.entityId,256)||!text(row.branch,80)||!text(row.field,60)||
    !text(row.evidence,400)||(row.kind==='unknown'?row.value!=='':!text(row.value,400)))
    throw Error('请填写角色、对象、故事线、事项、认知内容和依据。内容与依据分别限 400 字。')
  if(!time(row.start)||!time(row.reveal))throw Error('获知时刻和揭示位置需为非负数。')
  if(row.chapter!==undefined||row.paragraph!==undefined){
    if(!ordinal(row.chapter)||!ordinal(row.paragraph)||!info||!info.chapters[row.chapter-1]||
      row.paragraph>info.chapters[row.chapter-1].paragraphs)throw Error('请核对当前原著的目录号与段落号。')
  }
  const holder=previous.entities.find(e=>e.id===row.holderId)
  const entity=previous.entities.find(e=>e.id===row.entityId)
  if(!beliefTarget(holder,info)||holder.kind!=='角色'||!beliefTarget(entity,info)||
    row.subjectName!==entity.name||[holder,entity].some(e=>JSON.stringify(next.entities.find(n=>n.id===e.id))!==JSON.stringify(e)))
    throw Error('角色或对象档案失效、未确认或已变更，请先核对档案。')
  validateBeliefSequence(row,prior)
}

export function validateBeliefSequence(row:CharacterBelief,prior?:CharacterBelief){
  if(prior?.id!==row.previousId)throw Error('请从这条认知的最新记录发起纠正，避免覆盖其他修改。')
  if(!prior&&row.kind==='unknown')throw Error('请先记录角色相信的内容，才能结束它。')
  if(prior&&row.start<prior.start)throw Error('纠正时刻不能早于原认知。')
  if(prior&&prior.edition===row.edition&&prior.start===row.start&&prior.chapter&&row.chapter&&
    (row.chapter<prior.chapter||row.chapter===prior.chapter&&row.paragraph!<prior.paragraph!))
    throw Error('同一时刻的纠正不能早于原记录的段落。')
}

export function appendBelief(work:Work,info:SourceInfo|null,input:BeliefInput):Work{
  const subjectName=work.entities.find(e=>e.id===input.entityId)?.name||''
  const row:CharacterBelief={...input,id:newId(),subjectName,edition:info?.version||0,revision:work.revision+1}
  if(row.chapter===undefined)delete row.chapter
  if(row.paragraph===undefined)delete row.paragraph
  if(row.previousId===undefined)delete row.previousId
  const next={...work,beliefs:[...work.beliefs||[],row]}
  validateBeliefAppend(work,next,info)
  return next
}

function inSource(row:CharacterBelief,at:Cursor){
  return row.chapter===undefined||visibleSource({chapter:row.chapter,paragraph:row.paragraph!,version:row.edition},at)
}

/** Scope first, then project only the character's own words. Never send the
 * author's evidence, truth classification, supersession chain or hidden IDs.
 * A closed belief cannot reappear while its correction is still unrevealed. */
export function beliefContext(work:Work,info:SourceInfo|null|undefined,at:Cursor,viewerId?:string,
  asOfRevision=work.revision):BeliefContext{
  const result:BeliefContext={guarded:false,rows:[],subjects:new Set()}
  if(!viewerId)return result
  const validRevision=ordinal(asOfRevision)&&asOfRevision<=work.revision
  const revision=validRevision?asOfRevision:work.revision
  const branch=work.eventBranches?.find(row=>row.name===at.branch)
  // Removing a timeline must not reopen the author's knowledge to this viewer.
  for(const change of branch?.beliefRevisions||[])if(change.revision<=revision&&!change.records.length){
    const [holder,subject]=JSON.parse(change.key) as [string,string,string]
    if(holder===viewerId){result.guarded=true;result.subjects.add(subject)}
  }
  const latest=new Map<string,CharacterBelief>()
  for(const r of beliefsAtRevision(work,revision)){
    if(r.holderId!==viewerId||r.branch!==at.branch)continue
    result.guarded=true
    result.subjects.add(r.entityId)
    if(!validRevision||r.start>at.time)continue
    // Chapter position disambiguates events sharing the same coarse story clock.
    if(r.start===at.time&&r.edition===info?.version&&!inSource(r,at))continue
    latest.set(key(r),r)
  }
  if(!latest.size||!time(at.time)||!time(at.reveal)||!Number.isSafeInteger(at.chapter)||at.chapter<0||
    at.paragraph!==undefined&&!ordinal(at.paragraph))return result
  const entities=new Map(work.entities.map(e=>[e.id,e]))
  const holder=entities.get(viewerId)
  if(!beliefTarget(holder,info)||holder.kind!=='角色'||!availableAt(holder,at))return result
  for(const row of latest.values()){
    if(row.edition!==(info?.version||0)||row.kind==='unknown'||row.reveal>at.reveal||!inSource(row,at))continue
    const e=entities.get(row.entityId)
    if(!beliefTarget(e,info)||!availableAt(e,at))continue
    result.rows.push({id:'belief:'+row.id,title:'角色所信 · '+row.subjectName,
      text:row.field+'＝'+row.value,why:'仅按视角角色此时的认知行动和说话',fixed:true})
  }
  return result
}
