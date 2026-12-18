import {labMemoryAvailable} from './lab'
import type {SourceInfo,Work} from './types'
import type {WorkMemory} from './memoryTypes'
import {appendMemory,latestMemories,memoryTargetAvailable,validateMemoryAppend} from './workMemories'

type RuleRef={id:string;version:number}
type Decision={id:string;revision:number;action:'hide'|'restore'|'replace';replacementId?:string}
export type MemoryBranch={
  name:string;parent:string;baseRevision:number;baseline:RuleRef[];changes:Decision[]
}
export function memoryExperiments(work:Work,branch:string){
  return (work.memoryBranches||[]).filter(b=>b.parent===branch)
}
export function memoryParents(w:Work){
  const experiments=new Set(w.memoryBranches?.map(b=>b.name))
  return [...new Set(['主线',...w.episodes.map(ep=>ep.branch),...w.events.map(e=>e.branch),
    ...(w.memories||[]).map(m=>m.branch)])].filter(b=>b&&!experiments.has(b))
}
const sameScope=(a:WorkMemory,b:WorkMemory)=>a.kind==='rule'&&a.kind===b.kind&&a.entityId===b.entityId&&
  a.start===b.start&&a.end===b.end&&a.reveal===b.reveal

// The baseline pins exact confirmed versions. A subsequent draft suspends
// inheritance. An explicit archive revokes the old version permanently.
export function branchRows(w:Work,b:MemoryBranch){
  const latest=new Map(latestMemories(w).map(m=>[m.id,m]))
  const frozen=new Map(b.baseline.map(m=>[m.id,m.version]))
  const original=new Map<string,WorkMemory>(),revoked=new Set<string>(),adopted=new Set<string>()
  for(const m of w.memories||[]){
    if(m.status==='confirmed'){
      adopted.add(m.id)
      if(m.branch===b.parent&&m.kind==='rule'&&m.version===frozen.get(m.id))original.set(m.id,m)
    }
    if(m.status==='archived'&&m.version>(frozen.get(m.id)??Infinity))revoked.add(m.id)
  }
  const actions=new Map<string,Decision>(),pending=new Map<string,WorkMemory>()
  for(const d of b.changes){
    pending.delete(d.id)
    if(d.action==='replace'&&d.replacementId&&!adopted.has(d.replacementId)){
      const draft=latest.get(d.replacementId)
      if(draft?.status==='draft')pending.set(d.id,draft)
      continue
    }
    actions.set(d.id,d)
  }
  return b.baseline.map(ref=>{
    const source=original.get(ref.id),current=latest.get(ref.id),action=actions.get(ref.id)
    const active=source&&!revoked.has(ref.id)&&current?.status==='confirmed'&&current.branch===b.parent
    const replacement=action?.replacementId?latest.get(action.replacementId):undefined
    let effective:WorkMemory|undefined
    if(action?.action==='replace'){
      // A stopped replacement is a tombstone. Only an explicit restore
      // decision can make the original visible again.
      if(source&&replacement?.branch===b.name&&replacement.status==='confirmed'&&sameScope(source,replacement))
        effective=replacement
    }else if(action?.action!=='hide'&&active)effective=source
    return {ref,source,active:!!active,effective,action:action?.action,pending:pending.get(ref.id)}
  })
}

// The caller still applies the shot's time, reveal, viewer and target checks.
// Keep original memory IDs and versions for attribution and explicit exclusions.
export function effectiveMemories(w:Work,branch:string,experiment?:string):WorkMemory[]{
  const name=experiment||branch
  const b=w.memoryBranches?.find(x=>x.name===name)
  if(experiment&&b?.parent!==branch)return []
  const direct=latestMemories(w).filter(m=>m.branch===name&&m.status==='confirmed'&&labMemoryAvailable(w,m.id))
  if(!b)return direct
  const managed=new Set(b.changes.map(d=>d.replacementId))
  return [...direct.filter(m=>!managed.has(m.id)),...branchRows(w,b).flatMap(r=>r.effective?[r.effective]:[])]
}

