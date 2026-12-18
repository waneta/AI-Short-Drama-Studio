import {labMemoryAvailable} from './lab'
import {latestMemories} from './workMemories'
import {knowledgeRPC} from './api'
import {sharedKey,type Invitation} from './grants'
import type {Work} from './types'

export function incoming(w:Pick<Work,'id'|'revision'>){
  return knowledgeRPC<Invitation[]>({op:'invitations',workId:w.id,revision:w.revision})
}
export async function verifySharedInputs(workId:string,projectId:string,nodeId:string,ids:string[]){
  const local=ids.filter(id=>id.startsWith('memory:lab_'))
  if(local.length){
    const w=await knowledgeRPC<Work>({op:'get',id:workId})
    const current=new Set(latestMemories(w).filter(m=>m.status==='confirmed'&&labMemoryAvailable(w,m.id))
      .map(m=>'memory:'+m.id+':v'+m.version))
    if(local.some(id=>!current.has(id)))throw Error('试拍评价或素材授权已变化，请重新核对本次引用。')
  }
  const shared=ids.filter(id=>id.startsWith('shared:'))
  if(!shared.length)return
  const rows=await knowledgeRPC<Invitation[]>({op:'sharedInputs',workId,projectId,nodeId})
  const current=new Set(rows.map(sharedKey))
  if(shared.some(id=>!current.has(id)))throw Error('跨作品授权已变化，请重新核对本次引用并更新提示词。')
}
