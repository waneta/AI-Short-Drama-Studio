/** Durable execution regressions. Temporary projects and synthetic providers only. */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {createServer as httpServer} from 'node:http'
import {createRequire} from 'node:module'
import {build} from 'esbuild'
import {createServer as viteServer} from 'vite'
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'juliu-executor-test-'))
process.env.JULIU_EXECUTOR_DEPENDENCIES='/tmp/juliu-executor-test-dependencies'
process.env.JULIU_WORKSPACE_DIR=path.join(temp,'workspaces');process.env.JULIU_AGENT_DATA_DIR=path.join(temp,'agent');process.env.JULIU_EXECUTOR_DIR=path.join(temp,'executor')
const out=path.resolve('.cache/executor-system.mjs')
await build({stdin:{contents:"export {TaskDatabase} from './scripts/executor/database';export {ProjectWriter} from './scripts/executor/projectWriter';export {WorkspaceStore} from './scripts/workspaces/store';export {mergeProjectChanges} from './src/services/executor/merge';export {startTaskServer} from './scripts/executor/server';export {buildRelease} from './scripts/executor/release'",resolveDir:process.cwd(),loader:'ts'},bundle:true,packages:'external',platform:'node',format:'esm',target:'node22',outfile:out})
const {TaskDatabase,ProjectWriter,WorkspaceStore,mergeProjectChanges,startTaskServer,buildRelease}=await import(pathToFileURL(out).href)
const project=(id='test')=>({id,name:'隔离验收项目',subjects:[],props:[],scenes:[],shots:[],timeline:[],canvas:{nodes:[],edges:[]},settings:{width:1024,height:1024,aspectRatio:'1:1'},createdAt:1,updatedAt:1})
const input=(p,key)=>({requestKey:key,projectId:p.id,operation:'runner.generateMissingSheets',args:[],settings:{secret:'private-test-credential'},project:p,clientId:'test-client'})
const unitRoot=path.join(temp,'unit'),db=new TaskDatabase(unitRoot),base=project(),unitStore=new WorkspaceStore(path.join(temp,'unit-workspace')),writer=new ProjectWriter(unitStore,db)
await unitStore.saveProject(base)
let a=db.submit(input(base,'same'),'test-release');assert.equal(db.submit(input(base,'same'),'next-release').id,a.id)
assert(!String(await fs.readFile(path.join(unitRoot,'tasks.sqlite'))).includes('private-test-credential'))
db.patch(a.id,{status:'running'});db.saveStep(a.id,'image','done',{result:'saved'});db.recoverLostWorkers();assert.equal(db.task(a.id).status,'interrupted');assert.equal(db.step(a.id,'image').state,'done');db.resume(a.id);assert.equal(db.task(a.id).release,'test-release')
console.log('PASS SQLite 幂等、凭据加密、进程恢复与旧执行版本固定')
const b={...base,subjects:[{id:'s',description:'原始',designSheetAssetId:undefined}],resourceHistories:{},agentState:{activeConversationId:'a',messages:[{id:'a1',content:'旧对话'}],conversations:[]}}
const incoming=structuredClone(b);incoming.subjects[0].description='模型修改';incoming.resourceHistories={s:{versions:[{id:'v',outputs:{output:'asset'}}]}};incoming.agentState.messages.push({id:'reply',content:'原对话回复'})
const current=structuredClone(b);current.subjects[0].description='用户正在输入';current.agentState={activeConversationId:'b',messages:[{id:'b1',content:'新对话'}],conversations:[{id:'a',messages:b.agentState.messages}]}
const merged=mergeProjectChanges(b,incoming,current)
assert.equal(merged.subjects[0].description,'用户正在输入');assert.equal(merged.resourceHistories.s.versions[0].id,'v');assert.equal(merged.agentState.messages[0].id,'b1');assert(merged.agentState.conversations.find(c=>c.id==='a').messages.some(m=>m.id==='reply'))
assert.equal(mergeProjectChanges(b,{...b,subjects:[{id:'s',description:'迟到结果'}]},{...b,subjects:[]}).subjects.length,0)
const p0=await unitStore.project(base.id),pHuman=structuredClone(p0);pHuman.name='用户修改';await unitStore.saveProject(pHuman);const workerSave=await writer.save({project:{...p0,name:'后台修改'},base:p0},a.id);assert.equal((await unitStore.project(base.id)).name,'用户修改');assert.equal(workerSave.name,'后台修改')
console.log('PASS 三方合并保留输入、候选历史、删除操作及切换前对话的回复')
db.close()
let service,vite,browser,page,releaseImage,imageReceived=false,imageBase64='',imageRequests=0,speechRequests=0,providerMode='sync',asyncReady=false,polls=0
const fixture=httpServer(async(req,res)=>{
 res.setHeader('Access-Control-Allow-Origin','*');res.setHeader('Access-Control-Allow-Headers','*');res.setHeader('Access-Control-Allow-Methods','GET,POST,OPTIONS')
 if(req.method==='OPTIONS'){res.writeHead(204);res.end();return}
 if(req.method==='GET'&&req.url.includes('/tasks/')){polls++;res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({data:{status:asyncReady?'completed':'processing',result:{images:[{url:'http://127.0.0.1:'+fixture.address().port+'/result.png'}]}}}));return}
 if(req.method==='GET'){res.writeHead(200,{'Content-Type':'image/png'});res.end(Buffer.from(imageBase64,'base64'));return}
 if(req.url.includes('SpeechSynthesizer')){
  speechRequests++;const samples=24000,wav=Buffer.alloc(44+samples*2);wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(24000,24);wav.writeUInt32LE(48000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(samples*2,40);for(let i=0;i<samples;i++)wav.writeInt16LE(Math.round(Math.sin(i*2*Math.PI*220/24000)*5000),44+i*2)
  res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({output:{audio:{data:wav.toString('base64')}}}));return
 }
 imageRequests++;imageReceived=true
 if(providerMode==='lost'){req.socket.destroy();return}
 if(providerMode==='sync')await new Promise(resolve=>{releaseImage=resolve})
 res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(providerMode==='async'?{data:[{task_id:'provider-'+imageRequests,status:'submitted'}]}:{data:[{b64_json:imageBase64}]}))
})
const require=createRequire(import.meta.url),{chromium}=require(process.env.JULIU_PLAYWRIGHT_PATH||'playwright')
const origin='http://127.0.0.1:5241',errors=[]
async function startWeb(){vite=await viteServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(temp,'vite-cache'),server:{host:'127.0.0.1',port:5241,strictPort:true,watch:null}});await vite.listen()}
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function until(fn,label,timeout=60000){const end=Date.now()+timeout;while(Date.now()<end){const value=await fn();if(value)return value;await sleep(100)}throw Error('Timeout '+label)}
const api=async(route,data)=>{const res=await fetch(service.origin+'/__juliu-tasks/'+route,{method:data?'POST':'GET',headers:{Authorization:'Bearer '+service.secret,'Content-Type':'application/json'},...(data?{body:JSON.stringify(data)}:{})});const b=await res.json();if(!res.ok)throw Error(b.error);return b}
try{
 await new Promise(resolve=>fixture.listen(0,'127.0.0.1',resolve))
 service=await startTaskServer({root:process.env.JULIU_EXECUTOR_DIR,workspace:process.env.JULIU_WORKSPACE_DIR})
 await startWeb()
 browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});page=await browser.newPage();page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')console.log('BROWSER',m.text().slice(0,300))})
 await page.goto(origin);await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__)
 imageBase64=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=512;c.height=512;const ctx=c.getContext('2d'),data=ctx.createImageData(512,512);let seed=1;for(let i=0;i<data.data.length;i+=4){seed=(seed*1664525+1013904223)>>>0;data.data[i]=seed%256;data.data[i+1]=(seed>>>8)%256;data.data[i+2]=(seed>>>16)%256;data.data[i+3]=255}ctx.putImageData(data,0,0);return c.toDataURL('image/png').split(',')[1]})
 const id=await page.evaluate(async(endpoint)=>{const {useProjectStore,useSettingsStore}=await import('/src/stores/index.ts');const p=useProjectStore(),s=useSettingsStore();await s.ensureHydrated();await p.ensureLoaded();await p.createNamed('独立后台验收');s.update({assistantEngine:'api'});s.patchImage({baseUrl:endpoint,apiKey:'fixture-only',model:'gpt-image-1',provider:'custom',adapter:{type:'openai-images'}});await s.flush();p.setSubjects([{id:'test-sub',name:'林川',kind:'person',description:'穿米白外套',sheetPrompt:'成年男子，米白外套，四视图，纯白底'}]);p.setScript({...p.current.script,content:'林川走到断桥前。',topic:'归途',style:'photorealistic',playReady:true});p.addCanvasNode({id:'subject-test-sub',type:'subject',position:{x:0,y:0},data:{subjectId:'test-sub',label:'林川'},status:'idle'});await p.save();return p.current.id},'http://127.0.0.1:'+fixture.address().port+'/v1')
 // Mock renderer sleeps, then creates a real PNG and publishes normal resource history.
 await page.evaluate(()=>{window.taskStart=(async()=>{const {generateSubjectSheet}=await import('/src/services/canvas/runner.ts');const {useProjectStore}=await import('/src/stores/index.ts');try{await generateSubjectSheet(useProjectStore().current.subjects[0]);window.taskOutcome='done'}catch(e){window.taskOutcome=e.message}})()})
 const first=await until(async()=>{const all=(await api('list')).tasks;const task=all.find(t=>t.projectId===id);if(!task){const outcome=await page.evaluate(()=>window.taskOutcome);if(outcome)throw Error(outcome)}return task},'first task submitted',180000)
 console.log('TASK',first.id,first.status,first.release)
 await until(()=>imageReceived,'image provider submission')
 await page.close();page=undefined
 await vite.close();vite=undefined
 releaseImage()
 const done=await until(async()=>{const t=await api('task?id='+first.id);if(['failed','interrupted','uncertain'].includes(t.status))throw Error(JSON.stringify(t));return t.status==='succeeded'&&t},'worker completes without UI',120000)
 const saved=await service.store.project(id);assert.equal(imageRequests,1);assert(saved.subjects[0].designSheetAssetId);assert.equal((await service.store.assets(false,id)).length,1)
 console.log('PASS 关闭页面及 Web 服务后独立执行器仍完成图片，素材与结果历史落盘')
 await startWeb();page=await browser.newPage();await page.goto(origin);await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__)
 await until(()=>page.evaluate(async()=>{const {backgroundTasks}=await import('/src/services/executor/client.ts');return backgroundTasks.value.some(t=>t.status==='succeeded')}),'UI reconnect')
 assert.equal((await api('status')).pid,process.pid)
 console.log('PASS Web 重新启动连接原任务服务，刷新后读取已完成状态')
 // Exercise real offline FFmpeg in the independent browser, with no renderer open.
 let exportProject=await service.store.project(id)
 exportProject.settings={...exportProject.settings,width:320,height:240,fps:10,burnCaptions:false}
 exportProject.shots=[{id:'export-shot',index:1,duration:1,imageAssetId:exportProject.subjects[0].designSheetAssetId,description:'后台合成验收',voiceover:'回家吧。',audioMode:'tts'}]
 exportProject.timeline=[{id:'export-clip',shotId:'export-shot',startTime:0,duration:1,sourceIn:0,enabled:true,transitionIn:'none',transitionDuration:0}]
 await service.store.saveProject(exportProject)
 const speechSettings=structuredClone(service.tasks.input(first.id).settings),speechEndpoint='http://127.0.0.1:'+fixture.address().port
 speechSettings.tts={...speechSettings.tts,baseUrl:speechEndpoint,apiKey:'fixture-only',model:'cosyvoice-v2'}
 speechSettings.ttsProfiles=speechSettings.ttsProfiles.map(t=>t.id===speechSettings.activeTtsId?{...t,...speechSettings.tts}:t)
 const speechJob=await api('submit',{...service.tasks.input(first.id),project:exportProject,settings:speechSettings,requestKey:'offline-speech',operation:'runner.generateShotAudio',args:[exportProject.shots[0]]})
 await page?.close();page=undefined;await vite?.close();vite=undefined
 await until(async()=>{const t=await api('task?id='+speechJob.id);if(['failed','uncertain','interrupted'].includes(t.status))throw Error(JSON.stringify(t));return t.status==='succeeded'},'background speech',60000)
 exportProject=await service.store.project(id);assert(exportProject.shots[0].audioAssetId);assert.equal(speechRequests,1)
 console.log('PASS 关闭 Web 后后台配音完成，真实 WAV 通过质量检查并保存素材及历史')
 const exportJob=await api('submit',{...service.tasks.input(first.id),projectId:id,project:exportProject,requestKey:'offline-export',operation:'final.generateFinalCut',args:[{$undefined:true},'mp4']})
 await page?.close();page=undefined;await vite?.close();vite=undefined
 await until(async()=>{const t=await api('task?id='+exportJob.id);if(['failed','interrupted','uncertain'].includes(t.status))throw Error(JSON.stringify(t));return t.status==='succeeded'},'offline FFmpeg export',120000)
 const exported=await service.store.project(id),video=(await service.store.assets(false,id)).find(a=>a.id===exported.finalVideoAssetId)
 assert(video?.size>1000);assert.equal(video.kind,'video')
 console.log('PASS 关闭 Web 后独立执行器离线合成真实 MP4，成片素材及历史保存成功')
 // Restart the executor itself after an asynchronous provider accepted the job.
 const template=service.tasks.input(first.id)
 async function submitImage(key){const p=structuredClone(template.project);p.id=key;p.name=key;delete p.storageRevision;delete p.folderPath;await service.store.saveProject(p);const settings=structuredClone(template.settings);settings.image.provider='apimart';settings.image.adapter=undefined;settings.images=settings.images.map(i=>i.id===settings.activeImageId?{...i,provider:'apimart',adapter:undefined}:i);return api('submit',{...template,projectId:key,project:p,settings,requestKey:key})}
 providerMode='async';imageReceived=false;const beforeResume=imageRequests;const resumable=await submitImage('resume-provider')
 await until(()=>polls>0,'provider ID polling')
 await page?.close();page=undefined;await vite?.close();vite=undefined;await service.close();service=undefined
 service=await startTaskServer({root:process.env.JULIU_EXECUTOR_DIR,workspace:process.env.JULIU_WORKSPACE_DIR})
 assert.equal((await api('task?id='+resumable.id)).status,'interrupted');asyncReady=true;await api('resume',{id:resumable.id})
 const resumed=await until(async()=>{const t=await api('task?id='+resumable.id);if(['failed','uncertain'].includes(t.status))throw Error(JSON.stringify(t));return t.status==='succeeded'&&t},'provider task recovered',90000)
 assert.equal(imageRequests,beforeResume+1);assert.equal(resumed.release,resumable.release);assert((await service.store.project('resume-provider')).subjects[0].designSheetAssetId)
 console.log('PASS 执行器重启后重用提交响应中的原任务 ID，仅查询同一任务，没有再次付费提交')
 // A server that drops the acceptance response must never trigger an automatic paid replay.
 providerMode='lost';const beforeLost=imageRequests,lost=await submitImage('lost-acceptance')
 await until(async()=>{const t=await api('task?id='+lost.id);return t.status==='uncertain'},'unknown acceptance')
 await api('resume',{id:lost.id});await until(async()=>{const t=await api('task?id='+lost.id);return t.status==='uncertain'},'unknown acceptance remains guarded')
 assert.equal(imageRequests,beforeLost+1)
 console.log('PASS 受理响应丢失时持久标记待核对，继续原任务也不会重复提交')
 // A queued cancellation is durable and never reaches the provider.
 await api('control',{action:'drain'});const beforeCancel=imageRequests,cancelled=await submitImage('cancel-queued');await api('cancel',{id:cancelled.id});assert.equal((await api('task?id='+cancelled.id)).status,'cancelled');await api('control',{action:'resume'});await sleep(500);assert.equal(imageRequests,beforeCancel)
 console.log('PASS 排空模式保留队列，取消排队任务不产生外部请求')
 assert.deepEqual(errors,[])
}finally{
 await page?.close().catch(()=>{});await browser?.close().catch(()=>{});await vite?.close().catch(()=>{});await service?.close().catch(()=>{});fixture.closeAllConnections();await new Promise(r=>fixture.close(r))
 console.log('Fixture directory:',temp)
}
