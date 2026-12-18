import { readdir, stat, lstat, rename, unlink, open, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { constants } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { Asset, Project, ScriptDoc, LibraryFolder } from '../../src/types'
import type { WorkspaceInfo, DiskProject, AssetUpload } from '../../src/services/storage/workspaceProtocol'
import { inside, validId, readJson, atomicJson, receive, verifyFile, Serial } from './files'
import { scanProjectFolders, readFolderProject, initializeProjectFolder } from './projectFolders'

const absent = (error:any) => error.code==='ENOENT'
export class WorkspaceStore {
  readonly serial=new Serial()
  private manifestCache=new Map<string,{fingerprint:string;assets:Asset[]}>()
  private assetOwners=new Map<string,string>()
  private ready:Promise<WorkspaceInfo>
  constructor(readonly root:string) {
    this.ready=(async()=>{
      const meta=await inside(root,'_meta'),file=path.join(meta,'storage.json')
      const saved=await readJson<WorkspaceInfo|null>(file,null)
      if(saved)return {...saved,root:path.resolve(root)}
      const info:WorkspaceInfo={id:randomUUID(),root:path.resolve(root),version:1};await atomicJson(file,info);return info
    })()
  }
  async info(){return this.ready}
  private projectFolderNames = new Map<string, string>()
  private async existingProjectDir(id:string):Promise<string|undefined>{
    validId(id);await this.ready
    const cached=this.projectFolderNames.get(id)
    if(cached){
      const dir=path.join(this.root,cached),info=await lstat(dir).catch(error=>absent(error)?undefined:Promise.reject(error))
      if(info?.isSymbolicLink())throw Error('项目目录不能是符号链接')
      if(info?.isDirectory()){
        await inside(this.root,cached)
        const file=await lstat(path.join(dir,'project.json')).catch(error=>absent(error)?undefined:Promise.reject(error))
        if(file?.isFile()&&!file.isSymbolicLink())return dir
      }
      this.projectFolderNames.delete(id)
    }
    const direct=await readFolderProject(this.root,id)
    if(direct?.id===id){this.projectFolderNames.set(id,id);return direct.folderPath}
    const scanned=await scanProjectFolders(this.root)
    for(const saved of scanned.projects)this.projectFolderNames.set(saved.id,path.basename(saved.folderPath!))
    return scanned.projects.find(saved=>saved.id===id)?.folderPath
  }
  async projectDir(id:string){return await this.existingProjectDir(id)||inside(this.root,id)}
  async shared(...parts:string[]){await this.ready;return inside(this.root,'_shared',...parts)}
  async project(id:string):Promise<DiskProject|undefined>{
    const dir=await this.existingProjectDir(id)
    if(!dir)return
    const saved=await readJson<DiskProject|null>(path.join(dir,'project.json'),null)
    return saved?{...saved,folderPath:dir}:undefined
  }
  async projectFolders(){await this.ready;const scanned=await scanProjectFolders(this.root);return {root:path.resolve(this.root),folders:scanned.folders}}
  async projects(){
    await this.ready;const {projects}=await scanProjectFolders(this.root)
    for(const saved of projects)this.projectFolderNames.set(saved.id,path.basename(saved.folderPath!))
    return projects.sort((a,b)=>b.updatedAt-a.updatedAt)
  }
  createInFolder(folderName:string,createFolder:boolean,project:DiskProject){return this.serial.run(async()=>{
    if(typeof createFolder!=='boolean')throw Error('请选择新建或已有文件夹')
    const stored=await initializeProjectFolder(this.root,folderName,createFolder,project,await this.projects())
    this.projectFolderNames.set(stored.id,folderName)
    return stored
  })}
  saveProject(project:DiskProject){return this.serial.run(async()=>{
    validId(project?.id)
    if(typeof project.name!=='string'||!Array.isArray(project.shots)||!project.canvas||!Array.isArray(project.canvas.nodes))throw Error('项目数据不完整')
    const old=await this.project(project.id)
    if((old?.storageRevision??0)!==(project.storageRevision??0))throw Object.assign(Error('项目已被其他窗口更新，请刷新后再保存'),{status:409})
    const dir=await this.projectDir(project.id)
    const stored={...project,folderPath:dir,storageRevision:(old?.storageRevision??0)+1}
    await atomicJson(path.join(dir,'project.json'),stored)
    return stored
  })}
  deleteProject(id:string){return this.serial.run(async()=>{
    const project=await this.project(id);if(!project)return
    const agent=path.join(project.folderPath!,'.agent','bindings')
    if((await readdir(agent).catch(error=>absent(error)?[]:Promise.reject(error))).some(name=>name.endsWith('.lock')))throw Error('项目有 AI 任务正在运行，请停止后再删除')
    const trash=await inside(this.root,'_trash')
    await rename(project.folderPath!,path.join(trash,id+'-'+Date.now()+'-'+randomUUID()))
    this.projectFolderNames.delete(id)
    this.manifestCache.delete(project.folderPath!)
    for(const [assetId,dir] of this.assetOwners)if(dir===project.folderPath)this.assetOwners.delete(assetId)
  })}
  async assetDir(meta:Pick<Asset,'library'|'projectId'>){
    if(meta.library)return this.shared('library')
    if(meta.projectId){const dir=await this.existingProjectDir(meta.projectId);if(!dir)throw Error('素材所属项目不存在');return dir}
    return this.shared('uploads')
  }
  assetRelative(meta:Asset){
    validId(meta.id);if(!['image','audio','video'].includes(meta.kind)||typeof meta.mimeType!=='string')throw Error('素材类型无效')
    // File extensions are selected locally, never taken from an imported path.
    const mime=meta.mimeType.toLowerCase(),ext= mime.includes('png')?'png':mime.includes('webp')?'webp':mime.includes('jpeg')?'jpg':mime.includes('gif')?'gif':mime.includes('webm')?'webm':mime.includes('quicktime')?'mov':mime.includes('mp4')?'mp4':mime.includes('wav')?'wav':mime.includes('ogg')?'ogg':mime.includes('flac')?'flac':mime.includes('mpeg')?'mp3':meta.kind==='image'?'png':meta.kind==='video'?'mp4':'m4a'
    return `assets/${meta.kind==='image'?'images':meta.kind==='video'?'videos':'audio'}/${meta.id}.${ext}`
  }
  async manifest(dir:string){
    const file=path.join(await inside(dir,'assets'),'manifest.json')
    const info=await lstat(file).catch(error=>absent(error)?undefined:Promise.reject(error))
    if(!info){this.manifestCache.delete(dir);return [] as Asset[]}
    if(info.isSymbolicLink()||!info.isFile())throw Error('素材清单不能是符号链接')
    const fingerprint=[info.ino,info.size,info.mtimeMs,info.ctimeMs].join(':')
    let cached=this.manifestCache.get(dir)
    if(cached?.fingerprint!==fingerprint){
      const assets=await readJson<Asset[]>(file,[])
      cached={fingerprint,assets};this.manifestCache.set(dir,cached)
      for(const asset of assets)this.assetOwners.set(asset.id,dir)
    }
    // Writers may splice/push their result before publishing it atomically.
    return cached!.assets.slice()
  }
  async assets(library?:boolean,projectId?:string){
    const dirs:string[]=[]
    if(projectId)dirs.push(await this.projectDir(projectId))
    else {
      if(library!==true)dirs.push(...(await this.projects()).map(p=>p.folderPath!),await this.shared('uploads'))
      if(library!==false)dirs.push(await this.shared('library'))
    }
    const result:Asset[]=[]
    for(const dir of dirs)result.push(...await this.manifest(dir))
    return result.sort((a,b)=>b.createdAt-a.createdAt)
  }
  async asset(id:string){
    validId(id)
    const dir=this.assetOwners.get(id)
    if(dir){
      const info=await lstat(dir).catch(error=>absent(error)?undefined:Promise.reject(error))
      if(info?.isSymbolicLink())throw Error('项目目录不能是符号链接')
      if(info?.isDirectory()){
        await inside(this.root,...path.relative(this.root,dir).split(path.sep))
        const found=(await this.manifest(dir)).find(asset=>asset.id===id)
        if(found)return found
      }
      this.assetOwners.delete(id)
    }
    return (await this.assets()).find(a=>a.id===id)
  }
  async assetFile(id:string,thumb=false,projectId?:string){
    const project=projectId===undefined?undefined:await this.existingProjectDir(projectId)
    if(projectId!==undefined&&!project)return
    const meta=project?(await this.manifest(project)).find(item=>item.id===id&&item.projectId===projectId&&!item.library):await this.asset(id)
    if(!meta)return
    const dir=project??await this.assetDir(meta),relative=thumb?`thumbs/${meta.id}.jpg`:this.assetRelative(meta),parts=relative.split('/'),name=parts.pop()!
    const parent=await inside(dir,...parts),file=path.join(parent,name)
    const info=await stat(file).catch(error=>absent(error)?undefined:Promise.reject(error))
    if(!info)return
    return {file,size:info.size,mime:thumb?'image/jpeg':meta.mimeType,meta}
  }
  beginUpload(meta:Asset,bytes:number,thumbBytes?:number){return this.serial.run(async()=>{
    this.assetRelative(meta)
    if(!Number.isSafeInteger(bytes)||bytes<0||bytes>16*1024**3||thumbBytes!==undefined&&(!Number.isSafeInteger(thumbBytes)||thumbBytes<0||thumbBytes>32*1024**2))throw Error('素材大小无效')
    const old=await this.asset(meta.id)
    if(old&&(old.projectId!==meta.projectId||!!old.library!==!!meta.library))throw Error('素材 ID 已属于其他项目')
    await this.assetDir(meta)
    const upload:AssetUpload={id:randomUUID(),meta:{...meta,size:bytes},bytes,thumbBytes},dir=await inside(this.root,'_uploads',upload.id)
    await atomicJson(path.join(dir,'upload.json'),upload);return upload
  })}
  async upload(id:string,thumb:boolean,source:AsyncIterable<Uint8Array>){
    validId(id);const dir=await inside(this.root,'_uploads',id),plan=await readJson<AssetUpload>(path.join(dir,'upload.json'))
    const expected=thumb?plan.thumbBytes:plan.bytes;if(expected===undefined)throw Error('未声明缩略图')
    const receipt=await receive(path.join(dir,thumb?'thumb':'blob'),source,expected)
    await atomicJson(path.join(dir,thumb?'thumb.json':'blob.json'),receipt);return receipt
  }
  commitUpload(id:string){return this.serial.run(async()=>{
    validId(id);const pending=await inside(this.root,'_uploads',id),plan=await readJson<AssetUpload>(path.join(pending,'upload.json'))
    const receipt=await readJson<{bytes:number;sha256:string}>(path.join(pending,'blob.json'))
    if(receipt.bytes!==plan.bytes)throw Error('素材上传未完成')
    if(plan.thumbBytes!==undefined&&!(await readJson<{bytes:number}>(path.join(pending,'thumb.json'))).bytes&&plan.thumbBytes!==0)throw Error('缩略图上传未完成')
    const existing=await this.asset(plan.meta.id)
    if(existing?.seriesArchive)throw Error('作品定稿不可覆盖')
    if(existing&&(existing.projectId!==plan.meta.projectId||!!existing.library!==!!plan.meta.library))throw Error('素材 ID 已属于其他项目')
    const dir=await this.assetDir(plan.meta),rel=this.assetRelative(plan.meta),parts=rel.split('/'),name=parts.pop()!,folder=await inside(dir,...parts)
    // Uploads finish before metadata is published. Existing files are replaced only here.
    try{await rename(path.join(pending,'blob'),path.join(folder,name))}catch(error:any){if(!absent(error))throw error;await verifyFile(path.join(folder,name),receipt)}
    if(plan.thumbBytes!==undefined){const target=path.join(await inside(dir,'thumbs'),plan.meta.id+'.jpg');try{await rename(path.join(pending,'thumb'),target)}catch(error:any){if(!absent(error))throw error;await verifyFile(target,await readJson(path.join(pending,'thumb.json')))}}
    const stored={...plan.meta,fileRelPath:rel},all=await this.manifest(dir),index=all.findIndex(a=>a.id===stored.id)
    if(index<0)all.push(stored);else all[index]=stored
    await atomicJson(path.join(dir,'assets','manifest.json'),all)
    return stored
  })}
  saveThumb(id:string,source:AsyncIterable<Uint8Array>,bytes:number){return this.serial.run(async()=>{
    const meta=await this.asset(id);if(!meta)throw Error('素材不存在')
    const dir=await inside(await this.assetDir(meta),'thumbs');return receive(path.join(dir,id+'.jpg'),source,bytes)
  })}
  updateAsset(id:string,patch:Partial<Asset>){return this.serial.run(async()=>{
    const meta=await this.asset(id);if(!meta)throw Error('素材不存在')
    if(meta.seriesArchive)throw Error('作品定稿受保护')
    const next={...meta};for(const key of ['folderId','filename','tags'] as const)if(Object.hasOwn(patch,key))(next as any)[key]=key==='folderId'?(patch as any)[key]||undefined:(patch as any)[key]
    const dir=await this.assetDir(meta),all=await this.manifest(dir);all[all.findIndex(a=>a.id===id)]=next
    await atomicJson(path.join(dir,'assets','manifest.json'),all);return next
  })}
  deleteAsset(id:string){return this.serial.run(async()=>{
    const meta=await this.asset(id);if(!meta)return
    if(meta.seriesArchive)throw Error('作品定稿受保护')
    const dir=await this.assetDir(meta),all=(await this.manifest(dir)).filter(a=>a.id!==id)
    await atomicJson(path.join(dir,'assets','manifest.json'),all)
    for(const file of [path.join(dir,this.assetRelative(meta)),path.join(dir,'thumbs',id+'.jpg')])await unlink(file).catch(error=>{if(!absent(error))throw error})
  })}
  async folders(){return readJson<LibraryFolder[]>(path.join(await this.shared('library'),'folders.json'),[])}
  saveFolders(folders:LibraryFolder[]){return this.serial.run(async()=>{if(!Array.isArray(folders)||folders.some(f=>typeof f.name!=='string'))throw Error('素材分类无效');await atomicJson(path.join(await this.shared('library'),'folders.json'),folders)})}
  async scripts(){return readJson<ScriptDoc[]>(path.join(await this.shared('scripts'),'index.json'),[])}
  async script(id:string){validId(id);const meta=(await this.scripts()).find(s=>s.id===id);if(!meta)return;const handle=await open(path.join(await this.shared('scripts'),id+'.md'),constants.O_RDONLY|constants.O_NOFOLLOW);try{return {meta,markdown:await handle.readFile('utf8')}}finally{await handle.close()}}
  saveScript(meta:ScriptDoc,markdown:string){return this.serial.run(async()=>{
    validId(meta?.id);if(typeof markdown!=='string'||markdown.length>2_000_000)throw Error('剧本正文无效或过大')
    const dir=await this.shared('scripts'),temp=path.join(dir,randomUUID()+'.tmp'),stored={...meta,fileRelPath:meta.id+'.md'},all=await this.scripts()
    await writeFile(temp,markdown,{mode:0o600,flag:'wx'});await rename(temp,path.join(dir,stored.fileRelPath))
    const index=all.findIndex(s=>s.id===stored.id);if(index<0)all.push(stored);else all[index]=stored
    await atomicJson(path.join(dir,'index.json'),all);return stored
  })}
  deleteScript(id:string){return this.serial.run(async()=>{validId(id);const dir=await this.shared('scripts');await atomicJson(path.join(dir,'index.json'),(await this.scripts()).filter(s=>s.id!==id));await unlink(path.join(dir,id+'.md')).catch(error=>{if(!absent(error))throw error})})}
  async memoryFile(key:string){
    if(key==='agent-memory:v1:global')return path.join(await this.shared('memory'),'global.json')
    const prefix='agent-memory:v1:project:';if(!key.startsWith(prefix))throw Error('不支持的记忆键')
    const id=key.slice(prefix.length);if(!await this.project(id))throw Error('记忆所属项目不存在')
    return path.join(await inside(await this.projectDir(id),'.agent'),'memory.json')
  }
  async memory(key:string){return JSON.stringify(await readJson<unknown[]>(await this.memoryFile(key),[]))}
  saveMemory(key:string,value:string){return this.serial.run(async()=>{const entries=JSON.parse(value);if(!Array.isArray(entries)||entries.length>120||entries.some(e=>typeof e?.id!=='string'||typeof e.content!=='string'))throw Error('记忆内容无效');await atomicJson(await this.memoryFile(key),entries)})}
}
