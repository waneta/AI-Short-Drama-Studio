import type { Cursor, Entity, Relation, StoryEvent, Work } from './types'
import {applyDecisions} from './productionState'

// Deliberately separate from resolveState and its production snapshot cache.
// Only the read-only relationship viewer may opt in to this perspective.
export function authorProjection(work:Work, at:Cursor) {
  const confirmed=(r:{inferred?:boolean;rejected?:boolean})=>!r.inferred&&!r.rejected
  const entities=work.entities.filter(confirmed)
  const ids=new Set(entities.map(x=>x.id))
  const relations=work.relations.filter(r=>confirmed(r)&&ids.has(r.from)&&ids.has(r.to))
  const events=work.events.filter(e=>confirmed(e)&&e.entityIds.every(id=>ids.has(id)))
    .map(e=>({...e,changes:e.changes.filter(c=>ids.has(c.entityId))})).sort((a,b)=>a.time-b.time)
  const values:Record<string,Record<string,string>>=Object.create(null)
  for(const e of events) {
    if(e.branch!==at.branch||e.time>at.time)continue
    for(const c of e.changes) {
      if(c.end!=null&&c.end<=at.time)continue
      const row=values[c.entityId]??=Object.create(null)
      if(c.value)row[c.key]=c.value
      else delete row[c.key]
    }
  }
  applyDecisions(work,at,ids,values)
  return {entities,relations,events,values}
}

type Hop={id:string;relation:Relation}
export type Links=Map<string,Hop[]>
export function networkIndex(entities:Entity[],relations:Relation[]):Links {
  const links:Links=new Map(entities.map(e=>[e.id,[]]))
  for(const relation of relations) {
    const {from,to}=relation
    if(from===to||!links.has(from)||!links.has(to))continue
    links.get(from)!.push({id:to,relation})
    links.get(to)!.push({id:from,relation})
  }
  return links
}

// Visit each record once. Returning the original edges preserves direction
// when a connection was found by following an incoming relation backwards.
export function trace(links:Links,from:string,to:string) {
  if(!links.has(from)||!links.has(to)||from===to)return []
  const queue=[from],via=new Map<string,Hop>()
  for(let i=0;i<queue.length;i++) {
    const node=queue[i]
    for(const {id,relation} of links.get(node)!) {
      if(id===from||via.has(id)) continue
      via.set(id,{id:node,relation})
      if(id===to) {
        const path:Relation[]=[]
        let n=to
        while(n!==from) {
          const hop=via.get(n)!
          path.push(hop.relation)
          n=hop.id
        }
        return path.reverse()
      }
      queue.push(id)
    }
  }
  return []
}

// Lay out connected records next to each other before paginating.
export function components(links:Links) {
  const seen=new Set<string>()
  const order:string[]=[]
  const keys=Array.from(links.keys()).sort((a,b)=>links.get(b)!.length-links.get(a)!.length)
  for(const id of keys) {
    if(seen.has(id))continue
    let start=order.length
    order.push(id);seen.add(id)
    while(start<order.length) {
      const n=order[start++]
      for(const hop of links.get(n)!)if(!seen.has(hop.id)){seen.add(hop.id);order.push(hop.id)}
    }
  }
  return order
}

export function timeline(events:StoryEvent[],order:'time'|'reveal'|'source',query:string,person:string,branch:string) {
  const q=query.normalize('NFKC').toLowerCase().trim()
  const rows=events.filter(e=>(!branch||e.branch===branch)&&
    (!person||e.entityIds.includes(person)||e.changes.some(c=>c.entityId===person))&&
    (!q||[e.title,e.description,...e.changes.flatMap(c=>[c.key,c.value])].some(t=>t.normalize('NFKC').toLowerCase().includes(q))))
  return rows.sort((a,b)=>order==='source'?
    (a.source?.chapter??Infinity)-(b.source?.chapter??Infinity)||
      (a.source?.paragraph??Infinity)-(b.source?.paragraph??Infinity)||a.time-b.time:
    a[order]-b[order]||a.time-b.time)
}
