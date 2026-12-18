import { executorEnabled,executorWorker } from '@/services/executor/protocol'
import { mergeProjectChanges } from '@/services/executor/merge'
/** Web storage is a client of the local disk service. IndexedDB is read only for migration. */
import { shallowRef } from 'vue'
import { reconcileSnapshot } from './reconcile'
import { isDesktop } from '@/services/desktop'
import * as legacy from './idb'
import type { Asset, Project, ScriptDoc, LibraryFolder } from '@/types'
import type { WorkspaceInfo, LegacySnapshot, ImportPlan, DiskProject, AssetUpload, WorkspaceProjectFolders } from './workspaceProtocol'
export const workspaceInfo=shallowRef<WorkspaceInfo>()
const prefix='/__juliu-workspace',header={'X-Juliu-Workspace':'1'}
let initialization:Promise<void>|undefined
const projectBases=new Map<string,Project>()
const clone=<T>(value:T):T=>JSON.parse(JSON.stringify(value))
async function response(route:string,body?:unknown,method=body===undefined?'GET':'POST'){
  let result:Response
  try{result=await fetch(prefix+route,{method,headers:{...header,...(body!==undefined&&!(body instanceof Blob)?{'Content-Type':'application/json'}:{})},...(body===undefined?{}:{body:body instanceof Blob?body:JSON.stringify(body)})})}
  catch{throw Error('无法连接本机项目存储，请确认Mesa Web 服务已启动后重试')}
  if(!result.ok){const info=await result.json().catch(()=>({}));throw Error(info.error||'本机项目存储暂不可用')};return result
}
async function request<T>(route:string,body?:unknown):Promise<T>{return(await response(route,body)).json()}
function clientId(){const key='juliu-codex-browser-id';let id=localStorage.getItem(key);if(!id){id=crypto.randomUUID();localStorage.setItem(key,id)}return id}
function libraryFolders():LibraryFolder[]{const value=localStorage.getItem('ai-cut:library-folders');return value?JSON.parse(value):[]}
async function snapshot():Promise<LegacySnapshot>{
  const projects=await legacy.listProjects(),assets=await legacy.list<Asset&{blob?:Blob}>('assets'),scripts=await legacy.listScripts(),memories:Record<string,string>={}
  for(let i=0;i<localStorage.length;i++){const key=localStorage.key(i)!;if(key==='agent-memory:v1:global'||key.startsWith('agent-memory:v1:project:'))memories[key]=localStorage.getItem(key)!}
  const result:LegacySnapshot={projects,assets:[],scripts:[],folders:libraryFolders(),memories}
  for(const row of assets){const {blob,...meta}=row;if(!blob)throw Error('旧素材“'+row.filename+'”缺少文件；浏览器资料已保留，请先检查后重试');const thumb=await legacy.loadThumbBlob(row.id);result.assets.push({meta,bytes:blob.size,...(thumb?{thumbBytes:thumb.size}:{})})}
  for(const meta of scripts)result.scripts.push({meta,markdown:await legacy.getScriptText(meta.id)})
  return result
}
export function initializeWebWorkspace(onProgress?:(label:string)=>void):Promise<void>{
  if(isDesktop())return Promise.resolve()
  if(initialization)return initialization
  initialization=(async()=>{
    const info=await request<WorkspaceInfo>('/info');workspaceInfo.value=info
    if(executorWorker())return
    const marker='juliu:disk-import:'+info.id,client=clientId()
    if(localStorage.getItem(marker)==='done')return
    onProgress?.('正在检查已有项目…')
    const saved=await request<ImportPlan|null>('/import/status?clientId='+encodeURIComponent(client))
    let plan=saved
    if(!plan?.completed){
      const source=await snapshot()
      plan=await request<ImportPlan>('/import/begin',{clientId:client,snapshot:source})
      if(!plan.completed){
        let done=0
        for(const asset of source.assets){
          onProgress?.(`正在保存已有素材 ${++done}/${source.assets.length}…`)
          const blob=await legacy.loadAssetBlob(asset.meta.id);if(!blob)throw Error('旧素材文件无法读取，迁移尚未完成')
          const route='/import/asset?clientId='+encodeURIComponent(client)+'&id='+encodeURIComponent(asset.meta.id)
          await response(route,blob,'PUT')
          if(asset.thumbBytes!==undefined){const thumb=await legacy.loadThumbBlob(asset.meta.id);if(!thumb)throw Error('旧缩略图无法读取');await response(route+'&thumb=1',thumb,'PUT')}
        }
        onProgress?.('正在校验项目与素材…');plan=await request<ImportPlan>('/import/finish',{clientId:client})
      }
    }
    const last=localStorage.getItem('ai-cut:last-project-id')
    if(last&&plan?.projects[last])localStorage.setItem('ai-cut:last-project-id',plan.projects[last])
    localStorage.setItem(marker,'done')
  })().catch(error=>{initialization=undefined;throw error})
  return initialization
}
async function readyRequest<T>(route:string,body?:unknown):Promise<T>{await initializeWebWorkspace();return request<T>(route,body)}
export async function saveProject(project:Project){
 const submitted=clone(project),mergedMode=executorEnabled()||executorWorker()
 const saved=await readyRequest<DiskProject>('/project',mergedMode?{project:submitted,base:projectBases.get(project.id)}:submitted)
 if(mergedMode){const result=mergeProjectChanges(submitted,saved,project);reconcileSnapshot(project,result);projectBases.set(project.id,clone(saved))}
 project.folderPath=saved.folderPath;(project as DiskProject).storageRevision=saved.storageRevision
}
export const listProjectFolders=()=>readyRequest<WorkspaceProjectFolders>('/project-folders')
export async function createProjectInFolder(folderName:string,createFolder:boolean,project:Project){
 const saved=await readyRequest<DiskProject>('/project/create-in-folder',{folderName,createFolder,project:clone(project)})
 seedProjectBase(saved)
 return saved
}
export function seedProjectBase(project:Project){projectBases.set(project.id,clone(project))}
export async function syncProjectFromDisk(project:Project){
 const saved=await readyRequest<DiskProject|null>('/project?id='+encodeURIComponent(project.id));if(!saved)return
 if((saved.storageRevision||0)===((project as DiskProject).storageRevision||0))return
 const base=projectBases.get(project.id)||clone(project),merged=mergeProjectChanges(base,saved,project)
 reconcileSnapshot(project,merged);(project as DiskProject).storageRevision=saved.storageRevision;projectBases.set(project.id,clone(saved))
}
export async function loadProject(id:string){const p=await readyRequest<Project|null>('/project?id='+encodeURIComponent(id));if(p)seedProjectBase(p);return p||undefined}
export const listProjects=()=>readyRequest<Project[]>('/projects')
export async function deleteProject(id:string){await readyRequest('/project/delete',{id})}
export async function listAssets(){return readyRequest<Asset[]>('/assets?library=0')}
export const listLibraryAssets=()=>readyRequest<Asset[]>('/assets?library=1')
export const listAssetMetadata=()=>readyRequest<Asset[]>('/assets')
export async function loadAsset(id:string){return (await readyRequest<Asset|null>('/asset/meta?id='+encodeURIComponent(id)))||undefined}
async function blob(id:string,thumb=false){await initializeWebWorkspace();const route=(thumb?'/thumb':'/asset')+'?id='+encodeURIComponent(id);const result=await fetch(prefix+route,{headers:header});if(result.status===404)return;if(!result.ok)throw Error('本机素材读取失败');return result.blob()}
export const loadAssetBlob=(id:string)=>blob(id)
export const loadThumbBlob=(id:string)=>blob(id,true)
export async function saveAsset(meta:Asset,data:Blob,thumb?:Blob){
  const plan=await readyRequest<AssetUpload>('/asset/upload',{meta,bytes:data.size,...(thumb?{thumbBytes:thumb.size}:{})})
  await response('/upload?id='+plan.id,data,'PUT')
  if(thumb)await response('/upload?id='+plan.id+'&thumb=1',thumb,'PUT')
  return request<Asset>('/upload/commit',{id:plan.id})
}
export async function saveThumb(id:string,thumb:Blob){await initializeWebWorkspace();await response('/thumb?id='+encodeURIComponent(id),thumb,'PUT')}
export async function deleteAsset(id:string){await readyRequest('/asset/delete',{id})}
export const updateAsset=(id:string,patch:Partial<Asset>)=>readyRequest<Asset>('/asset/meta',{id,patch})
export const listLibraryFolders=()=>readyRequest<LibraryFolder[]>('/folders')
export async function saveLibraryFolders(folders:LibraryFolder[]){await readyRequest('/folders',folders)}
export const listScripts=()=>readyRequest<ScriptDoc[]>('/scripts')
export async function getScriptText(id:string){return (await readyRequest<{markdown:string}|null>('/script?id='+encodeURIComponent(id)))?.markdown||''}
export const putScriptRecord=(meta:ScriptDoc,markdown:string)=>readyRequest<ScriptDoc>('/script',{meta,markdown})
export async function putScriptText(id:string,markdown:string){const meta=(await listScripts()).find(s=>s.id===id);if(!meta)throw Error('剧本不存在，请先保存剧本资料');return putScriptRecord(meta,markdown)}
export async function delScript(id:string){await readyRequest('/script/delete',{id})}
export const memoryRead=(key:string)=>readyRequest<{value:string}>('/memory?key='+encodeURIComponent(key)).then(r=>r.value)
export async function memoryWrite(key:string,value:string){await readyRequest('/memory',{key,value})}
export async function estimateStorage(){const assets=await listAssetMetadata();return {usage:assets.reduce((n,a)=>n+a.size,0),quota:0}}
