/** Browser migration and disk persistence. All service roots are isolated temporary directories. */
import assert from 'node:assert/strict'
import {createServer} from 'vite'
import {createRequire} from 'node:module'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
const require=createRequire(import.meta.url)
const {chromium}=require(process.env.JULIU_PLAYWRIGHT_PATH||'playwright')
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'juliu-workspace-browser-'))
process.env.JULIU_WORKSPACE_DIR=path.join(temp,'workspaces')
process.env.JULIU_AGENT_DATA_DIR=path.join(temp,'old-agent')
let vite,browser
const root=process.env.JULIU_WORKSPACE_DIR
const origin='http://127.0.0.1:5198'
const errors=[]
async function mounted(page){await page.waitForFunction(()=>Boolean(document.querySelector('#app')?.__vue_app__),{},{timeout:45000})}
try{
 vite=await createServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(temp,'vite-cache'),server:{port:5198,strictPort:true}});await vite.listen()
 browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
 const page=await browser.newPage({viewport:{width:1440,height:1000}})
 page.on('pageerror',e=>errors.push(e.message))
 await page.route('**/__juliu-workspace/info',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'准备旧版浏览器资料'})}))
 await page.goto(origin);await page.getByRole('button',{name:'重试',exact:true}).waitFor()
 const seeded=await page.evaluate(async()=>{
   const idb=await import('/src/services/storage/idb.ts')
   const now=Date.now(),id='legacy-project',assetId='legacy-image'
   const p={id,name:'磁盘迁移验收',pipelineMode:'img2video',script:null,shots:[],subjects:[],scenes:[],timeline:[],settings:{aspectRatio:'16:9'},createdAt:now,updatedAt:now,
     canvas:{nodes:[{id:'legacy-node',type:'imageGen',position:{x:100,y:80},status:'idle',data:{label:'旧节点',referenceAssetIds:[assetId],outputAssetId:assetId}}],edges:[]},
     agentState:{autonomy:'gated',messages:[{id:'msg1',role:'user',content:'主角叫小林。',createdAt:now},{id:'msg2',role:'assistant',content:'已记录小林。',createdAt:now}],tasks:[],callBudget:24,
       skills:[{id:'custom-disk-test',name:'验收规则',description:'保留规则',body:'沿用主角小林'}]}}
   const canvas=document.createElement('canvas');canvas.width=4;canvas.height=4;canvas.getContext('2d').fillRect(0,0,4,4)
   const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'))
   const meta={id:assetId,projectId:id,kind:'image',filename:'小林.png',mimeType:'image/png',width:4,height:4,size:blob.size,createdAt:now,source:'uploaded'}
   await idb.saveProject(p);await idb.saveAsset(meta,blob,blob)
   await idb.saveAsset({...meta,id:'legacy-library',library:true,folderId:'folder-old'},blob)
   await idb.putScriptRecord({id:'legacy-script',title:'旧剧本',createdAt:now,updatedAt:now,projectId:id},'# 小林的故事')
   localStorage.setItem('agent-memory:v1:global',JSON.stringify([{id:'global1',scope:'global',content:'喜欢电影风格',createdAt:now,updatedAt:now}]))
   localStorage.setItem('agent-memory:v1:project:'+id,JSON.stringify([{id:'project1',scope:'project',content:'主角叫小林',createdAt:now,updatedAt:now}]))
   localStorage.setItem('ai-cut:library-folders',JSON.stringify([{id:'folder-old',name:'人物',createdAt:now}]))
   localStorage.setItem('ai-cut:last-project-id',id)
   for(const key of Object.keys(localStorage))if(key.startsWith('juliu:disk-import:'))localStorage.removeItem(key)
   return {bytes:Array.from(new Uint8Array(await blob.arrayBuffer()))}
 })
 await page.unroute('**/__juliu-workspace/info');await page.getByRole('button',{name:'重试',exact:true}).click();await mounted(page)
 const migrated=JSON.parse(await fs.readFile(path.join(root,'legacy-project','project.json'),'utf8'))
 assert.equal(migrated.agentState.messages[0].content,'主角叫小林。')
 assert.equal(migrated.agentState.skills[0].body,'沿用主角小林')
 assert.equal(migrated.canvas.nodes[0].data.outputAssetId,'legacy-image')
 assert.deepEqual([...await fs.readFile(path.join(root,'legacy-project','assets','images','legacy-image.png'))],seeded.bytes)
 assert.deepEqual([...await fs.readFile(path.join(root,'_shared','library','assets','images','legacy-library.png'))],seeded.bytes)
 assert((await fs.readFile(path.join(root,'_shared','scripts','legacy-script.md'),'utf8')).includes('小林'))
 assert((await fs.readFile(path.join(root,'legacy-project','.agent','memory.json'),'utf8')).includes('小林'))
 assert(await page.evaluate(async()=>{const idb=await import('/src/services/storage/idb.ts');return Boolean(await idb.loadProject('legacy-project'))&&Boolean(await idb.loadAssetBlob('legacy-image'))}))
 console.log('PASS 真实浏览器迁移旧项目、画布、聊天、技能、图片、缩略图、公共库、剧本和记忆；原 IndexedDB 保留')
 // Empty browser profile must see the same projects and bytes without IndexedDB.
 const context=await browser.newContext(),fresh=await context.newPage()
 fresh.on('pageerror',e=>errors.push(e.message))
 await fresh.goto(origin);await mounted(fresh)
 const reopened=await fresh.evaluate(async()=>{
   const storage=await import('/src/services/storage/index.ts')
   const idb=await import('/src/services/storage/idb.ts')
   const stats=await import('/src/services/statistics/storage.ts')
   const {useProjectStore}=await import('/src/stores/index.ts')
   await useProjectStore().load('legacy-project')
   const history=await stats.loadStatisticsHistory()
   return {projects:(await storage.listProjects()).map(p=>p.id),legacy:(await idb.listProjects()).length,
      bytes:Array.from(new Uint8Array(await (await storage.loadAssetBlob('legacy-image')).arrayBuffer())),
      preview:(await stats.statisticsPreviewBlob(history.assets.find(a=>a.id==='legacy-image'),history.projects,['legacy-project'])).size,
      memory:await (await import('/src/services/memory/memoryStore.ts')).listMemories()}
 })
 assert(reopened.projects.includes('legacy-project'));assert.equal(reopened.legacy,0);assert.deepEqual(reopened.bytes,seeded.bytes);assert.equal(reopened.preview,seeded.bytes.length);assert.equal(reopened.memory.length,2)
 console.log('PASS 空白浏览器从磁盘恢复项目、素材预览、统计与记忆，无旧浏览器数据库依赖')
 const created=await fresh.evaluate(async()=>{
   const {useProjectStore}=await import('/src/stores/index.ts');const p=useProjectStore()
   const created=await p.createNamed('新磁盘项目')
   p.addCanvasNode({id:'new-node',type:'imageGen',position:{x:0,y:0},status:'idle',data:{label:'新节点'}})
   await p.save()
   const storage=await import('/src/services/storage/index.ts')
   await storage.saveAsset({id:'new-audio',projectId:created.id,kind:'audio',mimeType:'audio/wav',filename:'测试.wav',duration:1,size:5,source:'uploaded',createdAt:Date.now()},new Blob(['audio'],{type:'audio/wav'}))
   await storage.saveScript({id:'new-script',title:'新剧本',createdAt:1,updatedAt:1},'# 新剧本')
   await (await import('/src/services/memory/memoryStore.ts')).rememberMemory('新项目约定',{scope:'project'})
   return {id:created.id,folder:created.folderPath}
 })
 assert.equal(created.folder,path.join(root,created.id))
 assert.equal(await fs.readFile(path.join(root,created.id,'assets','audio','new-audio.wav'),'utf8'),'audio')
 await fresh.reload();await mounted(fresh)
 const restored=await fresh.evaluate(async()=>{
   const {useProjectStore}=await import('/src/stores/index.ts');const p=useProjectStore();await p.ensureLoaded()
   return {id:p.current.id,nodes:p.current.canvas.nodes.map(n=>n.id),folder:p.current.folderPath}
 })
 assert.equal(restored.id,created.id);assert(restored.nodes.includes('new-node'))
 console.log('PASS 新建项目、编辑画布、素材与记忆直接落盘，刷新后恢复同一目录')
 const protectedFile=path.join(root,'legacy-project','project.json')
 assert.equal((await fetch(origin+'/@fs'+protectedFile)).status,403)
 const sentinel=path.resolve('data/workspaces/static-deny-'+process.pid+'.json')
 await fs.mkdir(path.dirname(sentinel),{recursive:true})
 try{await fs.writeFile(sentinel,'private-project');assert.equal((await fetch(origin+'/data/workspaces/'+path.basename(sentinel))).status,403)}finally{await fs.unlink(sentinel)}
 console.log('PASS 项目私有文件无法通过 Vite 静态路径直接访问')
 // Interrupted upload blocks mounting; retry with the unchanged source resumes safely.
 const retryContext=await browser.newContext(),retry=await retryContext.newPage()
 retry.on('pageerror',e=>errors.push(e.message))
 await retry.route('**/__juliu-workspace/info',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'准备中断恢复资料'})}))
 await retry.goto(origin);await retry.getByRole('button',{name:'重试',exact:true}).waitFor()
 await retry.evaluate(async()=>{
   const idb=await import('/src/services/storage/idb.ts')
   await idb.saveProject({id:'retry-project',name:'中断重试',script:null,subjects:[],scenes:[],timeline:[],settings:{},shots:[],canvas:{nodes:[],edges:[]},createdAt:1,updatedAt:1})
   await idb.saveAsset({id:'retry-asset',projectId:'retry-project',kind:'image',mimeType:'image/png',filename:'重试.png',createdAt:1,size:4,source:'uploaded'},new Blob(['test']))
   for(const key of Object.keys(localStorage))if(key.startsWith('juliu:disk-import:'))localStorage.removeItem(key)
 })
 await retry.route('**/__juliu-workspace/import/asset?**',route=>route.abort())
 await retry.unroute('**/__juliu-workspace/info');await retry.getByRole('button',{name:'重试',exact:true}).click();await retry.getByText('无法连接本机项目存储，请确认Mesa Web 服务已启动后重试',{exact:true}).waitFor()
 assert(!await fs.access(path.join(root,'retry-project','project.json')).then(()=>true,()=>false))
 await retry.unroute('**/__juliu-workspace/import/asset?**');await retry.getByRole('button',{name:'重试',exact:true}).click();await mounted(retry)
 assert.equal(await fs.readFile(path.join(root,'retry-project','assets','images','retry-asset.png'),'utf8'),'test')
 console.log('PASS 页面迁移上传中断时显示重试，完整重传校验后才发布项目')
 const failureContext=await browser.newContext(),failed=await failureContext.newPage()
 await failed.route('**/__juliu-workspace/info',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'存储服务验收离线'})}))
 await failed.goto(origin);await failed.getByText('存储服务验收离线',{exact:true}).waitFor()
 assert(!await failed.evaluate(()=>Boolean(document.querySelector('#app')?.__vue_app__)))
 console.log('PASS 存储离线明确阻止恢复，不以空项目界面掩盖失败')
 assert.deepEqual(errors,[])
 await fresh.screenshot({path:path.join(temp,'workspace-browser-pass.png'),fullPage:true})
 console.log('Browser evidence:',path.join(temp,'workspace-browser-pass.png'))
}finally{await browser?.close();await vite?.close()}
