import type {Cursor, SourceInfo, SourceRef, Work} from './types'
import {beliefContext} from './beliefs'
import {needsReview} from './revisions'

type VersionRef = {id:string; version:number}
type Position = {scriptVersion:number; episode:number; scene:number; shot:number}
type StoryPeriod = {branch:string; from:number; until?:number}
type Assertion = {
  kind:'assertion'
  subject:string
  predicate:string
  object:{type:'literal'|'entity'|'event'; value:string}
  period:StoryPeriod
  decision:'draft'|'confirmed'|'withdrawn'
}
type Evidence = {
  kind:'evidence'
  assertion:VersionRef
  stance:'supports'|'refutes'
  source:SourceRef
  digest:string
  use:'author'|'public'
  withdrawn:boolean
}
type Disclosure = {
  kind:'disclosure'
  assertion:VersionRef
  position:Position
  recipient:{kind:'audience'}|{kind:'character'; entity:string; knowsAt:number}
  withdrawn:boolean
}
type Identity = {
  kind:'identity'
  from:string
  operation:{kind:'alias'; name:string}|{kind:'redirect'; to:string}|{kind:'withdraw'}
}

export type LedgerRevision = VersionRef & {
  recordedRevision:number
  previous?:number
  reason:string
} & (Assertion|Evidence|Disclosure|Identity)

type LedgerQuery = {
  asOf:number
  branch:string
  storyAt:number
  subject?:string
  predicate?:string
} & ({scope:'author'}|{scope:'audience'; position:Position}|{
  scope:'character'
  position:Position
  viewer:string
  knowsAt:number
  through:Pick<Cursor,'chapter'|'paragraph'>
})

const id = (v:unknown):v is string => typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(v)
const integer = (v:unknown,min:number):v is number => typeof v==='number'&&Number.isSafeInteger(v)&&v>=min
const text = (v:unknown,max:number):v is string => typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=max&&!v.includes('\0')
const oneOf = (v:unknown,values:readonly string[]) => typeof v==='string'&&values.includes(v)
const exact = (v:unknown,...keys:string[]) => !!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>keys.includes(k))
const currentAt = (w:Work,asOf:number) => {
  const latest=new Map<string,LedgerRevision>()
  for(const r of w.knowledgeLedger||[])if(r.recordedRevision<=asOf)latest.set(r.id,r)
  return [...latest.values()]
}
const sameVersion = (a:VersionRef,b:VersionRef) => a.id===b.id&&a.version===b.version
const position = (p:Position) => exact(p,'scriptVersion','episode','scene','shot')&&
  integer(p.scriptVersion,1)&&integer(p.episode,1)&&integer(p.scene,0)&&integer(p.shot,0)
function reached(actual:Position,before:Position) {
  if(actual.scriptVersion!==before.scriptVersion)return false
  if(actual.episode!==before.episode)return actual.episode>before.episode
  if(actual.scene!==before.scene)return actual.scene>before.scene
  return actual.shot>=before.shot
}
const versions = ['id','version','recordedRevision','previous','reason','kind']
const fields:Record<LedgerRevision['kind'],string[]> = {
  assertion:['subject','predicate','object','period','decision'],
  evidence:['assertion','stance','source','digest','use','withdrawn'],
  disclosure:['assertion','position','recipient','withdrawn'],
  identity:['from','operation'],
}

function redirects(records:LedgerRevision[]) {
  return new Map(records.flatMap(r=>r.kind==='identity'&&r.operation.kind==='redirect'?[[r.from,r.operation.to]]:[]))
}

function canonical(entity:string,links:Map<string,string>) {
  const seen=new Set<string>()
  let cursor=entity
  while(links.has(cursor)){
    if(seen.has(cursor))throw Error('实体合并关系形成循环。')
    seen.add(cursor)
    cursor=links.get(cursor)!
  }
  return cursor
}

