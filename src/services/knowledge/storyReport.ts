import type {Episode,SourceInfo,StoryEvent,Work,Entity} from './types'
import {availableAt} from './state'
import {insideEpisode,planNeedsReview} from './revisions'
import {causalIndex} from './traceImpact'
import {activeMarks,beatKey,markBasis,markKinds,storyUsable,type StoryMark} from './storyMarks'
import {storyAtlas,limited,type AtlasSelection} from './storyAtlas'
import type {AuthorNote} from './discussion'

export type ReportOrder='summary'|'arc'|'thread'|'links'|'seed'
export interface ReportTopic {topic:ReportOrder;id:string}
type Level='全剧'|'季'|'篇章'|'分集'|'章节'|'剧情时刻'
interface Summary {
  id:string;level:Level;title:string;events:string[];points:string[];text:string
  units:number;gaps:number;incomplete:number;conflicts:number
}
type Memo={key:string;summary:Summary}
// A reused summary holds IDs and its visible text. All evidence is resolved
// against the current server-authorized view before comparing dependencies.
export class SummaryCache {
  scope=''
  records=new Map<string,Memo>()
  clear(){this.scope='';this.records.clear()}
  snapshot(){return {scope:this.scope,entries:[...this.records]} }
  restore(input:ReturnType<SummaryCache['snapshot']>){
    this.clear()
    if(typeof input?.scope!=='string'||!Array.isArray(input.entries))return
    for(const entry of input.entries){
      const [id,memo]=Array.isArray(entry)?entry:[]
      if(typeof id!=='string'||typeof memo?.key!=='string'||memo.summary?.id!==id||
        typeof memo.summary.text!=='string'||!Array.isArray(memo.summary.events)||!Array.isArray(memo.summary.points)){
        this.clear()
        return
      }
      this.records.set(id,memo)
    }
    this.scope=input.scope
  }
}

type Unit={
  id:string;title:string;kind:'章节'|'剧情时刻'|'分集';events:StoryEvent[]
  incomplete:boolean;fingerprint?:string;season?:string;arc?:string
}
interface Group {
  id:string;title:string;reason:string;branch:string;events:StoryEvent[];units:Set<string>
}
interface Turn {
  event:StoryEvent
  changes:{key:string;value:string;previous?:string}[]
  marks:StoryMark[]
}
interface Arc {
  id:string;name:string;entityId:string;branch:string;turns:Turn[];beats:Turn[]
  missingMotive:boolean;goals:number
}
interface Link {from:StoryEvent;to:StoryEvent}
type StoryData={
  events:StoryEvent[];entities:Entity[];units:Unit[]
  title:string;coverage:string;scope:string
  marks:StoryMark[];stale:StoryMark[];author:boolean
}
const uniq=<T>(items:T[])=>[...new Set(items)]
const clip=(text:string,n:number)=>text.length>n?text.slice(0,n-1)+'…':text
const dayOrder=(a:StoryEvent,b:StoryEvent)=>a.time-b.time||
  (a.source?.chapter??Infinity)-(b.source?.chapter??Infinity)||
  (a.source?.paragraph??0)-(b.source?.paragraph??0)||a.reveal-b.reveal
function groupBy<T>(rows:T[],key:(row:T)=>string){
  const map=new Map<string,T[]>()
  for(const row of rows){
    const k=key(row)
    if(!map.has(k))map.set(k,[])
    map.get(k)!.push(row)
  }
  return map
}
export const goalKey=(k:string)=>/目标|心愿|愿望|追求|志向|理想|打算|计划/.test(k)
const key=(...args:unknown[])=>JSON.stringify(args)
function changesInConflict(events:StoryEvent[]){
  const byValue=new Map<string,{id:string;value:string}>()
  const unresolved=new Set<string>()
  for(const e of events)for(const c of e.changes){
    if(c.end!==undefined&&c.end<=e.time)continue
    // Different paragraphs can carry successive states at one coarse time.
    const k=key(e.branch,c.entityId,c.key,e.time,e.source?.chapter,e.source?.paragraph)
    const old=byValue.get(k)
    if(old&&old.value!==c.value){unresolved.add(e.id);unresolved.add(old.id)}
    byValue.set(k,{id:e.id,value:c.value})
  }
  return unresolved
}

