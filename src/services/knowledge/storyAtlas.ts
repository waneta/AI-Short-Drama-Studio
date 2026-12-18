import type {Entity,SourceInfo,SourceRef,StoryEvent,Work} from './types'
import type {AuthorNote} from './discussion'
import {firstStoryChapter,analysisStatus} from './guide'
import {insideEpisode,planNeedsReview} from './revisions'
import {availableAt} from './state'
import {causalIndex} from './traceImpact'
import {graphKey} from './graphTypes'
import {storyUsable} from './storyMarks'

export type AtlasSelection={
  workId:string;revision:number;version:number
  mode:'all'|'branch'|'chapters'|'season'|'episode'
  branch?:string;from?:number;to?:number;season?:string;episodeId?:string
  report?:import('./storyReport').ReportTopic
}
type Unit={
  number:number;title:string;events:StoryEvent[];status?:string
}
type Segment={
  label:string;rows:Unit[];events:StoryEvent[];covered:number;people:Set<string>
}
type Participant={entity:Entity;segments:Set<number>;events:Set<string>}
const clip=(text:string,n:number)=>text.length>n?text.slice(0,n-1)+'…':text
export const limited=(event:StoryEvent)=>!!(event.knownBy?.length||event.changes.some(c=>c.knownBy?.length))
export function atlasPosition(e:StoryEvent,branch=e.branch){
  const s=e.source
  return (s?'原文 V'+s.version+' · 目录 '+s.chapter+' 第 '+s.paragraph+' 段':'手动事件')+
    ' · '+branch+' · 时刻 '+e.time+' · 揭示 '+e.reveal+(limited(e)?' · 含限知信息':'')
}

// Author view. Recompute from the current saved work, never from a supplied list of IDs.
export function storyAtlas(work:Work,info:SourceInfo|null,s:AtlasSelection){
  if(s.workId!==work.id||s.revision!==work.revision||s.version!==(info?.version||0))return
  const episodes=s.mode==='season'||s.mode==='episode'
  const first=firstStoryChapter(info)
  let title:string
  switch(s.mode){
    case 'season':
      if(!s.season?.trim())return
      title='整季 · '+s.season
      break
    case 'episode':
      if(!s.episodeId)return
      title='单集'
      break
    case 'chapters':
      if(!info||s.from===undefined||s.to===undefined||!Number.isSafeInteger(s.from)||!Number.isSafeInteger(s.to)||
        s.from<1||s.to<s.from||s.to>info.chapters.length)return
      title='目录 '+s.from+' 至 '+s.to
      break
    case 'branch':
      if(!s.branch?.trim())return
      title='故事线 · '+s.branch
      break
    case 'all':title='整部作品';break
    default:return
  }

  const valid=(v:{source?:SourceRef;rejected?:boolean;inferred?:boolean})=>storyUsable(v,info)
  const entities=new Map(work.entities.filter(valid).map(e=>[e.id,e]))
  const accepted=new Map(work.events.filter(e=>valid(e)&&e.entityIds.every(id=>entities.has(id))&&
    (s.mode!=='branch'||s.branch===e.branch)).map(e=>[e.id,e]))
  const segments:Segment[]=[]
  function group(rows:Unit[],kind:string){
    // Keep an overview readable even with thousands of chapters.
    const size=Math.max(1,Math.ceil(rows.length/12))
    for(let i=0;i<rows.length;i+=size){
      const part=rows.slice(i,i+size)
      const label=kind+' '+part[0].number+(part.length>1?'–'+part.at(-1)!.number:'')
      const events=[...new Map(part.flatMap(row=>row.events).map(e=>[e.id,e])).values()]
      segments.push({label,rows:part,events,covered:part.filter(row=>row.events.length).length,people:new Set()})
    }
  }
  const coverage:Unit[]=[]
  let done=0,manual=0
  if(episodes){
    const list=work.episodes.filter(ep=>s.mode==='season'?ep.plan?.season===s.season:ep.id===s.episodeId)
      .sort((a,b)=>a.order-b.order)
    if(!list.length)return
    if(s.mode==='episode')title='第 '+list[0].order+' 集 · '+list[0].title
    for(const ep of list){
      const outdated=planNeedsReview(ep,info)||(!info&&!!(ep.plan?.sourceVersion||ep.sourceVersion))
      const ids=new Set(ep.eventIds)
      const events:StoryEvent[]=[]
      if(!outdated)for(const id of ids){
        const e=accepted.get(id)
        if(e&&e.branch===ep.branch&&insideEpisode(e.source,ep)&&availableAt(e,ep)&&
          e.entityIds.every(key=>availableAt(entities.get(key)!,ep)))events.push(e)
      }
      coverage.push({number:ep.order,title:ep.title,events,
        status:outdated?'分集待复核':events.length<ids.size?'部分引用待核对':''})
    }
    group(coverage,'集')
  }else{
    const chapters=new Map<number,Unit>()
    for(const c of info?.chapters||[]){
      if(!c.chars||(s.mode==='chapters'?(c.number<s.from!||c.number>s.to!):c.number<first))continue
      const status=analysisStatus(work,c)
      if(status==='done')done++
      const row:Unit={number:c.number,title:c.title,events:[],status:status==='done'?'已提取':status==='partial'?'部分提取':'未提取'}
      coverage.push(row)
      chapters.set(c.number,row)
    }
    const byTime=new Map<number,Unit>()
    for(const e of accepted.values()){
      if(e.source)chapters.get(e.source.chapter)?.events.push(e)
      else if(s.mode!=='chapters'){
        if(!byTime.has(e.time))byTime.set(e.time,{number:e.time,title:'剧情时刻 '+e.time,events:[]})
        byTime.get(e.time)!.events.push(e)
        manual++
      }
    }
    for(const c of coverage)c.events.sort((a,b)=>a.source!.paragraph-b.source!.paragraph||a.time-b.time)
    group(coverage,'目录')
    group([...byTime.values()].sort((a,b)=>a.number-b.number),'时刻')
  }
  const placement=new Map<string,number>(),people=new Map<string,Participant>()
  const events:StoryEvent[]=[]
  for(const [i,segment] of segments.entries())for(const event of segment.events){
    if(!placement.has(event.id)){placement.set(event.id,i);events.push(event)}
    for(const id of event.entityIds){
      const entity=entities.get(id)!
      if(entity.kind!=='角色')continue
      if(!people.has(id))people.set(id,{entity,segments:new Set(),events:new Set()})
      const p=people.get(id)!
      p.events.add(event.id)
      p.segments.add(i)
      segment.people.add(id)
    }
  }
  const participants=[...people.values()].sort((a,b)=>b.segments.size-a.segments.size||b.events.size-a.events.size)
  // A repeated episode reference counts once. A shared character never creates a cause.
  const index=causalIndex(events)
  const links=events.flatMap(effect=>(index.before.get(effect.id)||[]).map(cause=>({
    cause,effect,from:placement.get(cause.id)!,to:placement.get(effect.id)!
  }))).sort((a,b)=>Math.abs(b.to-b.from)-Math.abs(a.to-a.from))
  const crossing=links.filter(x=>x.from!==x.to)
  const gaps=coverage.filter(row=>!row.events.length)
  const count=coverage.length,covered=count-gaps.length
  const progress=count?(episodes?'有效事件覆盖 '+covered+'/'+count+' 集':
    '章节完整提取 '+done+'/'+count+' · 事件覆盖 '+covered+'/'+count+' 章'):'无可统计章节'
  return {title,segments,events,people:participants,links,crossing,gaps,covered,count,done,manual,progress,placement}
}

