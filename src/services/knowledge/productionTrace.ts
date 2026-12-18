import type {Asset,Project} from '@/types'
import {parseResourceKey,resourceOutputs} from '../canvas/resourceVersions'
import {buildScreenRelease,screenIndex,screenMatches,type ScreenInput,type ScreenRelease,type ScreenRecord} from './screenReleases'
import type {Evidence} from './context'
import {graphKey,type GraphNode} from './graphTypes'
import type {Cursor,Episode,SourceInfo,SourceRef,Work,WorkSummary} from './types'
import {needsReview} from './revisions'
import {latestMemories} from './workMemories'
import {imageImpacts,literalMentions,type ImageImpact,type Mention} from './imageEvidence'

type Edit=NonNullable<Project['knowledgeEdits']>[number]
type Packet={
  work:string;project:string;node:string;episode:string;revision:number;sourceVersion?:number
  viewerId?:string|null;position:Cursor;evidence:Evidence[]
}
type Current={text:string;title?:string;version?:number}
type Citation={
  title:string;text:string;why:string;version?:number
  current?:Current;same?:boolean
}
type Adoption={
  projectId:string;projectName:string;episodeId:string;episodeOrder:number;nodeId:string;nodeName:string
  createdAt:number;revision:number;sourceVersion?:number;viewerId?:string|null;viewer:string;position:string;citations:Citation[]
}
export type ProductionTrace={
  entries:Adoption[];linked:number;missing:number;withoutLog:number;unknown:number;checked:number
  outputs:ImageImpact[];unknownOutputs:number;mentions:Mention[]
  videos:{episodeId:string;projectId:string;order:number;shot?:number;record:ScreenRecord;inputs:ScreenInput[];adopted:boolean}[]
  screens:{episodeId:string;order:number;version?:number;target:string;label:string;start:number;end:number;inputs:ScreenInput[];simulated:boolean}[]
  unknownVideos:number;unknownScreens:number
}

export function canTrace(node:GraphNode){
  return ['memory','event','entity','episode','canvas','relation','decision','asset'].includes(node.kind)
}
const text=(v:unknown):v is string=>typeof v==='string'&&!!v.trim()
const positive=(v:number)=>Number.isSafeInteger(v)&&v>0

// Only adoptEdit persists these packets. Never search prose, prompt history,
// workflow previews or project bindings for a possible mention of an item.
function readPacket(edit:Edit,work:Work,ep:Episode):Packet|undefined{
  if(!text(edit.evidence)||!text(edit.nodeId)||!positive(edit.revision)||edit.revision>work.revision||
    !positive(edit.createdAt)||edit.createdAt>8.64e15)return
  const lines=edit.evidence.split(/\r?\n/)
  if(lines.length!==3||lines[0]!=='【全剧知识引用】'||!text(lines[1]))return
  let p:Packet
  try{p=JSON.parse(lines[2])}catch{return}
  if(!p||p.work!==work.id||p.project!==ep.projectId||p.episode!==ep.id||
    p.node!==edit.nodeId||p.revision!==edit.revision||!Array.isArray(p.evidence)||
    (p.viewerId!=null&&!text(p.viewerId))||
    (p.sourceVersion!==undefined&&!positive(p.sourceVersion)))return
  const at=p.position
  if(!at||!text(at.branch)||!Number.isFinite(at.time)||!Number.isFinite(at.reveal)||
    !Number.isSafeInteger(at.chapter)||at.chapter<0||(at.paragraph!==undefined&&!positive(at.paragraph)))return
  const ids=new Set<string>()
  for(const row of p.evidence){
    if(!row||!text(row.id)||!text(row.title)||!text(row.text)||!text(row.why)||ids.has(row.id))return
    if(p.viewerId&&row.id.startsWith('memory:'))return
    ids.add(row.id)
  }
  return ids.has('position')?p:undefined
}

