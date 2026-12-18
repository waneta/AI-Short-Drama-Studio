import {readChapter, sourceInfo, saveWork, listWorks, getWork} from './api'
import {progressOf, batchChapters, batchKey, batchHash, applyBatch, extract} from './analysis'
import {analysisMeter, validateAnalysis, type AnalysisRequest} from './analysisBudget'
import type {Work,SourceInfo} from './types'

type Hooks={
  check?:()=>Promise<void>
  beforeSend?:()=>void
  update:(message:string)=>void
  checkpoint?:(chapter:number)=>void
  saved?:(w:Work)=>void
}
// The browser and the independent executor share exactly the same guards and
// SQLite transactions. Never infer consent from a checkpoint on disk.
export async function runAnalysis(work:Work,src:SourceInfo,input:AnalysisRequest,signal:AbortSignal,hooks:Hooks) {
  validateAnalysis(input,src.chapters.length)
  if(input.revision!==work.revision||work.id!==input.id||input.version!==src.version)
    throw Error('原著或档案已变更，刷新后可继续')
  const [start,stop]=input.range, reserve=analysisMeter(input.budget)
  let w=work,done=0,skip=0,whole=0
  for(let n=start;n<=stop;n++){
    signal.throwIfAborted()
    const p=progressOf(w),chapter=src.chapters[n-1]
    if(!chapter.chars||p.complete?.[n]&&p.chapterHash?.[n]===chapter.hash){whole++;continue}
    hooks.checkpoint?.(n)
    const batches=batchChapters(await readChapter(w.id,n,src.version))
    for(const [i,b] of batches.entries()){
      signal.throwIfAborted()
      if(progressOf(w).batches[batchKey(b)]===batchHash(b,src)){skip++;continue}
      const [all,current]=await Promise.all([listWorks(),sourceInfo(w.id)])
      if(all.find(x=>x.id===w.id)?.revision!==w.revision||current?.version!==src.version)throw Error('原著或档案已变更，刷新后可继续')
      await hooks.check?.()
      hooks.beforeSend?.()
      signal.throwIfAborted()
      const data=await extract(w,b,signal,src,messages=>{
        hooks.beforeSend?.()
        const total=reserve(messages)
        hooks.update(chapter.title+' · 正在分析第 '+(i+1)+' / '+batches.length+' 批 · 本轮第 '+total.batches+' 批'+
          (input.budget.yuan?' · 预算已预留 '+total.yuan.toFixed(4)+' / '+input.budget.yuan+' 元':''))
      },input.expectedCodexRevision,hooks.beforeSend)
      signal.throwIfAborted()
      if((await sourceInfo(w.id))?.version!==src.version)throw Error('原著已更新，本批未写入。请刷新。')
      signal.throwIfAborted()
      w=await saveWork(applyBatch(w,src,b,data,i===batches.length-1),src.version)
      hooks.saved?.(w);done++
    }
  }
  return '已保存 '+done+' 批，跳过 '+[skip?skip+' 批':'',whole?whole+' 章':''].filter(Boolean).join('、').replace(/^$/,'0 批')+'。'
}
export async function executeAnalysis(input:AnalysisRequest,signal:AbortSignal,update:Hooks['update'],check:Hooks['check']) {
  const [work,src]=await Promise.all([getWork(input.id),sourceInfo(input.id)])
  if(!src)throw Error('原著已移除，本轮分析已停止。')
  return runAnalysis(work,src,input,signal,{update,check})
}
