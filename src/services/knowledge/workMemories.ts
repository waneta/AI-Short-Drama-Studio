import {memoryKinds,type WorkMemory} from './memoryTypes'
import {needsReview} from './revisions'
import type {Entity,SourceInfo,Work} from './types'

export function latestMemories(work:Work):WorkMemory[]{
  const latest=new Map<string,WorkMemory>()
  for(const record of work.memories||[]){
    const row=latest.get(record.id)
    if(!row||record.version>row.version)latest.set(record.id,record)
  }
  return [...latest.values()]
}

export function memoryTargetAvailable(entity:Entity|undefined,info:SourceInfo|null){
  return !!entity&&!entity.rejected&&!entity.inferred&&
    (!entity.source||!!info&&!needsReview(entity.source,info))
}

const payload=['kind','text','evidence','entityId','branch','start','end','reveal'] as const
const allowed=new Set<string>([...payload,'version','status','createdAt','id'])
const samePayload=(a:WorkMemory,b:WorkMemory)=>payload.every(key=>a[key]===b[key])
const matches=(a:WorkMemory,b:WorkMemory)=>!!b&&typeof b==='object'&&
  Object.keys(b).length===Object.keys(a).length&&
  (Object.keys(a) as (keyof WorkMemory)[]).every(k=>Object.hasOwn(b,k)&&a[k]===b[k])
const text=(s:unknown,max:number)=>typeof s==='string'&&s.length>0&&s.length<=max&&s.trim()===s&&!s.includes('\0')
const time=(n:unknown)=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=Number.MAX_SAFE_INTEGER

// The save transaction also compares the work revision and the original version.
// Keep this module environment-neutral so the editor can run the same checks.
export function validateMemoryAppend(previous:Work,next:Work,info:SourceInfo|null):void{
  if(previous.id!==next.id)throw Error('作品已切换，请重新打开记忆。')
  const old=previous.memories||[],rows=next.memories===undefined?[]:next.memories
  if(!Array.isArray(rows)||rows.length<old.length||rows.length>old.length+1||
    old.some((item,i)=>!matches(item,rows[i])))throw Error('作品记忆只能逐条追加版本，不能改写已有历史。')
  if(rows.length===old.length)return
  const item=rows[old.length]
  if(!item||typeof item!=='object'||Array.isArray(item)||Object.keys(item).some(k=>!allowed.has(k))||
    typeof item.id!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(item.id)||
    !Number.isSafeInteger(item.version)||typeof item.kind!=='string'||!Object.hasOwn(memoryKinds,item.kind)||
    !['draft','confirmed','archived'].includes(item.status)||
    !Number.isSafeInteger(item.createdAt)||item.createdAt<=0||item.createdAt>8.64e15)
    throw Error('作品记忆的编号、类型、时间或版本无效。')
  if(!text(item.text,600)||!text(item.evidence,400))
    throw Error('请填写记忆内容和来源笔记，分别限 600 和 400 字。')
  if(!text(item.branch,80)||!time(item.start)||!time(item.reveal)||
    item.end!==undefined&&(!time(item.end)||item.end<=item.start))
    throw Error('请核对故事线和时刻。开始和揭示时刻不能为负，结束时刻应晚于开始。')
  const last=latestMemories(previous).find(r=>r.id===item.id)
  if(item.version!==(last?.version||0)+1)throw Error('记忆版本已变化，请刷新后查看最新记录。')
  if(item.status!=='draft'){
    // A confirmation can only adopt the exact draft reviewed by the author.
    if(!last||!samePayload(last,item))throw Error('请先保存草稿，再切换使用状态。')
    if(last.status==='archived'||item.status==='confirmed'&&last.status!=='draft')
      throw Error('请先将记忆恢复为草稿，再确认采用。')
  }
  // An archived entry must remain archivable even when its target is outdated.
  if(item.entityId!==undefined&&item.status!=='archived'){
    if(!text(item.entityId,256))throw Error('关联档案编号无效。')
    const before=previous.entities.find(e=>e.id===item.entityId)
    const after=next.entities.find(e=>e.id===item.entityId)
    if(!memoryTargetAvailable(before,info)||!memoryTargetAvailable(after,info)||
      JSON.stringify(before)!==JSON.stringify(after))
      throw Error('关联档案已变化或需要核对，请先核实档案，或取消关联。')
  }
}

export function appendMemory(work:Work,info:SourceInfo|null,row:WorkMemory):Work{
  const next={...work,memories:[...work.memories||[],row]}
  validateMemoryAppend(work,next,info)
  return next
}
