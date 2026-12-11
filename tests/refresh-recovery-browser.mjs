/** Real refresh/reconnect workflows against gated synthetic Responses, in an isolated workspace. */
import assert from 'node:assert/strict'
import {createServer as httpServer} from 'node:http'
import {createServer as viteServer} from 'vite'
import {createRequire} from 'node:module'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
const require=createRequire(import.meta.url),{chromium}=require(process.env.JULIU_PLAYWRIGHT_PATH||'playwright')
process.env.JULIU_EXECUTOR_DISABLED='1'
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'juliu-refresh-recovery-'))
process.env.JULIU_WORKSPACE_DIR=path.join(temp,'workspaces');process.env.JULIU_AGENT_DATA_DIR=path.join(temp,'agent')
const draft='# 归途\n**影像：**真人实拍。\n## 人物\n### 林川\n林川穿米白外套。\n## 环境与场景\n### 断桥\n断桥有灰色石柱。\n## 场景一\n外景｜断桥｜黄昏\n林川走到石柱前。\n林川：回家吧。'
const requests=[],errors=[];let mode='roster',release,held,fixtureFailure
const direction={world:'西方史诗奇幻',shapeLanguage:'直线剪影',palette:'米白与深褐',materials:'亚麻与皮革',rendering:'真人实拍'}
function payload(body){const user=body.input.findLast(i=>i.role==='user');const text=typeof user.content==='string'?user.content:user.content.map(p=>p.text||'').join('');const outer=JSON.parse(text.trim().split('\n')[0]);return Array.isArray(outer)?JSON.parse(outer.findLast(m=>m.role==='user').content):outer}
function respond(res,text,tool){
 const id='resp_'+requests.length,item=tool?{id:'fc_refresh',type:'function_call',call_id:typeof tool==='object'?'call_unsafe_'+requests.length:'call_refresh',name:'project_action',arguments:JSON.stringify(typeof tool==='object'?tool:{tool:'extract_cast',parameters:{extractStage:'subjects'}}),status:'completed'}:{id:'msg_refresh',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text,annotations:[]}]}
 res.writeHead(200,{'Content-Type':'text/event-stream'})
 const send=e=>res.write('event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n')
 send({type:'response.created',response:{id,status:'in_progress',output:[]}})
 send({type:'response.output_item.added',output_index:0,item:{...item,...(tool?{arguments:''}:{content:[]})}})
 if(tool)send({type:'response.function_call_arguments.delta',output_index:0,delta:item.arguments})
 else send({type:'response.output_text.delta',output_index:0,content_index:0,delta:text})
 send({type:'response.output_item.done',output_index:0,item})
 send({type:'response.completed',response:{id,status:'completed',output:[item],usage:{input_tokens:100,output_tokens:100,total_tokens:200}}});res.end()
}
const model=httpServer(async(req,res)=>{
 try{
  const chunks=[];for await(const c of req)chunks.push(c);const body=JSON.parse(Buffer.concat(chunks));const serialized=JSON.stringify(body.input),toolOutput=body.input.findLast(i=>i.type==='function_call_output')
  let kind,text,tool=false
  if(serialized.includes('你是剧本资产分类与角色设定提炼助手')){kind='roster';text=JSON.stringify({subjects:[{name:'林川',kind:'person',description:'穿米白外套',role:'归家者',voicePrompt:'成年男性，中低音，自然平静，吐字清楚，不使用夸张播音腔',fromReference:false}],props:[]})}
  else if(serialized.includes('你是影视美术设计师')){kind='design';const input=payload(body);text=JSON.stringify({direction,designs:input.assets.map(asset=>({assetKey:asset.assetKey,sourceFacts:['林川穿米白外套'],additions:['外套用皮革扣袢固定'],silhouette:'修长直筒轮廓',construction:'外套与内衬分层，扣袢沿门襟连接',palette:'米白主体与深褐扣袢',materials:'亚麻布纹与哑光皮革',distinctiveFeatures:'斜向门襟与双道扣袢',continuity:'门襟方向与扣袢位置一致'}))})}
  else if(serialized.includes('【不重复付费】')){kind='unsafe';const count=body.input.filter(i=>i.type==='function_call_output').length;tool=count<2?{tool:'generate_sheet',parameters:{subjectId:'s'}}:false;text='未重复生成，等待用户核对。'}
  else if(serialized.includes('【刷新提炼对话】')){kind=toolOutput?'agent-final':'agent-tool';tool=!toolOutput;text='提炼已完成，保留此前节点。'}
  else{kind='chat';text='刷新后的对话已完成。'}
  requests.push({kind,body})
  if(kind===mode){held=kind;await new Promise(resolve=>{release=resolve})}
  if(!res.destroyed)respond(res,text,tool)
 }catch(error){fixtureFailure=error;if(!res.headersSent)res.writeHead(500,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:error.message}}))}
})
let vite,browser,page
const origin='http://127.0.0.1:5236'
async function start(){vite=await viteServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(temp,'vite-cache'),server:{host:'127.0.0.1',port:5236,strictPort:true,watch:null}});await vite.listen()}
async function wait(fn){const until=Date.now()+25000;while(Date.now()<until){if(fixtureFailure)throw fixtureFailure;if(await page.evaluate(fn))return;await new Promise(r=>setTimeout(r,75))}throw Error('State timeout: '+String(fn))}
async function waitHeld(kind){for(let i=0;i<160;i++){if(fixtureFailure)throw fixtureFailure;if(held===kind)return;await new Promise(r=>setTimeout(r,50))}throw Error('No held '+kind+': '+JSON.stringify(requests.map(r=>r.kind)))}
async function setup(){
 held=undefined;release=undefined;requests.length=0
 await page.goto(origin);await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__)
 return page.evaluate(async({draft,endpoint})=>{
  localStorage.setItem('aicut:guide:canvas','done')
  const {useProjectStore,useSettingsStore}=await import('/src/stores/index.ts');const p=useProjectStore(),s=useSettingsStore();await s.ensureHydrated();await p.ensureLoaded();await p.createNamed('刷新恢复隔离验收')
  s.update({assistantEngine:'api',aiMode:'real'});s.patchLlm({baseUrl:endpoint,apiKey:'fixture-only',model:'gpt-6.2-sol'});await s.flush()
  p.setAgentState({...p.current.agentState,autonomy:'autopilot'})
  p.current.script={...p.current.script,content:draft,topic:'归途',style:'photorealistic',playReady:true}
  p.current.scenes=[{id:'keep-scene',name:'旧场景',description:'已有场景不得覆盖'}]
  p.addCanvasNode({id:'script',type:'script',position:{x:0,y:0},status:'idle',data:{label:'完整剧本'}})
  p.addCanvasNode({id:'keep-custom',type:'imageGen',position:{x:850,y:0},status:'idle',data:{label:'保留节点'}})
  await p.save();await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/studio');return p.current.id
 },{draft,endpoint:`http://127.0.0.1:${model.address().port}/v1`})
}
async function reload(){await page.reload();await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__);await page.locator('.sdoc').waitFor()}
async function extract(){await page.locator('.sdoc').getByRole('button',{name:'提炼角色',exact:true}).dispatchEvent('click')}
async function finished(){await wait(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');const {isNodeRunning}=await import('/src/services/canvas/jobs.ts');const p=useProjectStore().current;return p?.subjects?.length===1&&p.subjects[0].visualDesign&&!isNodeRunning('script')})}
async function chat(text){if(await page.locator('.agent-toggle').isVisible())await page.locator('.agent-toggle').click();await page.locator('.composer textarea').fill(text);await page.locator('.composer textarea').press('Enter')}
try{
 await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));await start()
 browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});page=await browser.newPage();page.on('pageerror',e=>errors.push(e.message))
 for(const step of ['roster','design']){
  mode=step;await setup();await extract();await waitHeld(step);const before=requests.length
  await reload();await wait(async()=>{const {isNodeRunning}=await import('/src/services/canvas/jobs.ts');return isNodeRunning('script')});assert(await page.locator('.sdoc.busy').count())
  await reload();await wait(async()=>{const {isNodeRunning}=await import('/src/services/canvas/jobs.ts');return isNodeRunning('script')});await new Promise(r=>setTimeout(r,250));assert.equal(requests.length,before)
  mode='none';release();await finished();assert.deepEqual(requests.map(r=>r.kind),['roster','design'])
  const state=await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');const p=useProjectStore();await p.save();return {scenes:p.current.scenes,nodes:p.current.canvas.nodes,pending:sessionStorage.getItem('juliu:extract-recovery:v1')}})
  assert.equal(state.scenes[0].id,'keep-scene');assert(state.nodes.some(n=>n.id==='keep-custom'));assert.equal(state.pending,'[]')
  console.log('PASS '+step+'阶段连续刷新两次，恢复执行状态并接收原请求结果；每阶段仅一次模型请求，已有节点保留')
 }
 mode='design';await setup();await extract();await waitHeld('design')
 await wait(async()=>{const p=(await import('/src/stores/index.ts')).useProjectStore().current;return p.subjects[0]?.visualDesignPending})
 await page.evaluate(async()=>{const p=(await import('/src/stores/index.ts')).useProjectStore();p.updateSubject(p.current.subjects[0].id,{name:'用户更名',description:'用户手改外貌',sheetPrompt:'用户手工提示词'});await p.save()})
 mode='none';release();await finished()
 const edited=await page.evaluate(async()=>(await import('/src/stores/index.ts')).useProjectStore().current.subjects[0])
 assert.equal(edited.name,'用户更名');assert.equal(edited.description,'用户手改外貌');assert.equal(edited.sheetPrompt,'用户手工提示词');assert(!edited.visualDesignPending)
 console.log('PASS 本地模式等待美术期间改名、外貌和提示词均保留，无重复角色节点')
 mode='chat';await setup();await chat('【刷新纯对话】请告诉我当前任务进度');await waitHeld('chat');await reload();await wait(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.agentState.tasks.some(t=>t.status==='running'&&t.resume)})
 await new Promise(r=>setTimeout(r,250));assert.equal(requests.length,1);mode='none';release()
 await wait(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.agentState.messages.some(m=>m.role==='assistant'&&m.content==='刷新后的对话已完成。')})
 const chatState=await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.agentState})
 assert.equal(chatState.messages.filter(m=>m.role==='user').length,1);assert.equal(chatState.messages.filter(m=>m.role==='assistant').length,1);assert.equal(chatState.tasks.length,1);assert.equal(chatState.tasks[0].status,'success');assert.equal(requests.length,1)
 console.log('PASS AI对话刷新后恢复同一轮；不重复用户消息、不重复模型请求，最终回复只保存一次')
 mode='design';await setup();await chat('【刷新提炼对话】只提炼角色，保留其他节点');await waitHeld('design');const before=requests.length
 await reload();await new Promise(r=>setTimeout(r,300));assert.equal(requests.length,before);mode='none';release();await finished()
 await wait(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.agentState.tasks.some(t=>t.status==='success')})
 assert.deepEqual(requests.map(r=>r.kind),['agent-tool','roster','design','agent-final'])
 const agentState=await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.agentState})
 assert.equal(agentState.messages.filter(m=>m.role==='user').length,1);assert.equal(agentState.tasks.length,1)
 console.log('PASS AI调用提炼工具期间刷新：恢复原工具及子模型请求、避免重复执行，主对话继续完成')
 mode='roster';await setup();await extract();await waitHeld('roster');await page.locator('.sdoc .cancel-job').click();await wait(async()=>{const {isNodeRunning}=await import('/src/services/canvas/jobs.ts');return !isNodeRunning('script')});release();await reload();await new Promise(r=>setTimeout(r,200));assert.equal(requests.length,1)
 console.log('PASS 取消恢复任务会停止原请求并清除恢复记录，刷新后不会再次执行')
 // Completed backend results must survive the tiny gap before the final chat message was saved.
 mode='none';await setup();await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');const p=useProjectStore();p.setAgentState({...p.current.agentState,messages:[{id:'cached-user',role:'user',engine:'api',content:'已完成任务',createdAt:Date.now()}],tasks:[{id:'cached-task',request:'已完成任务',engine:'api',model:'fixture',status:'success',completedTools:[],startedAt:Date.now(),resume:{text:'已完成任务',currentMessageId:'cached-user',conversationId:'legacy',serviceInstance:'completed',endpoint:'completed',reply:'已完成结果已恢复。'}}]});await p.save()})
 await reload();await wait(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.agentState.messages.some(m=>m.taskId==='cached-task')});await reload();await new Promise(r=>setTimeout(r,150));assert.equal(requests.length,0)
 assert.equal(await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.agentState.messages.filter(m=>m.taskId==='cached-task').length}),1)
 console.log('PASS 后端已完成但最终回复尚未落盘时刷新，从保存结果恢复且只追加一次，无模型请求')
 // A possibly paid operation that had started before refresh must not be invoked a second time.
 await setup();await page.evaluate(async endpoint=>{const {runPiAgent}=await import('/src/services/assistant/piTransport.ts');const {browserClientId}=await import('/src/services/assistant/transport.ts');const {registeredToolNames}=await import('/src/services/canvas/toolRegistry.ts');const {useProjectStore}=await import('/src/stores/index.ts');window.makeUnsafeInput=()=>({kind:'agent',requestId:'unsafe-fixture',clientId:browserClientId,projectId:useProjectStore().current.id,conversationId:'unsafe',model:{baseUrl:endpoint,apiKey:'fixture-only',model:'gpt-6.2-sol'},systemPrompt:'读取工具结果后汇报，不重复生成。',prompt:'【不重复付费】执行一次角色图请求',toolNames:registeredToolNames()});localStorage.setItem('unsafe-count','0');void runPiAgent(makeUnsafeInput(),{onTool:async()=>{localStorage.setItem('unsafe-count',String(Number(localStorage.getItem('unsafe-count'))+1));return new Promise(()=>{})}}).catch(()=>{})},`http://127.0.0.1:${model.address().port}/v1`)
 await wait(()=>localStorage.getItem('unsafe-count')==='1');await reload()
 const unsafe=await page.evaluate(async endpoint=>{const {runPiAgent}=await import('/src/services/assistant/piTransport.ts');const {browserClientId}=await import('/src/services/assistant/transport.ts');const {registeredToolNames}=await import('/src/services/canvas/toolRegistry.ts');const {useProjectStore}=await import('/src/stores/index.ts');return runPiAgent({kind:'agent',requestId:'unsafe-fixture',clientId:browserClientId,projectId:useProjectStore().current.id,conversationId:'unsafe',model:{baseUrl:endpoint,apiKey:'fixture-only',model:'gpt-6.2-sol'},systemPrompt:'读取工具结果后汇报，不重复生成。',prompt:'【不重复付费】执行一次角色图请求',toolNames:registeredToolNames()},{onTool:async()=>{localStorage.setItem('unsafe-count',String(Number(localStorage.getItem('unsafe-count'))+1));return 'unexpected duplicate'}})},`http://127.0.0.1:${model.address().port}/v1`)
 assert.equal(unsafe.content,'未重复生成，等待用户核对。');assert.equal(await page.evaluate(()=>localStorage.getItem('unsafe-count')),'1')
 console.log('PASS 刷新前已开始的付费操作不自动重发，模型再次尝试同类操作也被拦住')
 // Service restart is different from a browser refresh: retain work, show interruption, do not resubmit.
 mode='roster';await setup();await extract();await waitHeld('roster');await page.goto('about:blank');await vite.close();vite=undefined;release();await start();await page.goto(origin+'/#/studio');await page.locator('.sdoc').waitFor()
 await wait(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');const n=useProjectStore().current.canvas.nodes.find(n=>n.id==='script');return n.status==='failed'&&n.error?.includes('中断')})
 assert.equal(requests.filter(r=>r.kind==='roster').length,1)
 console.log('PASS 后端服务重启明确显示任务中断，保留成果且不自动重发模型请求')
 assert.deepEqual(errors,[]);console.log('PASS 无浏览器异常；全部使用临时项目及模拟模型，未调用真实API')
}finally{release?.();await browser?.close();await vite?.close();model.closeAllConnections();await new Promise(resolve=>model.close(resolve));await fs.rm(temp,{recursive:true,force:true})}
