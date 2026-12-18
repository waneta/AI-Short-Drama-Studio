import type {Work} from './types'
import type {ScreenRelease,ScreenClip} from './screenReleases'
import type {ProductionTrace} from './productionTrace'

export const supplementKinds={
  legacyPrompt:'旧稿或旧提示词',
  externalMedia:'外部素材出处',
  instructionTime:'旧版指令时长',
  receipt:'补充任务回执',
} as const

export interface ProductionSupplement {
  id:string;version:number;at:number;status:'recorded'|'withdrawn'
  releaseId:string;clipId:string;assetId:string
  kind:keyof typeof supplementKinds
  source:string;note:string;reason:string
  fileSha256?:string
  duration?:number
  receipt?:string
}

const text=(v:unknown,max:number):v is string=>typeof v==='string'&&v.trim()===v&&v.length<=max&&!v.includes('\0')
const needed=(v:unknown,max:number)=>text(v,max)&&v!==''

export function latestSupplements(work:Work,releaseId?:string,clipId?:string){
  const latest=new Map<string,ProductionSupplement>()
  for(const row of work.productionSupplements||[])latest.set(row.id,row)
  return [...latest.values()].reverse().filter(row=>(releaseId===undefined||row.releaseId===releaseId)&&
    (clipId===undefined||row.clipId===clipId))
}

export function validateProductionSupplements(prior:Work,next:Work){
  const previous=prior.productionSupplements||[],items=next.productionSupplements===undefined?[]:next.productionSupplements
  if(!Array.isArray(items)||items.length<previous.length||items.length>previous.length+1||
    previous.some((row,i)=>JSON.stringify(row)!==JSON.stringify(items[i])))
    throw Error('补充证据只能追加或留痕撤回。')
  if(items.length===previous.length)return
  const note=items[previous.length]
  const old=latestSupplements(prior).find(row=>row.id===note?.id)
  const release=prior.screenReleases?.find(row=>row.id===note?.releaseId)
  const clip=release?.clips.find(row=>row.id===note.clipId)
  if(!note||!release||release.workId!==prior.id||!clip||note.assetId!==clip.assetId||
    typeof note.id!=='string'||!/^[\w-]{1,80}$/.test(note.id)||
    !Number.isSafeInteger(note.at)||note.at<=0||note.at>8640000000000000||
    !['recorded','withdrawn'].includes(note.status)||note.version!==(old?.version??0)+1||
    !Object.hasOwn(supplementKinds,note.kind)||!needed(note.source,200)||!needed(note.note,800)||
    !text(note.reason,300)||note.fileSha256!==undefined&&!/^[a-f0-9]{64}$/.test(note.fileSha256))
    throw Error('请核对锁定清单、片段、出处与补充内容。')
  if(note.kind==='instructionTime'?typeof note.duration!=='number'||!Number.isFinite(note.duration)||note.duration<=0:
    note.duration!==undefined)throw Error('请填写旧版指令中可核实的时长。')
  if(note.kind==='receipt'?!needed(note.receipt,180):note.receipt!==undefined)
    throw Error('请填写可核对的回执编号。')
  if(old){
    const fixed=(row:ProductionSupplement)=>[row.releaseId,row.clipId,row.assetId,row.kind,row.source,row.note,
      row.fileSha256,row.duration,row.receipt]
    if(old.status!=='recorded'||note.status!=='withdrawn'||!note.reason||note.at<old.at||
      JSON.stringify(fixed(old))!==JSON.stringify(fixed(note)))
      throw Error('撤回时需保留已登记的原片段、原出处与原因。')
  }else if(note.status!=='recorded')throw Error('请先登记待补证据。')
}

export function appendProductionSupplement(work:Work,note:ProductionSupplement){
  const next={...work,productionSupplements:[...work.productionSupplements||[],note]}
  validateProductionSupplements(work,next)
  return next
}

export function traceCoverage(release:ScreenRelease){
  const complete=(clip:ScreenClip)=>!clip.unknown&&!clip.truncated&&!!clip.runId&&
    clip.records.some(row=>row.assetId===clip.assetId&&row.runId===clip.runId&&row.versionId===clip.versionId)
  return {total:release.clips.length,complete:release.clips.filter(complete).length}
}

