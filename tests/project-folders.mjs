/** Named project folders must retain stable IDs across storage, media and executor writes. */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'juliu-project-folders-'))
const bundle=path.join(temp,'server.mjs')
await build({stdin:{contents:"export {WorkspaceStore} from './scripts/workspaces/store';export {startTaskServer} from './scripts/executor/server';export {ProjectWriter} from './scripts/executor/projectWriter'",resolveDir:process.cwd(),loader:'ts'},bundle:true,packages:'external',platform:'node',format:'esm',target:'node22',outfile:bundle})
await fs.symlink(path.resolve('node_modules'),path.join(temp,'node_modules'),'dir')
const {WorkspaceStore,startTaskServer}=await import(pathToFileURL(bundle).href)
const root=path.join(temp,'workspaces'),store=new WorkspaceStore(root)
const p=id=>({id,name:'半把伞',pipelineMode:'standard',script:null,subjects:[],scenes:[],shots:[],timeline:[],settings:{aspectRatio:'16:9'},canvas:{nodes:[],edges:[]},createdAt:1,updatedAt:1})
const a=await store.createInFolder('半把伞',true,p('p_named'))
assert.equal(a.folderPath,path.join(root,'半把伞'))
assert.equal(a.storageRevision,1)
assert.equal((await fs.stat(path.join(a.folderPath,'project.json'))).isFile(),true)
assert.equal((await fs.readdir(root)).includes('p_named'),false)
const renewed=new WorkspaceStore(root)
assert.equal((await renewed.project('p_named')).folderPath,a.folderPath)
assert.equal((await renewed.projects()).length,1)
const updated=await renewed.saveProject({...await renewed.project('p_named'),name:'更新项目名称'})
assert.equal(updated.folderPath,a.folderPath)
await assert.rejects(()=>renewed.saveProject(a),/其他窗口/)
await renewed.saveMemory('agent-memory:v1:project:p_named',JSON.stringify([{id:'m1',content:'角色规则'}]))
assert.equal((await fs.stat(path.join(a.folderPath,'.agent','memory.json'))).isFile(),true)
const data=Buffer.from('image-bytes'),meta={id:'img1',projectId:'p_named',kind:'image',mimeType:'image/png',filename:'图片.png',size:data.length,createdAt:1,source:'uploaded'}
const plan=await renewed.beginUpload(meta,data.length)
await renewed.upload(plan.id,false,(async function*(){yield data})());await renewed.commitUpload(plan.id)
assert.equal((await renewed.assetFile('img1')).file,path.join(a.folderPath,'assets/images/img1.png'))
assert.deepEqual(await fs.readFile((await renewed.assetFile('img1')).file),data)
assert.equal(await renewed.projectDir('p_named'),a.folderPath)
const names=await renewed.projectFolders();assert.equal(names.folders[0].projectId,'p_named')
await assert.rejects(()=>renewed.createInFolder('半把伞',true,p('p_duplicate')),/已存在/)
await assert.rejects(()=>renewed.createInFolder('半把伞',false,p('p_duplicate')),/包含文件/)
assert.equal((await renewed.project('p_named')).name,'更新项目名称')
await fs.mkdir(path.join(root,'空文件夹'))
await renewed.createInFolder('空文件夹',false,p('p_empty'))
await fs.mkdir(path.join(root,'其他资料'));await fs.writeFile(path.join(root,'其他资料','notes.txt'),'preserve me')
assert((await renewed.projectFolders()).folders.find(f=>f.name==='其他资料').unavailableReason)
await assert.rejects(()=>renewed.createInFolder('其他资料',false,p('p_other')),/包含文件/)
assert.equal(await fs.readFile(path.join(root,'其他资料','notes.txt'),'utf8'),'preserve me')
for(const name of ['../escape','/tmp/escape','_meta','.agent','CON','a/b','a\\b','bad.',' blank ',''])await assert.rejects(()=>renewed.createInFolder(name,true,p('p_bad')))
await assert.rejects(()=>renewed.createInFolder('重复ID',true,p('p_named')),/标识已存在/)
const collision=await Promise.allSettled([renewed.createInFolder('并发创建',true,p('p_concurrent1')),renewed.createInFolder('并发创建',true,p('p_concurrent2'))])
assert.equal(collision.filter(r=>r.status==='fulfilled').length,1)
await fs.symlink(temp,path.join(root,'linked'))
await assert.rejects(()=>renewed.projectFolders(),/符号链接/);await fs.unlink(path.join(root,'linked'))
await renewed.deleteProject('p_empty');assert.equal(await renewed.project('p_empty'),undefined)
assert.equal((await fs.readdir(root)).includes('p_empty'),false)
console.log('PASS named folders, restart recovery, ID routing, revision protection, assets, memory, empty folder, conflicts, traversal, links, concurrency and trash')
let server
try {
 const secret='temporary-test-secret'
 server=await startTaskServer({root:path.join(temp,'executor'),workspace:root,secret})
 const api=async(route,body)=>{const response=await fetch(server.origin+'/__juliu-workspace'+route,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+secret,'X-Juliu-Workspace':'1',...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});assert.equal(response.status,200);return response.json()}
 const folders=await api('/project-folders');assert.equal(folders.root,root)
 const created=await api('/project/create-in-folder',{folderName:'执行器项目',createFolder:true,project:p('p_executor')})
 assert.equal(created.folderPath,path.join(root,'执行器项目'))
 const edited={...created,name:'执行器保存'}
 const saved=await api('/project',{project:edited,base:created});assert.equal(saved.name,edited.name)
 assert.equal((await api('/project?id=p_executor')).folderPath,created.folderPath)
 console.log('PASS executor HTTP routes create named folders and merge later writes into the same directory')
} finally {await server?.close()}