function summaries(data:StoryData,info:SourceInfo|null,cache:SummaryCache,causes:Map<string,StoryEvent[]>,
                   conflicts:Set<string>){
  if(cache.scope!==data.scope)cache.clear()
  const marks=groupBy(data.marks,m=>m.eventId)
  const deps=new Map(data.events.map(e=>[e.id,key(beatKey(e,info),marks.get(e.id)?.map(m=>[m.id,m.version,m.text]),
    causes.get(e.id)?.map(c=>c.id),conflicts.has(e.id))]))
  const records=new Map<string,Memo>()
  const changed:string[]=[]
  const rows:Summary[]=[]
  function collect(id:string,title:string,level:Level,units:Unit[]){
    const events=[...new Map(units.flatMap(u=>u.events).map(e=>[e.id,e])).values()]
    const signature=key(title,level,units.map(u=>[u.id,u.title,u.fingerprint,u.incomplete,u.events.map(e=>e.id)]),events.map(e=>deps.get(e.id)))
    const memo=cache.records.get(id)
    if(memo?.key===signature){
      rows.push(memo.summary);records.set(id,memo);return
    }
    changed.push(id)
    const chosen=new Set<string>()
    if(events.length){
      chosen.add(events[0].id)
      chosen.add(events.at(-1)!.id)
      const center=(events.length-1)/2
      let best=-Infinity,turn=''
      for(const [i,e] of events.entries()){
        if(chosen.has(e.id))continue
        const score=Number(marks.has(e.id))*4+Number(causes.has(e.id))*3+Number(!!e.boundary)*2+
          Number(e.changes.length>0)-Math.abs(center-i)/events.length
        if(score>best){best=score;turn=e.id}
      }
      if(turn)chosen.add(turn)
    }
    const points=events.filter(e=>chosen.has(e.id))
    const description=points.map((e,i)=>{
      const previous=points[i-1]
      const cause=previous&&causes.get(e.id)?.some(c=>c.id===previous.id)
      const tag=marks.get(e.id)?.[0]
      const goal=e.changes.find(c=>goalKey(c.key)&&c.value&&(c.end===undefined||c.end>e.time))
      const label=cause?'由此引发':points.length===1?'事件':!i?'起点':i===points.length-1?'最后记录':'途中'
      const detail=tag?'作者标记'+markKinds[tag.kind]+'「'+clip(tag.text,48)+'」':
        goal&&!conflicts.has(e.id)?'目标「'+clip(goal.value,48)+'」':e.boundary
      return [label,clip(e.title,65),detail].filter(Boolean).join(' · ')
    }).join('\n')
    const summary:Summary={
      id,level,title,units:units.length,gaps:units.filter(u=>!u.events.length).length,
      incomplete:units.filter(u=>u.incomplete).length,conflicts:events.filter(e=>conflicts.has(e.id)).length,
      events:events.map(e=>e.id),points:points.map(e=>e.id),
      text:description||'这部分尚无有效事件，无法概括。'
    }
    rows.push(summary);records.set(id,{key:signature,summary})
  }
  const source=data.units.filter(u=>u.kind!=='分集')
  const episodes=data.units.filter(u=>u.kind==='分集')
  collect('all',data.title,'全剧',source.length?source:episodes)
  for(const [name,list] of groupBy(episodes.filter(u=>!!u.season),u=>u.season!))collect('season:'+name,name,'季',list)
  const arcs=groupBy(episodes.filter(u=>u.arc),u=>key(u.season,u.arc))
  for(const [id,list] of arcs)collect('arc:'+id,[list[0].season,list[0].arc].filter(Boolean).join(' · '),'篇章',list)
  for(const [id,list] of groupBy(source,u=>u.arc||'')){
    if(id)collect('text:'+id,id,'篇章',list)
  }
  for(const u of data.units)collect(u.id,u.title,u.kind,[u])
  cache.scope=data.scope;cache.records=records
  return {summaries:rows,recomputed:changed,reused:rows.length-changed.length}
}
export type StorySummarySet=ReturnType<typeof summaries>

