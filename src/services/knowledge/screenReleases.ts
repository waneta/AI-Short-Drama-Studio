import type {Asset,GenerationRecord,ImageKnowledgeInput,Project} from '../../types'
import type {ResourceVersion} from '../../types/resourceVersion'
import type {Episode,SourceRef,Work} from './types'
import type {GraphNode} from './graphTypes'
import {displayVideoReferenceTokens} from '../ai/videoReferenceTokens'

/** Stored on the work, not read back from today's mutable shot or prompt.
 * Only the local release manifest is locked. No upload takes place. */
export interface ScreenInput {
  key:string;title:string;text:string;assetId:string;nodeId:string;revision:number
  source?:SourceRef;memoryVersion?:number
}
export interface ScreenRecord {
  assetId:string;kind:'image'|'video';versionId:string;runId:string;resourceRunId:string
  model:string;createdAt:number;simulated:boolean;referenceIds:string[];nodeId?:string
  promptVersionId?:string;promptRunId?:string;seed?:number;duration?:number;mode?:string
  width?:number;height?:number;revision?:number;sourceVersion?:number;excluded?:string[]
  taskId?:string;memoryBranch?:string
}
export interface ScreenClip {
  id:string;shotId:string;shotIndex?:number;sourceKey?:string;label:string
  start:number;end:number;sourceIn:number;speed:number
  assetId:string;kind:'image'|'video';inputs:ScreenInput[]
  runId?:string;versionId?:string;model?:string;simulated?:boolean
  records:ScreenRecord[];unknown:number;truncated:boolean
}
export interface ScreenRelease {
  id:string;version:number;workId:string;workRevision:number;episodeId:string;projectId:string
  order:number;title:string;createdAt:number;finalAssetId:string;duration:number;clips:ScreenClip[]
  finalVersionId?:string;compositionRunId?:string;format:'mp4'|'webm';mediaDuration?:number
  measured?:boolean
}

const positive=(v:number)=>Number.isSafeInteger(v)&&v>0
const text=(s:unknown):s is string=>typeof s==='string'&&!!s.trim()
const rounded=(v:number)=>Math.round(v*1e6)/1e6
const canonical=(v:unknown)=>JSON.stringify(v,(_,value)=>value&&typeof value==='object'&&!Array.isArray(value)
  ?Object.fromEntries(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0)):value)
const equal=(a:unknown,b:unknown)=>a===b||canonical(a)===canonical(b)
const isSource=(s:SourceRef)=>!!s&&positive(s.version)&&positive(s.chapter)&&positive(s.paragraph)
const requestId=(s?:string)=>s&&/^[\w.-]{1,180}$/.test(s)?s:undefined

type Generated={key:string;v:ResourceVersion;g:GenerationRecord}
const objectBy=(p:Project,id:string)=>p.canvas?.nodes.find(n=>n.id===id)
function uniqueOutputs(p:Project){
  const rows=new Map<string,Generated|undefined>()
  for(const [key,h] of Object.entries(p.resourceHistories||{})){
    if(!Array.isArray(h?.versions))continue
    for(const v of h.versions){
      const id=v?.outputs?.output
      if(!id||v.source!=='generated'||v.incomplete||!v.runId||!v.id)continue
      const g=v.generation?.[id]
      if(!g||g.parametersUnknown||g.kind==='audio'||!g.runId||!g.model||!positive(g.createdAt)||
        (!key.startsWith('final:')&&typeof g.simulated!=='boolean'))continue
      // Two competing generated versions for one asset are not a unique origin.
      rows.set(id,rows.has(id)?undefined:{key,v,g})
    }
  }
  return rows
}

