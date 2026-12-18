import type {Work} from '../../src/services/knowledge/types'
import {invitations} from '../../src/services/knowledge/grants'
import {verifyScreenRelease} from '../../src/services/knowledge/screenReleases'
import {WorkspaceStore} from './store'

// A release is an immutable snapshot of a real composition. Do not accept
// a client-supplied list of inputs as proof without checking the disk copy.
export async function verifyNewCut(root:string|undefined,old:Work,next:Work){
  if(!Array.isArray(next.screenReleases)||next.screenReleases.length<=(old.screenReleases?.length||0))return
  if(!root)throw Error('请在成片所在的工作区锁定发布版本。')
  const r=next.screenReleases.at(-1)!
  if(!r||!old.episodes.some(e=>e.projectId===r.projectId&&e.id===r.episodeId))throw Error('无法核对成片所属分集。')
  const store=new WorkspaceStore(root)
  const p=await store.project(r.projectId)
  if(!p||p.id!==r.projectId||p.finalVideoAssetId!==r.finalAssetId)throw Error('请先保存项目并确认当前成片。')
  const file=await store.assetFile(r.finalAssetId),a=file?.meta
  if(!file?.size||!a||file.size!==a.size||a.projectId!==p.id)throw Error('当前作品没有这份成片。')
  verifyScreenRelease(old,r,p,a)
}

export function shareList(w:Work,sources:Work[],input:any){
  if(input.revision!==undefined&&input.revision!==w.revision)throw Error('作品已更新，请刷新授权。')
  const rows=sources.flatMap(s=>invitations(w,s))
  if(input.op==='invitations'&&input.revision===w.revision)return rows
  const ep=w.episodes.find(e=>e.projectId&&e.projectId===input.projectId)
  if(!ep||typeof input.nodeId!=='string'||!input.nodeId)throw Error('请先关联当前作品的分集和画布。')
  const b=w.bindings[ep.projectId]?.[input.nodeId]
  if(b?.viewerId||b?.memoryBranch||b?.branch&&b.branch!==ep.branch||
    b?.time!=null&&b.time!==ep.time||b?.reveal!=null&&b.reveal!==ep.reveal||
    b?.chapter!=null&&b.chapter!==ep.chapter||b?.paragraph!=null&&b.paragraph!==ep.paragraph)return []
  return rows.filter(r=>r.receipt?.decision==='accept'&&r.branch===ep.branch&&r.start<=ep.time&&
    (r.end===undefined||r.end>ep.time)&&r.reveal<=ep.reveal)
}