function baseline(w:Work,info:SourceInfo|null,parent:string){
  const entities=new Map(w.entities.map(e=>[e.id,e]))
  return effectiveMemories(w,parent).filter(m=>m.kind==='rule'&&
    (!m.entityId||memoryTargetAvailable(entities.get(m.entityId),info))).map(({id,version})=>({id,version}))
}
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b)
function invalid():never{throw Error('试验分支只能逐次追加决定，不能改写已有分支或冻结版本。')}

// Called inside the same revision-checked save transaction as validateMemoryAppend.
export function validateBranchAppend(previous:Work,next:Work,info:SourceInfo|null){
  const old=previous.memoryBranches||[],rows=next.memoryBranches===undefined?[]:next.memoryBranches
  if(previous.id!==next.id||!Array.isArray(rows)||rows.length<old.length||rows.length>old.length+1)invalid()
  if(!rows.length)return
  const added=(next.memories?.length||0)>(previous.memories?.length||0)?next.memories?.at(-1):undefined
  if(added){
    const last=latestMemories(previous).find(m=>m.id===added.id)
    if(last&&last.branch!==added.branch&&rows.some(b=>b.name===last.branch||b.name===added.branch||
      b.baseline.some(r=>r.id===last.id)))throw Error('已参与试验的记忆不能换线，请另建记忆。')
    if(last&&rows.some(b=>b.changes.some(d=>d.replacementId===added.id))&&!sameScope(last,added))
      throw Error('试验替代设定需要保留原来的适用对象和时段。')
  }
  const changed=rows.filter((b,i)=>!same(b,old[i]))
  if(!changed.length)return
  if(changed.length!==1)invalid()
  const b=changed[0],i=rows.indexOf(b),before=old[i]
  if(!b||typeof b!=='object'||!Array.isArray(b.changes))invalid()
  if(!before){
    const {name,parent}=b
    if(added||typeof name!=='string'||!name.trim()||name!==name.trim()||name.length>80||/[\u0000-\u001f]/.test(name)||
      !memoryParents(previous).includes(parent)||memoryParents(previous).includes(name)||old.some(x=>x.name===name))
      throw Error('请选已有剧情线，另填一个不重复的试验名称，最多 80 字。')
    if(!same(b,{name,parent,baseRevision:previous.revision,baseline:baseline(previous,info,parent),changes:[]}))invalid()
    return
  }
  const d=b.changes.at(-1)
  if(!d||!same(b,{...before,changes:[...before.changes,d]})||
    !['hide','restore','replace'].includes(d.action)||d.revision!==previous.revision)invalid()
  const row=branchRows(previous,before).find(x=>x.ref.id===d.id)
  if(!row?.source)invalid()
  const expected={id:d.id,revision:previous.revision,action:d.action}
  if(d.action==='replace'){
    if(!added||added.status!=='draft'||added.version!==1||added.branch!==b.name||!sameScope(row.source,added)||
      !same(d,{...expected,replacementId:added.id}))invalid()
    validateMemoryAppend(previous,next,info)
  }else if(added||!same(d,expected))invalid()
}

function checked(previous:Work,next:Work,info:SourceInfo|null){
  validateBranchAppend(previous,next,info)
  return next
}
export function createMemoryBranch(w:Work,info:SourceInfo|null,parent:string,name:string){
  const b:MemoryBranch={name:name.trim(),parent,baseRevision:w.revision,baseline:baseline(w,info,parent),changes:[]}
  return checked(w,{...w,memoryBranches:[...w.memoryBranches||[],b]},info)
}
export function decideRule(w:Work,info:SourceInfo|null,name:string,id:string,action:Decision['action'],text=''){
  const b=w.memoryBranches?.find(x=>x.name===name)
  const source=b&&branchRows(w,b).find(r=>r.ref.id===id)?.source
  if(!source||!b)throw Error('分支或原设定已失效，请刷新重试。')
  const decision:Decision={id,revision:w.revision,action}
  let next=w
  if(action==='replace'){
    decision.replacementId=crypto.randomUUID()
    next=appendMemory(w,info,{...source,id:decision.replacementId,branch:name,version:1,status:'draft',
      createdAt:Date.now(),text:text.trim(),evidence:'试验替代 · '+b.parent+' · '+source.id+' V'+source.version})
  }
  return checked(w,{...next,memoryBranches:w.memoryBranches!.map(x=>x.name===name?{...b,changes:[...b.changes,decision]}:x)},info)
}