function makeArcs(data:StoryData,entities:Map<string,Entity>,causes:Map<string,StoryEvent[]>){
  const marks=groupBy(data.marks.filter(m=>m.kind!=='seed'),m=>key(m.eventId,m.entityId))
  const map=new Map<string,Arc>()
  const states=new Map<string,Map<string,{value:string;end?:number}[]>>()
  for(const event of [...data.events].sort(dayOrder)){
    for(const entityId of new Set(event.entityIds)){
      const entity=entities.get(entityId)
      if(!entity||entity.kind!=='角色')continue
      const id=key(entityId,event.branch)
      if(!map.has(id)){
        map.set(id,{id,name:entity.name,entityId,branch:event.branch,turns:[],beats:[],goals:0,missingMotive:false})
        states.set(id,new Map())
      }
      const arc=map.get(id)!,values=states.get(id)!
      const tags=marks.get(key(event.id,entityId))||[]
      const changes:Turn['changes']=[]
      for(const c of event.changes){
        if(c.entityId!==entityId||!c.key||c.end!==undefined&&c.end<=event.time)continue
        const history=values.get(c.key)||[]
        while(history.length&&(history.at(-1)!.end??Infinity)<=event.time)history.pop()
        const previous=history.at(-1)?.value
        if(previous!==c.value)changes.push({key:c.key,value:c.value,previous})
        if(c.end===undefined)history.length=0
        history.push({value:c.value,end:c.end})
        values.set(c.key,history)
      }
      const turn={event,changes,marks:tags}
      if(tags.some(m=>m.kind==='goal')||changes.some(c=>goalKey(c.key)))arc.goals++
      arc.turns.push(turn)
      if(tags.length||changes.length||causes.has(event.id)||event.boundary)arc.beats.push(turn)
    }
  }
  for(const a of map.values()){
    a.missingMotive=!a.turns.some(t=>t.marks.some(m=>m.kind==='motive')||t.changes.some(c=>/动机|缘由/.test(c.key)))
  }
  return [...map.values()].sort((a,b)=>b.turns.length-a.turns.length||b.beats.length-a.beats.length)
}

function makeReport(data:StoryData,info:SourceInfo|null,cache:SummaryCache,persisted?:StorySummarySet){
  const entities=new Map(data.entities.map(e=>[e.id,e]))
  const {before,byId}=causalIndex(data.events)
  const order=new Map(data.events.map((e,i)=>[e.id,i]))
  const placement=new Map<string,string>()
  for(const u of data.units)for(const e of u.events)if(!placement.has(e.id))placement.set(e.id,u.id)
  const groupMap=new Map<string,Group>()
  function include(id:string,title:string,reason:string,e:StoryEvent){
    if(!groupMap.has(id))groupMap.set(id,{id,title,reason,branch:e.branch,events:[],units:new Set()})
    const g=groupMap.get(id)!
    g.events.push(e);g.units.add(placement.get(e.id)!)
  }
  const links:Link[]=[]
  const missing:StoryEvent[]=[]
  const seeds=data.marks.filter(m=>m.kind==='seed')
  const planted=new Set(seeds.map(m=>m.eventId))
  const tags=groupBy(data.marks.filter(m=>m.kind==='goal'||m.kind==='obstacle'),m=>m.eventId)
  // A weak component is a navigation group. Directed links retain their
  // actual endpoints. Do not invent causes from co-occurrence or keywords.
  const neighbours=new Map<string,Set<string>>()
  const adjacent=(a:string,b:string)=>{
    if(!neighbours.has(a))neighbours.set(a,new Set())
    neighbours.get(a)!.add(b)
  }
  for(const e of data.events){
    const causes=before.get(e.id)||[]
    if(data.author&&causes.length<new Set(e.causeIds).size)missing.push(e)
    for(const c of causes){
      links.push({from:c,to:e})
      adjacent(c.id,e.id);adjacent(e.id,c.id)
    }
    const members=uniq(e.entityIds)
    const cast=members.filter(id=>entities.get(id)?.kind==='角色').sort()
    if(cast.length>1){
      const names=cast.slice(0,4).map(id=>entities.get(id)!.name).join('、')+(cast.length>4?'等':'')
      include(key('cast',e.branch,cast),names,'同一组角色',e)
    }
    const labels=new Map<string,[string,string]>()
    for(const t of tags.get(e.id)||[])labels.set(key(e.branch,t.kind,t.text),[t.text,'相同'+markKinds[t.kind]])
    for(const c of e.changes)if(goalKey(c.key)&&c.value&&(c.end===undefined||c.end>e.time))
      labels.set(key(e.branch,'goal',c.value),[c.value,'相同目标'])
    for(const [id,[name,reason]] of labels)include(id,name,reason,e)
    for(const id of members){
      const item=entities.get(id)
      if(!item)continue
      if(item.kind!=='角色'){
        include(key('shared',e.branch,id),item.name,'同一'+item.kind,e)
      }
    }
  }
  const visited=new Set<string>()
  for(const id of neighbours.keys()){
    if(visited.has(id))continue
    visited.add(id)
    const queue=[id]
    for(let i=0;i<queue.length;i++)for(const child of neighbours.get(queue[i])||[]){
      if(visited.has(child))continue
      visited.add(child);queue.push(child)
    }
    queue.sort((a,b)=>order.get(a)!-order.get(b)!)
    for(const k of queue)include(key('causes',queue[0]),byId.get(queue[0])!.title,'明确因果相连',byId.get(k)!)
  }
  for(const m of data.marks)if(m.kind==='seed'&&m.payoffId){
    for(const k of [m.eventId,m.payoffId])include(key('seed',m.id),m.text,'作者标注的伏笔与回收',byId.get(k)!)
  }
  const groups=[...groupMap.values()].filter(g=>g.units.size>1).sort((a,b)=>b.units.size-a.units.size||b.events.length-a.events.length)
  const arcs=makeArcs(data,entities,before)
  const conflicts=changesInConflict(data.events)
  const scoped=persisted?.summaries.every(s=>s.events.every(id=>byId.has(id))&&s.points.every(id=>byId.has(id)))
  return {...(scoped?persisted!:summaries(data,info,cache,before,conflicts)),author:data.author,title:data.title,coverage:data.coverage,
    events:data.events,entities,byId,marks:data.marks,stale:data.stale,arcs,groups,links,before,missing,conflicts,
    seeds,candidates:data.events.filter(e=>e.boundary==='悬念'&&!planted.has(e.id))}
}
export type StoryReport=ReturnType<typeof makeReport>

