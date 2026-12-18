import type {SourceInfo,SourceRef,Work,Episode} from './types'

/** A consent is only valid up to the specific revision the editor reviewed. */
export function needsReview(ref?:SourceRef, info?:SourceInfo|null, version=info?.version) {
  if (!ref || !version || ref.version===version || ref.reviewedThrough===version) return false
  if (!info || version!==info.version || ref.version>version) return true
  const chapter=info.chapters[ref.chapter-1]
  if (!chapter) return true
  const accepted=Math.max(ref.version,ref.reviewedThrough||0)
  if(ref.hashAtSource&&ref.hashAtSource===chapter.hash)return false
  if(chapter.unchangedSince!=null)return chapter.unchangedSince>accepted
  if(ref.hashAtSource&&chapter.hash&&accepted===ref.version)return true
  return !(accepted===version-1 && info.changedChapters?.length && !info.changedChapters.includes(ref.chapter))
}
export function affectedFacts(w:Work, info?:SourceInfo|null, version=info?.version) {
  return [...w.entities,...w.events,...w.relations].filter(r=>!r.inferred&&!r.rejected&&needsReview(r.source,info,version))
}
// A filtered snapshot must not share state with the unfiltered author view.
export const filteredVersion=new WeakMap<Work,number>()
export function currentFacts(w:Work, info?:SourceInfo|null, version=info?.version) {
  if(!version || version===1) return w
  const filter=<T extends {source?:SourceRef;inferred?:boolean}>(items:T[])=>items.map(row=>
    needsReview(row.source,info,version) ? {...row,inferred:true} : row)
  const result={...w, entities:filter(w.entities),relations:filter(w.relations),events:filter(w.events)}
  filteredVersion.set(result,version)
  return result
}
export function chapterLabel(info:SourceInfo|null|undefined,chapter:number) {
  return chapter===0?'不引用原文':info?.chapters[chapter-1]?.title||'目录第 '+chapter+' 项'
}

export function insideEpisode(ref:SourceRef|undefined,e:Episode) {
  return !ref || (ref.chapter>=e.fromChapter && ref.chapter<=e.chapter &&
    (ref.chapter!==e.fromChapter || ref.paragraph>=(e.plan?.startParagraph||1)) &&
    (ref.chapter!==e.chapter || !e.paragraph || ref.paragraph<=e.paragraph))
}
export function planNeedsReview(e:Episode,info?:SourceInfo|null,latest=info?.version) {
  const version=e.plan?.sourceVersion||e.sourceVersion
  if(!version || !latest || version===latest)return false
  if(!info || e.chapter>info.chapters.length)return true
  for(let i=e.fromChapter;i<=e.chapter;i++)if(needsReview({chapter:i,paragraph:1,version},info,latest))return true
  return false
}