function evidenceIndex(w:Work,info:SourceInfo|null){
  const visible=(item:{inferred?:boolean;rejected?:boolean;source?:SourceRef})=>
    !item.inferred&&!item.rejected&&(!item.source||!!info&&!needsReview(item.source,info))
  const people=new Map(w.entities.filter(visible).map(e=>[e.id,e]))
  const current=new Map<string,Current>()
  for(const e of people.values())current.set('entity:'+e.id,{title:e.kind+' · '+e.name,text:e.description||e.name})
  for(const e of w.events)if(visible(e)&&e.entityIds.every(id=>people.has(id)))
    current.set('event:'+e.id,{title:e.title,text:e.description||e.title})
  for(const r of w.relations)if(visible(r)&&people.has(r.from)&&people.has(r.to))
    current.set('relation:'+r.id,{text:[people.get(r.from)!.name,r.label,people.get(r.to)!.name].join(' → ')})
  for(const d of w.decisions||[])if(!d.entityId||people.has(d.entityId))
    current.set('decision:'+d.id,{text:d.field?d.field+'＝'+d.text:d.text})
  for(const a of w.assets)if(!a.entityId||people.has(a.entityId))
    current.set('asset:'+a.id,{title:'已选 '+a.name+' V'+a.version,text:a.description||a.name})
  for(const m of latestMemories(w))if(m.status==='confirmed'&&(!m.entityId||people.has(m.entityId)))
    current.set('memory:'+m.id,{text:m.text,version:m.version})
  const history=new Map((w.memories||[]).filter(m=>m.status==='confirmed'&&m.kind!=='idea')
    .map(m=>['memory:'+m.id+':v'+m.version,m]))
  function viewer(id?:string|null){
    if(id===undefined)return '视角未知（旧记录）'
    if(id===null)return '观众视角'
    const e=people.get(id)
    return e?.kind==='角色'?'角色视角 · '+e.name:'角色视角 · 当前档案不可核实'
  }
  function snapshot(row:Evidence){
    const m=history.get(row.id)
    if(row.id.startsWith('memory:')&&(!m||m.text!==row.text))return
    const key=m?'memory:'+m.id:row.id
    const now=current.get(key)
    // Compare the quoted wording with today's saved entry only. The
    // historical query, exclusions and generated result cannot be recreated.
    const same=now&&now.text===row.text&&(!now.title||now.title===row.title)
    const citation:Citation={title:row.title,text:row.text,why:row.why,version:m?.version,current:now,same}
    return {key,citation}
  }
  return {viewer,snapshot,current}
}

/** Author view only. The caller obtains ownership and source edition again
 * after reading projects. No project or unfiltered record leaves this scan. */
