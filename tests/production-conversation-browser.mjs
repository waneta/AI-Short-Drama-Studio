/** Both engines, frozen context, archived results, UI persistence, failure and cancellation. Synthetic models only. */
import assert from 'node:assert/strict'
import {createServer as httpServer} from 'node:http'
import {createServer as viteServer} from 'vite'
import {createRequire} from 'node:module'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
const require=createRequire(import.meta.url),{chromium}=require(process.env.JULIU_PLAYWRIGHT_PATH || 'playwright')
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mesa-production-context-'))
process.env.JULIU_EXECUTOR_DISABLED='1'
process.env.JULIU_WORKSPACE_DIR=path.join(temp,'workspaces')
process.env.JULIU_AGENT_DATA_DIR=path.join(temp,'agent')
const requests=[],codex=[],errors=[]
const model=httpServer(async(req,res)=>{
 const chunks=[];for await(const chunk of req)chunks.push(chunk)
 const body=JSON.parse(Buffer.concat(chunks));requests.push(body)
 res.writeHead(200,{'Content-Type':'text/event-stream'})
 for(const [delta,finish_reason] of [[{role:'assistant',content:'已读取项目结果。'},null],[{},'stop']])res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:body.model,choices:[{index:0,delta,finish_reason}]})+'\n\n')
 res.end('data: [DONE]\n\n')
})
let vite,browser
try {
 await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve))
 vite=await viteServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(temp,'vite-cache'),optimizeDeps:{entries:['index.html'],include:['@vue-flow/core','@vue-flow/background']},server:{port:5221,strictPort:true,watch:null}});await vite.listen()
 browser=await chromium.launch({executablePath:process.env.CHROME_BIN || '/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
 const page=await browser.newPage({viewport:{width:1500,height:1050}})
 page.on('pageerror',error=>errors.push(error.message))
 await page.route('**/__juliu-codex/run',async route=>{
  const body=route.request().postDataJSON();codex.push(body)
  await route.fulfill({contentType:'application/x-ndjson',body:JSON.stringify({type:'started',runId:'fixture',token:'fixture'})+'\n'+JSON.stringify({type:'done',text:'Codex 已读取项目结果。',model:'fixture-codex'})+'\n'})
 })
 await page.goto('http://127.0.0.1:5221');await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__)
 const projectId=await page.evaluate(async endpoint=>{
  localStorage.setItem('aicut:guide:canvas','done')
  const {useProjectStore,useSettingsStore}=await import('/src/stores/index.ts')
  const p=useProjectStore(),s=useSettingsStore();await s.ensureHydrated();s.update({assistantEngine:'api'});s.patchLlm({baseUrl:endpoint,apiKey:'synthetic-fixture-only',model:'fixture-model'});await p.createNamed('共享创作会话验收')
  p.setAgentState({...p.current.agentState,sharedConstraints:'启动约束：写实与米白服装。',messages:[{id:'requirement',role:'user',engine:'api',content:'原对话要求：保留原文结局。',createdAt:Date.now()}]})
  await p.save();await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/studio');return p.current.id
 },`http://127.0.0.1:${model.address().port}/v1`)
 // Hold the task before model submission, then switch chat and edit the shared requirements.
 await page.evaluate(async()=>{
  const {withProductionTask}=await import('/src/services/assistant/productionTask.ts'),{callLLM}=await import('/src/services/ai/client.ts')
  const gate=new Promise(resolve=>window.releaseProduction=resolve)
  window.production=withProductionTask({key:'roles',nodeId:'script',label:'提炼角色',summarize:()=>({content:'已保存 5 个角色，下一步可提炼场景。',canvasResults:[{nodeId:'script',label:'剧本',detail:'查看剧本'}]})},async signal=>{await gate;return callLLM({messages:[{role:'user',content:'只回复完成'}],signal})})
 })
 await page.waitForFunction(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.agentState.workflows?.length===1})
 await page.evaluate(async()=>{
  const {startAgentConversation}=await import('/src/services/canvas/taskStore.ts'),{useProjectStore}=await import('/src/stores/index.ts')
  await startAgentConversation();const p=useProjectStore();p.setAgentState({...p.current.agentState,sharedConstraints:'修改后的约束：红色服装。'});await p.save();window.releaseProduction();await window.production
 })
 assert.equal(requests.length,1)
 let serialized=JSON.stringify(requests[0]);assert(serialized.includes('启动约束'));assert(serialized.includes('原对话要求'));assert(!serialized.includes('修改后的约束'));assert(!serialized.includes('synthetic-fixture-only'))
 const archived=await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.agentState})
 assert.equal(archived.messages.length,0);assert.equal(archived.workflows[0].status,'success');assert.match(archived.conversations.find(c=>c.id==='legacy').messages.at(-1).content,/5 个角色/)
 // The director sees the completion from the original chat plus the latest project-level constraint.
 await page.evaluate(async()=>{
  const {switchAgentConversation,appendAgentMessage}=await import('/src/services/canvas/taskStore.ts'),{runAssistantTurn}=await import('/src/services/assistant/codexEngine.ts')
  await switchAgentConversation('legacy');const message=await appendAgentMessage('user','核对制作进度，先不要生成。')
  await runAssistantTurn([],'核对制作进度，先不要生成。',()=>{},{canvasChat:true,currentMessageId:message.id})
 })
 serialized=JSON.stringify(requests.at(-1));assert(serialized.includes('5 个角色'));assert(serialized.includes('修改后的约束'))
 const sessionsDir=path.join(temp,'workspaces',projectId,'.agent','sessions')
 assert.equal((await fs.readdir(sessionsDir)).filter(f=>f.endsWith('.jsonl')).length,1,'only the director uses persistent native API history')
 // Independent Codex text tasks get the same shared state without inheriting API-private chat.
 await page.evaluate(async()=>{
  const {useSettingsStore}=await import('/src/stores/index.ts'),{withProductionTask}=await import('/src/services/assistant/productionTask.ts'),{callLLM}=await import('/src/services/ai/client.ts')
  useSettingsStore().update({assistantEngine:'codex'})
  for(const key of ['scenes','shots'])await withProductionTask({key,nodeId:'script',label:key==='scenes'?'提炼场景':'提炼分镜',summarize:()=>({content:key==='scenes'?'已保存 2 个场景。':'已保存 8 个分镜。'})},signal=>callLLM({messages:[{role:'user',content:'只回复完成'}],signal}))
 })
 assert.equal(codex.length,2);assert(codex.every(r=>r.kind==='text'));assert.notEqual(codex[0].conversationId,codex[1].conversationId)
 for(const request of codex){assert(request.prompt.includes('修改后的约束'));assert(request.prompt.includes('5 个角色'));assert(request.prompt.includes('保留原文结局'))}
 await page.evaluate(async()=>{
  const {appendAgentMessage}=await import('/src/services/canvas/taskStore.ts'),{runAssistantTurn}=await import('/src/services/assistant/codexEngine.ts')
  const message=await appendAgentMessage('user','核对制作进度，先不要生成。');await runAssistantTurn([],'核对制作进度，先不要生成。',()=>{},{canvasChat:true,currentMessageId:message.id})
 })
 assert.equal(codex.at(-1).kind,'agent');assert(codex.at(-1).prompt.includes('已保存 8 个分镜'));assert(codex.at(-1).prompt.includes('修改后的约束'))
 // Failed and cancelled subtasks get terminal receipts and never claim successful completion.
 await page.evaluate(async()=>{
  const {withProductionTask}=await import('/src/services/assistant/productionTask.ts')
  const options={key:'failure',nodeId:'script',label:'失败任务',summarize:()=>({content:'错误的成功声明'})}
  await withProductionTask(options,async()=>{throw Error('模拟上游失败')}).catch(()=>{})
  const controller=new AbortController()
  const pending=withProductionTask({...options,key:'cancel',label:'取消任务'},signal=>new Promise((resolve,reject)=>{signal.addEventListener('abort',()=>reject(signal.reason),{once:true});controller.abort(new DOMException('任务已取消','AbortError'))}),controller.signal)
  await pending.catch(()=>{})
 })
 const states=await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.agentState})
 assert.deepEqual(states.workflows.slice(-2).map(r=>r.status),['failed','cancelled']);assert(!states.messages.some(m=>m.content==='错误的成功声明'))
 // Normal user dialogue updates a read-only plan without a second editor.
 await page.evaluate(async()=>{const {appendAgentMessage}=await import('/src/services/canvas/taskStore.ts'),{useProjectStore}=await import('/src/stores/index.ts');await appendAgentMessage('user','全片时长定为 120 秒。');await useProjectStore().save()})
 if(await page.locator('.agent-toggle').isVisible())await page.locator('.agent-toggle').click()
 await page.locator('.project-constraints summary').click()
 await page.locator('.production-plan dd').filter({hasText:'120 秒'}).waitFor()
 assert.equal(await page.locator('.production-plan textarea').count(),0)
 assert.equal(await page.getByRole('button',{name:'保存约束',exact:true}).count(),0)
 await page.screenshot({path:path.join(temp,'shared-context.png'),fullPage:true})
 const projectFile=path.join(temp,'workspaces',projectId,'project.json'),disk=JSON.parse(await fs.readFile(projectFile,'utf8'))
 assert.equal(disk.agentState.productionDecisions.find(d=>d.key==='duration').value,'120 秒');assert.equal(disk.agentState.workflows.length,5)
 await page.evaluate(async()=>{
  const {withProductionTask}=await import('/src/services/assistant/productionTask.ts'),{useProjectStore}=await import('/src/stores/index.ts')
  window.unfinished=withProductionTask({key:'interrupted',nodeId:'script',label:'刷新中断任务',summarize:()=>({content:'不得出现的完成记录'})},()=>new Promise(()=>{}))
  while(useProjectStore().current.agentState.workflows.length<6)await new Promise(resolve=>setTimeout(resolve,20))
  await useProjectStore().flushForUpdate()
 })
 await page.reload();await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__)
 await page.evaluate(async id=>{const {useProjectStore}=await import('/src/stores/index.ts');await useProjectStore().load(id)},projectId)
 const restored=await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.agentState})
 assert.equal(restored.workflows.length,6);assert.equal(restored.workflows.at(-1).status,'cancelled');assert(restored.messages.at(-1).content.includes('重新打开而中断'));assert(restored.messages.some(m=>m.content.includes('已保存 8 个分镜')));assert.deepEqual(errors,[])
 console.log('PASS API 与 Codex 独立子任务共享约束、原对话结果回传、启动快照隔离、导演读取制作记录、失败与取消状态、界面保存与刷新恢复')
 console.log('Evidence:',temp)
} finally {await browser?.close();await vite?.close();model.closeAllConnections();await new Promise(resolve=>model.close(resolve))}
