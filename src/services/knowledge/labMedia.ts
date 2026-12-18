import type {Asset, GenerationRecord} from '@/types'
import {listProjects,listProjectAssetMetadata,loadAsset,loadAssetBlob,loadLibraryAssetBlob,saveLibraryAsset} from '../storage'
import {ensurePlayableBlob,probeMedia} from '../ffmpeg/probe'
import {getImageConfig} from '../ai/runtime'
import {getPersonalLab,getWork,sourceInfo} from './api'
import type {Work,SourceInfo} from './types'
import {personalLabId,labAllowed,labPrompt,pinnedSources,type Box,type LabMedia,type LabResult,type LabSource,type LabTrial} from './lab'

export async function hashOf(input:Blob|string){
  const bytes=typeof input==='string'?new TextEncoder().encode(input):await input.arrayBuffer()
  const digest=await crypto.subtle.digest('SHA-256',bytes)
  return [...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,'0')).join('')
}
const maxBytes=256*1024*1024
export async function inspectLabFile(file:Blob,name:string){
  if(!file.size||file.size>maxBytes)throw Error('请上传 256 MiB 以内的非空片段。')
  if(!/^(image\/(png|jpeg|webp|gif)|video\/(mp4|webm|quicktime|ogg)|audio\/(mpeg|mp4|wav|x-wav|aac|webm|ogg|flac|x-m4a))$/i.test(file.type))
    throw Error('请选择常见图片、音频或视频格式。')
  const kind=file.type.split('/')[0] as LabMedia['kind']
  const data=await ensurePlayableBlob(file,kind)
  const [hash,info]=await Promise.all([hashOf(data),probeMedia(data)])
  if(kind!=='image'&&(!Number.isFinite(info.duration)||!info.duration||info.duration<.001)||
    kind!=='audio'&&(!info.width||!info.height))throw Error('本机无法识别该媒体，请尝试其他格式。')
  const media:LabMedia={key:'lab_'+crypto.randomUUID(),kind,hash,file:name.slice(0,256)}
  if(kind!=='audio'){media.width=info.width;media.height=info.height}
  if(kind!=='image')media.duration=Math.floor(info.duration!*1000)
  return {data,media}
}
export type LabFile=Awaited<ReturnType<typeof inspectLabFile>>
export async function saveMedia(work:Work,file:LabFile){
  const {media:m,data}=file
  if(await loadAsset(m.key))return readLabMedia(work,m)
  const base={id:m.key,seriesArchive:work.id,library:true,mimeType:data.type,filename:m.file,size:data.size,
    source:'uploaded',createdAt:Date.now()} as const
  const asset:Asset=m.kind==='image'?{...base,kind:m.kind,width:m.width!,height:m.height!}:
    m.kind==='video'?{...base,kind:m.kind,width:m.width!,height:m.height!,duration:m.duration!/1000,fps:0,hasAudio:false}:
      {...base,kind:m.kind,duration:m.duration!/1000}
  await saveLibraryAsset(asset,data)
  return data
}
export async function readLabMedia(w:Work,m:LabMedia){
  const asset=await loadAsset(m.key)
  if(!asset?.library||asset.id!==m.key||asset.seriesArchive!==w.id||asset.kind!==m.kind||asset.size>maxBytes)
    throw Error('本作品没有这份原件。')
  const data=await loadLibraryAssetBlob(m.key)
  if(!data?.size||data.size!==asset.size||await hashOf(data)!==m.hash)throw Error('文件丢失或内容不符，请检查工作区备份。')
  return data.slice(0,data.size,asset.mimeType)
}