export function productionTrace(w:Work,info:SourceInfo|null,focus:GraphNode,projects:Project[],
  owners:WorkSummary[],edition:SourceInfo|null,media:Asset[]=[]):ProductionTrace{
  const owner=owners.find(o=>o.id===w.id)
  if(!owner||owner.revision!==w.revision||info?.version!==edition?.version)
    throw Error('作品或原著已更新，请刷新作品后重新查询。')
  const active=new Set(owner.projectIds)
  const all=w.episodes.filter(e=>e.projectId)
  if(active.size!==all.length||new Set(all.map(e=>e.projectId)).size!==all.length||
    all.some(e=>!active.has(e.projectId))||owners.some(o=>o.id!==w.id&&o.projectIds.some(id=>active.has(id))))
    throw Error('项目关联已变化，请先核对分集与画布。')
  const index=evidenceIndex(w,info)
  const byEpisode=focus.kind==='episode',byNode=focus.kind==='canvas'
  const scope=byEpisode||byNode
  const ep=scope?w.episodes.find(e=>e.id===(byEpisode?focus.id:focus.episodeId)):undefined
  const node=byNode&&ep?Object.keys(w.bindings?.[ep.projectId]||{})
    .find(id=>JSON.stringify([ep.projectId,id])===focus.id):undefined
  const phrases=new Set((w.memories||[]).filter(m=>focus.kind==='memory'&&m.id===focus.id&&m.status==='confirmed').map(m=>m.text))
  if(!canTrace(focus)||focus.key!==graphKey(focus.kind,focus.id)||
    (scope?!ep:!index.current.has(focus.key)&&!phrases.size)||(byNode&&!node))
    throw Error('资料已变化，请重新选择图谱中的项目。')
  const selected=ep?(ep.projectId?[ep]:[]):all
  const records=new Map<string,Project|undefined>()
  for(const p of projects)if(p&&active.has(p.id))records.set(p.id,records.has(p.id)?undefined:p)
  const result:ProductionTrace={entries:[],linked:selected.length,missing:0,withoutLog:0,unknown:0,checked:0,
    outputs:[],unknownOutputs:0,mentions:[],videos:[],screens:[],unknownVideos:0,unknownScreens:0}
  const matches=(input:ScreenInput)=>scope?!node||input.nodeId===node:screenMatches(input,focus)
  const appendCut=(r:ScreenRelease,locked:boolean)=>{
    if(r.workId!==w.id||ep&&r.episodeId!==ep.id||node&&ep?.projectId!==r.projectId)return
    for(const c of r.clips){
      const inputs=c.inputs.filter(matches)
      if(c.truncated||c.unknown)result.unknownScreens++
      if(!inputs.length&&!byEpisode&&!(node&&c.records.some(x=>x.nodeId===node)))continue
      result.screens.push({episodeId:r.episodeId,order:r.order,version:locked?r.version:undefined,
        target:(locked?r.id:'current:'+r.episodeId)+'@'+c.start,label:c.label,start:c.start,end:c.end,inputs,
        simulated:c.records.some(x=>x.simulated)})
    }
  }
  const saved=w.screenReleases||[]
  for(const r of [...saved].reverse())appendCut(r,true)
  for(const episode of selected){
    const p=records.get(episode.projectId)
    if(!p){result.missing++;continue}
    const images=imageImpacts(p,w,episode,focus,node)
    result.outputs.push(...images.outputs)
    result.unknownOutputs+=images.unknown
    result.mentions.push(...literalMentions(p,episode,phrases))
    const screen=screenIndex(w,episode,p)
    for(const [id,row] of screen.origins){
      if(!row||row.g.kind!=='video'||row.key.startsWith('final:'))continue
      const trace=screen.trace(id,'video')
      const record=trace.records[0]
      if(trace.truncated||trace.unknown||!trace.inputs.length)result.unknownVideos++
      const inputs=trace.inputs.filter(matches)
      if(!record||!inputs.length&&!byEpisode&&!(node&&record.nodeId===node))continue
      const target=parseResourceKey(row.key)
      result.videos.push({episodeId:episode.id,projectId:p.id,order:episode.order,record,inputs,
        shot:target.type==='shotVideo'?p.shots.find(s=>s.id===target.id)?.index:undefined,
        adopted:!row.v.cleanedAssetIds?.includes(id)&&p.resourceHistories?.[row.key]?.adoptedVersionId===row.v.id&&resourceOutputs(p,target).output===id})
    }
    if(p.finalVideoAssetId&&!saved.some(r=>r.finalAssetId===p.finalVideoAssetId&&r.projectId===p.id)){
      const final=media.find(a=>a.id===p.finalVideoAssetId&&a.projectId===p.id)
      if(!final)result.unknownScreens++
      else try{appendCut(buildScreenRelease(w,episode.id,p,final),false)}
      catch{result.unknownScreens++}
    }
    if(!Array.isArray(p.knowledgeEdits)||!p.knowledgeEdits.length){result.withoutLog++;continue}
    for(const edit of p.knowledgeEdits){
      if(!edit||edit.workId!==w.id||node&&node!==edit.nodeId)continue
      const packet=readPacket(edit,w,episode)
      if(!packet){result.unknown++;continue}
      const citations:Citation[]=[]
      let invalid=false
      for(const row of packet.evidence){
        if(row.id==='position')continue
        const hit=index.snapshot(row)
        if(!hit){invalid=true;break}
        if(scope||hit.key===focus.key||focus.kind==='entity'&&hit.key==='state:'+focus.id)
          citations.push(hit.citation)
      }
      if(invalid){result.unknown++;continue}
      result.checked++
      if(!scope&&!citations.length)continue
      const label=p.canvas?.nodes?.find(n=>n.id===packet.node)?.data?.label
      result.entries.push({
        projectId:p.id,projectName:p.name,episodeId:episode.id,episodeOrder:episode.order,
        nodeId:packet.node,nodeName:packet.node==='script'?'剧本节点':label||packet.node,
        createdAt:edit.createdAt,revision:packet.revision,sourceVersion:packet.sourceVersion,
        viewerId:packet.viewerId,viewer:index.viewer(packet.viewerId),
        position:packet.evidence.find(r=>r.id==='position')!.text,citations
      })
    }
  }
  result.entries.sort((a,b)=>b.createdAt-a.createdAt)
  result.outputs.sort((a,b)=>b.createdAt-a.createdAt)
  result.videos.sort((a,b)=>b.record.createdAt-a.record.createdAt)
  return result
}
