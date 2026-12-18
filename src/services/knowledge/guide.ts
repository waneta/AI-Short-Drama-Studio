import type { Chapter, SourceInfo, Work } from './types'
import { progressOf } from './analysisProgress'

const front = /^(?:卷首资料|内容简介|作品简介|版权信息|序言|前言|序章|楔子|引子)(?:$|[\d\s:·])/
const normalize=(value:string)=>value.normalize('NFKC').trim().toLowerCase()
// Strip a volume prefix added by the TXT parser, never the title after "第一章 · ".
const heading=(c:Chapter)=>normalize(c.title).replace(/^(?:(?:正文\s*)?第\s*[0-9零〇一二两三四五六七八九十百千万]+\s*[卷部篇]|(?:part|卷)\s*\d+).*? · /,'')
const digits='零一二三四五六七八九'
const units:Record<string,number>={十:10,百:100,千:1000,万:10000}

function printedNumber(text:string,exact=false):number|undefined {
  const m=/^(?:正文\s*)?(?:第\s*([0-9零〇一二两三四五六七八九十百千万]+)\s*[章回节集话]|chapter\s*(\d+)|(\d{1,6})[.、])/.exec(text)
  if(!m || (exact && m[0].length!==text.length))return
  const value=m[1]||m[2]||m[3]
  if(/^\d+$/.test(value))return Number(value)
  let total=0,n=0
  for(const c of value.replace(/两/g,'二').replace(/〇/g,'零')){
    if(c==='万')total=(total+n||1)*10000
    else if(units[c])total+=(n||1)*units[c]
    else {n=n*10+digits.indexOf(c);continue}
    n=0
  }
  return total+n
}

// A volume or a prologue may precede chapter one. Keep original offsets.
export function firstStoryChapter(info:SourceInfo|null) {
  let fallback:number|undefined, first:number|undefined
  for(const chapter of info?.chapters || []) {
    if(!chapter.chars)continue
    first??=chapter.number
    const title=heading(chapter)
    if(title==='卷首资料')continue
    fallback??=chapter.number
    if(title!=='正文'&&!front.test(title))return chapter.number
  }
  return fallback??first??1
}

export function chapterTitle(info:SourceInfo|null,n:number) {
  return info?.chapters[n-1]?.title || '目录第 '+n+' 项'
}

export function analysisStatus(work:Work,chapter:Chapter) {
  const p=progressOf(work),n=chapter.number
  if(!p.summaries[n]||p.chapterHash?.[n]!==chapter.hash)return 'none'
  return p.complete?.[n]===false?'partial':'done'
}

export function nextChapter(work:Work,info:SourceInfo|null) {
  const first=firstStoryChapter(info)
  return info?.chapters.find(c=>c.number>=first && c.chars>0 && analysisStatus(work,c)!=='done')?.number
}

// The graph opens at the furthest completed chapter, even when analysis ran
// out of order. Gaps before it exclude front matter and empty headings.
export function graphProgress(work:Work,info:SourceInfo|null) {
  const first=firstStoryChapter(info)
  let latest:number|undefined, count=0, gaps=0, missing=0
  for(const c of info?.chapters||[]){
    if(!c.chars)continue
    if(c.hash && analysisStatus(work,c)==='done'){
      count++
      latest=c.number
      gaps=missing
    }else if(c.number>=first)missing++
  }
  return {latest,count,gaps}
}

// A manual episode starts small. Only an explicit plan can span multiple chapters automatically.
export function suggestRange(work:Work,info:SourceInfo|null):[number,number] {
  const first=firstStoryChapter(info)
  const chapters=info?.chapters||[]
  const start=chapters.find(c=>c.number>=first&&analysisStatus(work,c)==='done')?.number ?? first
  return [start,start]
}

export function pendingItems(work:Work) {
  return [work.entities,work.events,work.relations].reduce((count,items)=>
    count+items.filter(x=>x.inferred&&!x.rejected).length,0)
}

export function matchingChapters(chapters:Chapter[],keyword:string){
  const term=normalize(keyword)
  if(!term)return chapters
  const bare=/^\d{1,6}$/.test(term)
  const number=bare?Number(term):printedNumber(term,true)
  if(number===undefined)return chapters.filter(c=>normalize(c.title).includes(term))
  let numbered=false
  const matches=chapters.filter(c=>{
    const n=printedNumber(heading(c))
    if(n!==undefined)numbered=true
    return n===number
  })
  // Missing numbers in a numbered book must not select a different chapter.
  return numbered||!bare?matches:chapters.filter(c=>c.number===number)
}
