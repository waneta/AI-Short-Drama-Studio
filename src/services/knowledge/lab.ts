import type {Work} from './types'
import type {WorkMemory} from './memoryTypes'

export const personalLabId='mesa-personal-lab-v1'
export type LabRight = 'make'|'model'|'publish'
export const labUses:Record<LabRight,string>={make:'用于制作',model:'发送给模型',publish:'用于发布'}
export const purposes=['表演','运镜','构图','色彩','服饰','对白','声音','节奏','其他'] as const
export interface LabMedia {
  key:string; kind:'image'|'audio'|'video'; file:string; hash:string
  duration?:number; width?:number; height?:number
}
export type Box=[number,number,number,number]
export type LabSource={
  type:'source';id:string;version:number;at:number;title:string;origin:string;purpose:string
  note:string;noteHash:string;rights:LabRight[];copied?:{id:string;version:number;noteHash:string};media?:LabMedia;box?:Box;range?:[number,number];frame?:number
}
export type LabTrial={
  type:'trial';id:string;at:number;name:string;revision:number
  refs:{id:string;version:number}[];common:string;variants:string[];seed:number
}
export type LabResult={
  type:'result';id:string;at:number;trial:string;slot:number;mode:'manual'|'linked'|'generated'|'failure'
  media?:LabMedia;note:string;model?:string;parameters?:string;ms?:number;run?:string
  projectId?:string;assetId?:string;simulated?:boolean;prompt?:string;referenceHash?:string
}
export type LabReview={
  type:'review';id:string;at:number;trial:string;winner:number;results:string[];reasons:string[]
  prices:(number|null)[];scope:string
}
export type LabEntry=LabSource|LabTrial|LabResult|LabReview
export function history<T extends LabEntry['type']>(work:Work,type:T){
  return (work.lab||[]).filter((row):row is Extract<LabEntry,{type:T}>=>row.type===type)
}
export function labSources(work:Work){
  return [...new Map(history(work,'source').map(row=>[row.id,row])).values()].reverse()
}
/** Accept m:ss, h:mm:ss and a fractional suffix. The end of an annotated interval is exclusive. */
export function timecode(query:string){
  const match=/^(?:(\d+):)?(\d+):([0-5]\d)(?:\.(\d{1,3}))?$/.exec(query)
  if(!match)return
  return ((Number(match[1]||0)*60+Number(match[2]))*60+Number(match[3]))*1000+Number((match[4]||'').padEnd(3,'0'))
}
export function labFind(work:Work,query:string,kind=''){
  const normalize=(text:string)=>text.normalize('NFKC').toLowerCase()
  const words=normalize(query.trim()).split(/\s+/).map(value=>({value,ms:timecode(value)}))
  return labSources(work).filter(s=>{
    if(kind&&kind!==(s.media?.kind||'note'))return false
    const key=normalize([s.title,s.purpose,s.origin,s.note,s.media?.file,s.range?.map(clock).join(' ')].join(' '))
    return words.every(({value,ms})=>key.includes(value)||ms!==undefined&&s.range&&s.range[0]<=ms&&ms<s.range[1])
  })
}
export function clock(ms:number){
  return Math.floor(ms/60000)+':'+(Math.floor(ms/1000)%60).toString().padStart(2,'0')+'.'+(ms%1000).toString().padStart(3,'0')
}
export function referencedBy(w:Work,sourceId:string){
  return history(w,'trial').flatMap(trial=>{
    const pin=trial.refs.find(ref=>ref.id===sourceId)
    return pin?[{trial,version:pin.version,review:latestReview(w,trial)}]:[]
  }).reverse()
}
export function pinnedSources(w:Work,t:LabTrial){
  const versions=history(w,'source')
  return t.refs.map(ref=>versions.find(x=>x.id===ref.id&&x.version===ref.version)!)
}
export function labAllowed(w:Work,t:LabTrial,permission:LabRight='make'){
  const sources=labSources(w)
  return t.refs.every(r=>sources.some(s=>s.id===r.id&&s.version===r.version&&s.rights.includes('make')&&s.rights.includes(permission)))
}
export function latestResults(w:Work,t:LabTrial){
  const entries=history(w,'result').filter(r=>r.trial===t.id)
  const slots=new Map(entries.map(r=>[r.slot,r]))
  return t.variants.map((_,i)=>slots.get(i))
}
export function latestReview(w:Work,t:LabTrial){
  const results=latestResults(w,t)
  const review=history(w,'review').filter(r=>r.trial===t.id).at(-1)
  if(review&&results.every((r,i)=>r?.id===review.results[i]))return review
}
export function labPrompt(t:LabTrial,index:number,sources:LabSource[]){
  return t.common+'\n表演或画面变化：'+t.variants[index]+'\n素材观察（只供参考）：'+
    sources.map((s,i)=>'\n'+(i+1)+'. '+s.purpose+' · '+s.note).join('')
}
export function comparison(w:Work,t:LabTrial){
  const results=latestResults(w,t)
  if(!labAllowed(w,t,'model'))return '素材已更新或缺少模型授权'
  if(results.some(r=>!r))return '请先完成每一版试拍'
  const rows=results as LabResult[]
  if(rows.some(r=>r.mode!=='generated'||!r.run||!r.model||!r.parameters||r.simulated!==false))
    return '手动、模拟、失败、外部或参数不全的记录只可人工评选'
  if(new Set(rows.map(r=>r.run)).size!==rows.length||
    new Set(rows.map(r=>JSON.stringify([r.model,r.parameters,r.referenceHash,r.media?.width,r.media?.height]))).size!==1)
    return '任务重复，或模型、参数、尺寸、参考帧有差异'
  return ''
}
export function labMemoryAvailable(w:Work,id:string){
  if(!id.startsWith('lab_'))return true
  const review=history(w,'review').find(r=>'lab_'+r.id===id)
  const trial=review&&history(w,'trial').find(t=>t.id===review.trial)
  return !!trial&&review.winner>=0&&latestReview(w,trial)?.id===review.id&&!comparison(w,trial)
}
export function trialMemory(w:Work,t:LabTrial,text:string):WorkMemory{
  const review=latestReview(w,t)
  if(!review||!labMemoryAvailable(w,'lab_'+review.id))throw Error('请先确认条件一致的试拍结果。')
  const id='lab_'+review.id
  const count=history(w,'review').filter(r=>r.trial===t.id).length
  const evidence='试拍「'+t.name+'」第 '+count+' 次评价 · '+t.variants.length+' 版 · 采用 '+String.fromCharCode(65+review.winner)+' · '+review.scope
  return {id,kind:'experience',status:'draft',version:1,text:text.trim(),branch:'主线',start:0,reveal:0,evidence,createdAt:Date.now()}
}
const text=(s:unknown,n:number,blank=false)=>typeof s==='string'&&(blank||!!s.trim())&&s.length<=n&&!s.includes('\0')
const id=(s:unknown)=>typeof s==='string'&&/^[\w-]{1,120}$/.test(s)
const digest=(s:unknown)=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s)
const int=(v:unknown,max=Number.MAX_SAFE_INTEGER)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=max
const fields=(obj:object,names:string)=>!!obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).every(k=>names.split(' ').includes(k))
// JSONB does not retain object key order.
function same(a:unknown,b:unknown):boolean{
  if(a===b)return true
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false
  return Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>Object.hasOwn(b,k)&&same(a[k as keyof typeof a],b[k as keyof typeof b]))
}
function validateMedia(m:LabMedia){
  if(!fields(m,'kind key file hash duration width height')||!id(m.key)||!m.key.startsWith('lab_')||
    !digest(m.hash)||!text(m.file,256)||!['image','audio','video'].includes(m.kind)||
    m.kind!=='image'&&(!int(m.duration)||!m.duration)||
    m.kind!=='audio'&&(!int(m.width)||!int(m.height)||!m.width||!m.height))
    throw Error('素材文件信息不完整。')
}
function validateSource(w:Work,s:LabSource){
  const prior=labSources(w).find(r=>r.id===s.id)
  if(!fields(s,'type id at version title note noteHash purpose origin rights copied media range box frame')||
    s.version!==(prior?.version||0)+1||!text(s.title,120)||!text(s.origin,256)||!text(s.note,4000)||
    !purposes.some(k=>s.purpose===k)||!digest(s.noteHash)||!Array.isArray(s.rights)||
    new Set(s.rights).size!==s.rights.length||s.rights.some(r=>!Object.hasOwn(labUses,r)))
    throw Error('请检查灵感版本、标题、来源、用途和观察记录。')
  if(s.copied&&(!fields(s.copied,'id version noteHash')||!id(s.copied.id)||!int(s.copied.version)||
    !s.copied.version||!digest(s.copied.noteHash)||!prior&&(s.copied.noteHash!==s.noteHash||s.rights.length))||
    prior&&!same(prior.copied,s.copied))throw Error('灵感副本需保留原始出处，首次加入仅供查阅。')
  const m=s.media
  if(m)validateMedia(m)
  if(prior&&!same(prior.media,m))throw Error('原件不能被替换，请另存灵感。')
  if(m&&m.kind!=='image'){
    if(!Array.isArray(s.range)||s.range.length!==2||!s.range.every(n=>int(n,m.duration))||s.range[1]<=s.range[0])
      throw Error('时间段须在素材时长内，结束应晚于开始。')
    if(m.kind==='video'&&(!int(s.frame)||s.frame! < s.range[0]||s.frame! >= s.range[1]))
      throw Error('参考帧必须位于片段内。')
  }else if(s.range)throw Error('只有音视频可以标注时间段。')
  if(m?.kind!=='video'&&s.frame!==undefined)throw Error('仅视频支持参考帧。')
  if(s.box){
    if(!Array.isArray(s.box))throw Error('图片区域格式错误。')
    const [x,y,w,h]=s.box
    if(!m||m.kind==='audio'||s.box.length!==4||
      !s.box.every(n=>Number.isFinite(n)&&n>=0&&n<=1)||!w||!h||x+w>1.0000001||y+h>1.0000001)
      throw Error('图片区域超出画面。')
  }
}
function validateResult(w:Work,t:LabTrial,row:LabResult){
  if(!fields(row,'type id at trial slot mode media note model parameters ms run projectId assetId simulated prompt referenceHash')||
    !int(row.slot,t.variants.length-1)||!['manual','linked','generated','failure'].includes(row.mode)||!text(row.note,1500,!!row.media)||
    (row.ms!==undefined&&!int(row.ms))||(row.run!==undefined&&!text(row.run,200))||(row.model!==undefined&&!text(row.model,200))||
    (row.parameters!==undefined&&!text(row.parameters,3000))||(row.prompt!==undefined&&!text(row.prompt,24000))||
    (row.referenceHash!==undefined&&!digest(row.referenceHash))||(row.simulated!==undefined&&typeof row.simulated!=='boolean'))
    throw Error('请核对试拍结果、版本和耗时。')
  if(row.media)validateMedia(row.media)
  if(row.mode==='linked'){
    if(!row.media||!row.projectId||!w.episodes.some(e=>e.projectId===row.projectId)||!id(row.assetId))
      throw Error('只能关联本作品分集中的生成结果。')
  }else if(row.projectId||row.assetId)throw Error('结果来源无效。')
  if(row.mode==='generated'){
    const refs=pinnedSources(w,t)
    if(!labAllowed(w,t,'model')||row.media?.kind!=='image'||!row.model||!row.prompt||
      (refs.some(s=>s.media&&s.media.kind!=='audio')!==!!row.referenceHash))
      throw Error('本次试拍缺少授权、参数或参考图证据。')
  }
}