function checkInput(p:Project,w:Work,ep:Episode,g:GenerationRecord,key:string):ImageKnowledgeInput|undefined{
  const input=g.knowledgeInput
  if(!input||input.workId!==w.id||input.projectId!==p.id||input.episodeId!==ep.id||
    input.target!==key||input.promptVersionId!==g.promptVersionId||
    !positive(input.revision)||input.revision>w.revision||!text(input.nodeId)||
    !Array.isArray(input.used)||!Array.isArray(input.excluded)||!input.used.includes('position')||
    input.used.some(k=>!text(k)||input.excluded.includes(k))||new Set(input.used).size!==input.used.length)return
  const draft=p.promptHistories?.[input.nodeId]?.versions?.find(v=>v.id===input.promptVersionId)
  if(!draft||draft.source!=='optimize'||draft.createdAt!==input.adoptedAt||
    !equal(draft.knowledgeInput,input)||!text(draft.text))return
  if(g.kind==='video'){
    const refs=(g.promptReferences||[]).map(r=>({kind:r.kind==='audio'?'audio' as const:'image' as const,id:r.assetId,number:r.number}))
    if(!g.promptRunId||displayVideoReferenceTokens(draft.text,refs)!==g.userPrompt)return
  }else if(draft.text!==g.userPrompt)return
  return input
}

function titlesAtAdoption(p:Project,input:ImageKnowledgeInput){
  const labels=new Map<string,string>()
  const edit=p.knowledgeEdits?.find(e=>e.promptVersionId===input.promptVersionId&&e.workId===input.workId&&
    e.nodeId===input.nodeId&&e.createdAt===input.adoptedAt&&e.revision===input.revision)
  try{
    const packet=edit&&JSON.parse(edit.evidence.split('\n')[2])
    if(packet?.project===p.id&&packet.episode===input.episodeId&&packet.work===input.workId&&packet.node===input.nodeId&&
      packet.revision===input.revision&&Array.isArray(packet.evidence)){
      for(const row of packet.evidence)if(text(row?.id)&&text(row.title))labels.set(row.id,row.title.slice(0,180))
    }
  }catch{ /* a dropped or legacy edit may not have presentation labels */ }
  return labels
}

/** One index per project scan. Only immutable generation references count.
 * Traversal is bounded and cycle safe. Current bindings, timeline and literal
 * mentions are intentionally not used to fill missing generation evidence. */
export function screenIndex(w:Work,ep:Episode,p:Project){
  if(!ep.projectId||ep.projectId!==p.id||!w.episodes.some(e=>e.id===ep.id&&e.projectId===p.id))
    throw Error('项目关联已变化，请重新选择分集。')
  const origins=uniqueOutputs(p)
  const memory=new Map((w.memories||[]).filter(m=>m.status==='confirmed'&&m.kind!=='idea').map(m=>['memory:'+m.id+':v'+m.version,m]))
  function trace(assetId:string,kind:'image'|'video'){
    const records:ScreenRecord[]=[],inputs:ScreenInput[]=[]
    const queue=[{id:assetId,kind}],seen=new Set<string>()
    let unknown=0,truncated=false
    for(let i=0;i<queue.length;i++){
      const {id,kind}=queue[i]
      if(seen.has(id))continue
      if(seen.size>=128){truncated=true;break}
      seen.add(id)
      const row=origins.get(id)
      if(!row||row.g.kind!==kind||row.key.startsWith('final:')){unknown++;continue}
      const {key,g,v}=row
      if(g.knowledgeInput&&(g.knowledgeInput.workId!==w.id||g.knowledgeInput.projectId!==p.id||g.knowledgeInput.episodeId!==ep.id)){
        unknown++;continue
      }
      const input=checkInput(p,w,ep,g,key)
      const refs=Array.isArray(g.promptReferences)?g.promptReferences.filter(r=>r&&text(r.assetId)):[]
      const promptRun=input&&p.promptHistories?.[input.nodeId]?.events?.find(e=>e.id===g.promptRunId&&e.versionId===g.promptVersionId)
      const record:ScreenRecord={assetId:id,kind,versionId:v.id,runId:g.runId!,resourceRunId:v.runId!,
        model:g.model,createdAt:g.createdAt,simulated:!!g.simulated,referenceIds:refs.map(r=>r.assetId),
        nodeId:input?.nodeId||objectBy(p,key)?.id||(/^(imageGen|videoGen):/.test(key)?key.slice(key.indexOf(':')+1):undefined),
        promptVersionId:g.promptVersionId,promptRunId:g.promptRunId,seed:g.seed,mode:g.mode,duration:g.duration,
        width:g.generationWidth||g.requestedWidth,height:g.generationHeight||g.requestedHeight,
        revision:input?.revision,sourceVersion:input?.sourceVersion,excluded:input?.excluded?.slice(),
        memoryBranch:input?.memoryBranch,taskId:requestId(promptRun?.submittedTaskId)||requestId(g.promptId)}
      records.push(record)
      if(input){
        const names=titlesAtAdoption(p,input)
        for(const k of input.used){
          if(k==='position')continue
          const m=memory.get(k)
          if(k.startsWith('memory:')&&(!m||input.viewerId)){unknown++;continue}
          const source=!input.viewerId&&Array.isArray(input.sources)?input.sources.find(s=>s?.key===k)?.source:undefined
          // Do not copy private notes, shared personal material or novel prose.
          inputs.push({key:k,assetId:id,nodeId:input.nodeId,revision:input.revision,
            title:m?'作品记忆 V'+m.version:k.startsWith('shared:')?'跨作品授权记录':names.get(k)||k,
            text:m?.text||'',memoryVersion:m?.version,source:source&&isSource(source)?{...source}:undefined})
        }
      }else if(g.knowledgeInput)unknown++
      for(const ref of refs){
        if(queue.length>=1024){truncated=true;break}
        if(ref.kind==='image'||ref.kind==='video')queue.push({id:ref.assetId,kind:ref.kind})
      }
    }
    return {inputs,records,unknown,truncated}
  }
  return {origins,trace}
}

