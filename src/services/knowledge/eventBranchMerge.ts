export type BranchRecord = {kind:'event'|'belief'|'disclosure';id:string;data:Record<string,unknown>}
export type BranchCommit = {revision:number;rows:BranchRecord[];order:string[]}
export type EventFork = {id:string;parent:string;parentRevision:number;eventId:string;baseline:BranchCommit}
export type BranchCell = {exists:false}|{exists:true;value:unknown}
export type BranchChoice = {side:'parent'|'child'}|{side:'manual';value:BranchCell}
export type BranchChange = {id:string;key:string;field:string|null;before:BranchCell;parent:BranchCell;child:BranchCell;conflict:boolean}
const absent:BranchCell = {exists:false}
const present = (value:unknown):BranchCell => ({exists:true,value})
const field = (row:Record<string,unknown>,key:string) => Object.hasOwn(row,key)?present(row[key]):absent
const recordKey = (row:BranchRecord) => JSON.stringify([row.kind,row.id])

export function branchEqual(a:unknown,b:unknown):boolean {
  if(Object.is(a,b))return true
  if(!a||!b||typeof a!=='object'||typeof b!=='object')return false
  if(Array.isArray(a)||Array.isArray(b))
    return Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((value,i)=>branchEqual(value,b[i]))
  const lhs=a as Record<string,unknown>,rhs=b as Record<string,unknown>
  const keys=Object.keys(lhs)
  return keys.length===Object.keys(rhs).length&&keys.every(key=>Object.hasOwn(rhs,key)&&branchEqual(lhs[key],rhs[key]))
}

function index(head:BranchCommit){
  if(!Number.isSafeInteger(head.revision)||head.revision<1)throw Error('分支修订无效。')
  const records=new Map(head.rows.map(row=>[recordKey(row),row]))
  const events=new Set(head.rows.flatMap(row=>row.kind==='event'?[row.id]:[]))
  if(records.size!==head.rows.length||head.order.length!==events.size||
    new Set(head.order).size!==events.size||head.order.some(id=>!events.has(id)))
    throw Error('事件归属、顺序或记录编号无效。')
  return records
}

export function forkAtEvent(id:string,parent:string,head:BranchCommit,eventId:string):EventFork{
  index(head)
  if(!id||!parent||id===parent||!head.order.includes(eventId))throw Error('分叉点必须是固定父修订中已存在的事件。')
  return {id,parent,parentRevision:head.revision,eventId,baseline:structuredClone(head)}
}

export function previewEventMerge(fork:EventFork,parent:BranchCommit,child:BranchCommit){
  if(fork.parentRevision!==fork.baseline.revision||parent.revision<fork.parentRevision)
    throw Error('父线基线或修订无效。')
  const base=index(fork.baseline),lhs=index(parent),rhs=index(child)
  const changes:BranchChange[]=[]
  function consider(key:string,name:string|null,before:BranchCell,from:BranchCell,to:BranchCell){
    if(branchEqual(from,before)||branchEqual(from,to))return
    changes.push({id:JSON.stringify([key,name]),key,field:name,before,parent:from,child:to,conflict:!branchEqual(to,before)})
  }
  for(const key of new Set([...base.keys(),...lhs.keys(),...rhs.keys()])){
    const original=base.get(key),p=lhs.get(key),c=rhs.get(key)
    if(original&&p&&c){
      for(const prop of new Set([...Object.keys(original.data),...Object.keys(p.data),...Object.keys(c.data)]))
        consider(key,prop,field(original.data,prop),field(p.data,prop),field(c.data,prop))
    }else consider(key,null,original?present(original):absent,p?present(p):absent,c?present(c):absent)
  }
  consider('order',null,present(fork.baseline.order),present(parent.order),present(child.order))
  return {fork:fork.id,parentRevision:parent.revision,childRevision:child.revision,changes}
}

function reconcileOrder(order:string[],rows:BranchRecord[]){
  const visible=new Set(rows.flatMap(r=>r.kind==='event'?[r.id]:[]))
  const result=order.filter(id=>visible.delete(id))
  // Only explicit ordered insertions place a new event before/among old
  // records. Without one a newly adopted item stays at the end.
  return [...result,...visible]
}

function validateLinks(head:BranchCommit){
  const at=new Map(head.order.map((id,i)=>[id,i]))
  for(const row of head.rows){
    const refs=row.data.eventIds
    if(Array.isArray(refs)&&refs.some(id=>typeof id!=='string'||!at.has(id)))throw Error('采用后会留下失效的事件引用。')
    const causes=row.data.causeIds
    if(row.kind==='event'&&Array.isArray(causes)&&causes.some(id=>
      typeof id!=='string'||!at.has(id)||at.get(id)!>=at.get(row.id)!))throw Error('采用后会留下失效或乱序的起因。')
  }
}

export function applyEventMerge(fork:EventFork,parent:BranchCommit,child:BranchCommit,
  expected:{parentRevision:number;childRevision:number},choices:Record<string,BranchChoice>){
  if(parent.revision!==expected.parentRevision||child.revision!==expected.childRevision)
    throw Error('父线或子线已有新修订，请重新预览。')
  const preview=previewEventMerge(fork,parent,child)
  const available=new Map(preview.changes.map(change=>[change.id,change]))
  const rows=index(structuredClone(child))
  let order=[...child.order]
  for(const [id,decision] of Object.entries(choices)){
    const edit=available.get(id)
    if(!edit||!decision||!['parent','child','manual'].includes(decision.side))throw Error('采用决定已失效。')
    const next=decision.side==='manual'?decision.value:edit[decision.side]
    if(!next||typeof next.exists!=='boolean')throw Error('人工裁定值无效。')
    if(edit.key==='order'){
      if(!next.exists||!Array.isArray(next.value)||next.value.some(key=>typeof key!=='string')||
        new Set(next.value).size!==next.value.length)throw Error('请提供无重复的事件顺序。')
      order=next.value.slice()
    }else if(edit.field===null){
      if(next.exists){
        const record=structuredClone(next.value) as BranchRecord
        if(!record||recordKey(record)!==edit.key||!record.data||typeof record.data!=='object'||Array.isArray(record.data))
          throw Error('裁定不能改变记录的稳定编号。')
        rows.set(edit.key,record)
      }else rows.delete(edit.key)
    }else{
      const row=rows.get(edit.key)!
      const data=Object.fromEntries(Object.entries(row.data).filter(([key])=>key!==edit.field))
      if(next.exists)Object.defineProperty(data,edit.field,{value:structuredClone(next.value),enumerable:true})
      rows.set(edit.key,{...row,data})
    }
  }
  if(!Object.keys(choices).length)throw Error('请选择要采用的项目。')
  const result={revision:child.revision+1,rows:[...rows.values()],order:reconcileOrder(order,[...rows.values()])}
  index(result)
  validateLinks(result)
  const remaining=preview.changes.filter(edit=>edit.conflict&&!Object.hasOwn(choices,edit.id))
  return {result,previous:structuredClone(child),unresolved:remaining.map(edit=>edit.key)}
}

export function undoEventMerge(current:BranchCommit,merge:{result:BranchCommit;previous:BranchCommit}){
  const applied=index(merge.result),actual=index(current)
  if(current.revision!==merge.result.revision||!branchEqual(current.order,merge.result.order)||
    actual.size!==applied.size||[...actual].some(([key,row])=>!branchEqual(row,applied.get(key))))
    throw Error('当前子线已有后续变更，请先预览回退影响。')
  return {...structuredClone(merge.previous),revision:current.revision+1}
}
