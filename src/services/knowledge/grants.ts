import type {Work} from './types'
import type {WorkMemory} from './memoryTypes'
import {latestMemories} from './workMemories'
import {labMemoryAvailable} from './lab'

// Only the local author can grant. A named IP is not a wildcard: each
// recipient must be selected and explicitly opt into the pinned version.
interface Stamp {id:string;at:number}
export type Offer=Stamp&{kind:'offer';targetId:string;memoryId:string;version:number;ip?:string;expires?:number}
export type Grant=Offer|Stamp&{kind:'revoke';offer:string}
export type Receipt=Stamp&{sourceId:string;offer:string;decision:'accept'|'decline'|'stop';reason:string}
export interface Invitation {
  sourceId:string;source:string;id:string;ip?:string;expires?:number;kind:WorkMemory['kind'];text:string;version:number
  branch:string;start:number;end?:number;reveal:number;receipt?:Receipt
}
const validId=(v:unknown):v is string=>typeof v==='string'&&/^[\w-]{1,128}$/.test(v)
const text=(s:unknown,max:number)=>typeof s==='string'&&s.trim()===s&&!!s&&s.length<=max&&!s.includes('\0')
const validDate=(v:number)=>Number.isSafeInteger(v)&&v>0&&v<8640000000000000
export function shareable(w:Work,m:WorkMemory){
  return m.status==='confirmed'&&['experience','preference','rule'].includes(m.kind)&&!m.entityId&&
    !w.memoryBranches?.some(b=>b.name===m.branch)&&labMemoryAvailable(w,m.id)
}
export function offers(w:Work){
  return (w.grants||[]).filter((g):g is Offer=>g.kind==='offer')
}
export function reasonUnavailable(w:Work,g:Offer,now=Date.now()){
  if(w.grants?.some(r=>r.kind==='revoke'&&r.offer===g.id))return '已撤回'
  if(g.expires!==undefined&&now>=g.expires)return '已到期'
  const m=latestMemories(w).find(row=>row.id===g.memoryId)
  if(!m||m.version!==g.version||!shareable(w,m))return '原版本已变化或停用'
  return ''
}
export function invitations(target:Work,source:Work,now=Date.now()):Invitation[]{
  if(source.id===target.id)return []
  const result:Invitation[]=[]
  for(const g of offers(source)){
    if(g.targetId!==target.id||reasonUnavailable(source,g,now))continue
    const m=source.memories!.find(m=>m.id===g.memoryId&&m.version===g.version)!
    const receipt=target.receipts?.slice().reverse().find(d=>d.sourceId===source.id&&d.offer===g.id)
    result.push({source:source.title,sourceId:source.id,id:g.id,ip:g.ip,expires:g.expires,
      text:m.text,kind:m.kind,version:m.version,branch:m.branch,start:m.start,end:m.end,reveal:m.reveal,receipt})
  }
  return result
}
export function sharedKey(row:Invitation){
  return 'shared:'+row.sourceId+':'+row.id+':'+row.receipt?.id
}
function appended<T extends Stamp>(before:T[]=[],after:T[]=[]):T|undefined{
  if(!Array.isArray(after)||after.length<before.length||after.length>before.length+1||
    before.some((r,i)=>JSON.stringify(after[i])!==JSON.stringify(r)))throw Error('授权与决定只能逐条追加，历史已保留。')
  if(after.length===before.length)return
  const item=after[before.length]
  if(!item||!validId(item.id)||!validDate(item.at)||before.some(r=>r.id===item.id))throw Error('授权编号或时间无效。')
  return item
}
export function validateGrants(old:Work,w:Work,counterpart?:Work){
  const g=appended(old.grants,w.grants),r=appended(old.receipts,w.receipts)
  if(!g&&!r)return
  if(g&&r)throw Error('请逐项确认授权。')
  if(g?.kind==='offer'){
    const m=latestMemories(old).find(m=>m.id===g.memoryId)
    if(!validId(g.targetId)||g.targetId===w.id||g.targetId!==counterpart?.id||
      !m||!shareable(old,m)||m.version!==g.version||reasonUnavailable(w,g)||
      g.ip!==undefined&&!text(g.ip,80)||m.kind==='rule'&&!g.ip||
      g.expires!==undefined&&(!validDate(g.expires)||g.expires<=Date.now())||
      offers(old).some(x=>x.targetId===g.targetId&&x.memoryId===g.memoryId&&!reasonUnavailable(old,x)))
      throw Error('请核对已采用的原记忆、目标作品、IP、重复授权与到期时间。')
  }else if(g){
    if(g.kind!=='revoke'||!offers(old).some(x=>x.id===g.offer)||
      old.grants?.some(d=>d.kind==='revoke'&&d.offer===g.offer))throw Error('请选择尚未撤回的授权。')
  }else if(r){
    const active=counterpart&&counterpart.id===r.sourceId&&invitations(old,counterpart).find(o=>o.id===r.offer)
    if(!active||!text(r.reason,300)||!['accept','decline','stop'].includes(r.decision)||
      (r.decision==='stop')!==(active.receipt?.decision==='accept')||r.decision===active.receipt?.decision)
      throw Error('授权已变化，请重新检查来源、决定与理由。')
  }
}
export function counterpartId(old:Work,w:Work){
  const g=w.grants?.[old.grants?.length||0]
  return g?.kind==='offer'?g.targetId:w.receipts?.[old.receipts?.length||0]?.sourceId
}