function effective(ep:Episode,info:SourceInfo|null){
  return Number.isSafeInteger(ep.order)&&ep.order>0&&!!ep.branch?.trim()&&Number.isFinite(ep.time)&&Number.isFinite(ep.reveal)&&
    Number.isSafeInteger(ep.chapter)&&ep.chapter>=0&&Array.isArray(ep.eventIds)&&
    !planNeedsReview(ep,info)&&!!(info||!(ep.plan?.sourceVersion||ep.sourceVersion))
}
function epUnit(ep:Episode,events:StoryEvent[],incomplete:boolean,publicOnly=false):Unit{
  return {id:'ep:'+ep.id,kind:'分集',events,incomplete,
    title:'第 '+ep.order+' 集'+(publicOnly?'':' · '+ep.title),
    season:publicOnly?undefined:ep.plan?.season,arc:publicOnly?undefined:ep.plan?.arc}
}
export function storyReport(work:Work,info:SourceInfo|null,s:AtlasSelection,cache=new SummaryCache(),persisted?:StorySummarySet){
  const a=storyAtlas(work,info,s)
  if(!a)return
  const events=a.events,byId=new Map(events.map(e=>[e.id,e]))
  const entities=work.entities.filter(e=>storyUsable(e,info)),people=new Map(entities.map(p=>[p.id,p]))
  const marks:StoryMark[]=[],stale:StoryMark[]=[]
  for(const row of activeMarks(work)){
    const e=byId.get(row.eventId),p=row.payoffId?byId.get(row.payoffId):undefined
    if(!e||row.payoffId&&!p||row.basis!==markBasis(e,p,info)){
      if(s.mode==='all')stale.push(row)
    }else marks.push(row)
  }
  const units:Unit[]=[]
  if(s.mode!=='season'&&s.mode!=='episode'){
    for(const seg of a.segments)for(const row of seg.rows){
      const manual=seg.label.startsWith('时刻'),chapter=manual?undefined:info?.chapters[row.number-1]
      units.push({id:(manual?'t:':'ch:')+row.number,title:row.title,kind:manual?'剧情时刻':'章节',
        events:row.events,incomplete:!manual&&row.status!=='已提取',fingerprint:chapter?.hash,
        arc:manual?undefined:'原著 · '+seg.label})
    }
  }
  for(const ep of [...work.episodes].sort((a,b)=>a.order-b.order)){
    if(s.mode==='season'&&ep.plan?.season!==s.season||s.mode==='episode'&&ep.id!==s.episodeId||
      s.mode==='branch'&&ep.branch!==s.branch)continue
    const ok=effective(ep,info)
    const ids=uniq(ep.eventIds)
    const rows=ok?ids.flatMap(id=>{
      const e=byId.get(id)
      return e&&e.branch===ep.branch&&insideEpisode(e.source,ep)&&availableAt(e,ep)&&
        e.entityIds.every(k=>availableAt(people.get(k)!,ep))?[e]:[]
    }):[]
    if((s.mode==='chapters'||s.mode==='branch')&&!rows.length)continue
    units.push(epUnit(ep,rows,!ok||rows.length!==ids.length))
  }
  const involved=new Set(events.flatMap(e=>e.entityIds))
  return makeReport({events,entities:entities.filter(e=>involved.has(e.id)),
    title:a.title,units,marks,stale,coverage:a.progress+(a.manual?' · 手动事件 '+a.manual+' 条':''),
    author:true,scope:key(work.id,s.mode,s.branch,s.from,s.to,s.season,s.episodeId)},info,cache,persisted)
}