export function validateLedgerAppend(previous:Work,next:Work,info:SourceInfo|null) {
  const prior=previous.knowledgeLedger||[], after=next.knowledgeLedger||[]
  if(next.knowledgeLedger!==undefined&&!Array.isArray(next.knowledgeLedger))
    throw Error('断言修订格式无效。')
  if(prior.length===after.length&&prior.every((r,i)=>JSON.stringify(r)===JSON.stringify(after[i])))return
  if(after.length!==prior.length+1||prior.some((r,i)=>JSON.stringify(r)!==JSON.stringify(after[i])))
    throw Error('断言、依据、揭示和身份只能追加一条修订。')
  const row=after.at(-1)!
  if(!row||!Object.hasOwn(fields,row.kind)||!exact(row,...versions,...fields[row.kind])||!id(row.id)||
    !integer(row.version,1)||row.recordedRevision!==previous.revision+1||!text(row.reason,500))
    throw Error('修订编号、内容或原因无效。')
  const old=currentAt(previous,previous.revision).find(r=>r.id===row.id)
  if(old?old.kind!==row.kind||row.previous!==old.version||row.version!==old.version+1:row.previous!==undefined||row.version!==1)
    throw Error('基线已经变化，请从当前修订重试。')
  const entities=new Set(next.entities.filter(e=>!e.inferred&&!e.rejected).map(e=>e.id))
  const events=new Set(next.events.filter(e=>!e.inferred&&!e.rejected).map(e=>e.id))
  if(row.kind==='assertion'){
    if(!entities.has(row.subject)&&!events.has(row.subject)||!text(row.predicate,80)||
      !exact(row.object,'type','value')||!oneOf(row.object.type,['literal','entity','event'])||!text(row.object.value,1000)||
      row.object.type==='entity'&&!entities.has(row.object.value)||row.object.type==='event'&&!events.has(row.object.value)||
      !exact(row.period,'branch','from','until')||!text(row.period.branch,80)||!integer(row.period.from,0)||
      row.period.until!==undefined&&(!integer(row.period.until,0)||row.period.until<=row.period.from)||
      !oneOf(row.decision,['draft','confirmed','withdrawn']))
      throw Error('断言主体、对象或有效期无效。')
    return
  }
  if(row.kind==='identity'){
    const op=row.operation
    if(!entities.has(row.from)||old?.kind==='identity'&&row.from!==old.from||
      !exact(op,'kind','name','to')||!oneOf(op.kind,['alias','redirect','withdraw'])||
      op.kind==='alias'&&(!exact(op,'kind','name')||!text(op.name,120))||
      op.kind==='redirect'&&(!exact(op,'kind','to')||!entities.has(op.to)||op.to===row.from)||
      op.kind==='withdraw'&&(!old||!exact(op,'kind')))
      throw Error('别名或合并目标无效。')
    const current=currentAt(next,row.recordedRevision)
    const links=redirects(current)
    if(current.filter(r=>r.kind==='identity'&&r.operation.kind==='redirect').length!==links.size)
      throw Error('同一实体不能有多条同时生效的合并记录。')
    for(const entity of links.keys())canonical(entity,links)
    return
  }
  if(!exact(row.assertion,'id','version')||!id(row.assertion.id)||!integer(row.assertion.version,1)||
    !prior.some(r=>r.kind==='assertion'&&sameVersion(r,row.assertion))||typeof row.withdrawn!=='boolean'||
    (old?.kind===row.kind&&!sameVersion(old.assertion,row.assertion)))
    throw Error('依据或揭示必须绑定到已有断言的指定版本。')
  if(row.kind==='evidence'){
    if(row.withdrawn){
      if(old?.kind!=='evidence'||old.withdrawn||JSON.stringify(old.source)!==JSON.stringify(row.source)||
        old.digest!==row.digest||old.stance!==row.stance||old.use!==row.use)
        throw Error('撤回应保留原依据的出处、摘要、用途和立场。')
      return
    }
    const ref=row.source
    if(!oneOf(row.stance,['supports','refutes'])||!oneOf(row.use,['author','public'])||
      typeof row.digest!=='string'||!/^[a-f0-9]{64}$/.test(row.digest)||
      !exact(ref,'chapter','paragraph','version','chunkId','hashAtSource')||
      !info||ref.version!==info.version||!text(ref.chunkId,128)||
      !integer(ref.chapter,1)||!integer(ref.paragraph,1)||
      ref.paragraph>(info.chapters[ref.chapter-1]?.paragraphs??0)||
      ref.hashAtSource!==info.chapters[ref.chapter-1]?.hash)
      throw Error('请核对精确出处及内容摘要。')
    return
  }
  const target=row.recipient
  if(!position(row.position)||!exact(target,'kind','entity','knowsAt')||
    !oneOf(target.kind,['audience','character'])||
    target.kind==='audience'&&!exact(target,'kind')||
    target.kind==='character'&&(!entities.has(target.entity)||!integer(target.knowsAt,0)))
    throw Error('揭示需绑定剧本版、集、场、镜及对应接收者。')
}