export interface RedoCandidate {
  id:string;projectId:string;episodeId:string;order:number;nodeId:string;assetId:string
  task:string;version:string;kind:'image'|'video';model:string
}
export function redoCandidates(work:Work,trace:ProductionTrace):RedoCandidate[]{
  const episodes=new Map(work.episodes.map(row=>[row.id,row]))
  const items=new Map<string,RedoCandidate>()
  function add(item:Omit<RedoCandidate,'id'>){
    const episode=episodes.get(item.episodeId)
    if(!episode||episode.projectId!==item.projectId||!item.nodeId||!item.task||!item.version||!item.assetId)return
    const id=JSON.stringify([item.projectId,item.task,item.version])
    if(!items.has(id))items.set(id,{...item,id})
  }
  for(const image of trace.outputs)if(!image.simulated&&!image.cleaned){
    add({projectId:image.input.projectId,episodeId:image.episodeId,order:image.order,nodeId:image.nodeId,
      assetId:image.assetId,task:image.runId,version:image.versionId,kind:'image',model:image.model})
  }
  for(const item of trace.videos)if(!item.record.simulated&&item.record.nodeId){
    const r=item.record
    add({projectId:item.projectId,episodeId:item.episodeId,order:item.order,nodeId:item.record.nodeId,
      assetId:r.assetId,task:r.taskId||r.runId,version:r.versionId,kind:'video',model:r.model})
  }
  return [...items.values()].sort((a,b)=>a.order-b.order||a.id.localeCompare(b.id))
}

export interface RedoPreview {
  workId:string;revision:number;sourceVersion:number;items:RedoCandidate[]
  upperEstimateMinor:number;budgetMinor:number
}
export function previewProductionRedo(work:Work,sourceVersion:number,candidates:RedoCandidate[],selected:string[],
  price:Partial<Record<RedoCandidate['kind'],number>>,budgetMinor:number):RedoPreview{
  if(!selected.length||new Set(selected).size!==selected.length||!Number.isSafeInteger(budgetMinor)||budgetMinor<0||
    !Number.isSafeInteger(sourceVersion)||sourceVersion<0)
    throw Error('请勾选要复做的镜头并填写预算。')
  const allowed=new Map(candidates.map(row=>[row.id,row]))
  const items=selected.map(id=>{
    const item=allowed.get(id),episode=work.episodes.find(e=>e.id===item?.episodeId)
    if(!item||!episode||episode.projectId!==item.projectId)throw Error('所选镜头的归属已变化，请重新预览。')
    return item
  })
  // Several historical outputs can point to the same current generation
  // node. Submit a node once and require the author to pick its reference.
  if(new Set(items.map(row=>JSON.stringify([row.projectId,row.nodeId]))).size!==items.length)
    throw Error('同一画布节点只复做一次，请选定要参照的历史结果。')
  const upperEstimateMinor=items.reduce((sum,row)=>{
    const cost=price[row.kind]
    if(typeof cost!=='number'||!Number.isSafeInteger(cost)||cost<0)throw Error('请填写所选类型的单次费用估算。')
    return sum+cost
  },0)
  if(!Number.isSafeInteger(upperEstimateMinor)||upperEstimateMinor>budgetMinor)throw Error('选中镜头的估算费用超过预算。')
  return {workId:work.id,revision:work.revision,sourceVersion,items,upperEstimateMinor,budgetMinor}
}

export async function submitReviewedRedo<T>(preview:RedoPreview,revision:()=>Promise<{workId:string;revision:number;sourceVersion:number}>,
  send:(item:RedoCandidate,index:number)=>Promise<T>){
  const accepted:T[]=[]
  for(const [index,item] of preview.items.entries()){
    try{
      const current=await revision()
      if(current.workId!==preview.workId||current.revision!==preview.revision||current.sourceVersion!==preview.sourceVersion)
        throw Error('作品或原著已变更，剩余镜头需要重新预览。')
      accepted.push(await send(item,index))
    }
    catch(error){
      throw Object.assign(Error(error instanceof Error?error.message:'提交结果未知，请用同一份预览核对'),{accepted})
    }
  }
  return accepted
}