// Evenly sample the timeline including both ends. Reserve space for sparse
// segments so one action-heavy chapter cannot crowd out the rest of a book.
function sample<T>(values:T[],limit:number):T[]{
  if(values.length<=limit)return values
  if(limit===1)return [values[0]]
  return Array.from({length:limit},(_,i)=>values[Math.round(i*(values.length-1)/(limit-1))])
}
export function atlasNotes(work:Work,info:SourceInfo|null,selection:AtlasSelection):AuthorNote[]{
  const a=storyAtlas(work,info,selection)
  if(!a?.events.length)return []
  const chosen=new Set<StoryEvent>()
  const groups=a.segments.map((seg,i)=>seg.events.filter(e=>a.placement.get(e.id)===i)).filter(g=>g.length)
  for(const g of groups)chosen.add(g[0])
  chosen.add(a.events.at(-1)!)
  for(const e of sample(a.events.filter(e=>!chosen.has(e)),26-chosen.size))chosen.add(e)
  const refs=a.events.filter(e=>chosen.has(e))
  const notes:AuthorNote[]=[{
    id:'atlas:scope',label:'作者总览 · '+clip(a.title,70),
    value:[a.progress,a.manual?'另有手动事件 '+a.manual+' 条':'',
      a.gaps.length?'缺有效事件的位置（序号）'+a.gaps.slice(0,8).map(g=>g.number).join('、')+(a.gaps.length>8?' 等':''):'',
      a.events.length+' 条已采用事件，列出 '+refs.length+' 条，'+a.people.length+' 位角色，明确因果 '+a.links.length+' 条，其中跨段 '+a.crossing.length+' 条',
      '仅据已列资料讨论。未覆盖处未知，共同参与不代表因果，限知内容仅供作者参考。'].filter(Boolean).join('。')
  }]
  for(const {entity,segments,events} of a.people.slice(0,4)){
    notes.push({id:graphKey('entity',entity.id),label:'参与角色 · '+clip(entity.name,60),
      value:events.size+' 个事件，涉及 '+segments.size+' 个分段。'+[...segments].slice(0,5).map(i=>a.segments[i].label).join('、')+(segments.size>5?' 等':'')})
  }
  for(const {cause,effect,from,to} of a.links.slice(0,4)){
    const evidence=(e:StoryEvent)=>clip(e.title,45)+'（'+graphKey('event',e.id)+(limited(e)?' · 含限知信息':'')+'）'
    notes.push({id:'atlas:cause:'+JSON.stringify([cause.id,effect.id]),label:'明确因果 · '+a.segments[from].label+' → '+a.segments[to].label,
      value:evidence(cause)+' 导致 '+evidence(effect)})
  }
  const names=new Map(a.people.map(p=>[p.entity.id,p.entity.name]))
  for(const e of refs){
    const cast=[...new Set(e.entityIds)].filter(id=>names.has(id)).map(id=>names.get(id)!)
    const who=cast.length?' · 角色 '+clip(cast.join('、'),45):''
    notes.push({id:graphKey('event',e.id),label:a.segments[a.placement.get(e.id)!].label+' · '+clip(e.title,45),
      value:atlasPosition(e,clip(e.branch,24))+who+'。'+clip(e.description||'',110)})
  }
  return notes
}
