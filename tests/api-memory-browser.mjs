/** Active API chat continuity across old empty sessions, model changes, reloads and service restart. Synthetic upstream only. */
import assert from 'node:assert/strict'
import {createServer as httpServer} from 'node:http'
import {createServer as viteServer} from 'vite'
import {createRequire} from 'node:module'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
const require=createRequire(import.meta.url),{chromium}=require(process.env.JULIU_PLAYWRIGHT_PATH||'playwright')
process.env.JULIU_EXECUTOR_DISABLED='1'
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'juliu-api-memory-'))
process.env.JULIU_WORKSPACE_DIR=path.join(temp,'workspaces');process.env.JULIU_AGENT_DATA_DIR=path.join(temp,'agent')
const source='【原文锁定】干将抱着莫邪，共同挥出双剑（两柄）。王昭君冰封二人，自己仍能说话，结尾原句：两位，冷静一下。'
const requests=[],failures=[],bodyText=m=>typeof m.content==='string'?m.content:JSON.stringify(m.content),reply='已接上此前原文、定稿和80–90秒约定，无需重新上传。'
const model=httpServer(async(req,res)=>{
 const chunks=[];for await(const chunk of req)chunks.push(chunk)
 const body=JSON.parse(Buffer.concat(chunks));requests.push(body)
 const latest=[...body.messages].reverse().find(m=>m.role==='user'),prompt=bodyText(latest),tail=body.messages.slice(body.messages.indexOf(latest)+1),toolResults=tail.filter(m=>m.role==='tool')
 let name,args,text=reply
 try {
  if(prompt.includes('[legacy-empty]'))text='我没有收到之前材料。'
  else if(prompt.includes('核对原文')) {
   const entire=JSON.stringify(body.messages)
   assert(entire.includes(source));assert(entire.includes('80–90秒'));assert(entire.includes('定稿处理'));assert(entire.includes('已写好的20镜正文'))
   assert(!entire.includes('不可串入的Codex内容'));assert(!entire.includes('另一个对话私有材料'))
   if(toolResults.length===0){assert(body.tools.some(t=>t.function.name==='readConversationHistory'));name='readConversationHistory';args={query:'双剑'}}
   else if(toolResults.length===1){const result=JSON.parse(toolResults[0].content);assert(result.messages.some(m=>m.id==='source-msg'&&m.sourceFiles.some(f=>f.name==='原文.txt')));name='readConversationHistory';args={messageId:'source-msg',sourceFile:'原文.txt',offset:0}}
   else {const original=JSON.parse(toolResults.at(-1).content);assert.equal(original.content,source)}
  }
 }catch(error){failures.push(error.stack);text='FIXTURE ASSERTION FAILED: '+error.message}
 res.writeHead(200,{'Content-Type':'text/event-stream'})
 const chunk=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:body.model,choices:[{index:0,delta,finish_reason}]})+'\n\n')
 if(name){chunk({role:'assistant',tool_calls:[{index:0,id:'history-call-'+requests.length,type:'function',function:{name,arguments:JSON.stringify(args)}}]});chunk({},'tool_calls')}
 else{chunk({role:'assistant',content:text});chunk({},'stop')}
 res.end('data: [DONE]\n\n')
})
let vite,browser,page,projectId
const origin='http://127.0.0.1:5217'
const startWeb=async()=>{vite=await viteServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(temp,'vite-cache'),optimizeDeps:{entries:['index.html'],include:['@vue-flow/core','@vue-flow/background']},server:{port:5217,strictPort:true}});await vite.listen()}
const wait=async fn=>{for(let i=0;i<160;i++){if(await page.evaluate(fn))return;await new Promise(resolve=>setTimeout(resolve,150))}throw Error('browser state timeout')}
const openProject=async()=>{
 await page.goto(origin);await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__)
 await page.evaluate(async id=>{const {useProjectStore,useSettingsStore}=await import('/src/stores/index.ts');await useSettingsStore().ensureHydrated();const p=useProjectStore();await p.load(id);await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/studio')},projectId)
 await page.locator('.vue-flow').waitFor();if(await page.locator('.agent-toggle').isVisible())await page.locator('.agent-toggle').click();await page.locator('.composer textarea').waitFor()
}
const send=async text=>{
 const before=requests.length,count=await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.agentState.messages.length})
 const composer=page.locator('.composer textarea');await composer.fill(text);await composer.press('Enter')
 await wait(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.agentState.messages.at(-1)?.role==='assistant'&&!document.querySelector('.composer .stop')})
 const messages=await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.agentState.messages})
 assert(messages.length>=count+2);assert.equal(messages.at(-1).content,reply);assert(requests.length>before);assert.deepEqual(failures,[])
 return requests.slice(before)
}
const sessionFiles=async()=>{const dir=path.join(temp,'workspaces',projectId,'.agent','sessions');return (await fs.readdir(dir)).filter(name=>name.endsWith('.jsonl'))}
try{
 await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));await startWeb()
 browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
 page=await browser.newPage({viewport:{width:1440,height:1000}});const errors=[];page.on('pageerror',e=>errors.push(e.message))
 await page.goto(origin);await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__)
 projectId=await page.evaluate(async({endpoint,source})=>{
  localStorage.setItem('aicut:guide:canvas','done')
  const {useProjectStore,useSettingsStore}=await import('/src/stores/index.ts'),{chatEndpointId}=await import('/src/services/ai/runtime.ts')
  const p=useProjectStore(),s=useSettingsStore();await s.ensureHydrated();s.update({assistantEngine:'api'});s.patchLlm({baseUrl:endpoint,apiKey:'fixture-only',model:'fixture-B',models:['fixture-B','fixture-C']});await s.flush();await p.createNamed('API续聊恢复验收')
  const current=await chatEndpointId(),old='old-model-endpoint',msg=(id,role,content,extra={})=>({id,role,content,engine:'api',chatEndpoint:old,createdAt:Date.now(),...extra})
  p.setAgentState({autonomy:'gated',callBudget:24,tasks:[],apiHistoryRevision:0,activeConversationId:'restored-chat',messages:[
   msg('source-msg','user','请根据之前上传的原文改编。',{sourceFiles:[{name:'原文.txt',content:source}]}),
   msg('confirmation-msg','user','定稿处理：单集80–90秒，保留对白，结尾保持原样。',{decision:{question:{question:'确认时长',options:['80–90秒']},answer:{choice:'80–90秒'}}}),
   msg('draft-msg','assistant','已写好的20镜正文：干将莫邪断桥试剑，保留原文事实。'),
   msg('codex-private','user','不可串入的Codex内容',{engine:'codex',chatEndpoint:undefined}),
   msg('broken-user','user','继续',{chatEndpoint:current}),msg('broken-assistant','assistant','请重新上传原文。',{chatEndpoint:current})
  ],conversations:[{id:'other-chat',title:'独立对话',createdAt:1,updatedAt:1,messages:[msg('other-source','user','另一个对话私有材料')]}]})
  await p.save()
  const {browserClientId}=await import('/src/services/assistant/transport.ts')
  const res=await fetch('/__juliu-agent/run',{method:'POST',headers:{'Content-Type':'application/json','X-Juliu-Agent':'1'},body:JSON.stringify({kind:'agent',clientId:browserClientId,projectId:p.current.id,conversationId:'restored-chat',model:{baseUrl:endpoint,apiKey:'fixture-only',model:'fixture-B'},systemPrompt:'仅用模拟模型',prompt:'[legacy-empty]',history:[],toolNames:[]})});const events=(await res.text()).split('\n').filter(Boolean).map(JSON.parse);if(!events.some(e=>e.type==='done'))throw Error(JSON.stringify(events))
  return p.current.id
 },{endpoint:`http://127.0.0.1:${model.address().port}/v1`,source})
 await openProject();assert.equal((await sessionFiles()).length,1)
 const recovered=await send('核对原文，继续此前定稿。')
 assert.equal(recovered.length,3);assert.equal((await sessionFiles()).length,2)
 assert(await page.locator('.api-history-note').isVisible())
 console.log('PASS 实际发送按钮自动修复旧空上下文：跨模型历史、附件、定稿和确认进入真实Pi请求；历史工具可查原文，Codex/其他会话不串入')
 await openProject();let calls=await send('刷新后继续')
 assert.equal((await sessionFiles()).length,2);assert(calls[0].messages.some(m=>m.role==='tool'&&bodyText(m).includes(source)))
 console.log('PASS 刷新重开项目复用完整原生会话，保留此前工具读取结果')
 await page.evaluate(async()=>{const {useSettingsStore}=await import('/src/stores/index.ts');const s=useSettingsStore();s.patchLlm({model:'fixture-C'});await s.flush()})
 calls=await send('换模型继续，并新增约定服装红色')
 assert(JSON.stringify(calls[0].messages).includes(source));assert.equal((await sessionFiles()).length,3)
 await page.evaluate(async()=>{const {useSettingsStore}=await import('/src/stores/index.ts');const s=useSettingsStore();s.patchLlm({model:'fixture-B'});await s.flush()})
 calls=await send('切回原模型继续')
 assert(JSON.stringify(calls[0].messages).includes('新增约定服装红色'));assert.equal((await sessionFiles()).length,4)
 console.log('PASS 切换模型保留同一对话内容；切回旧模型自动补齐中间新约定，旧会话文件保留')
 await vite.close();await startWeb();await openProject();calls=await send('服务重启后继续')
 assert.equal((await sessionFiles()).length,4);assert(JSON.stringify(calls[0].messages).includes('新增约定服装红色'))
 console.log('PASS 真实Web服务停启后继续同一会话，完整历史持久化且不重复导入')
 const lookup=await page.evaluate(async()=>{
  const {activeApiHistory}=await import('/src/services/assistant/conversationContext.ts'),{readProjectHistory}=await import('/src/services/assistant/history.ts'),{useProjectStore}=await import('/src/stores/index.ts')
  const state=activeApiHistory(useProjectStore().current.agentState),entry=state.messages.find(m=>m.id==='source-msg');entry.sourceFiles=[{name:'长原文.txt',content:'甲'.repeat(24000)+'尾部事实'}]
  const head=readProjectHistory(state,{messageId:entry.id,sourceFile:'长原文.txt'}),tail=readProjectHistory(state,{messageId:entry.id,sourceFile:'长原文.txt',offset:head.nextOffset})
  let rejected=false;try{readProjectHistory(state,{conversationId:'other-chat'})}catch{rejected=true}
  return {headLen:head.content.length,tail:tail.content,next:tail.nextOffset,rejected}
 })
 assert.deepEqual(lookup,{headLen:24000,tail:'尾部事实',next:null,rejected:true})
 await page.evaluate(async()=>{const {startAgentConversation}=await import('/src/services/canvas/taskStore.ts');await startAgentConversation()})
 calls=await send('新对话你好');assert(!JSON.stringify(calls[0].messages).includes('原文锁定'));assert(JSON.stringify(calls[0].messages).includes('新增约定服装红色'),'confirmed wardrobe requirement is shared across conversations')
 assert.deepEqual(errors,[]);await page.screenshot({path:path.join(temp,'api-memory.png'),fullPage:true})
 console.log('PASS 长附件可分页回查；新对话独立，无历史任务重放、真实模型调用或真实项目修改')
 console.log('Evidence:',temp)
}finally{await browser?.close();await vite?.close();model.closeAllConnections();await new Promise(resolve=>model.close(resolve))}
