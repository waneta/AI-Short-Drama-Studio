import {visitRecords,validateRange,type Range,type SearchRecord} from './records'
export {validateRange,type Range,type SearchRecord} from './records'
import { searchNote } from './evidence'
import type { Hit, SourceInfo, Work } from './types'
import type { SearchOptions } from './api'

export const modes = ['text', 'hybrid', 'rerank'] as const
export type Mode = typeof modes[number]
export const labels:Record<Mode,string> = {text:'全文',hybrid:'混合',rerank:'重排'}
export interface Sample {
  mode:Mode
  elapsed:number
  hits:Hit[]
  note:string
  error?:string
}
const norm=(s:string)=>s.normalize('NFKC').toLowerCase().trim()
export { exact } from './evidence'

export function searchRecords(work:Work,info:SourceInfo|null,query:string,range:Range) {
  const matches:SearchRecord[]=[]
  const key=norm(query)
  let count=0
  if(!key)return {matches,count}
  visitRecords(work,info,range,r=>{
    if(!norm(r.title).includes(key)&&!norm(r.text).includes(key))return
    count++
    if(matches.length<200)matches.push(r)
  })
  return {count,matches}
}

export type Review = Record<string, 'yes'|'no'>
export const hitId=(h:Hit)=>[h.version,h.chapter,h.paragraph,h.endParagraph,h.chunkId].join('/')
export function verdict(sample:Sample,checked:Review){
  if(sample.error)return '未完成'
  const rank=sample.hits.findIndex(h=>checked[hitId(h)]==='yes')
  if(rank>=0)return '已核为依据 · 第 '+(rank+1)+' 条'
  if(!sample.hits.length)return '未找到候选'
  if(sample.hits.every(h=>checked[hitId(h)]==='no'))return '候选中无依据'
  return '待核实'
}

/** Run serially to avoid competing for the local model. A failed mode does not
 * invalidate the others. Check the version and bounds again before rendering. */
export async function compareSearch(
  workId:string,info:SourceInfo,query:string,range:Range,
  search:(workId:string,q:string,options:SearchOptions)=>Promise<Hit[]>,
  onResult:(result:Sample)=>void,signal:AbortSignal,step:'quick'|'rerank'='quick'
){
  const q=query.trim()
  if(!q||q.length>300)throw Error('请填写 1 到 300 字的关键词或问题。')
  const {from,to}=validateRange(info,range.from,range.to)
  const selected:Mode[]=step==='rerank'?['rerank']:['text','hybrid']
  for(const mode of selected){
    if(signal.aborted)return
    const start=performance.now()
    const sample:Sample={mode,elapsed:0,hits:[],note:''}
    try{
      const hits=await search(workId,q,{version:info.version,fromChapter:from,chapter:to,limit:5,mode})
      if(hits.some(h=>h.version!==info.version||!Number.isInteger(h.chapter)||h.chapter<from||h.chapter>to))
        throw Error('结果超出指定范围或版本，请刷新后重试。')
      sample.hits=hits.slice(0,5)
      sample.note=searchNote(sample.hits,mode)
    }catch(e){sample.error=e instanceof Error?e.message:'检索失败'}
    if(signal.aborted)return
    sample.elapsed=Math.round(performance.now()-start)
    onResult(sample)
  }
}
