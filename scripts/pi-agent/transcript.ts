import type { PiHistoryMessage, PiRunInput } from '../../src/services/assistant/piProtocol'
import { hash } from './storage'
export interface TranscriptBinding { version: 1; history: string[]; current: string; reply?: string }
const fingerprint=(m:PiHistoryMessage)=>hash([m.id,m.role,m.content,!!m.decision])
export function transcriptBinding(input:PiRunInput,reply?:string):TranscriptBinding|undefined {
  if(input.historyMode!=='conversation-v1'||!input.currentMessage)return undefined
  return {version:1,history:(input.history||[]).map(fingerprint),current:fingerprint(input.currentMessage),...(reply!==undefined?{reply:hash(['assistant',reply])}:{})}
}
/** Keep native tool observations only when they cover precisely the visible conversation. */
export function transcriptMatches(saved:TranscriptBinding|undefined,input:PiRunInput) {
  if(input.historyMode!=='conversation-v1')return true
  if(!saved||saved.version!==1||!saved.reply)return false
  const history=input.history||[]
  if(history.length<saved.history.length+2||saved.history.some((key,i)=>fingerprint(history[i])!==key))return false
  const tail=history.slice(saved.history.length),last=tail.at(-1)!
  return fingerprint(tail[0])===saved.current && last.role==='assistant' && hash(['assistant',last.content])===saved.reply &&
    tail.slice(1,-1).every(m=>m.role==='user'&&m.decision===true)
}