/** Apply in the revision-checked transaction. No overwriting prior sources, runs or decisions. */
export function validateLabAppend(previous:Work,next:Work){
  const old=previous.lab||[],rows=next.lab===undefined?[]:next.lab
  if(previous.id!==next.id||!Array.isArray(rows)||rows.length<old.length||rows.length>old.length+1||
    old.some((row,i)=>!same(row,rows[i])))throw Error('不能覆盖历史灵感、试拍或评价，请刷新并追加新版本。')
  const memory=(next.memories?.length||0)>(previous.memories?.length||0)?next.memories?.at(-1):undefined
  if(memory?.id.startsWith('lab_')&&memory.status!=='archived'&&
    (memory.kind!=='experience'||!labMemoryAvailable(previous,memory.id)||rows.length!==old.length))
    throw Error('试拍经验已过期，或未核对可比条件。请回到灵感与试拍复查。')
  if(rows.length===old.length)return
  const e=rows[old.length]
  if(!e||!id(e.id)||!int(e.at,8640000000000000)||e.at===0||
    old.some(r=>r.id===e.id&&(r.type!=='source'||e.type!=='source')))
    throw Error('试拍记录编号或时间无效。')
  if(previous.id===personalLabId&&(e.type!=='source'||!Array.isArray(e.rights)||e.rights.length||e.copied))
    throw Error('个人灵感夹只供收藏，请先复制到具体作品并确认用途。')
  if(e.type==='source')return validateSource(previous,e)
  if(e.type==='trial'){
    if(!fields(e,'type id at name revision refs common variants seed')||!text(e.name,120)||e.revision!==previous.revision||
      !int(e.seed,2147483647)||!text(e.common,2000)||!Array.isArray(e.variants)||e.variants.length<2||e.variants.length>4||
      !e.variants.every(v=>text(v,500))||new Set(e.variants.map(s=>s.trim())).size!==e.variants.length||
      !Array.isArray(e.refs)||e.refs.length<1||e.refs.length>3||
      !e.refs.every(r=>fields(r,'id version')&&id(r.id)&&int(r.version))||new Set(e.refs.map(r=>r.id)).size!==e.refs.length)
      throw Error('请提供共同输入、2 至 4 个不同方案，最多引用 3 份灵感。')
    if(!labAllowed(previous,e))throw Error('素材未授权用于制作，或版本已改变。')
    if(pinnedSources(previous,e).filter(r=>r.media&&r.media.kind!=='audio').length>1)
      throw Error('每组试拍可固定一张图片或视频帧，其余参考可选笔记或声音。')
    return
  }
  const trial=history(previous,'trial').find(t=>t.id===e.trial)
  if(!trial||!labAllowed(previous,trial))throw Error('试拍素材已变更或撤权，请重新选择。')
  if(e.type==='result')return validateResult(previous,trial,e)
  if(e.type!=='review'||!fields(e,'type id at trial winner results prices reasons scope')||!text(e.scope,140)||
    !Number.isSafeInteger(e.winner)||e.winner< -1||e.winner>=trial.variants.length||
    ![e.results,e.prices,e.reasons].every(items=>Array.isArray(items)&&items.length===trial.variants.length)||
    !e.reasons.every(s=>text(s,600))||!e.prices.every(p=>p===null||Number.isFinite(p)&&p>=0)||
    !latestResults(previous,trial).every((r,i)=>!!r&&e.results[i]===r.id&&(e.winner!==i||r.mode!=='failure')))
    throw Error('请完成每个版本、填写对应评价与适用范围，再选择可用版本。')
}
export function labAppend(w:Work,row:LabEntry):Work{
  const next={...w,lab:[...w.lab||[],row]}
  validateLabAppend(w,next)
  return next
}
