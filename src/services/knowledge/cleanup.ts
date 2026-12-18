/** Keep offsets in the exact imported TXT. A chapter or chunk has already lost line
 * endings, indentation and blanks, so it must never be used to reconstruct a book. */
export interface CleanupLine {
  line:number
  start:number
  end:number
  kind:'疑似广告'|'重复段落'
  firstLine?:number
}
const heading=/^(?:#{1,6}\s*)?(?:正文\s*)?(?:第\s*[０-９0-9零〇一二两三四五六七八九十百千万]+\s*[章回节集话卷部篇]|(?:chapter|part|卷)\s*\d|楔子|序章|序言|前言|引子|终章|后记|尾声|番外|\d{1,6}[.、])/i
const author=/(?:^|[》\s_\-])(?:作\s*者|著\s*者|zuozhe|author)\s*[:：]\s*(.{1,60})$/i
const cleanTitle=(title:string)=>title.replace(/^《(.*)》$/,'$1').trim()
function metadata(name:string,source:string) {
  const base=name.split(/[\\/]/).pop()!.replace(/\.txt$/i,'').trim()
  const fallback=base.match(/^《([^》]+)》/)?.[1]||base.replace(author,'').trim()
  let title='',writer=''
  const lines=source.slice(0,4096).split(/[\r\n]+/).map(row=>row.trim()).filter(Boolean).slice(0,12)
  for(const [i,line] of lines.entries()){
    if(heading.test(line)||/^(?:内容简介|作品简介|简介|文案)\s*[:：]?$/.test(line))break
    const by=line.match(author)
    if(by&&!writer){
      writer=by[1].trim()
      if(!title && i>0 && lines[i-1].length<=60 && !/[。！？]|https?:|www\./i.test(lines[i-1]))title=cleanTitle(lines[i-1])
    }
    const framed=line.match(/^(?:(?:书名|作品名(?:称)?)\s*[:：]\s*)?《([^》]{1,100})》(?:\s*(?:作者|著者)\s*[:：].*)?$/)
    const named=line.match(/^(?:书名|作品名(?:称)?)\s*[:：]\s*(.{1,100})$/)
    if(framed)title=framed[1]
    else if(named)title=cleanTitle(named[1].replace(author,''))
  }
  return {title:title||fallback||'未识别',author:writer||base.match(author)?.[1]?.trim()||'',fromFilename:!title}
}
/** Count Unicode code points including titles and punctuation, excluding whitespace. */
export function describeSource(name:string,raw:string){
  let chars=0
  for(const char of raw)if(!/\s/u.test(char))chars++
  return {...metadata(name,raw),chars}
}
function probableAd(text:string) {
  if(text.length>280)return false
  return /^(?:https?:\/\/|www\.)\S+$/i.test(text)||
    /(?:请记住|牢记|收藏)(?:本站|本书|本网站)(?:最新|永久|的)?(?:网址|域名|地址)|(?:关注|搜索)(?:微信)?公众号|加(?:入)?(?:书友|读者|qq)群\s*[:：0-9]|(?:本书|本小说|更多(?:精彩)?小说).{0,35}(?:下载|整理提供|首发于|免费阅读)|(?:无弹窗|无广告).{0,12}(?:阅读|小说网)|(?:最新章节|手机阅读|小说下载|首发网址|访问本站).{0,32}(?:www\.|https?:|\.(?:com|cn|net)\b)/i.test(text)
}

/** Yield periodically while scanning large books. Never preselect a deletion. */
export async function scanSource(raw:string,signal:AbortSignal) {
  const seen=new Map<string,number>()
  const lines:CleanupLine[]=[]
  let line=0,lastYield=0,partial=false
  const pattern=/[^\r\n]*(?:\r\n?|\n|$)/g
  signal.throwIfAborted()
  for(const match of raw.matchAll(pattern)){
    const start=match.index!,end=start+match[0].length
    if(start===end)break
    line++
    if(end-lastYield>450_000){
      await new Promise(resolve=>setTimeout(resolve,0))
      signal.throwIfAborted()
      lastYield=end
    }
    const text=match[0].trim()
    if(!text||heading.test(text))continue
    if(probableAd(text))lines.push({line,start,end,kind:'疑似广告'})
    else if(text.length>=20){
      const firstLine=seen.get(text)
      if(firstLine)lines.push({line,start,end,kind:'重复段落',firstLine})
      else if(seen.size<600_000)seen.set(text,line)
      else partial=true
    }
    // Bound memory even on a malformed file consisting of millions of repeated lines.
    if(lines.length>=50_000){partial=true;break}
  }
  return {lines,partial}
}

/** Rebuild from untouched source ranges, preserving mixed CRLF/LF and all spacing. */
export function applyCleanup(raw:string,lines:CleanupLine[],selected:ReadonlySet<number>) {
  if(!selected.size)throw Error('请先勾选要移除的行。')
  const chunks:string[]=[]
  let cursor=0,count=0
  for(const row of lines){
    if(!selected.has(row.line))continue
    if(row.start<cursor||row.start>=row.end||row.end>raw.length)throw Error('行号发生变化，请重新预览。')
    chunks.push(raw.slice(cursor,row.start))
    cursor=row.end
    count++
  }
  if(count!==selected.size)throw Error('选择与当前版本不符，请重新预览。')
  chunks.push(raw.slice(cursor))
  const result=chunks.join('')
  if(!result.trim())throw Error('清理后将没有任何内容，请保留原文。')
  return result
}
