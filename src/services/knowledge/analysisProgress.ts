import type {Work} from './types'

export type Progress={complete?:Record<string,boolean>; batches:Record<string,string>; summaries:Record<string,string>; looseEnd?:string; lastChapter?:number; chapterHash?:Record<string,string>}
export function progressOf(w:Work):Progress {
  return (w.analysis?.progress as Progress) || {batches:{},summaries:{}}
}