// Build an episode projection first. No author notes, source excerpts, hidden
// IDs, aggregate counts, alternative branch, episode titles or raw descriptions
// travel from an author report into an audience one.
export function audienceReport(work:Work,info:SourceInfo|null,episodeId:string,cache=new SummaryCache(),persisted?:StorySummarySet){
  const end=work.episodes.find(e=>e.id===episodeId)
  if(!end||!effective(end,info))return
  const scope=work.episodes.filter(e=>e.order>0&&e.order<=end.order&&e.branch===end.branch).sort((a,b)=>a.order-b.order)
  const people=new Map(work.entities.filter(e=>storyUsable(e,info)&&availableAt(e,end)).map(e=>[e.id,e]))
  const index=new Map(work.events.filter(e=>e.branch===end.branch&&storyUsable(e,info)&&!limited(e)&&availableAt(e,end)).map(e=>[e.id,e]))
  const included=new Map<string,StoryEvent>()
  const all=scope.map(ep=>{
    const ok=effective(ep,info)
    const visible=ok?uniq(ep.eventIds).flatMap(id=>{
      const e=index.get(id)
      if(!e||!insideEpisode(e.source,ep)||!availableAt(e,ep)||!e.entityIds.every(k=>people.has(k)&&availableAt(people.get(k)!,ep)))return []
      included.set(id,e)
      return [id]
    }):[]
    return {ep,visible,ok}
  })
  const members=new Set([...included.values()].flatMap(e=>e.entityIds))
  const blocked=new Map<string,Set<string>>()
  const norm=(x:string)=>x.trim().toLowerCase().normalize('NFKC')
  function hide(s:string){
    const word=norm(s||'')
    if(!word)return
    if(!blocked.has(word[0]))blocked.set(word[0],new Set())
    blocked.get(word[0])!.add(word)
  }
  for(const e of work.entities)if(!members.has(e.id))for(const name of [e.name,...e.aliases||[]])hide(name)
  for(const e of work.events)if(!included.has(e.id)){
    hide(e.title)
    for(const c of e.changes)hide(c.value)
  }
  function redact(s:string){
    const text=norm(s)
    for(let i=0;i<text.length;i++)for(const term of blocked.get(text[i])||[])if(text.startsWith(term,i))return ''
    return s
  }
  const entities:Entity[]=[...members].map(id=>{
    const e=people.get(id)!
    return {id,name:redact(e.name)||'已出场人物',kind:e.kind,reveal:e.reveal,description:'',aliases:[]}
  })
  const events:StoryEvent[]=[...included.values()].map(e=>({
    id:e.id,title:redact(e.title)||'公开事件',description:'',branch:'当前故事线',time:e.time,reveal:e.reveal,
    causeIds:e.causeIds?.filter(id=>included.has(id)),entityIds:e.entityIds.slice(),
    changes:e.changes.filter(c=>e.entityIds.includes(c.entityId)&&redact(c.key)&&(!c.value||redact(c.value)))
      .map(c=>({key:c.key,entityId:c.entityId,value:c.value,end:c.end}))
  }))
  const visible=new Map(events.map(e=>[e.id,e]))
  const units=all.map(u=>epUnit(u.ep,u.visible.map(id=>visible.get(id)!),!u.ok,true))
  const title='观众看到第 '+end.order+' 集'
  return makeReport({events,entities,units,title,author:false,marks:[],stale:[],
    coverage:'公开事件覆盖 '+units.filter(u=>u.events.length).length+' / '+units.length+' 集',
    scope:key('public',work.id,episodeId)},null,cache,persisted)
}