export function resolveAlias(work:Work,alias:string,asOf:number) {
  if(!integer(asOf,1)||asOf>work.revision||!text(alias,120))throw Error('别名查询无效。')
  const rows=currentAt(work,asOf)
  const links=redirects(rows)
  const normalized=alias.normalize('NFKC').toLowerCase()
  return [...new Set(rows.flatMap(r=>r.kind==='identity'&&r.operation.kind==='alias'&&
     r.operation.name.normalize('NFKC').toLowerCase()===normalized?[canonical(r.from,links)]:[]))].sort()
}

export function queryLedger(work:Work,info:SourceInfo|null,query:LedgerQuery) {
  if(!query||!integer(query.asOf,1)||query.asOf>work.revision||!text(query.branch,80)||!integer(query.storyAt,0)||
    !oneOf(query.scope,['author','audience','character'])||query.scope!=='author'&&!position(query.position)||
    query.subject!==undefined&&!id(query.subject)||query.predicate!==undefined&&!text(query.predicate,80))
    throw Error('断言查询需要明确制作修订、世界线和时刻。')
  if(query.scope==='character'&&(!id(query.viewer)||!integer(query.knowsAt,0)||
    !query.through||!integer(query.through.chapter,0)||query.through.paragraph!==undefined&&!integer(query.through.paragraph,1)))
    throw Error('角色认知查询范围无效。')
  const rows=currentAt(work,query.asOf)
  const links=redirects(rows)
  const disclosed=new Set<string>()
  const versionKey=(r:VersionRef)=>JSON.stringify([r.id,r.version])
  if(query.scope!=='author')for(const r of rows){
    if(r.kind!=='disclosure'||r.withdrawn||!reached(query.position,r.position))continue
    const target=r.recipient
    if(query.scope==='audience'?target.kind==='audience':
      target.kind==='character'&&target.entity===query.viewer&&target.knowsAt<=query.knowsAt)
      disclosed.add(versionKey(r.assertion))
  }
  const assertions=rows.flatMap(row=>{
    if(row.kind!=='assertion'||row.period.branch!==query.branch||row.period.from>query.storyAt||
      row.period.until!==undefined&&query.storyAt>=row.period.until||
      query.subject!==undefined&&canonical(row.subject,links)!==canonical(query.subject,links)||
      query.predicate!==undefined&&row.predicate!==query.predicate)return []
    if(query.scope==='author'){
      const evidence=rows.filter(r=>r.kind==='evidence'&&sameVersion(r.assertion,row)).map(r=>({
        ...r, stale:r.kind==='evidence'&&(!info||needsReview(r.source,info)),
      }))
      return [{...row,evidence}]
    }
    return row.decision==='confirmed'&&disclosed.has(versionKey(row))?
      [{id:row.id,version:row.version,subject:row.subject,predicate:row.predicate,object:row.object}]:[]
  })
  const belief=query.scope==='character'?beliefContext(work,info,{
    branch:query.branch,time:query.knowsAt,reveal:query.position.episode,...query.through
  },query.viewer,query.asOf):undefined
  return {status:assertions.length||belief?.rows.length?'known':'unknown',assertions,beliefs:belief?.rows||[]}
}