/** Decode a single selected instant offscreen. Always release the decoder and object URL. */
async function videoFrame(url:string,ms:number){
  const video=document.createElement('video')
  video.muted=true
  video.preload='auto'
  try{
    await new Promise<void>((resolve,reject)=>{
      const fail=()=>{clearTimeout(timer);reject(Error('无法读取参考帧，请调整片段位置。'))}
      const pass=()=>{clearTimeout(timer);resolve()}
      const timer=setTimeout(fail,12000)
      video.onerror=fail
      video.onloadeddata=()=>{
        if(ms===0)return pass()
        video.onseeked=pass
        video.currentTime=ms/1000
      }
      video.src=url
    })
    return await createImageBitmap(video)
  }finally{video.removeAttribute('src');video.load()}
}
export async function cropFrame(blob:Blob,kind:'image'|'video',ms:number,box:Box=[0,0,1,1]){
  const url=URL.createObjectURL(blob)
  try{
    const image=kind==='video'?await videoFrame(url,ms):await createImageBitmap(blob)
    try{
      const [x,y,w,h]=box
      const width=image.width*w,height=image.height*h
      const factor=Math.min(1,1440/Math.max(width,height))
      const canvas=document.createElement('canvas')
      canvas.width=Math.max(1,Math.round(width*factor))
      canvas.height=Math.max(1,Math.round(height*factor))
      const ctx=canvas.getContext('2d')
      if(!ctx)throw Error('本机无法取帧。')
      ctx.drawImage(image,image.width*x,image.height*y,width,height,0,0,canvas.width,canvas.height)
      return await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error('参考图导出失败。')),'image/png'))
    }finally{image.close()}
  }finally{URL.revokeObjectURL(url)}
}
export async function labProjectResults(w:Work){
  const ids=new Set(w.episodes.map(e=>e.projectId).filter(Boolean))
  if(!ids.size)return []
  const projects=(await listProjects()).filter(p=>ids.has(p.id))
  const owners=new Set(projects.map(p=>p.id))
  return (await listProjectAssetMetadata(projects)).filter(a=>a.projectId&&owners.has(a.projectId)&&
    !a.library&&!a.seriesArchive&&a.source==='ai-generated'&&!!a.generation)
    .sort((a,b)=>b.createdAt-a.createdAt)
}
// Copy only generation facts, never credentials, provider configuration, prompts from other projects or arbitrary metadata.
function facts(g:GenerationRecord){
  const parameters=JSON.stringify({provider:g.provider,profile:g.profileId,adapter:g.adapter,style:g.style,
    width:g.generationWidth||g.requestedWidth,height:g.generationHeight||g.requestedHeight,
    seed:g.seed,quality:g.quality,ratio:g.aspectRatio,steps:g.steps,sampler:g.sampler,scheduler:g.scheduler,
    cfg:g.cfg,denoise:g.denoise,referenceCount:g.referenceCount,resolution:g.resolution,duration:g.duration,
    fps:g.fps,checkpoints:g.checkpoints,samplers:g.samplers?.map(s=>[s.seed,s.steps,s.sampler_name,s.scheduler,s.cfg,s.denoise])})
  return {model:g.model,run:g.runId,simulated:g.simulated,ms:g.elapsedMs,
    parameters:g.parametersUnknown?undefined:parameters}
}
export async function linkedLabResult(w:Work,assetId:string){
  const found=(await labProjectResults(w)).find(a=>a.id===assetId)
  const asset=found&&await loadAsset(found.id)
  if(!asset?.generation||asset.library||asset.projectId!==found?.projectId||asset.generation.runId!==found?.generation?.runId)
    throw Error('生成记录已变更，请重新核对。')
  const blob=await loadAssetBlob(asset.id)
  if(!blob)throw Error('生成结果原件不可用。')
  const file=await inspectLabFile(blob.slice(0,blob.size,asset.mimeType),asset.filename)
  return {file,record:{...facts(asset.generation),assetId,projectId:asset.projectId,media:file.media}}
}
export async function checkLabVersion(work:Work,info:SourceInfo|null){
  const [saved,source]=work.id===personalLabId?[await getPersonalLab(),null]:await Promise.all([getWork(work.id),sourceInfo(work.id)])
  if(saved.revision!==work.revision||(source?.version||0)!==(info?.version||0))
    throw Error('作品或原著有更新，请刷新后重新核对。')
  return saved
}
function imageChoice(){
  const {model,baseUrl,id,provider,adapter}=getImageConfig()
  return {model,id,identity:JSON.stringify([model,id,baseUrl,provider,adapter])}
}
export async function labRequest(w:Work,t:LabTrial,slot:number){
  if(!labAllowed(w,t,'model'))throw Error('请确认每份参考材料都允许发送给模型。')
  const refs=pinnedSources(w,t)
  const visual=refs.find(s=>s.media&&s.media.kind!=='audio')
  const file=visual?.media&&await readLabMedia(w,visual.media)
  const image=visual&&file?await cropFrame(file,visual.media!.kind==='video'?'video':'image',visual.frame||0,visual.box):undefined
  const cfg=imageChoice()
  if(!cfg.model)throw Error('请先在设置中选择生图模型。')
  return {slot,work:w.id,revision:w.revision,trial:t.id,prompt:labPrompt(t,slot,refs),image,
    referenceHash:image?await hashOf(image):undefined,model:cfg.model,profileId:cfg.id,configHash:await hashOf(cfg.identity)}
}
export type LabRequest=Awaited<ReturnType<typeof labRequest>>
export async function shootLabImage(w:Work,info:SourceInfo|null,t:LabTrial,request:LabRequest,signal:AbortSignal){
  const {generateImage}=await import('../ai/image')
  const saved=await checkLabVersion(w,info)
  const trial=saved.lab?.find(r=>r.type==='trial'&&r.id===request.trial)
  if(!trial||trial.type!=='trial'||trial.id!==t.id||request.work!==w.id||request.revision!==w.revision||
    !labAllowed(saved,trial,'model')||labPrompt(trial,request.slot,pinnedSources(saved,trial))!==request.prompt||
    await hashOf(imageChoice().identity)!==request.configHash)throw Error('作品、授权或模型已变更，请重新预览。')
  signal.throwIfAborted()
  const output=await generateImage({prompt:request.prompt,style:'anime',width:1280,height:720,aspectRatio:'16:9',n:1,
    imageProfileId:request.profileId,seed:t.seed,referenceImages:request.image?[request.image]:undefined,signal})
  const g=output.generation
  if(!g)throw Error('模型返回了图片，但没有输入记录，不能作为可比实验。')
  const file=await inspectLabFile(output.blob.slice(0,output.blob.size,output.mimeType),'试拍-'+(request.slot+1))
  const details=facts(g)
  const comparable=details.parameters&&g.userPrompt===request.prompt&&g.seed===t.seed&&g.referenceCount===(request.image?1:0)
  const parameters=comparable?JSON.stringify({configHash:request.configHash,params:JSON.parse(details.parameters!)}):undefined
  const row:LabResult={type:'result',mode:'generated',id:crypto.randomUUID(),trial:t.id,at:Date.now(),slot:request.slot,
    ...details,parameters,media:file.media,prompt:g.prompt||request.prompt,referenceHash:request.referenceHash,
    note:!parameters?'部分输入或实际参数无法核实，供人工复核。':'来自本次试拍'}
  return {row,file}
}