// Discussion always re-resolves a selected topic against the current revision
// and scope. Never accept free-form text from the route or cached report.
export function reportNotes(work:Work,info:SourceInfo|null,s:AtlasSelection):AuthorNote[]{
  const r=storyReport(work,info,s),topic=s.report?.topic,id=s.report?.id
  if(!r||!topic||!id)return []
  let events:StoryEvent[]=[],name='',focus='',character=''
  if(topic==='arc'){
    const a=r.arcs.find(x=>x.id===id)
    if(!a)return []
    name=a.name+'的弧线 · '+a.branch;character=a.entityId
    events=a.turns.map(t=>t.event)
    focus='明确目标 '+a.goals+' 处'+(a.missingMotive?'，没有明确动机记录，请区分假设与事实':'')
  }else if(topic==='summary'){
    const x=r.summaries.find(x=>x.id===id)
    if(!x)return []
    name=x.title;events=x.events.map(k=>r.byId.get(k)!)
    focus=x.gaps+' 处缺口，'+x.conflicts+' 个事件存在待核对的状态'
  }else if(topic==='thread'){
    const x=r.groups.find(x=>x.id===id)
    if(!x)return []
    name=x.title;events=x.events;focus=x.reason
  }else if(topic==='links'){
    const x=r.links.find(l=>key(l.from.id,l.to.id)===id)
    if(!x)return []
    name='明确因果';events=[x.from,x.to]
  }else if(topic==='seed'){
    const x=r.seeds.find(m=>m.id===id)
    if(!x)return []
    name='伏笔核对';events=[r.byId.get(x.eventId)!]
    if(x.payoffId)events.push(r.byId.get(x.payoffId)!)
    focus=x.payoffId?'作者已标记回收':'当前范围内尚未标记回收'
  }else return []
  if(!events.length)return []
  const tagged=groupBy(r.marks.filter(m=>topic==='seed'?m.id===id:!character||m.entityId===character),m=>m.eventId)
  // Keep both ends, favour authored evidence and changes of goal, then
  // distribute remaining slots through the selected topic in story order.
  const keep=new Set([events[0],events.at(-1)!])
  function fill(pool:StoryEvent[],max=18){
    const rows=pool.filter(e=>!keep.has(e)),n=Math.min(rows.length,max,18-keep.size)
    for(let i=0;i<n;i++)keep.add(rows[Math.round(i*(rows.length-1)/Math.max(n-1,1))])
  }
  fill(events.filter(e=>tagged.has(e.id)),8)
  fill(events.filter(e=>e.changes.some(c=>(!character||character===c.entityId)&&goalKey(c.key))),5)
  fill(events.filter(e=>r.before.has(e.id)||e.boundary),3)
  fill(events)
  const selected=events.filter(e=>keep.has(e))
  const candidates=new Set(selected.map(e=>e.id))
  const notes:AuthorNote[]=[{id:'report:scope',label:'全剧报告 · '+clip(name,70),
    value:[r.coverage,focus,'范围中共 '+events.length+' 个事件，选取 '+selected.length+' 个。作者视角。引用结论请标注对应的事件和出处，缺乏动机依据应说明，未记录因果的事件只说明先后或共现。'].filter(Boolean).join('。')}]
  for(const e of selected){
    const s=e.source
    const p=s?'原著 V'+s.version+' · 目录 '+s.chapter+' 第 '+s.paragraph+' 段':'手动事件 · 时刻 '+e.time
    const causes=r.before.get(e.id)?.filter(c=>candidates.has(c.id)).map(c=>c.title)
    const tags=tagged.get(e.id)?.map(m=>'作者标记 · '+markKinds[m.kind]+'「'+m.text+'」')
    const changes=e.changes.filter(c=>c.entityId===character&&!c.knownBy?.length).map(c=>c.key+' → '+c.value)
    notes.push({id:'event:'+e.id,label:p+' · '+clip(e.title,50),
      value:[e.branch,limited(e)?'含限知信息':'',clip(e.description,130),
        causes?.length?'明确起因 · '+clip(causes.join('、'),85):'',clip(changes.join('、'),70),
        clip(tags?.join('。')||'',140)].filter(Boolean).join('。')})
  }
  return notes
}
