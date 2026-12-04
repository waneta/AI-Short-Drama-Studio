import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { rename, readdir, rmdir, writeFile, readFile, copyFile } from 'node:fs/promises'
import type { Asset, Project } from '../../src/types'
import type { LegacySnapshot, ImportPlan } from '../../src/services/storage/workspaceProtocol'
import { adoptLegacyAgent } from './agent'
import { WorkspaceStore } from './store'
import { inside, validId, digest, readJson, atomicJson, receive, verifyFile, Serial } from './files'
interface SavedPlan extends ImportPlan { snapshot:LegacySnapshot; folders:Record<string,string> }
const emptyBlob=(error:any)=>error.code==='ENOENT'
const textKeys=new Set(['content','text','prompt','name','filename','label','body','description','title','topic','markdown'])
function rewrite<T>(value:T,maps:Record<string,string>,key=''):T {
  if(typeof value==='string')return (!textKeys.has(key)&&maps[value]||value) as T
  if(Array.isArray(value))return value.map(item=>rewrite(item,maps,key)) as T
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[maps[k]||k,rewrite(v,maps,k)])) as T
  return value
}
export class WorkspaceImport {
  private serial=new Serial()
  constructor(readonly store:WorkspaceStore,readonly legacyAgentRoot?:string){}
  private async pointer(clientId:string){validId(clientId);return path.join(await inside(this.store.root,'_meta','migrations'),digest(clientId)+'.json')}
  private async stage(id:string){validId(id);return inside(this.store.root,'_imports',id)}
  async get(clientId:string):Promise<SavedPlan|undefined>{return await readJson<SavedPlan|null>(await this.pointer(clientId),null)||undefined}
  begin(clientId:string,snapshot:LegacySnapshot){return this.serial.run(async()=>{
    validId(clientId)
    if(!snapshot||!Array.isArray(snapshot.projects)||!Array.isArray(snapshot.assets)||!Array.isArray(snapshot.scripts)||!Array.isArray(snapshot.folders)||!snapshot.memories||typeof snapshot.memories!=='object')throw Error('浏览器迁移资料不完整')
    const fingerprint=digest(snapshot),old=await this.get(clientId)
    if(old){if(!old.completed&&old.fingerprint!==fingerprint)throw Error('上次迁移尚未完成且浏览器数据发生变化，请保留浏览器资料并重试原迁移');return old}
    const ids=new Set((await this.store.projects()).map(p=>p.id)),assetIds=new Set((await this.store.assets()).map(a=>a.id)),scriptIds=new Set((await this.store.scripts()).map(s=>s.id)),folderIds=new Set((await this.store.folders()).map(f=>f.id))
    const choose=(id:string,used:Set<string>)=>{validId(id);let target=id;for(let i=0;used.has(target);i++)target=id.slice(0,155)+'-import-'+digest(clientId).slice(0,8)+(i?'-'+i:'');used.add(target);return target}
    const plan:SavedPlan={id:randomUUID(),clientId,fingerprint,completed:false,projects:{},assets:{},scripts:{},folders:{},snapshot}
    for(const p of snapshot.projects){validId(p.id);if(plan.projects[p.id])throw Error('迁移项目标识重复');plan.projects[p.id]=choose(p.id,ids)}
    for(const a of snapshot.assets){this.store.assetRelative(a.meta);if(plan.assets[a.meta.id])throw Error('迁移素材标识重复');if(!Number.isSafeInteger(a.bytes)||a.bytes<0||a.bytes>16*1024**3||a.thumbBytes!==undefined&&(!Number.isSafeInteger(a.thumbBytes)||a.thumbBytes<0||a.thumbBytes>32*1024**2))throw Error('浏览器素材缺失或大小无效');plan.assets[a.meta.id]=choose(a.meta.id,assetIds)}
    for(const s of snapshot.scripts)plan.scripts[s.meta.id]=choose(s.meta.id,scriptIds)
    for(const f of snapshot.folders)plan.folders[f.id]=choose(f.id,folderIds)
    await this.stage(plan.id);await atomicJson(await this.pointer(clientId),plan);return plan
  })}
  async assetMeta(plan:SavedPlan,sourceId:string):Promise<Asset>{
    const descriptor=plan.snapshot.assets.find(a=>a.meta.id===sourceId);if(!descriptor)throw Error('迁移素材未登记')
    const meta=rewrite(descriptor.meta,{...plan.projects,...plan.assets,...plan.folders})
    if(descriptor.meta.projectId&&!plan.projects[descriptor.meta.projectId])delete meta.projectId
    delete meta.fileRelPath
    return {...meta,id:plan.assets[sourceId],size:descriptor.bytes}
  }
  async upload(clientId:string,sourceId:string,thumb:boolean,source:AsyncIterable<Uint8Array>){
    validId(sourceId);const plan=await this.get(clientId);if(!plan||plan.completed)throw Error('迁移任务不存在或已完成')
    const descriptor=plan.snapshot.assets.find(a=>a.meta.id===sourceId);if(!descriptor)throw Error('素材不属于当前迁移')
    const bytes=thumb?descriptor.thumbBytes:descriptor.bytes;if(bytes===undefined)throw Error('未登记缩略图')
    const dir=await inside(await this.stage(plan.id),'uploads',sourceId),receipt=await receive(path.join(dir,thumb?'thumb':'blob'),source,bytes)
    await atomicJson(path.join(dir,thumb?'thumb.json':'blob.json'),receipt);return receipt
  }
  finish(clientId:string){return this.serial.run(async()=>{
    const plan=await this.get(clientId);if(!plan)throw Error('迁移任务不存在');if(plan.completed)return plan
    const stage=await this.stage(plan.id)
    // Check every uploaded byte before any project appears in the normal project list.
    for(const a of plan.snapshot.assets){
      for(const kind of a.thumbBytes===undefined?['blob']:['blob','thumb']){
        const dir=await inside(stage,'uploads',a.meta.id),receipt=await readJson<{bytes:number;sha256:string}>(path.join(dir,kind+'.json'))
        if(receipt.bytes!==(kind==='blob'?a.bytes:a.thumbBytes))throw Error('迁移素材尚未完整上传')
        await verifyFile(path.join(dir,kind),receipt)
      }
    }
    const idMap={...plan.projects,...plan.assets,...plan.scripts,...plan.folders}
    const stagedDirs=new Map<string,string>()
    for(const source of plan.snapshot.projects){
      const id=plan.projects[source.id],dir=await inside(stage,'projects',id)
      const project={...rewrite(source,idMap),id,folderPath:path.join(this.store.root,id),storageRevision:1}
      await atomicJson(path.join(dir,'project.json'),project)
      await atomicJson(path.join(await inside(dir,'.agent'),'import.json'),{id:plan.id,clientId,sourceProjectId:source.id,idsChanged:Object.entries(idMap).some(([a,b])=>a!==b)})
      stagedDirs.set(id,dir)
    }
    const manifests=new Map<string,Asset[]>()
    for(const a of plan.snapshot.assets){
      const meta=await this.assetMeta(plan,a.meta.id)
      const dir=!meta.library&&meta.projectId?stagedDirs.get(meta.projectId)!:await inside(stage,'shared',meta.library?'library':'uploads')
      const rel=this.store.assetRelative(meta),parts=rel.split('/'),file=parts.pop()!,dest=path.join(await inside(dir,...parts),file),source=path.join(stage,'uploads',a.meta.id)
      // Keep uploads until migration completes, so a failed publication can retry.
      await copyFile(path.join(source,'blob'),dest)
      if(a.thumbBytes!==undefined)await copyFile(path.join(source,'thumb'),path.join(await inside(dir,'thumbs'),meta.id+'.jpg'))
      const list=manifests.get(dir)||[];list.push(Object.assign({...meta,fileRelPath:rel},{_importId:plan.id}));manifests.set(dir,list)
    }
    for(const [dir,all] of manifests)await atomicJson(path.join(await inside(dir,'assets'),'manifest.json'),all)
    await this.store.serial.run(async()=>{
      for(const [id,dir] of stagedDirs){
        const target=path.join(this.store.root,id),existing=await readJson<any>(path.join(target,'.agent','import.json'),null)
        if(existing?.id===plan.id)continue
        const current=await this.store.project(id)
        if(current)throw Error('迁移目标已被其他项目占用，原浏览器资料保持完整')
        await rmdir(target).catch(error=>{if(!emptyBlob(error))throw error})
        await rename(dir,target)
      }
      for(const kind of ['library','uploads']){
        const source=path.join(stage,'shared',kind),incoming=manifests.get(source)||[]
        if(!incoming.length)continue
        const dir=await this.store.shared(kind),all=await this.store.manifest(dir)
        for(const meta of incoming){
          const old=all.find(a=>a.id===meta.id)
          if(old&&(old as any)._importId!==plan.id)throw Error('迁移素材与现有素材冲突，已保留原资料')
          const rel=this.store.assetRelative(meta),parts=rel.split('/'),file=parts.pop()!,dest=path.join(await inside(dir,...parts),file)
          await copyFile(path.join(source,rel),dest)
          const thumb=path.join(source,'thumbs',meta.id+'.jpg')
          try{await copyFile(thumb,path.join(await inside(dir,'thumbs'),meta.id+'.jpg'))}catch(error){if(!emptyBlob(error))throw error}
          if(!old)all.push(meta)
        }
        await atomicJson(path.join(await inside(dir,'assets'),'manifest.json'),all)
      }
      const folders=await this.store.folders()
      for(const f of plan.snapshot.folders){const next=rewrite(f,plan.folders);if(!folders.some(old=>old.id===next.id))folders.push(next)}
      await atomicJson(path.join(await this.store.shared('library'),'folders.json'),folders)
    })
    for(const s of plan.snapshot.scripts){
      const meta=rewrite(s.meta,idMap),existing=await this.store.script(meta.id)
      if(existing&&(existing.meta as any)._importId!==plan.id)throw Error('迁移剧本与现有剧本冲突，已保留原资料')
      if(!existing)await this.store.saveScript(Object.assign(meta,{_importId:plan.id}),s.markdown)
    }
    for(const [key,value] of Object.entries(plan.snapshot.memories)){
      const prefix='agent-memory:v1:project:'
      const target=key=== 'agent-memory:v1:global'?key:key.startsWith(prefix)&&plan.projects[key.slice(prefix.length)]?prefix+plan.projects[key.slice(prefix.length)]:undefined
      if(!target)continue
      const old=JSON.parse(await this.store.memory(target)),incoming=JSON.parse(value)
      if(!Array.isArray(incoming))throw Error('旧记忆格式无效')
      for(const entry of incoming){
        const id=old.some((e:any)=>e.id===entry.id&&e.content!==entry.content)?'import-'+digest([plan.id,entry.id,entry.content]):entry.id
        if(!old.some((e:any)=>e.id===id&&e.content===entry.content))old.push({...entry,id})
      }
      await this.store.saveMemory(target,JSON.stringify(old.slice(-120)))
    }
    if(this.legacyAgentRoot)for(const [source,id] of Object.entries(plan.projects))await this.store.serial.run(()=>adoptLegacyAgent(path.join(this.store.root,id),this.legacyAgentRoot!,clientId,source,!Object.entries(idMap).some(([a,b])=>a!==b)))
    plan.completed=true;await atomicJson(await this.pointer(clientId),plan);return plan
  })}
}
