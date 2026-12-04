/** Real page -> local Pi runtime -> synthetic model -> real canvas tools. No external AI. */
import assert from 'node:assert/strict'
import {createServer as httpServer} from 'node:http'
import {createServer as viteServer} from 'vite'
import {createRequire} from 'node:module'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
const require=createRequire(import.meta.url)
let chromium
try { ({chromium}=require('playwright')) } catch { ({chromium}=require(process.env.JULIU_PLAYWRIGHT_PATH || 'playwright-core')) }
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'juliu-browser-test-'))
process.env.JULIU_AGENT_DATA_DIR=path.join(temp,'juliu-agent-private')
process.env.JULIU_WORKSPACE_DIR=path.join(temp,'workspaces')
const requests=[]
const model=httpServer(async(req,res)=>{
 const chunks=[];for await(const chunk of req)chunks.push(chunk)
 const body=JSON.parse(Buffer.concat(chunks));requests.push(body)
 const latest=[...body.messages].reverse().find(m=>m.role==='user')
 const query=typeof latest?.content==='string'?latest.content:JSON.stringify(latest?.content)
 const current=body.messages.slice(body.messages.indexOf(latest)+1)
 const results=current.filter(m=>m.role==='tool')
 let name,args
 if(query.includes('修改时长')&&results.length===0){name='getCanvasNodes';args={nodeIds:['shot1']}}
 else if(query.includes('修改时长')&&results.length===1){name='project_action';args={tool:'update_node',parameters:{nodeId:'shot1',duration:5}}}
 res.writeHead(200,{'Content-Type':'text/event-stream'})
 const chunk=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture',choices:[{index:0,delta,finish_reason}]})+'\n\n')
 if(name){chunk({role:'assistant',tool_calls:[{index:0,id:'fixture-'+requests.length,type:'function',function:{name,arguments:JSON.stringify(args)}}]});chunk({},'tool_calls')}
 else{chunk({role:'assistant',content:query.includes('[json]') ? (query.includes('上一次未返回有效 JSON') ? '{"ok":true}' : 'invalid-json') : '合成验收完成'});chunk({},'stop')}
 res.end('data: [DONE]\n\n')
})
let vite,browser
try{
 await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve))
 vite=await viteServer({mode:'web',envDir:path.resolve('scripts/pack-env'),server:{port:5197,strictPort:true},cacheDir:path.join(temp,'vite-cache')});await vite.listen()
 const origin='http://127.0.0.1:5197', headers={'Content-Type':'application/json','X-Juliu-Agent':'1'}
 assert.equal((await fetch(origin+'/__juliu-agent/tools')).status,403)
 assert.equal((await fetch(origin+'/__juliu-agent/tools',{headers:{...headers,Origin:'http://evil.invalid'}})).status,403)
 assert.equal((await fetch(origin+'/__juliu-agent/tools',{headers})).status,200)
 await fs.writeFile(path.join(process.env.JULIU_AGENT_DATA_DIR,'private-test.txt'),'must-not-expose')
 assert.equal((await fetch(origin+'/@fs'+path.join(process.env.JULIU_AGENT_DATA_DIR,'private-test.txt'))).status,403)
 const localPrivate=path.resolve('data/juliu-agent-private/pi-test-'+process.pid+'.txt')
 await fs.mkdir(path.dirname(localPrivate),{recursive:true})
 try{await fs.writeFile(localPrivate,'private-test');assert.equal((await fetch(origin+'/data/juliu-agent-private/'+path.basename(localPrivate))).status,403)}finally{await fs.unlink(localPrivate)}
 console.log('PASS Web 本机来源校验及私有会话目录 HTTP 隔离')
 browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
 const page=await browser.newPage({viewport:{width:1440,height:1000}})
 const pageErrors=[];page.on('pageerror',e=>pageErrors.push(e.message))
 await page.goto(origin)
 await page.waitForFunction(()=>Boolean(document.querySelector('#app')?.__vue_app__))
 const endpoint=`http://127.0.0.1:${model.address().port}/v1`
 await page.evaluate(async endpoint=>{
  const {useProjectStore,useSettingsStore}=await import('/src/stores/index.ts')
  localStorage.setItem('aicut:guide:canvas','done')
  const p=useProjectStore();p.create('Pi 合成验收')
  useSettingsStore().update({assistantEngine:'api',llm:{baseUrl:endpoint,apiKey:'fixture-test',model:'fixture'}})
  p.addCanvasNode({id:'shot1',type:'videoGen',position:{x:200,y:80},data:{label:'验收镜头',duration:8},status:'idle'})
  await p.save();await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/studio')
 },endpoint)
 await page.locator('.vue-flow').waitFor()
 if(await page.locator('.agent-toggle').isVisible())await page.locator('.agent-toggle').click()
 const composer=page.locator('.composer textarea')
 await composer.fill('把 shot1 修改时长为5秒，先不生成素材。');await composer.press('Enter')
 await page.getByText('合成验收完成',{exact:true}).first().waitFor({timeout:30000})
 const state=await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');const p=useProjectStore();return {duration:p.current.canvas.nodes.find(n=>n.id==='shot1').data.duration,messages:p.current.agentState.messages.length}})
 assert.equal(state.duration,5);assert(state.messages>=2)
 assert(requests.some(r=>r.messages.some(m=>m.role==='tool'&&JSON.stringify(m).includes('shot1'))))
 console.log('PASS 真实页面发送消息，经 Pi 查询并修改真实节点，聊天完成并持久化')
 await page.reload();await page.locator('.vue-flow').waitFor()
 if(await page.locator('.agent-toggle').isVisible())await page.locator('.agent-toggle').click()
 await page.evaluate(async endpoint=>{const {useSettingsStore}=await import('/src/stores/index.ts');useSettingsStore().update({assistantEngine:'api',llm:{baseUrl:endpoint,apiKey:'fixture-test',model:'fixture'}})},endpoint)
 const beforeResume=requests.length
 await page.locator('.composer textarea').fill('继续核对');await page.locator('.composer textarea').press('Enter')
 await page.waitForFunction(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.agentState.messages.filter(m=>m.role==='assistant'&&m.content==='合成验收完成').length>=2},{},{timeout:30000})
 for(let i=0;i<150 && requests.length<=beforeResume;i++)await new Promise(resolve=>setTimeout(resolve,100))
 assert(requests.length>beforeResume,'刷新后新消息没有发出模型请求')
 const last=requests.at(-1)
 assert(last.messages.some(m=>m.role==='tool'&&JSON.stringify(m).includes('shot1')))
 const after=await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.canvas.nodes.find(n=>n.id==='shot1').data.duration})
 assert.equal(after,5)
 const projectId=await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.id})
 assert((await fs.readdir(path.join(process.env.JULIU_WORKSPACE_DIR,projectId,'.agent','sessions'))).some(name=>name.endsWith('.jsonl')))
 console.log('PASS 刷新页面后恢复项目、原生对话与工具历史；原生会话保存在项目目录')
 // Independent production text tasks also use Pi without inheriting canvas history.
 const text=await page.evaluate(async()=>{const {callLLM}=await import('/src/services/ai/client.ts');return callLLM({messages:[{role:'user',content:'独立提示词任务'}],temperature:0.5})})
 assert.equal(text.content,'合成验收完成');assert.equal(requests.at(-1).tools,undefined);assert.equal(requests.at(-1).temperature,0.5)
 assert(!requests.at(-1).messages.some(m=>m.role==='tool'))
 console.log('PASS 独立文本任务通过 Pi，保留温度参数并隔离主对话')
 const repaired=await page.evaluate(async()=>{const {callLLM}=await import('/src/services/ai/client.ts');return callLLM({messages:[{role:'user',content:'[json] 返回有效 JSON'}],jsonMode:true})})
 assert.deepEqual(JSON.parse(repaired.content),{ok:true})
 console.log('PASS 独立制作任务保留 JSON 解析与纠错重试')
 const handoff=await page.evaluate(async()=>{
   const {useProjectStore}=await import('/src/stores/index.ts')
   const {startAgentConversation}=await import('/src/services/canvas/taskStore.ts')
   const {runAssistantTurn}=await import('/src/services/assistant/codexEngine.ts')
   await startAgentConversation()
   const p=useProjectStore();p.current.canvas.nodes.find(n=>n.id==='shot1').data.duration=8
   let steer=false
   const result=await runAssistantTurn([],'把 shot1 修改时长为5秒，先不生成素材。',e=>{if(e.kind==='step'&&e.status==='done')steer=true},{canvasChat:true,autonomy:'autopilot',followSteering:()=>steer})
   return {reply:result.reply,duration:p.current.canvas.nodes.find(n=>n.id==='shot1').data.duration}
 })
 assert(handoff.reply.includes('补充引导'));assert.equal(handoff.duration,8)
 console.log('PASS 执行中优先引导在下一次工具前交接，没有继续旧编辑')
 const cancelledQuestion=await page.evaluate(async()=>{
   const originalFetch=window.fetch
   let asked=false,aborted=false
   window.fetch=async(input,init)=>{
     if(String(input)!=='/__juliu-agent/run')return originalFetch(input,init)
     return new Response(new ReadableStream({start(controller){
       const line=event=>controller.enqueue(new TextEncoder().encode(JSON.stringify(event)+'\n'))
       line({type:'started',runId:'fixture',token:'fixture'})
       setTimeout(()=>line({type:'tool',callId:'fixture-question',name:'askUser',action:{tool:'askUser',args:{question:'测试断连取消',options:['确认']}}}),20)
       setTimeout(()=>controller.error(Error('fixture disconnected')),100)
     }}),{headers:{'Content-Type':'application/x-ndjson'}})
   }
   try{
     const {runAssistantTurn}=await import('/src/services/assistant/codexEngine.ts')
     await runAssistantTurn([],'[ask-abort] 测试提问',()=>{},{canvasChat:true,askUser:async(q,signal)=>{asked=true;return new Promise((resolve,reject)=>{signal.addEventListener('abort',()=>{aborted=true;reject(signal.reason)},{once:true})})}})
   }catch(error){if(!String(error).includes('fixture disconnected'))throw error}
   finally{window.fetch=originalFetch}
   return {asked,aborted}
 })
 assert.deepEqual(cancelledQuestion,{asked:true,aborted:true})
 console.log('PASS Agent 流断连后取消等待中的用户提问')
 // A clean browser profile uses project/conversation bindings rather than the old browser hash.
 await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');await useProjectStore().save()})
 const context=await browser.newContext(),fresh=await context.newPage()
 await fresh.goto(origin+'/#/studio');await fresh.waitForFunction(()=>Boolean(document.querySelector('#app')?.__vue_app__))
 await fresh.locator('.vue-flow').waitFor()
 await fresh.evaluate(async({endpoint,projectId})=>{
   const {useProjectStore,useSettingsStore}=await import('/src/stores/index.ts')
   await useProjectStore().load(projectId)
   localStorage.setItem('aicut:guide:canvas','done')
   useSettingsStore().update({assistantEngine:'api',llm:{baseUrl:endpoint,apiKey:'fixture-test',model:'fixture'}})
 },{endpoint,projectId})
 if(await fresh.locator('.agent-toggle').isVisible())await fresh.locator('.agent-toggle').click()
 const crossBefore=requests.length
 await fresh.locator('.composer textarea').fill('跨浏览器继续核对');await fresh.locator('.composer textarea').press('Enter')
 await fresh.waitForFunction(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');const messages=useProjectStore().current.agentState.messages;return messages.some(m=>m.role==='user'&&m.content==='跨浏览器继续核对')&&messages.at(-1)?.role==='assistant'&&messages.at(-1)?.content==='合成验收完成'},{},{timeout:30000})
 for(let i=0;i<100&&requests.length<=crossBefore;i++)await new Promise(resolve=>setTimeout(resolve,100))

 assert(requests.length>crossBefore)
 assert(requests.at(-1).messages.some(m=>m.role==='tool'&&JSON.stringify(m).includes('shot1')))
 console.log('PASS 空白浏览器打开同一磁盘项目，继续原生会话并携带工具历史')
 assert.deepEqual(pageErrors,[])
 await page.screenshot({path:path.join(temp,'browser-pass.png'),fullPage:true})
 console.log('Browser evidence:',path.join(temp,'browser-pass.png'))
}finally{await browser?.close();await vite?.close();model.closeAllConnections();await new Promise(resolve=>model.close(resolve))}