/** The FFmpeg exporter concatenates enabled clips in array order. Transitions
 * are applied inside clips. Editor offsets can be stale after speech trimming. */
export function buildScreenRelease(w:Work,episodeId:string,p:Project,final:Asset,id=crypto.randomUUID() as string,createdAt=Date.now()):ScreenRelease{
  const ep=w.episodes.find(e=>e.id===episodeId)
  if(!ep||!ep.projectId||ep.projectId!==p.id||!p.finalVideoAssetId||p.finalVideoAssetId!==final?.id||
    final.kind!=='video'||final.projectId!==p.id||final.library)throw Error('成片缺失或不属于此分集，请重新合成或核对关联。')
  const g=final.generation,c=g?.composition
  if(g?.kind!=='video'||g.parametersUnknown||!c||!Array.isArray(c.timeline)||!Array.isArray(g.promptReferences))
    throw Error('旧成片缺少合成时的时间线或实际输入，无法锁定。请先在画布重新合成。')
  const timeline=c.timeline.filter(x=>x.enabled)
  const media=g.promptReferences.filter(r=>r.kind!=='audio')
  if(!timeline.length||media.length!==timeline.length||new Set(timeline.map(x=>x.id)).size!==timeline.length)
    throw Error('成片和剪辑区间不能一一对应，请重新合成。')
  const index=screenIndex(w,ep,p)
  const archive=index.origins.get(final.id)
  if(archive&&(!equal(archive.g.composition,c)||!equal(archive.g.promptReferences,g.promptReferences)))
    throw Error('成片和历史结果的输入不一致，请重新核对。')
  const shots=new Map((c.shots||[]).map(s=>[s.id,s]))
  const durations=c.clipDurations
  const measured=durations&&durations.length===timeline.length&&durations.every((d,i)=>
    d.id===timeline[i].id&&Number.isFinite(d.seconds)&&d.seconds>0)
  if(durations&&!measured)throw Error('片段实测时长与合成记录不匹配。')
  let cursor=0
  const clips=timeline.map((clip,i):ScreenClip=>{
    const {assetId,kind}=media[i]
    if(!text(clip.id)||!text(assetId)||kind==='audio'||!Number.isFinite(clip.duration)||clip.duration<=0||
      clip.assetId&&clip.assetId!==assetId)throw Error('剪辑区间或使用的素材无法核实。')
    const shot=shots.get(clip.shotId)
    const trace=index.trace(assetId,kind)
    const root=trace.records.find(r=>r.assetId===assetId)
    const start=cursor
    cursor=rounded(start+(measured?durations[i].seconds:Math.max(.1,clip.duration)))
    // Muxer delay or an audio trim can change the tail of the last clip.
    if(measured&&i===timeline.length-1&&Number.isFinite(final.duration)&&final.duration>start)
      cursor=rounded(final.duration)
    return {id:clip.id,shotId:clip.shotId||'',shotIndex:shot?.index,sourceKey:shot?.sourceKey,
      label:clip.label||shot?.title||'片段 '+(i+1),start,end:cursor,assetId,kind,
      sourceIn:Math.max(0,clip.sourceIn||0),speed:clip.speed>0?clip.speed:1,...trace,
      runId:root?.runId,versionId:root?.versionId,model:root?.model,simulated:root?.simulated}
  })
  return {id,version:1+(w.screenReleases||[]).filter(r=>r.episodeId===ep.id).length,
    workId:w.id,workRevision:w.revision,episodeId:ep.id,projectId:p.id,order:ep.order,title:ep.title,
    createdAt,finalAssetId:final.id,duration:cursor,clips,finalVersionId:archive?.v.id,
    compositionRunId:g.runId,format:c.format,measured:measured||undefined,mediaDuration:final.duration>0?rounded(final.duration):undefined}
}

