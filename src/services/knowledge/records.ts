import {labMemoryAvailable} from './lab'
import type {Work,SourceInfo,SourceRef} from './types'
import {needsReview} from './revisions'
import {latestMemories} from './workMemories'
import {memoryKinds} from './memoryTypes'

export interface Range { from:number; to:number }
export interface SearchRecord { kind:string; title:string; text:string; source?:SourceRef }
export function validateRange(info:SourceInfo|null,from?:number,to?:number):Range {
  if(!info)return {from:1,to:0}
  const a=from??1,b=to??info.chapters.length
  if(!Number.isInteger(a)||!Number.isInteger(b)||a<1||b<a||b>info.chapters.length)
    throw Error('请按目录顺序填写起止序号，可用范围是 1 到 '+info.chapters.length+'。')
  return {from:a,to:b}
}

/** Local author tools only. The index includes unrevealed facts so its results
 * are never sent into the per-shot prompt. Unsourced notes only belong to an unrestricted query. */
export function visitRecords(work:Work,info:SourceInfo|null,range:Range,visit:(r:SearchRecord)=>void){
  const all=!info || (range.from===1&&range.to===info.chapters.length)
  function add(kind:string,title:string,text:string,source?:SourceRef){
    if(source ? source.chapter<range.from||source.chapter>range.to : !all)return
    visit({kind,title,text,source})
  }
  const usable=(r:{source?:SourceRef;inferred?:boolean;rejected?:boolean})=>
    !r.inferred&&!r.rejected&&(!r.source||!!info&&!needsReview(r.source,info))
  const names=new Map<string,string>()
  for(const e of work.entities){
    if(!usable(e))continue
    names.set(e.id,e.name)
    add('档案',e.kind+' · '+e.name,[e.aliases.join('、'),e.description].filter(Boolean).join(' · '),e.source)
  }
  const name=(id:string)=>names.get(id)||''
  for(const e of work.events){
    if(!usable(e)||e.entityIds.some(id=>!names.has(id)))continue
    const state=e.changes.filter(c=>names.has(c.entityId)).map(c=>name(c.entityId)+' '+c.key+'＝'+c.value)
    add('事件',e.title,[e.entityIds.map(name).join('、'),e.description,...state].filter(Boolean).join(' · '),e.source)
  }
  for(const r of work.relations)if(usable(r)&&names.has(r.from)&&names.has(r.to))
    add('关系',name(r.from)+' → '+name(r.to),r.label,r.source)
  for(const d of work.decisions||[])if(!d.entityId||names.has(d.entityId))
    add('制作决定',(d.entityId?name(d.entityId):'全剧')+' · '+d.branch+' '+d.start+' 至 '+(d.end??'持续有效'),
      [d.text,d.reason].filter(Boolean).join(' · '))
  if(info){
    const p=work.analysis?.progress as {summaries:Record<number,string>;chapterHash?:Record<number,string>;complete?:Record<number,boolean>}|undefined
    for(const c of info.chapters.slice(range.from-1,range.to)){
      const text=p?.summaries[c.number]
      if(text&&p.chapterHash?.[c.number]===c.hash&&p.complete?.[c.number]!==false)
        add('AI 章摘要',c.title,text,{chapter:c.number,paragraph:1,version:info.version})
    }
  }
  if(work.style?.trim())add('作品设定','全剧美术与制作要求',work.style)
  for(const m of latestMemories(work)){
    if(!labMemoryAvailable(work,m.id)||m.status!=='confirmed'||m.entityId&&!names.has(m.entityId))continue
    add('作品记忆',[memoryKinds[m.kind],m.entityId?name(m.entityId):'全剧',m.branch,'V'+m.version].join(' · '),m.text)
  }
}
