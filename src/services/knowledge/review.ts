import type {Entity,Relation,StoryEvent,Work,SourceInfo,Chunk} from './types'
import {needsReview} from './revisions'
import {copy} from './state'

export type Fact=Entity|StoryEvent|Relation
export const factKind=(r:Fact)=>'kind'in r?'档案':'changes'in r?'事件':'关系'
export const factKey=(r:Fact)=>factKind(r)+'/'+r.id
const norm=(text:string)=>text.normalize('NFKC').trim().toLowerCase()
const secret=/真实身份|化名|假名|真名|伪装|身份未明|可能|疑似|似乎|据说|传闻|不确定|疑点|秘密|隐瞒|私下|暗中|冒充|其实是|本名|[?？]/
const stage=/^(?:幼年|童年|少年|青年|成年|中年|老年|幼时|年少时|年幼的|年迈的)(?:时期|时代|期|的)?|[（(·\s](?:幼年|童年|少年|青年|成年|中年|老年)(?:时期|时代|期)?[）)]?$/g
const stem=(s:string)=>norm(s).replace(stage,'').trim()
const names=(e:Entity)=>Array.from(new Set([e.name,...e.aliases].map(norm).filter(Boolean)))

// A possible identity is an author-only lead. Never insert an alias or combine identities here.
export function identities(person:Entity,entities:Entity[]){
  if(person.kind!=='角色'||!person.name.trim())return []
  const direct=new Set(names(person)),base=new Set([...direct].map(stem).filter(s=>s.length>=2))
  const hint=(e:Entity,other:Entity)=>secret.test(e.description)&&other.name.length>=2&&e.description.includes(other.name)
  return entities.flatMap(e=>{
    if(e.id===person.id||e.kind!=='角色'||e.rejected)return []
    const tokens=names(e)
    const common=tokens.find(t=>direct.has(t))
    const similar=tokens.find(t=>base.has(stem(t)))
    const reason=common?'同名或共用称呼「'+common+'」':similar?'去掉年龄阶段后同名':
      hint(e,person)||hint(person,e)?'身份描述提到另一角色':''
    return reason?[{entity:e,reason}]:[]
  })
}

export type ReviewItem={row:Fact; label:string; detail:string; passage:string; issue:string}
export function reviewChapter(work:Work,info:SourceInfo,n:number,chunks:Chunk[]):ReviewItem[]{
  const chapter=info.chapters[n-1]
  const records=[...work.entities,...work.events,...work.relations]
  const paragraphs=new Map<string,string>()
  for(const c of chunks){
    if(c.version!==info.version||c.chapter!==n)continue
    const lines=c.text.split('\n')
    for(let p=c.paragraph;p<=c.endParagraph;p++)paragraphs.set(c.chunkId+'/'+p,lines[p-c.paragraph]||'')
  }
  const people=new Map(work.entities.map(e=>[e.id,e]))
  const used=new Map<string,Set<string>>()
  for(const e of work.entities)if(!e.rejected)for(const token of names(e)){
    const key=e.kind==='角色'?stem(token):token
    const set=used.get(key)??new Set<string>()
    set.add(e.id);used.set(key,set)
  }
  const ambiguous=(e:Entity)=>names(e).some(t=>(used.get(e.kind==='角色'?stem(t):t)?.size||0)>1)
  const name=(id:string)=>people.get(id)?.name||'未关联'
  const seen=new Set<string>(),dupes=new Set<string>()
  const key=(row:StoryEvent|Relation)=>JSON.stringify([row.branch,row.time,...('title'in row?[norm(row.title)]:[row.from,row.to])])
  for(const row of [...work.events,...work.relations])if(!row.rejected){
    const id=key(row)
    if(seen.has(id))dupes.add(id)
    seen.add(id)
  }
  return records.filter(r=>!r.rejected&&r.source?.chapter===n&&(r.inferred||needsReview(r.source,info))).map(row=>{
    const s=row.source!
    const passage=paragraphs.get(s.chunkId+'/'+s.paragraph)||''
    const label='name'in row?row.name:'title'in row?row.title:name(row.from)+' · '+row.label+' → '+name(row.to)
    const detail='description'in row?row.description:''
    function issue(){
      if(!row.inferred||!chapter?.hash||s.version!==info.version||s.hashAtSource!==chapter.hash)return '先核对原著版本'
      if(!passage.trim()||!s.chunkId||s.paragraph<1||s.paragraph>chapter.paragraphs)return '未定位到原段'
      if(row.time!==n||row.reveal!==n||'branch'in row&&row.branch!=='主线')return '有单独的时间或故事线'
      if(secret.test(label+' '+detail+' '+passage))return '可能有未公开身份或疑点'
      if('kind'in row){
        if(ambiguous(row)||row.aliases.length||row.kind==='角色'&&stem(row.name)!==norm(row.name))return '同名、别名或年龄阶段需确认'
        if(row.name.trim().length<2||!passage.includes(row.name)||!detail.trim())return '缺少明确名称或设定'
        return ''
      }
      if(dupes.has(key(row)))return '同一时刻有相似记录'
      const ids='changes'in row?row.entityIds:[row.from,row.to]
      if(!ids.length||new Set(ids).size!==ids.length)return '人物或地点关联不完整'
      for(const id of ids){
        const e=people.get(id)
        if(!e||e.rejected||e.inferred||needsReview(e.source,info)||ambiguous(e))return '先核对关联档案'
        if(e.reveal>n||(e.time??0)>n||e.source&&(e.source.chapter>n||e.source.chapter===n&&e.source.paragraph>s.paragraph))return '关联档案尚未公开'
        if(!passage.includes(e.name))return '原段未找到关联名称'
      }
      if('changes'in row){
        if(row.knownBy?.length||row.boundary||row.changes.length||row.causeIds?.length)return '涉及知情范围、转折、因果或状态'
        if(!detail.trim()||row.title.trim().length<2||!passage.includes(row.title))return '事件需结合上下文核对'
      }else if(row.end!=null||!row.label.trim()||!passage.includes(row.label))return '关系或有效期需确认'
      return ''
    }
    return {row,label,detail,passage,issue:issue()}
  })
}

// Re-evaluate membership against the exact revision and source viewed. Persistence
// also checks both versions atomically, including edits made in another window.
export function acceptReview(work:Work,info:SourceInfo,n:number,chunks:Chunk[],keys:string[],revision:number,version:number){
  if(work.revision!==revision||info.version!==version)throw Error('资料或原著已更新，请重新核对。')
  const eligible=new Set(reviewChapter(work,info,n,chunks).filter(i=>!i.issue).map(i=>factKey(i.row)))
  const selected=new Set(keys)
  if(!keys.length||selected.size!==keys.length||keys.some(key=>!eligible.has(key)))throw Error('包含需单独核对的资料，请重新选择。')
  const out=copy(work)
  for(const row of [...out.entities,...out.events,...out.relations]){
    if(selected.has(factKey(row))){row.inferred=false;row.edited=true}
  }
  return out
}
