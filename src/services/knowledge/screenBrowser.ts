import type {Episode,Work} from './types'
import type {ScreenRelease} from './screenReleases'
import type {Router} from 'vue-router'
import {listWorks} from './api'
import {listProjects,loadAsset,loadAssetBlob} from '../storage'
import {useProjectStore} from '@/stores/project'
import {buildScreenRelease,verifyScreenRelease} from './screenReleases'

export async function checkScreenOwner(work:Work,episodeId:string,projectId:string){
  const owners=await listWorks()
  const owner=owners.filter(w=>w.projectIds.includes(projectId))
  if(owner.length!==1||owner[0].id!==work.id||owner[0].revision!==work.revision||
    !work.episodes.some(e=>e.id===episodeId&&e.projectId===projectId))
    throw Error('作品已更新或原项目已改绑，请刷新并核对分集。')
}
export async function previewScreenRelease(work:Work,ep:Episode,prior?:ScreenRelease){
  const projects=(await listProjects()).filter(p=>p.id===ep.projectId)
  if(projects.length!==1)throw Error('无法找到关联项目，请核对画布。')
  const project=projects[0]
  if(!project.finalVideoAssetId)throw Error('本集还没有合成结果。请在画布生成并采用成片，再回来核对。')
  const asset=await loadAsset(project.finalVideoAssetId)
  if(!asset)throw Error('未找到成片文件的记录，请检查工作区。')
  await checkScreenOwner(work,ep.id,project.id)
  if(prior){
    verifyScreenRelease(work,prior,project,asset)
    const file=await loadAssetBlob(prior.finalAssetId)
    if(!file?.size)throw Error('找不到成片原件，无法锁定。')
    return prior
  }
  return buildScreenRelease(work,ep.id,project,asset)
}
export async function readScreenVideo(work:Work,r:ScreenRelease){
  await checkScreenOwner(work,r.episodeId,r.projectId)
  const asset=await loadAsset(r.finalAssetId)
  if(!asset||asset.id!==r.finalAssetId||asset.projectId!==r.projectId||asset.library||asset.kind!=='video'||
    r.compositionRunId&&asset.generation?.runId!==r.compositionRunId)
    throw Error('原成片不可用或版本不符，仍可查阅锁定记录。')
  const blob=await loadAssetBlob(r.finalAssetId)
  if(!blob?.size)throw Error('未找到成片原文件。')
  await checkScreenOwner(work,r.episodeId,r.projectId)
  return blob.type?blob:new Blob([blob],{type:asset.mimeType})
}

// Jump to the current editor node for review only. Never adopt an older
// candidate or start a paid generation as a side effect of inspecting a trace.
export async function openScreenNode(router:Router,work:Work,episodeId:string,projectId:string,nodeId:string){
  await checkScreenOwner(work,episodeId,projectId)
  const target=(await listProjects()).find(p=>p.id===projectId)
  if(!target?.canvas?.nodes.some(n=>n.id===nodeId))throw Error('原节点已移除，请打开分集核对新的画布。')
  const store=useProjectStore()
  if(store.current?.id!==projectId)await store.load(projectId)
  if(store.current?.id!==projectId||!store.current.canvas?.nodes.some(n=>n.id===nodeId))throw Error('项目或节点有更新，请重新核对。')
  await checkScreenOwner(work,episodeId,projectId)
  await router.push({path:'/studio',query:{productionProject:projectId,productionNode:nodeId}})
}
