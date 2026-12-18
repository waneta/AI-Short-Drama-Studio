import type { Hit } from './types'

type Candidate = Pick<Hit,'text'|'reason'>
export type EvidenceLevel = 'exact'|'partial'|'semantic'|'unknown'
const norm=(s:string)=>s.normalize('NFKC').toLowerCase().trim()
export function exact(text:string,query:string) {
  const q=norm(query)
  return !!q&&norm(text).includes(q)
}

// Search scores combine different signals and scales. Describe what matched
// in the visible text, never infer factual confidence from rank or score.
export function evidenceLevel(hit:Candidate,query?:string):EvidenceLevel {
  const reason=hit.reason
  if(query===undefined ? reason.includes('原文精确命中') : exact(hit.text,query))return 'exact'
  if(reason.includes('全文匹配')||reason.includes('原文精确命中'))return 'partial'
  if(reason.includes('语义相似'))return 'semantic'
  return 'unknown'
}
const labels:Record<EvidenceLevel,string>={
  exact:'原文含完整关键词',partial:'部分词语匹配',semantic:'仅语义相近',unknown:'匹配方式未知'
}
export const evidenceLabel=(level:EvidenceLevel)=>labels[level]

export function evidenceSummary(hits:readonly Candidate[],query?:string) {
  if(!hits.length)return '当前范围没有找到候选片段。可缩短关键词或调整范围。'
  const levels=hits.map(h=>evidenceLevel(h,query))
  const count=levels.filter(l=>l==='exact').length
  if(count)return count+' 条片段含完整关键词。请核对上下文是否支持你的判断。'
  if(levels.includes('partial'))return '仅匹配部分词语或相近情节，尚无明确依据。请核对原文。'
  if(levels.every(l=>l==='semantic'))return '仅找到语义相近的片段，尚无明确依据。可改搜人名或原话。'
  return '这些片段中未找到完整关键词，尚无明确依据。请核对原文。'
}

export function searchNote(hits:readonly Candidate[],mode:'text'|'hybrid'|'rerank') {
  const notes:string[]=[]
  const has=(term:string)=>hits.some(h=>h.reason.includes(term))
  if(mode!=='text'){
    if(has('向量不可用'))notes.push('语义检索不可用，已改用全文检索')
    else if(hits.length&&!has('语义相似'))notes.push('本次未返回语义命中')
  }
  if(mode==='rerank'){
    if(has('重排不可用'))notes.push('重排不可用，保留混合排序')
    else if(!has('模型重排'))notes.push(hits.length<2?'候选不足两条，无需重排':'未执行重排，请检查本机模型配置')
  }
  return notes.join(' · ')
}
