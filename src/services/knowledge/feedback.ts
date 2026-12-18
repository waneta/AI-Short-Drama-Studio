import {timecode} from './lab'
import type {Work} from './types'
import type {ScreenRelease} from './screenReleases'

export interface AudienceNote {
  id:string;version:number;at:number;status:'live'|'withdrawn'
  releaseId:string;start:number;end:number;sample:number;retained:number;channel:string
  note:string;reason:string
  imported?:FeedbackOrigin
}
interface FeedbackOrigin {
  platform:string
  batch:string
  definition:string
  releaseVersion:number
  finalAssetId:string
  finalVersionId?:string
}
const sourceKey=(n:AudienceNote)=>JSON.stringify([n.imported?.platform,n.releaseId,n.start,n.end,n.imported?.batch])
const originID=(s:unknown)=>typeof s==='string'&&/^[a-zA-Z0-9][\w.-]{0,79}$/.test(s)

export function latestFeedback(w:Work) {
  const rows=new Map<string,AudienceNote>()
  for(const r of w.feedback||[])rows.set(r.id,r)
  return [...rows.values()].reverse()
}
export function affectedClips(release:ScreenRelease,row:{start:number;end:number}){
  return release.clips.filter(c=>c.start<row.end&&c.end>row.start)
}
const valid=(value:unknown,n:number)=>typeof value==='string'&&value.trim()===value&&value.length<=n&&!value.includes('\0')
export function validateFeedback(old:Work,w:Work){
  const rows=w.feedback||[],before=old.feedback||[]
  if(!Array.isArray(rows)||rows.length<before.length||
    before.some((r,i)=>JSON.stringify(r)!==JSON.stringify(rows[i])))throw Error('发布反馈只能追加，不能改写原记录。')
  const added=rows.slice(before.length)
  if(added.length>250||added.length>1&&added.some(row=>!row?.imported))
    throw Error('批量导入仅接受同一文件内最多 250 条有来源的记录。')
  const latest=new Map(latestFeedback(old).map(row=>[row.id,row]))
  const imported=new Map([...latest.values()].filter(row=>row.imported).map(row=>[sourceKey(row),row.id]))
  for(const note of added){
    validateFeedbackRevision(old,note,latest.get(note?.id),imported)
    latest.set(note.id,note)
    if(note.imported)imported.set(sourceKey(note),note.id)
  }
}
function validateFeedbackRevision(old:Work,note:AudienceNote,prior:AudienceNote|undefined,imported:Map<string,string>){
  const release=old.screenReleases?.find(r=>r.id===note?.releaseId)
  if(!note||typeof note.id!=='string'||!/^[-\w]{1,100}$/.test(note.id)||!Number.isSafeInteger(note.at)||note.at<=0||
    !release||prior&&prior.releaseId!==note.releaseId||prior?.status==='withdrawn'||note.version!==(prior?.version||0)+1||
    !['live','withdrawn'].includes(note.status)||note.status==='withdrawn'&&!prior||
    !valid(note.reason,300)||prior&&!note.reason)throw Error('请核对发布版本、记录状态及更正原因。')
  if(![note.start,note.end].every(Number.isFinite)||note.start<0||note.start>=note.end||note.end>release.duration||
    !affectedClips(release,note).length)throw Error('请选择成片内有效的时间段。')
  if(![note.sample,note.retained].every(Number.isSafeInteger)||note.sample<=0||note.retained<0||note.retained>note.sample||
    !valid(note.channel,100)||!note.channel||!valid(note.note,600))throw Error('请填写样本来源和有效的观看人数，留存人数不能超过样本。')
  if(note.imported){
    const origin=note.imported
    const existing=imported.get(sourceKey(note))
    if(!originID(origin.platform)||!originID(origin.batch)||!valid(origin.definition,160)||!origin.definition||
      origin.releaseVersion!==release.version||origin.finalAssetId!==release.finalAssetId||origin.finalVersionId!==release.finalVersionId||
      existing!==undefined&&existing!==note.id||
      prior&&(!prior.imported||sourceKey(prior)!==sourceKey(note)||prior.imported.definition!==origin.definition))
      throw Error('批次、样本口径或锁定成片版本不一致。')
  }else if(prior?.imported)throw Error('导入样本须保留平台和批次。')
  if(note.status==='withdrawn'&&prior&&(['start','end','channel','sample','retained','note'] as const).some(k=>note[k]!==prior[k]))
    throw Error('撤回时请保留原始样本。')
}
export function feedbackAppend(w:Work,row:AudienceNote){
  const next={...w,feedback:[...w.feedback||[],row]}
  validateFeedback(w,next)
  return next
}
export function planFeedbackImport(work:Work,input:unknown,now=Date.now()){
  const packet=input as {format?:number;rows?:Array<Partial<AudienceNote>>}
  if(packet?.format!==1||!Array.isArray(packet.rows)||!packet.rows.length||packet.rows.length>250)
    throw Error('请选择格式为 1、包含 1 至 250 条记录的 JSON 文件。')
  let working=work
  let duplicates=0
  const changes:AudienceNote[]=[]
  for(const candidate of packet.rows){
    if(!candidate||!candidate.imported||Object.hasOwn(candidate,'id'))
      throw Error('导入文件须提供平台、批次、口径和发布版本。')
    const row=candidate as AudienceNote
    const prior=(working.feedback||[]).filter(n=>n.imported&&sourceKey(n)===sourceKey(row))
    const exact=prior.find(n=>n.version===row.version)
    const {releaseId,start,end,sample,retained,note,reason,version,status}=row
    const {platform,batch,definition,releaseVersion,finalAssetId,finalVersionId}=candidate.imported
    const clean:AudienceNote={id:prior.at(-1)?.id||crypto.randomUUID(),version,status,releaseId,start,end,sample,
      retained,at:now,channel:platform,note,reason,
      imported:{platform,batch,definition,releaseVersion,finalAssetId,...finalVersionId===undefined?{}:{finalVersionId}}}
    if(exact){
      const values=(n:AudienceNote)=>[n.status,n.sample,n.retained,n.note,n.reason,n.imported?.definition,n.imported?.releaseVersion,
        n.imported?.finalAssetId,n.imported?.finalVersionId]
      if(JSON.stringify(values(exact))!==JSON.stringify(values(clean)))throw Error('已有同一批次和版本，内容不同。')
      duplicates++
      continue
    }
    working=feedbackAppend(working,clean)
    changes.push(clean)
  }
  return {work:working,baseRevision:work.revision,changes,duplicates}
}
export function findScenes(w:Work,text:string,onlyRelease=''){
  const terms=text.normalize('NFKC').toLowerCase().trim().split(/\s+/).map(t=>({t,ms:timecode(t)}))
  const notes=latestFeedback(w).filter(n=>n.status==='live')
  return (w.screenReleases||[]).slice().reverse().filter(r=>!onlyRelease||r.id===onlyRelease).flatMap(r=>{
    const local=notes.filter(n=>n.releaseId===r.id)
    return r.clips.flatMap(c=>{
      const attached=local.filter(n=>n.start<c.end&&n.end>c.start)
      const corpus=[r.title,'第'+r.order+'集','v'+r.version,c.label,c.shotId,c.model,...c.inputs.flatMap(i=>[i.title,i.text]),
        ...attached.flatMap(a=>[a.note,a.channel])].join(' ').normalize('NFKC').toLowerCase()
      return terms.every(({t,ms})=>ms===undefined?corpus.includes(t):c.start<=ms/1000&&ms/1000<c.end)?[{release:r,clip:c,notes:attached}]:[]
    })
  })
}
