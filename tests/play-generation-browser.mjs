/** Screenplay production regression: synthetic provider, real Pi SDK, isolated workspaces. */
import assert from 'node:assert/strict'
import {createServer as httpServer} from 'node:http'
import {createServer as viteServer} from 'vite'
import {createRequire} from 'node:module'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
const require=createRequire(import.meta.url),{chromium}=require(process.env.JULIU_PLAYWRIGHT_PATH||'playwright')
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'juliu-play-'))
process.env.JULIU_WORKSPACE_DIR=path.join(temp,'workspaces');process.env.JULIU_AGENT_DATA_DIR=path.join(temp,'agent')
const draft='# 已确认剧本\n\n## 场景一｜湖边\n外景｜湖边｜黄昏\n人物：林川、苏禾。\n林川抱着苏禾并为她整理衣领。两人一起向对岸挥手，随即并肩走向桥头。\n**林川：**「走吧。」\n苏禾点头，两人沿桥走远。桥上落叶被风卷起，湖面映出两人的背影。'
let mode='save',requests=[]
const model=httpServer(async(req,res)=>{
 const chunks=[];for await(const c of req)chunks.push(c);const body=JSON.parse(Buffer.concat(chunks));requests.push(body)
 const main=!!body.tools,nested=!main,last=body.messages.at(-1)
 if(nested&&mode==='overload'){res.writeHead(503,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:'The service is currently unable to handle additional requests due to server overload.'}}));return}
 if(nested&&mode==='timeout'){res.writeHead(408,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:'Request timed out.'}}));return}
 if(nested&&mode==='slow')return
 res.writeHead(200,{'Content-Type':'text/event-stream'})
 const chunk=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture',choices:[{index:0,delta,finish_reason}]})+'\n\n')
 if(main&&last.role!=='tool'){
  const tool=mode==='save'?'save_play':'generate_play'
  const parameters={text:mode==='save'?draft:'写一场 85 秒的短片，只有两个人，不新增对白。'}
  chunk({role:'assistant',tool_calls:[{index:0,id:'play-call-'+requests.length,type:'function',function:{name:'project_action',arguments:JSON.stringify({tool,parameters})}}]});chunk({},'tool_calls')
 }else if(nested){chunk({role:'assistant',content:mode==='length'?'## 场景一｜未完成\n正文尚未写完':draft});chunk({},mode==='length'?'length':'stop')}
 else {chunk({role:'assistant',content:'剧本已保存。'});chunk({},'stop')}
 res.end('data: [DONE]\n\n')
})
let vite,browser
const checks=[],pass=s=>{checks.push(s);console.log('PASS',s)}
try{
 await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve))
 vite=await viteServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(temp,'vite-cache'),server:{port:5202,strictPort:true}});await vite.listen()
 browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
 const page=await browser.newPage()
 await page.goto('http://127.0.0.1:5202');await page.waitForFunction(()=>Boolean(document.querySelector('#app')?.__vue_app__))
 const setup=async()=>page.evaluate(async({endpoint})=>{
  const {useProjectStore,useSettingsStore}=await import('/src/stores/index.ts')
  const p=useProjectStore();await p.createNamed('剧本请求回归')
  const {executeRegisteredTool}=await import('/src/services/canvas/toolRegistry.ts')
  await executeRegisteredTool({tool:'seed_script',text:'85秒的短片，只有两个人，不新增对白。'},{onLog:()=>{}})
  useSettingsStore().update({assistantEngine:'api',llm:{baseUrl:endpoint,apiKey:'fixture-test',model:'fixture'}})
  return p.current.id
 },{endpoint:`http://127.0.0.1:${model.address().port}/v1`})
 const turn=()=>page.evaluate(async()=>{
  const {runAssistantTurn}=await import('/src/services/assistant/codexEngine.ts')
  const {useProjectStore}=await import('/src/stores/index.ts')
  const events=[];let result,error
  try{result=await runAssistantTurn([],'请把已确认稿写进项目。',e=>events.push(e),{canvasChat:true,autonomy:'auto'})}catch(e){error=e.message}
  const p=useProjectStore().current
  return {result,error,events,content:p.script.content,ready:p.script.playReady,nodes:p.canvas.nodes.map(n=>n.id),tasks:p.agentState.tasks,subjects:p.subjects}
 })
 const id=await setup()
 await page.evaluate(async()=>{
  const {useProjectStore}=await import('/src/stores/index.ts');const p=useProjectStore()
  p.addCanvasNode({id:'keep-custom',type:'imageGen',position:{x:800,y:0},status:'idle',data:{label:'保留节点'}})
 })
 let result=await turn()
 assert(!result.error,JSON.stringify(result));assert.equal(result.content,draft);assert(result.ready);assert(result.nodes.includes('script'));assert(result.nodes.includes('keep-custom'))
 assert.equal(requests.length,2);assert(requests.every(r=>r.tools));assert.equal(result.tasks.at(-1).estimatedCalls,0)
 const saved=JSON.parse(await fs.readFile(path.join(temp,'workspaces',id,'project.json'),'utf8'));assert.equal(saved.script.content,draft)
 pass('保存确认稿原文落盘并创建剧本节点，零子模型请求，保留用户节点')
 // A brief is never accepted as a full finished draft, even when it is long.
 const invalid=await page.evaluate(async()=>{
  const {executeRegisteredTool}=await import('/src/services/canvas/toolRegistry.ts');const {useProjectStore}=await import('/src/stores/index.ts')
  try{await executeRegisteredTool({tool:'save_play',text:'请根据以下要求写剧本。'.repeat(30)},{onLog:()=>{}})}catch(e){return {error:e.message,content:useProjectStore().current.script.content}}
 })
 assert(invalid.error.includes('分场剧本'));assert.equal(invalid.content,draft)
 pass('创作要求不能作为完整稿保存，失败保留原有正文')
 mode='success';requests=[];await setup();result=await turn()
 assert(!result.error,JSON.stringify(result));assert.equal(result.content,draft);assert(result.nodes.includes('script'));assert.equal(requests.length,3)
 const text=requests.find(r=>!r.tools);assert(text);assert.equal(text.max_tokens,8192);assert.equal(text.response_format,undefined)
 assert(JSON.stringify(text.messages).includes('用户确认的原文'));assert(!JSON.stringify(text.messages).includes('【输出 JSON】'))
 pass('新剧本直接生成 Markdown，单次子请求，不做 JSON 修复或隐式扩写，空画布出现剧本节点')
 for(const failure of ['length','overload','timeout']){
  mode=failure;requests=[];await setup()
  await page.evaluate(async draft=>{
   const {runSavePlay}=await import('/src/services/canvas/runner.ts');await runSavePlay(draft)
  },draft)
  result=await turn()
  const reason=result.error||result.result?.reply||''
  assert(reason.includes('停止本轮'),JSON.stringify(result));assert.equal(requests.length,2,JSON.stringify(requests.map(r=>({tools:!!r.tools}))))
  assert.equal(result.content,draft);assert.equal(result.tasks.at(-1).status,'failed');assert(!result.events.some(e=>e.label==='查询画布'));assert.equal(result.tasks.at(-1).currentStep,undefined)
  pass(`${failure}：首次失败即停止 Agent，不压缩重发、不查画布重写，保留原剧本`)
 }
 mode='slow';requests=[]
 const timed=await page.evaluate(async()=>{
  const {callPiText}=await import('/src/services/assistant/piText.ts')
  const started=Date.now();try{await callPiText({messages:[{role:'user',content:'slow'}],timeoutMs:1000})}catch(e){return {elapsed:Date.now()-started,error:e.message}}
 })
 assert(timed.elapsed<5000,JSON.stringify(timed));assert(/超过|timeout|超时/i.test(timed.error),JSON.stringify(timed));assert(requests.length<=1)
 pass('无响应文本请求按截止时间退出，不等待服务端无限返回')
 const cancelled=await page.evaluate(async()=>{
  const {runGeneratePlay}=await import('/src/services/canvas/runner.ts');const {useProjectStore}=await import('/src/stores/index.ts')
  const c=new AbortController(),timer=setTimeout(()=>c.abort(new DOMException('任务已取消','AbortError')),120)
  try{await runGeneratePlay(()=>{},c.signal,undefined,{brief:'写85秒的短片'})}catch(e){return {error:e.message,content:useProjectStore().current.script.content}}finally{clearTimeout(timer)}
 })
 assert(/取消|停止/.test(cancelled.error));assert.equal(cancelled.content,draft)
 pass('生成中取消及时结束，原剧本继续保留')
 await fs.writeFile(path.join(temp,'evidence.json'),JSON.stringify({checks,provider:'synthetic local',nativeElectronWindow:false},null,2))
 console.log('Evidence:',temp)
}finally{await browser?.close();await vite?.close();model.closeAllConnections();await new Promise(resolve=>model.close(resolve))}
