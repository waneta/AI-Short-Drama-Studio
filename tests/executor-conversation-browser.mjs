/** Real refresh/reconnect workflows against gated synthetic Responses, in an isolated workspace. */
import assert from 'node:assert/strict'
import {createServer as httpServer} from 'node:http'
import {createServer as viteServer} from 'vite'
import {createRequire} from 'node:module'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {build} from 'esbuild'
import {pathToFileURL} from 'node:url'
const require=createRequire(import.meta.url),{chromium}=require(process.env.JULIU_PLAYWRIGHT_PATH||'playwright')
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'juliu-refresh-recovery-'))
process.env.JULIU_EXECUTOR_DEPENDENCIES='/tmp/juliu-executor-test-dependencies';process.env.JULIU_EXECUTOR_DIR=path.join(temp,'executor')
process.env.JULIU_WORKSPACE_DIR=path.join(temp,'workspaces');process.env.JULIU_AGENT_DATA_DIR=path.join(temp,'agent')
const draft='# 归途\n**影像：**真人实拍。\n## 人物\n### 林川\n林川穿米白外套。双剑是成对银色直剑。\n## 环境与场景\n### 断桥\n断桥有灰色石柱。\n## 场景一\n外景｜断桥｜黄昏\n林川带双剑走到石柱前。\n林川：回家吧。'
const requests=[],errors=[];let mode='roster',release,held,fixtureFailure,failDesign=false
const direction={world:'西方史诗奇幻',shapeLanguage:'直线剪影',palette:'米白与深褐',materials:'亚麻与皮革',rendering:'真人实拍'}
function payload(body){const user=body.input.findLast(i=>i.role==='user');const text=typeof user.content==='string'?user.content:user.content.map(p=>p.text||'').join('');const outer=JSON.parse(text.trim().split('\n')[0]);return Array.isArray(outer)?JSON.parse(outer.findLast(m=>m.role==='user').content):outer}
function respond(res,text,tool){
 const id='resp_'+requests.length,item=tool?{id:'fc_refresh',type:'function_call',call_id:typeof tool==='object'?'call_unsafe_'+requests.length:'call_refresh',name:tool?.name||'project_action',arguments:JSON.stringify(tool?.name?tool.args:typeof tool==='object'?tool:{tool:'extract_cast',parameters:{extractStage:'subjects'}}),status:'completed'}:{id:'msg_refresh',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text,annotations:[]}]}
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
  if(serialized.includes('你是剧本资产分类与角色设定提炼助手')){kind='roster';text=JSON.stringify({subjects:[{name:'林川',kind:'person',description:'穿米白外套',role:'归家者',voicePrompt:'成年男性，中低音，自然平静，吐字清楚，不使用夸张播音腔',fromReference:false}],props:[{id:'fixture-p',name:'双剑',description:'成对银色直剑',mentions:2}]})}
  else if(serialized.includes('你是影视美术设计师')){kind='design';const input=payload(body);text=JSON.stringify({direction,designs:input.assets.map(asset=>({assetKey:asset.assetKey,sourceFacts:[asset.kind==='prop'?'成对银色直剑':'林川穿米白外套'],additions:['外套用皮革扣袢固定'],silhouette:'修长直筒轮廓',construction:'外套与内衬分层，扣袢沿门襟连接',palette:'米白主体与深褐扣袢',materials:'亚麻布纹与哑光皮革',distinctiveFeatures:'斜向门襟与双道扣袢',continuity:'门襟方向与扣袢位置一致'}))})}
  else if(serialized.includes('【持久确认】')){kind=toolOutput?'question-final':'question';tool=toolOutput?false:{name:'askUser',args:{title:'镜头风格',question:'请选择画面风格',options:['写实','插画']}};text='已采用写实风格。'}
  else if(serialized.includes('【不重复付费】')){kind='unsafe';const count=body.input.filter(i=>i.type==='function_call_output').length;tool=count<2?{tool:'generate_sheet',parameters:{subjectId:'s'}}:false;text='未重复生成，等待用户核对。'}
  else if(serialized.includes('【刷新提炼对话】')){kind=toolOutput?'agent-final':'agent-tool';tool=!toolOutput;text='提炼已完成，保留此前节点。'}
  else{kind='chat';text='刷新后的对话已完成。'}
  if(kind==='roster'||kind==='design')assert(serialized.includes('后台约束验收'))
  requests.push({kind,body})
  if(kind===mode){held=kind;await new Promise(resolve=>{release=resolve})}
  if(kind==='design'&&failDesign){res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:'fixture art failure'}}));return}
  if(!res.destroyed)respond(res,text,tool)
 }catch(error){fixtureFailure=error;if(!res.headersSent)res.writeHead(500,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:error.message}}))}
})
let vite,browser,page,service
const origin='http://127.0.0.1:5242'
async function start(){vite=await viteServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(temp,'vite-cache'),optimizeDeps:{entries:['index.html'],include:['@vue-flow/core','@vue-flow/background']},server:{host:'127.0.0.1',port:5242,strictPort:true,watch:null}});await vite.listen()}
async function wait(fn){const until=Date.now()+90000;while(Date.now()<until){if(fixtureFailure)throw fixtureFailure;if(await page.evaluate(fn))return;await new Promise(r=>setTimeout(r,75))}throw Error('State timeout: '+String(fn)+' '+JSON.stringify(await page.evaluate(async()=>{const {backgroundTasks,taskConnectionError}=await import('/src/services/executor/client.ts');const {runningNodeIds}=await import('/src/services/canvas/jobs.ts');return {tasks:backgroundTasks.value.map(t=>({id:t.id,status:t.status,error:t.error})),running:runningNodeIds.value,connection:taskConnectionError.value}})))}
async function waitHeld(kind){for(let i=0;i<1800;i++){if(fixtureFailure)throw fixtureFailure;if(held===kind)return;await new Promise(r=>setTimeout(r,50))}throw Error('No held '+kind+': '+JSON.stringify(requests.map(r=>r.kind)))}
async function setup(){
 held=undefined;release=undefined;requests.length=0
 await page.goto(origin);await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__)
 return page.evaluate(async({draft,endpoint})=>{
  localStorage.setItem('aicut:guide:canvas','done')
  const {useProjectStore,useSettingsStore}=await import('/src/stores/index.ts');const p=useProjectStore(),s=useSettingsStore();await s.ensureHydrated();await p.ensureLoaded()
  s.update({assistantEngine:'api',aiMode:'real'});s.patchLlm({baseUrl:endpoint,apiKey:'fixture-only',model:'gpt-6.2-sol'});await s.flush();await p.createNamed('刷新恢复隔离验收')
  p.setAgentState({...p.current.agentState,autonomy:'autopilot',sharedConstraints:'后台约束验收：服装朴素、保留对白。'})
  p.current.script={...p.current.script,content:draft,topic:'归途',style:'photorealistic',playReady:true}
  p.current.scenes=[{id:'keep-scene',name:'旧场景',description:'已有场景不得覆盖'}]
  p.addCanvasNode({id:'script',type:'script',position:{x:0,y:0},status:'idle',data:{label:'完整剧本'}})
  p.addCanvasNode({id:'keep-custom',type:'imageGen',position:{x:850,y:0},status:'idle',data:{label:'保留节点'}})
  await p.save();await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/studio');return p.current.id
 },{draft,endpoint:`http://127.0.0.1:${model.address().port}/v1`})
}
async function reload(){await page.reload();await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__);await page.locator('.sdoc').waitFor()}
async function extract(){await page.waitForFunction(()=>[...document.querySelectorAll('.sdoc button')].some(b=>b.textContent.trim()==='提炼角色'&&!b.disabled));await page.locator('.sdoc').getByRole('button',{name:'提炼角色',exact:true}).dispatchEvent('click')}
async function finished(){await wait(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');const {isNodeRunning}=await import('/src/services/canvas/jobs.ts');const p=useProjectStore().current;return p?.subjects?.length===1&&p.subjects[0].visualDesign&&!isNodeRunning('script')})}
async function chat(text){if(await page.locator('.agent-toggle').isVisible())await page.locator('.agent-toggle').click();await page.locator('.composer textarea').fill(text);await page.locator('.composer textarea').press('Enter')}
try{
 const bundle=path.resolve('.cache/executor-conversation.mjs');await build({stdin:{contents:"export {startTaskServer} from './scripts/executor/server'",loader:'ts',resolveDir:process.cwd()},bundle:true,packages:'external',platform:'node',format:'esm',target:'node22',outfile:bundle});const {startTaskServer}=await import(pathToFileURL(bundle).href)
 service=await startTaskServer({root:process.env.JULIU_EXECUTOR_DIR,workspace:process.env.JULIU_WORKSPACE_DIR})
 await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));await start()
 browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});page=await browser.newPage();page.on('pageerror',e=>errors.push(e.message))
 mode='design';const id=await setup();await extract();await waitHeld('design');const before=requests.length
 await wait(async()=>{const p=(await import('/src/stores/index.ts')).useProjectStore().current;const {nodeJobProgress}=await import('/src/services/canvas/jobs.ts');return p?.subjects?.[0]?.visualDesignPending&&p?.props?.[0]?.visualDesignPending&&nodeJobProgress('script')?.includes('阶段 2/2')})
 const roster=await service.store.project(id);assert(roster.script.assetExtractionCheckpoint);assert.equal(roster.subjects.length,1);assert.equal(roster.props.length,1);assert(!roster.subjects[0].sheetPrompt);assert(!roster.props[0].sheetPrompt)
 assert(await page.locator('.sdoc .busy-ov').innerText().then(t=>t.includes('阶段 2/2')))
 console.log('PASS 美术响应前名单及断点已落盘，未提前填入粗糙提示词，脚本节点显示实际阶段')
 await reload();await wait(async()=>{const {isNodeRunning}=await import('/src/services/canvas/jobs.ts');return isNodeRunning('script')})
 // Edit another field while the worker retains its original project snapshot.
 await page.evaluate(async()=>{const p=(await import('/src/stores/index.ts')).useProjectStore();p.current.name='用户刷新后修改的项目名';p.updateSubject(p.current.subjects[0].id,{sheetPrompt:'用户手工提示词，请保留',description:'用户等待时修改外貌'});await p.save()})
 await vite.close();vite=undefined;mode='none';release()
 for(let i=0;i<500;i++){const p=await service.store.project(id);if(p.subjects?.[0]?.visualDesign&&p.agentState?.workflows?.[0]?.status==='success')break;await new Promise(r=>setTimeout(r,50))}
 const disk=await service.store.project(id);assert(disk.subjects[0].visualDesign);assert.equal(disk.agentState.workflows[0].status,'success');assert.equal(disk.agentState.messages.filter(m=>m.workflow).length,2);assert.match(disk.agentState.messages.at(-1).content,/已保存 1 个角色/);assert.equal(disk.name,'用户刷新后修改的项目名');assert.equal(disk.subjects[0].sheetPrompt,'用户手工提示词，请保留');assert.equal(disk.subjects[0].description,'用户等待时修改外貌');assert(disk.props[0].sheetPrompt.includes('扣袢'));assert(!disk.props[0].visualDesignPending);assert.deepEqual(requests.map(r=>r.kind),['roster','design'])
 await start();await page.goto(origin);await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__);await finished()
 console.log('PASS 提炼角色在刷新和 Web 重启后完成，两个阶段各请求一次，保留并发项目名、外貌与手工提示词')
 // Fresh completed project: zero calls for identical repeat, one design for one changed asset.
 mode='none';await setup();await extract();await finished();assert.deepEqual(requests.map(r=>r.kind),['roster','design'])
 const taskCount=()=>page.evaluate(async()=>(await import('/src/services/executor/client.ts')).backgroundTasks.value.length)
 let count=await taskCount();await page.evaluate(n=>window.fixtureCount=n,count);await extract();await wait(async()=>{const {backgroundTasks}=await import('/src/services/executor/client.ts');return backgroundTasks.value.length>window.fixtureCount&&backgroundTasks.value[0]?.status==='succeeded'})

 assert.deepEqual(requests.map(r=>r.kind),['roster','design'],'unchanged repeat uses no model calls')
 console.log('PASS 相同输入再次提炼：名单和全部设计复用，新增模型请求为零')
 mode='design';held=undefined
 await page.evaluate(async()=>{const p=(await import('/src/stores/index.ts')).useProjectStore();p.updateProp(p.current.props[0].id,{description:'用户指定双剑为黑铁色'});await p.save()})
 await extract();await waitHeld('design');const changed=payload(requests.at(-1).body);assert.equal(changed.assets.length,1);assert.equal(changed.assets[0].kind,'prop');assert.equal(changed.assets[0].appearanceOverride,'用户指定双剑为黑铁色');assert.equal(changed.reusedAssets.length,1);mode='none';release();await finished()
 assert.deepEqual(requests.map(r=>r.kind),['roster','design','design'])
 console.log('PASS 只改道具外貌：跳过名单识别，只重做该道具，角色设计复用')
 // An art failure must leave the early roster recoverable; retry skips classification.
 mode='none';failDesign=true;await setup();await extract()
 await wait(async()=>{const {backgroundTasks}=await import('/src/services/executor/client.ts');return backgroundTasks.value[0]?.status==='failed'})
 const failed=await page.evaluate(async()=>{const p=(await import('/src/stores/index.ts')).useProjectStore().current;return {pending:p.subjects[0]?.visualDesignPending,checkpoint:!!p.script.assetExtractionCheckpoint,next:(await import('/src/services/canvas/pipeline.ts')).nextExtractStage(p)}})
 assert(failed.pending&&failed.checkpoint);assert.equal(failed.next,'subjects');const rosterCalls=requests.filter(r=>r.kind==='roster').length
 failDesign=false;await extract();await finished();assert.equal(requests.filter(r=>r.kind==='roster').length,rosterCalls)
 console.log('PASS 美术失败保留名单与待完善状态，重试跳过名单识别并补齐设计')
 mode='chat';await setup();await chat('【刷新纯对话】请告诉我当前任务进度');await waitHeld('chat');await reload();assert.equal(requests.length,1);mode='none';release()
 await wait(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.agentState.messages.some(m=>m.role==='assistant'&&m.content==='刷新后的对话已完成。')})
 const chatState=await page.evaluate(async()=>(await import('/src/stores/index.ts')).useProjectStore().current.agentState)
 assert.equal(chatState.messages.filter(m=>m.role==='assistant').length,1);assert.equal(chatState.messages.filter(m=>m.role==='user').length,1);assert.equal(requests.length,1)
 console.log('PASS AI 对话关闭原页面后后台保存最终回复，重连没有重复消息或模型请求')
 mode='none';await setup();await chat('【持久确认】先问我画面风格，再继续。')
 await wait(async()=>{const {backgroundTasks}=await import('/src/services/executor/client.ts');return backgroundTasks.value.some(t=>t.status==='waiting')})
 await reload();await page.locator('.background-tasks .toggle').click();const card=page.locator('.background-tasks .assistant-question');await card.waitFor();await card.getByLabel('写实',{exact:true}).check();await card.getByRole('button',{name:'提交回答',exact:true}).click()
 await wait(async()=>(await import('/src/stores/index.ts')).useProjectStore().current.agentState.messages.some(m=>m.role==='assistant'&&m.content==='已采用写实风格。'))
 const decisions=await page.evaluate(async()=>(await import('/src/stores/index.ts')).useProjectStore().current.agentState.messages.filter(m=>m.decision))
 assert.equal(decisions.length,1);assert.equal(decisions[0].decision.answer.choice,'写实');assert.equal(requests.filter(r=>r.kind==='question').length,1);assert.equal(requests.filter(r=>r.kind==='question-final').length,1)
 assert.deepEqual(errors,[])
 console.log('PASS 确认问题在刷新后仍可回答，决策与最终回复持久化，无隐式批准')
}finally{release?.();await browser?.close().catch(()=>{});await vite?.close().catch(()=>{});await service?.close().catch(()=>{});model.closeAllConnections();await new Promise(r=>model.close(r));console.log('Fixture directory:',temp)}
