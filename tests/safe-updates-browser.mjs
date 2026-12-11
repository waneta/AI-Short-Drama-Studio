/** Exercise update draining against real Vite restarts in a temporary workspace; no model calls. */
import assert from 'node:assert/strict'
import {createServer} from 'vite'
import {createRequire} from 'node:module'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
const require=createRequire(import.meta.url),{chromium}=require(process.env.JULIU_PLAYWRIGHT_PATH||'playwright')
process.env.JULIU_EXECUTOR_DISABLED='1'
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'juliu-safe-updates-'))
process.env.JULIU_WORKSPACE_DIR=path.join(temp,'workspaces');process.env.JULIU_AGENT_DATA_DIR=path.join(temp,'agent')
const origin='http://127.0.0.1:5237',errors=[]
let vite,browser,page,other,releaseBackend
// Simulate an open read and an unfinished write on the normal executor bridge paths.
const heldRequests = new Map()
const delayedExecutor = { name: 'test-delayed-executor', configureServer(server) {
  server.middlewares.use((req, res, next) => {
    if (!req.headers['x-test-hold']) return next()
    heldRequests.set(req.url, res)
    res.on('close', () => heldRequests.delete(req.url))
    res.writeHead(200); res.flushHeaders()
  })
} }
const documents = new Map()
async function until(run,label){const end=Date.now()+30000;while(Date.now()<end){try{if(await run())return}catch{}await new Promise(r=>setTimeout(r,100))}const barrier=globalThis[Symbol.for('juliu.maintenance.v1')];console.log('BARRIER',barrier&&{pending:barrier.pending,draining:barrier.draining,applying:barrier.applying,error:barrier.error,holds:barrier.holds.size,clients:[...barrier.clients].map(([id,c])=>({id,...c,age:Date.now()-c.seen}))});throw Error('Timeout: '+label)}
async function uiReady(p=page){await p.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__);await until(()=>p.evaluate(async()=>!!(await import('/src/services/safeUpdates.ts')).safeUpdateState.value),'update registration');documents.set(p,await p.evaluate(()=>window.safeTestDocument ||= crypto.randomUUID()))}
async function version(){return(await(await fetch(origin+'/__juliu-agent/status',{headers:{'X-Juliu-Agent':'1'}})).json()).instanceId}
async function unchanged(before){await new Promise(r=>setTimeout(r,900));assert.equal(await version(),before)}
async function pending(){await page.locator('.safe-update').waitFor()}
async function apply(){await page.locator('.safe-update button').filter({hasText:/保存并更新|重试更新/}).click();await until(()=>page.evaluate(async()=>(await import('/src/services/safeUpdates.ts')).safeUpdateState.value.draining),'draining')}
async function updated(before){await until(async()=>await version()!==before,'server restart');await until(()=>page.evaluate(old=>window.safeTestDocument!==old && !!document.querySelector('#app')?.__vue_app__,documents.get(page)),'page reload');await uiReady();await until(()=>page.locator('.safe-update').count().then(n=>!n),'update banner cleared')}
async function state(){return page.evaluate(async()=>({operations:(await import('/src/services/taskActivity.ts')).activeOperations.value,project:(await import('/src/stores/index.ts')).useProjectStore().current}))}
try{
 vite=await createServer({plugins:[delayedExecutor],mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(temp,'vite-cache'),logLevel:'error',server:{host:'127.0.0.1',port:5237,strictPort:true,watch:null}});await vite.listen()
 browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});const context=await browser.newContext();page=await context.newPage();page.on('pageerror',e=>errors.push(e.message))
 await page.goto(origin);await uiReady()
 await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');const p=useProjectStore();await p.createNamed('安全更新隔离测试');p.addCanvasNode({id:'update-prompt',type:'imageGen',position:{x:0,y:0},status:'idle',data:{label:'测试图',prompt:'原始提示词'}});await p.save()})
 // A slow read and a write overlap. Only the write holds the update until it finishes.
 const readRoute='/__juliu-tasks/list', writeRoute='/__juliu-tasks/submit'
 const maintenanceStatus=async()=>await (await fetch(origin+'/__juliu-maintenance/status',{headers:{'X-Juliu-Maintenance':'1'}})).json()
 const idleVersion=await version()
 const read=await fetch(origin+readRoute,{headers:{'X-Test-Hold':'1'}})
 const write=await fetch(origin+writeRoute,{method:'POST',headers:{'X-Test-Hold':'1'}})
 assert.equal((await maintenanceStatus()).backendBusy,1)
 await vite.restart();await pending();await apply();await unchanged(idleVersion)
 heldRequests.get(writeRoute).end();await write.text()
 assert(heldRequests.has(readRoute))
 await updated(idleVersion);await read.body.cancel().catch(()=>{})
 console.log('PASS 任务列表读取保持打开也能更新，未完成的写入仍受保护')
 // A genuine node job includes delayed persistence, and cannot be HMR-replaced or restarted.
 let before=await version()
 await page.evaluate(async()=>{window.updateMarker='old-page';const {withNodeJob}=await import('/src/services/canvas/jobs.ts');const {useProjectStore}=await import('/src/stores/index.ts');window.nodeRun=withNodeJob('update-fixture',async()=>{await new Promise(r=>window.finishWork=r);useProjectStore().current.name='任务已完成但尚未保存';await new Promise(r=>window.finishSave=r);useProjectStore().current.name='任务结果已保存';await useProjectStore().save()})})
 vite.ws.send({type:'update',updates:[{type:'js-update',path:'/src/App.vue',acceptedPath:'/src/App.vue',timestamp:Date.now()}]});await pending();await unchanged(before);assert.equal(await page.evaluate(()=>window.updateMarker),'old-page')
 await vite.restart();await unchanged(before);await apply();await unchanged(before)
 await page.evaluate(()=>window.finishWork());await until(()=>page.evaluate(()=>!!window.finishSave),'persistence phase');await unchanged(before)
 await page.evaluate(()=>window.finishSave());await updated(before);assert.equal((await state()).project.name,'任务结果已保存')
 console.log('PASS 前端热更新和后端重启均延后，节点任务及结果保存完成后才更新；页面重载后结果仍在')
 // Resource and prompt operations are independent of withNodeJob and still hold the barrier.
 before=await version()
 await page.evaluate(async()=>{const {withResourceRun}=await import('/src/services/canvas/resourceVersionActions.ts');const {withPromptOptimization}=await import('/src/services/canvas/promptHistory.ts');window.resourceRun=withResourceRun({type:'imageGen',id:'update-prompt'},undefined,()=>new Promise(r=>window.finishResource=r));window.promptRun=withPromptOptimization('update-prompt',[],undefined,()=>new Promise(r=>window.finishPrompt=r))})
 await until(()=>page.evaluate(()=>!!window.finishResource&&!!window.finishPrompt),'resource and prompt work')
 vite.ws.send({type:'full-reload',path:'*'});await pending();await apply();await unchanged(before)
 await page.evaluate(()=>window.finishResource());await unchanged(before)
 await page.evaluate(()=>window.finishPrompt('优化后提示词'));await updated(before)
 const prompt=(await state()).project.promptHistories['update-prompt'];assert.equal(prompt.events.find(e=>e.kind==='optimize').status,'success');assert(prompt.versions.some(v=>v.text==='优化后提示词'))
 console.log('PASS 不依赖节点锁的素材生成和提示词优化也受保护，等待两个任务及历史记录保存完毕')
 // An active second tab participates; the initiating page cannot bypass it.
 other=await context.newPage()
 // Suspend heartbeat polling on this tab to exercise immediate notification of the save request.
 await other.addInitScript(()=>{const interval=window.setInterval;window.setInterval=(fn,ms,...args)=>ms===1000?0:interval(fn,ms,...args)})
 other.on('pageerror',e=>errors.push(e.message));await other.goto(origin);await uiReady(other)
 before=await version();await other.evaluate(async()=>{const {withAssistantTask}=await import('/src/services/assistant/state.ts');window.otherTask=withAssistantTask(()=>new Promise(r=>window.finishOther=r))})
 await new Promise(r=>setTimeout(r,200));await vite.restart();await pending();await apply();await unchanged(before)
 await until(()=>other.evaluate(async()=>(await import('/src/services/taskActivity.ts')).updateDraining.value),'background tab notified with its heartbeat paused')
 await other.evaluate(()=>window.finishOther());await updated(before);await uiReady(other);await other.close();other=undefined
 console.log('PASS 另一标签页的AI任务阻止本页重启，全部页面收尾并保存后统一更新')
 // A backend hold survives a disconnected frontend observer.
 const maintenance=await vite.ssrLoadModule('/scripts/maintenance.ts');releaseBackend=maintenance.holdServerTask();before=await version();await vite.restart();await pending();await apply();await unchanged(before);assert.match(await page.evaluate(async()=>{const {withNodeJob}=await import('/src/services/canvas/jobs.ts');try{await withNodeJob('new-root',async()=>{})}catch(e){return e.message}return 'unexpected start'}),/正在准备更新/);releaseBackend();releaseBackend=undefined;await updated(before)
 console.log('PASS 后台独立任务持有更新屏障，即使浏览器侧没有任务，也不会提前重启')
 // Save errors must never be converted into permission to restart; postponing restores normal work.
 before=await version();await page.evaluate(async()=>{const p=(await import('/src/stores/index.ts')).useProjectStore();window.originalSave=p.flushForUpdate;p.flushForUpdate=async()=>{throw Error('模拟磁盘保存失败')}})
 await vite.restart();await pending();await apply();await page.locator('.safe-update .error').filter({hasText:'模拟磁盘保存失败'}).waitFor();await unchanged(before)
 await page.locator('.safe-update button').filter({hasText:'稍后更新'}).click();await page.evaluate(async()=>{(await import('/src/stores/index.ts')).useProjectStore().flushForUpdate=window.originalSave});await unchanged(before)
 await page.evaluate(async()=>{const {withNodeJob}=await import('/src/services/canvas/jobs.ts');try{await withNodeJob('failure-fixture',async()=>{throw Error('模拟取消清理')})}catch{}return true});assert.deepEqual((await state()).operations,[])
 await apply();await updated(before)
 console.log('PASS 保存失败阻止更新；稍后更新恢复工作；任务失败正确释放保护，不遗留永久忙碌状态')
 // A deliberate refresh is warned while work is running, and draining rejects a new root job.
 await page.evaluate(async()=>{const {withNodeJob}=await import('/src/services/canvas/jobs.ts');window.warnTask=withNodeJob('warn-fixture',()=>new Promise(r=>window.finishWarn=r))});await page.locator('body').click({position:{x:4,y:4}})
 const dialog=page.waitForEvent('dialog');const reload=page.reload().catch(()=>{});const warning=await dialog;assert.equal(warning.type(),'beforeunload');await warning.dismiss();await reload;assert((await state()).operations.length);await page.evaluate(()=>window.finishWarn())
 console.log('PASS 正在执行操作时手动刷新有离开提醒，取消刷新后原任务仍继续')
 assert.deepEqual(errors,[]);console.log('PASS 无浏览器异常；隔离工作区、未请求真实模型、未改用户项目')
}finally{releaseBackend?.();await other?.close();await browser?.close();await vite?.close();await fs.rm(temp,{recursive:true,force:true})}