/** Re-derive every input and interval from the saved project and the actual
 * composed asset. A client cannot convert an arbitrary time range into proof. */
export function verifyScreenRelease(work:Work,release:ScreenRelease,project:Project,finalAsset:Asset):void{
  const expected=buildScreenRelease(work,release.episodeId,project,finalAsset,release.id,release.createdAt)
  if(!equal(release,expected))throw Error('成片、生成依据或分集已变化，请刷新后再锁定。')
}

export function validateScreenReleases(previous:Work,next:Work):void{
  const old=previous.screenReleases||[],rows=next.screenReleases??[]
  if(!Array.isArray(rows)||rows.length<old.length||rows.length>old.length+1||old.some((r,i)=>!equal(r,rows[i])))
    throw Error('发布清单只可追加一个版本，历史版本不可改写。')
  if(old.length===rows.length)return
  const r=rows[old.length]
  const ep=previous.episodes.find(e=>e.id===r?.episodeId&&e.projectId===r.projectId)
  if(!r||!ep||!ep.projectId||!next.episodes.some(e=>e.id===ep.id&&e.projectId===ep.projectId)||
    !text(r.id)||r.id.length>128||r.title!==ep.title||r.order!==ep.order||!positive(r.createdAt)||
    r.workId!==previous.id||r.workRevision!==previous.revision||!text(r.finalAssetId)||
    r.version!==old.filter(x=>x.episodeId===ep.id).length+1||
    !Array.isArray(r.clips)||!r.clips.length||!Number.isFinite(r.duration)||r.duration<=0||
    !['mp4','webm'].includes(r.format)||old.some(x=>x.id===r.id||x.finalAssetId===r.finalAssetId))
    throw Error('清单已锁定或不属于当前分集，请先核对成片和作品版本。')
  const keys=new Set<string>()
  let cursor=0
  for(const c of r.clips){
    if(!c||!text(c.id)||keys.has(c.id)||!text(c.assetId)||!['video','image'].includes(c.kind)||
      !Number.isFinite(c.start)||!Number.isFinite(c.end)||c.start!==cursor||c.end<=c.start||
      !Number.isFinite(c.speed)||c.speed<=0||!Number.isFinite(c.sourceIn)||c.sourceIn<0||
      !Array.isArray(c.records)||!Array.isArray(c.inputs)||c.inputs.some(row=>!row||!text(row.key)||
        !positive(row.revision)||row.revision>previous.revision||row.source&&!isSource(row.source)||
        !c.records.some(g=>g.assetId===row.assetId&&g.nodeId===row.nodeId&&g.revision===row.revision)))
      throw Error('发布区间或生成记录有缺口，请核对后再保存。')
    keys.add(c.id)
    cursor=c.end
  }
  if(cursor!==r.duration)throw Error('发布时长不匹配。')
}

export function screenAt(r:ScreenRelease,seconds:number){
  return r.clips.find(c=>seconds>=c.start&&seconds<c.end)
}
export function screenMatches(x:ScreenInput,f:GraphNode){
  return f.kind==='memory'?x.key==='memory:'+f.id+':v'+x.memoryVersion:
    x.key===f.key||f.kind==='entity'&&x.key==='state:'+f.id
}

export function screenClock(value:number){
  const ms=Math.round(value*1000)
  return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,'0')).join(':')
    +'.'+String(ms%1000).padStart(3,'0')
}
