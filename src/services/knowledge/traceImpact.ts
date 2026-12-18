import type {Work,Episode,StoryEvent} from './types'
import type {Fact} from './review'

const live=(e:{inferred?:boolean;rejected?:boolean})=>!e.inferred&&!e.rejected
const earlier=(a:StoryEvent,b:StoryEvent)=>a.branch===b.branch&&a.id!==b.id&&a.time<=b.time

// Callers supply an already scoped set. A concealed intermediate record must
// never create a shortcut or leak a caption, even when both endpoints are public.
export function causalIndex(events:StoryEvent[]){
  const byId=new Map(events.filter(live).map(e=>[e.id,e]))
  const before=new Map<string,StoryEvent[]>(),after=new Map<string,StoryEvent[]>()
  const add=(map:Map<string,StoryEvent[]>,id:string,value:StoryEvent)=>{
    const group=map.get(id)||[]
    group.push(value);map.set(id,group)
  }
  for(const e of byId.values())for(const id of new Set(e.causeIds)){
    const cause=byId.get(id)
    if(cause&&earlier(cause,e)){add(before,e.id,cause);add(after,id,e)}
  }
  function descendants(ids:string[]){
    const seen=new Set(ids)
    const queue=[...ids]
    for(let i=0;i<queue.length;i++)for(const effect of after.get(queue[i])||[]){
      if(!seen.has(effect.id)){seen.add(effect.id);queue.push(effect.id)}
    }
    for(const id of ids)seen.delete(id)
    return seen
  }
  return {byId,before,after,descendants}
}

export function eligibleCauses(events:StoryEvent[],item:StoryEvent) {
  const candidates=events.filter(live)
  // Include this draft in the graph before validating, even when it is pending.
  const next=[...candidates.filter(e=>e.id!==item.id),{...item,inferred:false,rejected:false,causeIds:[]}]
  const downstream=causalIndex(next).descendants([item.id])
  return candidates.filter(cause=>earlier(cause,item)&&!downstream.has(cause.id))
}

export function validateCauses(events:StoryEvent[],item:StoryEvent) {
  if(item.causeIds?.length){
    const choices=new Set(eligibleCauses(events,item).map(e=>e.id))
    if(item.causeIds.some(id=>!choices.has(id)))throw Error('起因已失效、发生较晚、跨线或形成循环，请移除后重新关联。')
  }
  if(events.some(e=>live(e)&&e.causeIds?.includes(item.id)&&!earlier(item,e)))throw Error('已有后续事件引用此起因，请先解除引用或调整故事线和时刻。')
}

export type Impact={episode:Episode;reasons:string[];nodes:string[]}
function trace(w:Work,ids:string[],entityIds:string[],episodes:Episode[],handoff?:string){
  const people=new Set(entityIds),direct=new Set(ids)
  const causes=causalIndex(w.events)
  const effects=causes.descendants(ids)
  return episodes.flatMap(episode=>{
    const reasons:string[]=[]
    if(episode.eventIds.some(id=>direct.has(id)))reasons.push('直接引用事件')
    if(episode.eventIds.some(id=>effects.has(id)))reasons.push('沿用因果链')
    if(!reasons.length&&episode.eventIds.some(id=>causes.byId.get(id)?.entityIds.some(x=>people.has(x))))reasons.push('共用档案，建议核对')
    const nodes=Object.entries(w.bindings[episode.projectId]||{}).filter(([,b])=>
      b.entityIds?.some(id=>people.has(id))||b.viewerId&&people.has(b.viewerId)).map(([id])=>id)
    if(nodes.length)reasons.push(nodes.length+' 个绑定节点')
    if(handoff===episode.id)reasons.push('承接上集交接')
    return reasons.length?[{episode,reasons,nodes}]:[]
  }).sort((a,b)=>a.episode.order-b.episode.order)
}

export function episodeImpact(w:Work,episode:Episode):Impact[]{
  const old=w.episodes.find(e=>e.id===episode.id)
  const ids=[...new Set([...episode.eventIds,...(old?.eventIds??[])])]
  const selected=new Set(ids)
  const people=w.events.filter(e=>selected.has(e.id)&&live(e)).flatMap(e=>e.entityIds)
  const subsequent=w.episodes.filter(e=>e.id!==episode.id&&(e.branch===episode.branch||e.branch===old?.branch)&&
    e.order>Math.min(episode.order,old?.order??episode.order)).sort((a,b)=>a.order-b.order)
  const next=subsequent.find(e=>e.branch===episode.branch&&e.order>episode.order)
  return trace(w,ids,people,subsequent,episode.handoff||old?.handoff||w.delivery?.records[episode.id]?next?.id:undefined)
}

export function factImpact(w:Work,row:Fact):Impact[]{
  const old=('kind'in row?w.entities:'changes'in row?w.events:w.relations).find(r=>r.id===row.id)
  const versions=old?[old,row]:[row]
  const ids='changes'in row?[row.id]:[]
  const people=versions.flatMap(r=>'kind'in r?[r.id]:'changes'in r?r.entityIds:[r.from,r.to])
  const episodes=w.episodes.filter(ep=>ids.some(id=>ep.eventIds.includes(id))||
    versions.some(r=>(!('branch'in r)||r.branch===ep.branch)&&ep.time>=(r.time??0)&&ep.reveal>=r.reveal&&
      (!r.source||r.source.chapter<ep.chapter||r.source.chapter===ep.chapter&&(!ep.paragraph||r.source.paragraph<=ep.paragraph))))
  return trace(w,ids,people,episodes)
}
