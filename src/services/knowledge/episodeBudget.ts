import type { Project } from '@/types'
import type { Episode, SourceInfo, Work } from './types'
import { buildPacket, budgetPacket, CONTEXT_LIMIT } from './context'

export type EventGroup = { ids:string[]; first:string; last:string; size:number }

// Count the same serialized fixed rows the script will send. Optional search hits
// never displace these, so no network, model or project load is needed.
export function episodeBudget(work:Work, info:SourceInfo|null, draft:Episode) {
  const projectId=draft.projectId || 'preview:'+draft.id
  const episode={...draft,projectId,paragraph:draft.paragraph||undefined}
  const preview={...work,episodes:[episode,...work.episodes.filter(e=>e.id!==draft.id)]}
  // Keep the local preview independent of the currently open project.
  const project:Project={
    id:projectId,name:draft.title,script:null,shots:[],timeline:[],createdAt:0,updatedAt:0,
    settings:{
      aspectRatio:'16:9',width:1280,height:720,fps:30,defaultShotDuration:3,defaultTransition:'none',
      bgmVolume:0,originalVolume:1,captionBg:false,burnCaptions:false,
      captionStyle:{fontFamily:'sans-serif',fontSizeRatio:.03,color:'#fff',strokeColor:'#000',
        strokeWidth:0,bgColor:'#000',bgOpacity:0,position:'bottom',bold:false}
    }
  }
  const saved=draft.projectId ? work.bindings[projectId]?.script : undefined
  // A saved flashback or viewer filter can hide the whole selection. Estimate
  // the episode's default script view even when the current shot is restricted.
  const binding={entityIds:saved?.entityIds,note:saved?.note}
  const packet=buildPacket(project,'script',preview,binding,[],'',info?.version,info)
  const {fixedSize,overflow}=budgetPacket(packet)
  const groups:EventGroup[]=[]
  const result={fixedSize,overflow,groups,blocked:packet.blocked[0]}
  if(!overflow||result.blocked||!episode.eventIds.length)return result

  // Compute the shared cost once. Each additional JSON array item contributes
  // its own length plus one comma. Charge state/decision rows only once per
  // entity in each group. No repeated buildPacket call for each event.
  const base=buildPacket(project,'script',{...preview,episodes:[{...episode,eventIds:[]},...preview.episodes.slice(1)]},
    binding,[],'',info?.version,info)
  const common=new Set(base.rows.filter(r=>r.fixed).map(r=>r.id))
  const owners=new Map(work.decisions?.map(d=>['decision:'+d.id,d.entityId]))
  const events=new Map<string,number>(),extras=new Map<string,number>()
  let overhead=fixedSize
  for(const row of packet.rows){
    if(!row.fixed||common.has(row.id))continue
    const cost=JSON.stringify(row).length+1
    if(row.id.startsWith('event:'))events.set(row.id.slice(6),cost)
    else {
      const owner=row.id.startsWith('state:')?row.id.slice(6):owners.get(row.id)
      if(!owner)continue
      extras.set(owner,(extras.get(owner)||0)+cost)
    }
    overhead-=cost
  }
  if(overhead>=CONTEXT_LIMIT)return result
  const chosen=work.events.filter(e=>events.has(e.id)).sort((a,b)=>a.time-b.time||
    (a.source?.chapter??0)-(b.source?.chapter??0)||(a.source?.paragraph??0)-(b.source?.paragraph??0))
  let batch:EventGroup|undefined,chapter:number|undefined
  const used=new Set<string>()
  for(const e of chosen){
    const ids=new Set(e.entityIds)
    const cost=()=>{
      let n=events.get(e.id)!
      for(const id of ids)if(!used.has(id))n+=extras.get(id)||0
      return n
    }
    const cut=!!e.boundary||chapter!==e.source?.chapter
    if(!batch || batch.size+cost()>CONTEXT_LIMIT || (cut&&batch.size-overhead>=(CONTEXT_LIMIT-overhead)/2)){
      batch={ids:[],first:e.title,last:e.title,size:overhead}
      groups.push(batch)
      used.clear()
    }
    batch.ids.push(e.id)
    batch.last=e.title
    batch.size+=cost()
    for(const id of ids)used.add(id)
    chapter=e.source?.chapter
  }
  return result
}
