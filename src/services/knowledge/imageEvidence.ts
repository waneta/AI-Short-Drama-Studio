import type {Project} from '@/types'
import type {ImageKnowledgeInput} from '@/types/asset'
import type {ResourceTarget} from '@/types/resourceVersion'
import {nodeResourceTarget,parseResourceKey,resourceKey,resourceOutputs} from '../canvas/resourceVersions'
import type {ContextPacket,Evidence} from './context'
import type {GraphNode} from './graphTypes'
import type {Episode,Work} from './types'

const images=new Set(['imageGen','shotImage','shotBoard','subject','prop','scene'])

/** Build from budgetPacket.payload, not from all proposed/searchable evidence. */
export function adoptedImageInput(p:Project,packet:ContextPacket,payload:Evidence[],version:string,at:number):ImageKnowledgeInput|undefined{
  const node=p.canvas?.nodes.find(n=>n.id===packet.nodeId)
  const target=node&&nodeResourceTarget(p,node)
  if(!target||!images.has(target.type)&&!['videoGen','shotVideo'].includes(target.type)||packet.projectId!==p.id)return
  const used=payload.map(r=>r.id)
  const selected=new Set(used)
  return {
    workId:packet.workId,revision:packet.workRevision,projectId:p.id,episodeId:packet.episodeId,
    nodeId:packet.nodeId,target:resourceKey(target),promptVersionId:version,adoptedAt:at,
    sourceVersion:packet.sourceVersion,viewerId:packet.viewerId||null,
    memoryBranch:packet.memoryBranch,
    used,excluded:packet.rows.map(r=>r.id).filter(id=>!selected.has(id)),
    sources:payload.flatMap(r=>r.source&&!packet.viewerId?[{key:r.id,source:{...r.source}}]:[])
  }
}

/** Use the same frozen resource project as the renderer. No matching by text
 * alone, and no fallback to older, similar edits after a manual revision. */
export function imageInput(p:Project,target:ResourceTarget,prompt:string):ImageKnowledgeInput|undefined{
  if(!images.has(target.type))return
  const key=resourceKey(target)
  const nodes=p.canvas?.nodes.filter(n=>{
    const t=nodeResourceTarget(p,n)
    return t&&resourceKey(t)===key
  })
  if(nodes?.length!==1)return
  const id=nodes[0].id
  const history=p.promptHistories?.[id]
  const version=history?.versions.find(v=>v.id===history.activeVersionId)
  const input=version?.knowledgeInput
  if(!input||version?.source!=='optimize'||version.text!==prompt||input.promptVersionId!==version.id||
    input.nodeId!==id||input.projectId!==p.id||input.target!==key||version.createdAt!==input.adoptedAt)return
  return input
}

export interface ImageImpact {
  episodeId:string;order:number;projectName:string;nodeId:string;nodeLabel?:string;shotId?:string;assetId:string
  versionId:string;runId:string;createdAt:number;model:string;seed?:number;referenceIds:string[]
  simulated:boolean;adopted:boolean;cleaned:boolean;input:ImageKnowledgeInput
  memories:{text:string;version:number}[]
}
export interface Mention {episodeId:string;order:number;shotId?:string;index?:number;phrase:string}

/** A literal appearance in today's script is deliberately NOT a version match.
 * Several historical versions can share a sentence, and a negative sentence
 * can mention the same words. Return only the matched phrase and its location. */
export function literalMentions(p:Project,ep:Episode,phrases:Set<string>){
  const hits:Mention[]=[]
  for(const phrase of phrases){
    if(!phrase.trim())continue
    const hit={episodeId:ep.id,order:ep.order,phrase}
    if(p.script?.content?.includes(phrase))hits.push(hit)
    for(const shot of p.shots||[])if(shot.sourceExcerpt?.includes(phrase))
      hits.push({...hit,shotId:shot.id,index:shot.index})
  }
  return hits
}

export function imageImpacts(p:Project,w:Work,ep:Episode,focus:GraphNode,nodeId?:string){
  const outputs:ImageImpact[]=[]
  let unknown=0
  const seen=new Set<string>()
  const labels=new Map((p.canvas?.nodes||[]).map(n=>[n.id,n.data?.label]))
  const versions=new Map((w.memories||[]).filter(m=>m.status==='confirmed'&&m.kind!=='idea')
    .map(m=>['memory:'+m.id+':v'+m.version,m]))
  for(const [key,history] of Object.entries(p.resourceHistories||{})){
    const target=parseResourceKey(key)
    if(!images.has(target.type)||!Array.isArray(history?.versions))continue
    for(const v of history.versions){
      const id=v?.outputs?.output
      if(!id||v.source==='assigned')continue
      const g=v.generation?.[id]
      const input=g?.knowledgeInput
      if(nodeId&&input?.nodeId!==nodeId)continue
      if(input&&input.workId!==w.id)continue
      // A resource candidate is proof of an output only when it carries the
      // exact adopted draft and its immutable request, never a later node edit.
      const draft=input&&p.promptHistories?.[input.nodeId]?.versions?.find(a=>a.id===input.promptVersionId)
      if(v.source!=='generated'||v.incomplete||!v.runId||!g?.runId||g.kind!=='image'||g.parametersUnknown||
        !input||input.projectId!==p.id||input.episodeId!==ep.id||input.target!==key||
        !Number.isSafeInteger(input.revision)||input.revision<1||input.revision>w.revision||
        !Array.isArray(input.used)||!Array.isArray(input.excluded)||
        !input.used.includes('position')||input.used.some(k=>typeof k!=='string'||input.excluded.includes(k))||
        !draft||draft.source!=='optimize'||draft.text!==g.userPrompt||draft.createdAt!==input.adoptedAt||
        g.promptVersionId!==draft.id||typeof g.simulated!=='boolean'||
        JSON.stringify(draft.knowledgeInput)!==JSON.stringify(input)){
        unknown++;continue
      }
      const memoryIds=input.used.filter(k=>k.startsWith('memory:'))
      if(memoryIds.some(k=>!versions.has(k))||(input.viewerId&&memoryIds.length)){unknown++;continue}
      const memories=memoryIds.map(k=>versions.get(k)!)
      if(focus.kind==='memory'?!memories.some(m=>m.id===focus.id):
        !['episode','canvas'].includes(focus.kind)&&!input.used.includes(focus.key)&&
          !(focus.kind==='entity'&&input.used.includes('state:'+focus.id)))continue
      if(seen.has(id))continue
      seen.add(id)
      const cleaned=!!v.cleanedAssetIds?.includes(id)
      const adopted=!cleaned&&history.adoptedVersionId===v.id&&resourceOutputs(p,target).output===id
      const label=labels.get(input.nodeId)
      outputs.push({episodeId:ep.id,order:ep.order,projectName:p.name,nodeId:input.nodeId,
        nodeLabel:typeof label==='string'?label.trim().slice(0,100):undefined,
        shotId:target.type.startsWith('shot')?target.id:undefined,assetId:id,versionId:v.id,
        runId:g.runId,createdAt:g.createdAt,model:g.model,seed:g.seed,referenceIds:g.promptReferences?.map(r=>r.assetId)||[],
        simulated:g.simulated,adopted,cleaned,input,
        memories:memories.filter(m=>focus.kind!=='memory'||m.id===focus.id).map(m=>({text:m.text,version:m.version}))})
    }
  }
  return {outputs,unknown}
}
