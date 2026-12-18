import {getWork,knowledgeRPC,listWorks} from './api'
import {cosine,imageModel,raster} from './assets'
import {labSources,personalLabId,type LabSource} from './lab'
import {cropFrame,readLabMedia} from './labMedia'
import type {Work} from './types'

export function visionEntries(work:Work){
  if(work.id===personalLabId)return []
  return labSources(work).filter(s=>s.rights.includes('model')&&
    (s.media?.kind==='image'||s.media?.kind==='video'))
}
export async function checkVisionScope(work:Work){
  // A work can contain an entire novel's metadata. Fetch only summaries between frames.
  const current=(await listWorks()).find(w=>w.id===work.id)
  if(work.id===personalLabId||current?.revision!==work.revision)
    throw Error('作品或授权已变更，请先刷新再查找。')
}
export type VisionHit={source:LabSource;score:number}
type Query={text:string}|{sourceId:string}
type Vectors=Map<string,number[]>

/** Keep embeddings in the open panel only. Do not write them to the asset index or work JSON. */
export async function rankLabFrames(work:Work,model:string,query:Query,cache:Vectors,signal:AbortSignal,
  progress:(label:string)=>void){
  const check=async()=>{
    signal.throwIfAborted()
    await checkVisionScope(work)
    signal.throwIfAborted()
  }
  signal.throwIfAborted()
  const fresh=await getWork(work.id)
  if(fresh.id!==work.id||fresh.revision!==work.revision)throw Error('作品或授权已变更，请先刷新再查找。')
  const sources=visionEntries(fresh)
  if(!model||model!==await imageModel())throw Error('本机图文模型已变更，请重新检测。')
  if(!sources.length)throw Error('没有允许发送给模型的图片或视频。')
  async function embed(input:{image:string}|{text:string}){
    signal.throwIfAborted()
    const result=await knowledgeRPC<{model:string;vector:number[]}>({op:'images',...input})
    signal.throwIfAborted()
    if(result.model!==model||!result.vector?.length)throw Error('模型或向量已变化，请重新检测。')
    return result.vector
  }
  const missed:LabSource[]=[]
  async function feature(s:LabSource){
    const m=s.media!
    const key=JSON.stringify([work.id,work.revision,model,s.id,s.version,m.hash,s.frame,s.box])
    const cached=cache.get(key)
    if(cached)return cached
    let image:string
    try{
      const blob=await readLabMedia(work,m)
      const frame=await cropFrame(blob,m.kind==='video'?'video':'image',s.frame||0,s.box)
      image=(await raster(frame,true)).image
    }catch{
      signal.throwIfAborted()
      missed.push(s)
      return
    }
    // Decoding can take seconds. Recheck the persisted revision before sending each cropped frame.
    await check()
    const vector=await embed({image})
    // Bound the hot cache to roughly 8 MiB of scalar values even for a large clip collection.
    if((cache.size+1)*vector.length<=1048576)cache.set(key,vector)
    return vector
  }
  let needle:number[]|undefined,items=sources
  if('sourceId' in query){
    const ref=sources.find(s=>s.id===query.sourceId)
    if(!ref)throw Error('参考画面已不可用，请重新选择。')
    items=sources.filter(s=>s.id!==ref.id)
    if(!items.length)throw Error('至少需要两份已授权的画面才能比较。')
    needle=await feature(ref)
  }else{
    const text=query.text.trim()
    if(!text||text.length>500)throw Error('请用 500 字以内描述想找的画面。')
    needle=await embed({text})
  }
  if(!needle)throw Error('参考画面读取失败，请检查原件。')
  const hits:VisionHit[]=[]
  for(const [index,s] of items.entries()){
    signal.throwIfAborted()
    progress('正在比对 '+(index+1)+' / '+items.length)
    const vector=await feature(s)
    if(vector)hits.push({source:s,score:cosine(needle,vector)})
  }
  await check()
  return {hits:hits.sort((a,b)=>b.score-a.score),missed}
}
