/** Real API tools and Codex bridge: automatic creative plan, revisions, scoped task context and reload. */
import assert from 'node:assert/strict'
import {createServer as httpServer} from 'node:http'
import {createServer as viteServer} from 'vite'
import {createRequire} from 'node:module'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
const require=createRequire(import.meta.url),{chromium}=require(process.env.JULIU_PLAYWRIGHT_PATH||'playwright')
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mesa-auto-plan-browser-'))
process.env.JULIU_EXECUTOR_DISABLED='1'
process.env.JULIU_WORKSPACE_DIR=path.join(temp,'workspaces');process.env.JULIU_AGENT_DATA_DIR=path.join(temp,'agent')
const requests=[],failures=[],codex=[],toolResults=[],errors=[]
const model=httpServer(async(req,res)=>{
 const chunks=[];for await(const chunk of req)chunks.push(chunk)
 const body=JSON.parse(Buffer.concat(chunks));requests.push(body)
 const last=[...body.messages].reverse().find(m=>m.role==='user'),query=JSON.stringify(last?.content),results=body.messages.slice(body.messages.indexOf(last)+1).filter(m=>m.role==='tool')
 let name,args
 try{
  if(query.includes('先聊创作方向')){
   assert(body.tools.some(t=>t.function.name==='updateProductionPlan'),'plan tool available during discussion')
   if(!results.length){name='askUser';args={title:'制作方向',question:'你想怎样呈现这部短片？',fields:[{field:'style',title:'影像风格',type:'radio',options:['真人写实','动画']},{field:'duration',title:'目标时长（秒）',type:'inputNumber'},{field:'palette',title:'色彩',type:'input'}]}}
  } else if(query.includes('全片禁止旁白')) {
   if(!results.length){name='updateProductionPlan';args={action:'set',key:'narration',label:'旁白',value:'全片不使用旁白',scope:'project',excerpt:'全片禁止旁白'}}
   else assert.equal(JSON.parse(results.at(-1).content).saved,true)
  }
 }catch(e){failures.push(e.stack)}
 res.writeHead(200,{'Content-Type':'text/event-stream'})
 const chunk=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:body.model,choices:[{index:0,delta,finish_reason}]})+'\n\n')
 if(name){chunk({role:'assistant',tool_calls:[{index:0,id:'plan-'+requests.length,type:'function',function:{name,arguments:JSON.stringify(args)}}]});chunk({},'tool_calls')}
 else{chunk({role:'assistant',content:'已按创作决定继续。'});chunk({},'stop')}
 res.end('data: [DONE]\n\n')
})
let vite,browser
try{
 await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve))
 vite=await viteServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(temp,'cache'),optimizeDeps:{entries:['index.html'],include:['@vue-flow/core','@vue-flow/background']},server:{port:5224,strictPort:true,watch:null}});await vite.listen()
 browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
 const page=await browser.newPage({viewport:{width:1500,height:1050}});page.on('pageerror',e=>errors.push(e.message))
 await page.route('**/__juliu-codex/run',async route=>{
  const body=route.request().postDataJSON();codex.push(body)
  const events=[{type:'started',runId:'fixture',token:'fixture'}]
  if(body.kind==='agent'&&body.prompt.includes('本轮用户要求：取消固定旁白要求'))events.push({type:'tool',callId:'unset',tool:'juliu_action',arguments:{action:{tool:'productionPlan',args:{action:'unset',key:'narration',label:'旁白',scope:'project',excerpt:'取消固定旁白要求'}}}})
  events.push({type:'done',text:'已按创作决定继续。',model:'fixture-codex'})
  await route.fulfill({contentType:'application/x-ndjson',body:events.map(e=>JSON.stringify(e)).join('\n')+'\n'})
 })
 await page.route('**/__juliu-codex/tool-result',async route=>{toolResults.push(route.request().postDataJSON());await route.fulfill({json:{ok:true}})})
 await page.goto('http://127.0.0.1:5224');await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__)
 const id=await page.evaluate(async endpoint=>{
  localStorage.setItem('aicut:guide:canvas','done')
  const {useProjectStore,useSettingsStore}=await import('/src/stores/index.ts'),p=useProjectStore(),s=useSettingsStore();await s.ensureHydrated();s.update({assistantEngine:'api'});s.patchLlm({baseUrl:endpoint,apiKey:'fixture-only',model:'fixture'});await p.createNamed('自动制作方案验收')
  p.addCanvasNode({id:'subject:subject1',type:'subject',position:{x:100,y:100},status:'idle',data:{label:'人物',subjectId:'subject1'}})
  p.addCanvasNode({id:'shotVideo:shot1',type:'videoGen',position:{x:400,y:100},status:'idle',data:{label:'第一镜',shotId:'shot1'}})
  p.current.subjects=[{id:'subject1',name:'小林',kind:'person',description:'米白外套'}]
  p.current.shots=[{id:'shot1',index:1,title:'开场',visualPrompt:'雨夜门口',voiceover:'你好',duration:5,audioDescription:'雨声',cameraMovement:'static'}]
  await p.save();await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/studio');return p.current.id
 },`http://127.0.0.1:${model.address().port}/v1`)
 async function turn(text){return page.evaluate(async text=>{
  const {appendAgentMessage}=await import('/src/services/canvas/taskStore.ts'),{runAssistantTurn}=await import('/src/services/assistant/codexEngine.ts'),{decisionSummary}=await import('/src/services/assistant/decision.ts')
  const message=await appendAgentMessage('user',text)
  return runAssistantTurn([],text,()=>{},{canvasChat:true,currentMessageId:message.id,askUser:async question=>{const answer={values:{style:'真人写实',duration:90,palette:'暖黄色'}};await appendAgentMessage('user',decisionSummary(question,answer),undefined,undefined,undefined,{decision:{question,answer}});return answer}})
 },text)}
 await turn('先聊创作方向，先不要生成。')
 let state=await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.agentState})
 assert.equal(state.productionDecisions.find(d=>d.key==='style').value,'真人写实')
 assert.equal(state.productionDecisions.find(d=>d.key==='duration').value,'90')
 assert.equal(state.productionDecisions.find(d=>d.key==='palette').value,'暖黄色')
 await turn('全片禁止旁白，先不生成。')
 state=await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.agentState})
 assert.equal(state.productionDecisions.find(d=>d.key==='narration').value,'全片不使用旁白')
 assert.deepEqual(failures,[])
 console.log('PASS API 讨论模式原生问答与语义同步工具，实际用户答案自动保存制作方案')
 await page.evaluate(async()=>{
  const {startAgentConversation,appendAgentMessage}=await import('/src/services/canvas/taskStore.ts'),{useProjectStore}=await import('/src/stores/index.ts');await startAgentConversation();await appendAgentMessage('user','全片时长改成120秒。第一镜时长定为6秒。');const p=useProjectStore();p.current.script={...p.current.script,styleBrief:'雨夜悬疑'};p.current.subjects[0].description='蓝色夹克';await p.save()
 })
 async function task(nodeId){return page.evaluate(async nodeId=>{
  const {withProductionTask}=await import('/src/services/assistant/productionTask.ts'),{callLLM}=await import('/src/services/ai/client.ts')
  return withProductionTask({key:'plan:'+nodeId,nodeId,label:'提炼上下文验收',summarize:()=>({content:'已保存验收结果'})},signal=>callLLM({messages:[{role:'user',content:'独立提炼验收'}],signal}))
 },nodeId)}
 await task('subject:subject1')
 let body=JSON.stringify(requests.at(-1));for(const text of ['真人写实','120 秒','暖黄色','全片不使用旁白','蓝色夹克','雨夜悬疑'])assert(body.includes(text),text)
 // Recent user text is visible in the current conversation; project plan itself must keep local scope.
 const scoped=await page.evaluate(async()=>{const {productionPlanPrompt}=await import('/src/services/assistant/productionPlan.ts'),{useProjectStore}=await import('/src/stores/index.ts');return productionPlanPrompt(useProjectStore().current,'subject:subject1')})
 assert(!scoped.includes('6 秒'));assert(scoped.includes('蓝色夹克'),'current description is live; existing prompt remains a separate current field')
 await page.evaluate(async()=>{const {useSettingsStore}=await import('/src/stores/index.ts');useSettingsStore().update({assistantEngine:'codex'})})
 await task('shotVideo:shot1')
 body=codex.at(-1).prompt;for(const text of ['120 秒','6 秒','真人写实','暖黄色','全片不使用旁白','雨夜门口'])assert(body.includes(text),text)
 assert(!body.includes('蓝色夹克'),'unrelated subject setting is scoped')
 await turn('取消固定旁白要求，按内容需要安排，先不生成。')
 assert.equal(toolResults.at(-1).success,true)
 state=await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');await useProjectStore().save();return useProjectStore().current.agentState})
 assert.equal(state.productionDecisions.find(d=>d.key==='narration').active,false)
 await task('shotVideo:shot1');body=codex.at(-1).prompt;assert(body.includes('已取消固定要求'));assert(!body.includes('全片不使用旁白'))
 console.log('PASS 跨对话与引擎读取共用决定、修订时长、节点实时编辑、局部隔离与 Codex 工具撤销')
 await page.reload();await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__)
 await page.evaluate(async id=>{const {useProjectStore}=await import('/src/stores/index.ts');await useProjectStore().load(id);await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/studio')},id)
 if(await page.locator('.agent-toggle').isVisible())await page.locator('.agent-toggle').click()
 await page.locator('.production-plan summary').click();await page.locator('.production-plan dd').filter({hasText:'120 秒'}).waitFor()
 assert.equal(await page.locator('.production-plan textarea').count(),0)
 assert((await page.locator('.production-plan').innerText()).includes('导演对话'))
 const disk=JSON.parse(await fs.readFile(path.join(temp,'workspaces',id,'project.json'),'utf8'))
 assert.equal(disk.agentState.productionDecisions.find(d=>d.key==='narration').active,false)
 assert.equal(disk.agentState.productionDecisions.filter(d=>d.key==='duration'&&d.scope==='project').length,1)
 assert.deepEqual(errors,[]);assert.deepEqual(failures,[])
 await page.screenshot({path:path.join(temp,'production-plan.png'),fullPage:true})
 console.log('PASS 重新打开保留来源与撤销记录，只读方案无需手动填写；Evidence:',temp)
}finally{await browser?.close();await vite?.close();model.closeAllConnections();await new Promise(resolve=>model.close(resolve))}
