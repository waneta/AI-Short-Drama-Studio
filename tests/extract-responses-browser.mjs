/** Real extract-role button -> Pi -> Responses temperature negotiation -> saved nodes. */
import assert from 'node:assert/strict'
import {createServer as httpServer} from 'node:http'
import {createServer as viteServer} from 'vite'
import {createRequire} from 'node:module'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
const require=createRequire(import.meta.url),{chromium}=require(process.env.JULIU_PLAYWRIGHT_PATH||'playwright')
process.env.JULIU_EXECUTOR_DISABLED='1'
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'juliu-extract-responses-'))
process.env.JULIU_WORKSPACE_DIR=path.join(temp,'workspaces');process.env.JULIU_AGENT_DATA_DIR=path.join(temp,'agent')
const draft=`# 断桥试剑
**风格：**西方史诗奇幻，ARRI ALEXA 35 真人实拍。
## 人物
### 林川
年轻铸剑师，穿米白外套。
### 双剑
成对银色直剑，被林川投掷。
## 第1场｜断桥｜黄昏
林川骑战熊到桥头，拔出双剑。王昭君骑马举起法杖。莫邪挥手，双剑飞过桥面，随后双剑撞上冰棱。王昭君收回法杖。
阿甲、阿乙、阿丙、阿丁站在岸边。铜人说：“我决定自己留下守桥。”
**林川：**「这一剑，她躲不了！」`
const requests=[];let fixtureFailure,classificationCount=0,designCount=0,optimizationCount=0,delayOptimization=false,failOptimization=false
const model=httpServer(async(req,res)=>{
 try {
  const chunks=[];for await(const c of req)chunks.push(c)
  const body=JSON.parse(Buffer.concat(chunks));requests.push({url:req.url,body})
  assert.equal(req.url,'/v1/responses');assert.equal(body.max_tokens,undefined)
  assert(body.max_output_tokens>0);assert.equal(body.tools,undefined)
  if(body.temperature!==undefined) {
   res.writeHead(400,{'Content-Type':'application/json'})
   res.end(JSON.stringify({code:null,message:"Unsupported parameter: 'temperature' is not supported with this model.",param:'temperature',type:'invalid_request_error'}));return
  }
  let content={subjects:[
   {name:'林川',kind:'person',entityType:'character',description:'22岁男性，短黑发，米白外套、深蓝长裤、白色运动鞋，身形修长。',role:'铸剑师',stateVariants:'单一状态',voicePrompt:'青年男性，清亮温和的音色，语速平缓、力度轻柔，情绪放松，普通话清晰自然。',fromReference:false},
   ...['王昭君','莫邪','阿甲','阿乙','阿丙','阿丁'].map(name=>({name,kind:'person',description:'剧本中在场的人物'})),
   {name:'战熊',kind:'animal',description:'成年棕熊，佩深棕色皮鞍'},
   {name:'马',kind:'animal',description:'灰白骑乘马，佩黑色缰辔'},
   {name:'铜人',kind:'other',entityType:'character',characterEvidence:'铜人说：“我决定自己留下守桥。”',description:'有自主意识的青铜人偶'},
   // Reproduce the original misclassification even when the model ignores the prompt.
   {name:'双剑',kind:'other',description:'成对银色直剑，深色握柄'}
  ],props:[{name:'双剑',description:'银色双刃直剑'},{name:'法杖',description:'细长银色法杖'}]}
  const inputText=JSON.stringify(body.input)
  if(inputText.includes('你是影视美术设计师')) {
   designCount++
   const user=body.input.findLast(item=>item.role==='user')
   const payload=JSON.parse((typeof user.content==='string'?user.content:user.content.map(part=>part.text||'').join('')).trim().split('\n')[0])
   const input=Array.isArray(payload)?JSON.parse(payload.findLast(item=>item.role==='user').content):payload
   content={direction:{world:'西方史诗奇幻',shapeLanguage:'功能优先的直线剪影',palette:'米白、深蓝和铁灰分组配色',materials:'亚麻、皮革和锻造钢',rendering:'ARRI ALEXA 35 真人实拍'},designs:input.assets.map(asset=>({assetKey:asset.assetKey,sourceFacts:[asset.name],additions:['以扣袢连接外层结构'],silhouette:asset.kind==='prop'?'成套道具按原有比例':asset.kind==='animal'?'四足自然体态':'修长直筒剪影',construction:'主体与连接件分层，接合位置清楚',palette:'米白主体、深褐连接件',materials:'亚麻纹理、哑光皮革、锻造钢按部位分区',distinctiveFeatures:'保留原有辨识点，连接件位置固定',continuity:'各角度轮廓、件数、材料分区一致'}))}
  } else if(inputText.includes('你是影视角色、服装与道具美术设计师')) {
   optimizationCount++
   if(failOptimization) {
    res.writeHead(400,{'Content-Type':'application/json'})
    res.end(JSON.stringify({error:{type:'invalid_request_error',param:'model',message:'Fixture model rejected asset optimization'}}));return
   }
   const user=body.input.findLast(item=>item.role==='user')
   const payload=JSON.parse((typeof user.content==='string'?user.content:user.content.map(part=>part.text||'').join('')).trim().split('\n')[0])
   const input=Array.isArray(payload)?JSON.parse(payload.findLast(item=>item.role==='user').content):payload
   content=input.source.replace(/([：;；\s])[1-4]\.\s+/g,'$1')+'\n结构细化：护手穿过剑茎，以铆接固定尾端，握柄缠皮收口藏于护手后。'
   if(delayOptimization)await new Promise(resolve=>setTimeout(resolve,1200))
  } else {
   classificationCount++
   if(classificationCount===2)delete content.props // Repair malformed re-extraction before art design.
  }
  const text=typeof content==='string'?content:JSON.stringify(content),item={id:'msg_fixture_'+requests.length,type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text,annotations:[]}]}
  res.writeHead(200,{'Content-Type':'text/event-stream'})
  const send=e=>res.write('event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n')
  send({type:'response.created',response:{id:'resp_fixture',status:'in_progress',output:[]}})
  send({type:'response.output_item.added',output_index:0,item:{...item,content:[]}})
  send({type:'response.output_text.delta',output_index:0,content_index:0,delta:text})
  send({type:'response.output_item.done',output_index:0,item})
  send({type:'response.completed',response:{id:'resp_fixture',status:'completed',output:[item],usage:{input_tokens:100,output_tokens:100,total_tokens:200}}})
  res.end()
 } catch(error) {fixtureFailure=error;if(!res.headersSent)res.writeHead(500,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:error.message}}))}
})
let vite,browser
try {
 await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve))
 vite=await viteServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(temp,'vite-cache'),optimizeDeps:{entries:['index.html'],include:['@vue-flow/core','@vue-flow/background']},server:{port:5207,strictPort:true}});await vite.listen()
 browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
 const page=await browser.newPage({viewport:{width:1600,height:1100}}),errors=[]
 page.on('pageerror',e=>errors.push(e.message))
 await page.goto('http://127.0.0.1:5207');await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__)
 const id=await page.evaluate(async({draft,endpoint})=>{
  localStorage.setItem('aicut:guide:canvas','done')
  const {useProjectStore,useSettingsStore}=await import('/src/stores/index.ts')
  const p=useProjectStore();await useSettingsStore().ensureHydrated();await p.ensureLoaded()
  useSettingsStore().update({assistantEngine:'api',llm:{baseUrl:endpoint,apiKey:'fixture-only',model:'gpt-6.2-sol'}})
  await p.createNamed('提炼角色温度兼容验收')
  p.current.script={...p.current.script,topic:'断桥试剑',content:draft,playReady:true}
  p.setAgentState({...p.current.agentState,sharedConstraints:'共享约束验收：服装朴素，保留原文对白与结局。',messages:[{id:'fixture-requirement',role:'user',engine:'api',content:'当前对话要求验收：保留米白外套。',createdAt:Date.now()}]})
  p.current.subjects=[{id:'old-linchuan',name:'林川',kind:'person',description:'旧设定',designSheetAssetId:'existing-sheet',sheetPrompt:'【16:9】林川，米白外套，保留“川”字衣扣。四视图：1. 面部特写 2. 全身正面 3. 全身侧面 4. 全身背面，纯白背景（#FFFFFF）。'},{id:'old-swords',name:'双剑',kind:'other',description:'旧错误分类'}]
  p.addCanvasNode({id:'script',type:'script',position:{x:0,y:0},status:'idle',data:{label:'完整剧本'}})
  p.addCanvasNode({id:'keep-custom',type:'imageGen',position:{x:850,y:0},status:'idle',data:{label:'已有节点'}})
  await p.save();await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/studio')
  return p.current.id
 },{draft,endpoint:`http://127.0.0.1:${model.address().port}/v1`})
 async function poll(predicate) {const deadline=Date.now()+30000;while(Date.now()<deadline){if(fixtureFailure)throw fixtureFailure;if(await page.evaluate(predicate))return;const failure=await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');const n=useProjectStore().current?.canvas?.nodes.find(n=>n.id==='script');return n?.status==='failed'?n.error:''});if(failure)throw Error(failure);await new Promise(resolve=>setTimeout(resolve,50))}throw Error('Timed out waiting for fixture state')}
 await page.locator('.sdoc').waitFor()
 await page.locator('.sdoc').getByRole('button',{name:'提炼角色',exact:true}).first().click()
 await poll(async()=>{
  const {isNodeRunning}=await import('/src/services/canvas/jobs.ts')
  const {useProjectStore}=await import('/src/stores/index.ts');const p=useProjectStore().current
  return !isNodeRunning('script')&&p.script.assetArtDirection&&p.subjects.length===10&&p.subjects.every(s=>s.visualDesign)&&p.canvas.nodes.some(n=>n.data?.subjectId===p.subjects.find(s=>s.name==='林川')?.id)&&p.canvas.nodes.find(n=>n.id==='script')?.status==='success'
 })
 if(fixtureFailure)throw fixtureFailure
 const snapshot=await page.evaluate(async()=>{
  const {useProjectStore}=await import('/src/stores/index.ts');const p=useProjectStore();await p.save()
  return {subjects:p.current.subjects,props:p.current.props,nodes:p.current.canvas.nodes,content:p.current.script.content,shots:p.current.shots,direction:p.current.script.assetArtDirection}
 })
 const activity=await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.agentState})
 assert.equal(activity.workflows.length,1);assert.equal(activity.workflows[0].status,'success')
 assert.equal(activity.messages.filter(m=>m.workflow).length,2);assert.match(activity.messages.at(-1).content,/已保存 10 个角色/);assert(activity.messages.at(-1).canvasResults.length)
 for(const request of requests) {const input=JSON.stringify(request.body.input);assert(input.includes('共享约束验收'));assert(input.includes('当前对话要求验收'))}
 assert.equal(requests.length,3) // Temperature negotiation, joint classification, shared art design.
 assert.equal(requests[0].body.temperature,0.25)
 assert(requests.slice(1).every(r=>r.body.temperature===undefined))
 assert.equal(requests[1].body.max_output_tokens,8000)
 assert(JSON.stringify(requests[1].body.input).includes('本地解析的候选线索'))
 assert.equal(snapshot.subjects.length,10,'do not silently truncate casts over eight')
 assert(!snapshot.subjects.some(s=>s.name==='双剑'))
 assert.equal(snapshot.subjects.find(s=>s.name==='战熊').kind,'animal')
 assert.equal(snapshot.subjects.find(s=>s.name==='马').kind,'animal')
 assert.equal(snapshot.subjects.find(s=>s.name==='林川').id,'old-linchuan')
 assert.equal(snapshot.subjects.find(s=>s.name==='林川').designSheetAssetId,'existing-sheet')
 assert(snapshot.subjects.some(s=>s.name==='铜人'&&s.kind==='other'))
 assert(snapshot.subjects.every(s=>s.visualDesign?.sourceFacts.length));assert(snapshot.props.every(p=>p.visualDesign?.construction))
 assert.equal(snapshot.direction.world,'西方史诗奇幻')
 assert(snapshot.subjects.find(s=>s.name==='林川').sheetPrompt.includes('保留“川”字衣扣'))
 for(const name of ['双剑','法杖']) {
  const prop=snapshot.props.find(p=>p.name===name);assert(prop,`${name} must be a prop`)
  assert(snapshot.nodes.some(n=>n.type==='prop'&&n.data?.propId===prop.id))
 }
 assert(!snapshot.nodes.some(n=>n.type==='subject'&&n.data?.label==='双剑'))
 assert(snapshot.subjects.some(s=>s.name==='林川'));assert(snapshot.nodes.some(n=>n.id==='keep-custom'))
 assert.equal(snapshot.content,draft);assert.equal(snapshot.shots.length,0);assert.deepEqual(errors,[])
 const savedFile=path.join(temp,'workspaces',id,'project.json')
 let saved
 for(let attempt=0;attempt<100;attempt++) {
  saved=JSON.parse(await fs.readFile(savedFile,'utf8'))
  if(saved.subjects.length===10&&!saved.subjects.some(s=>s.name==='双剑')&&saved.props?.some(p=>p.name==='双剑'))break
  await new Promise(resolve=>setTimeout(resolve,50))
 }
 assert(saved.subjects.some(s=>s.name==='林川'));assert.equal(saved.script.content,draft)
 assert(!saved.subjects.some(s=>s.name==='双剑'));assert(saved.props.some(p=>p.name==='双剑'))
 // Changed shared requirements invalidate the roster/design caches before explicit re-extraction.
 await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');const p=useProjectStore();p.setAgentState({...p.current.agentState,sharedConstraints:p.current.agentState.sharedConstraints+' 复提时保持朴素服装。'});await p.save()})
 // A missing props array must trigger repair rather than save a partial classification.
 await page.locator('.sdoc').getByRole('button',{name:'提炼角色',exact:true}).first().click()
 for(let attempt=0;attempt<600&&requests.length<6;attempt++)await new Promise(resolve=>setTimeout(resolve,50))
 assert.equal(requests.length,6)
 await poll(async()=>{
  const {useProjectStore}=await import('/src/stores/index.ts');const p=useProjectStore().current
  const {isNodeRunning}=await import('/src/services/canvas/jobs.ts')
  return !isNodeRunning('script')&&p.canvas.nodes.find(n=>n.id==='script')?.status==='success'&&p.subjects.length===10&&!p.subjects.some(s=>s.name==='双剑')
 })
 assert(JSON.stringify(requests[4].body.input).includes('上一轮资产 JSON 不完整'))
 assert.equal(designCount,2);assert.equal(classificationCount,3)
 // Exercise actual asset optimize button, entity-backed writes, history restore, and stale-edit guard.
 const propNode=await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.canvas.nodes.find(n=>n.type==='prop').id})
 const propSelector='.vue-flow__node[data-id="'+propNode+'"]'
 await page.locator(propSelector).dispatchEvent('click')
 await page.locator(propSelector).getByRole('button',{name:'优化提示词',exact:true}).waitFor()
 const beforePrompt=await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.props[0].sheetPrompt})
 assert(beforePrompt.includes('成套物件全套同框'))
 await page.locator(propSelector).getByRole('button',{name:'优化提示词',exact:true}).dispatchEvent('click')
 await poll(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.props[0].sheetPrompt.includes('结构细化')})
 const optimized=await page.evaluate(async(nodeId)=>{
  const {useProjectStore}=await import('/src/stores/index.ts');const p=useProjectStore();await p.save()
  return {history:p.current.promptHistories[nodeId],prompt:p.current.props[0].sheetPrompt,nodePrompt:p.current.canvas.nodes.find(n=>n.id===nodeId).data.prompt}
 },propNode)
 assert.equal(optimizationCount,1);assert.equal(optimized.history.versions.length,2);assert.equal(optimized.nodePrompt,undefined)
 assert.equal(optimized.history.events.at(-1).status,'success')
 await page.evaluate(async({nodeId,versionId})=>{const {restorePromptVersion}=await import('/src/services/canvas/promptHistory.ts');await restorePromptVersion(nodeId,versionId)},{nodeId:propNode,versionId:optimized.history.versions[0].id})
 assert.equal(await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.props[0].sheetPrompt}),beforePrompt)
 delayOptimization=true
 const pending=page.evaluate(async(nodeId)=>{const {optimizeAssetSheetPrompt}=await import('/src/services/canvas/runner.ts');try{await optimizeAssetSheetPrompt(nodeId);return ''}catch(error){return error.message}},propNode)
 for(let attempt=0;attempt<100&&optimizationCount<2;attempt++)await new Promise(r=>setTimeout(r,20))
 assert.equal(optimizationCount,2)
 const manual='手工保留稿：两柄银色双剑，纯白背景（#FFFFFF）。'
 await page.evaluate(async(text)=>{const {useProjectStore}=await import('/src/stores/index.ts');const p=useProjectStore();p.updateProp(p.current.props[0].id,{sheetPrompt:text})},manual)
 assert.match(await pending,/提示词已变化/)
 const guarded=await page.evaluate(async(nodeId)=>{const {useProjectStore}=await import('/src/stores/index.ts');return {prompt:useProjectStore().current.props[0].sheetPrompt,event:useProjectStore().current.promptHistories[nodeId].events.at(-1)}},propNode)
 assert.equal(guarded.prompt,manual);assert.equal(guarded.event.status,'failed');assert.match(guarded.event.error,/提示词已变化/);assert(guarded.event.finishedAt>=guarded.event.createdAt)
 assert.deepEqual(errors,[])
 console.log('PASS 两阶段美术设计持久化、保留同名手工提示词；实际点击资产优化、实体字段与历史恢复；并发手工修改不被覆盖')
 await page.screenshot({path:path.join(temp,'extract-roles.png'),fullPage:true})
 delayOptimization=false
 const roleResult=await page.evaluate(async()=>{
  const {useProjectStore}=await import('/src/stores/index.ts')
  const {executeRegisteredTool}=await import('/src/services/canvas/toolRegistry.ts')
  const p=useProjectStore(),node=p.current.canvas.nodes.find(n=>n.type==='subject'&&n.data.subjectId==='old-linchuan')
  const result=await executeRegisteredTool({tool:'optimize_node_prompt',nodeId:node.id,text:'细化既定外套连接结构，不改变颜色、身份或刻字'},{onLog:()=>{}})
  await p.save()
  return {result,prompt:p.current.subjects.find(s=>s.id==='old-linchuan').sheetPrompt,history:p.current.promptHistories[node.id],nodePrompt:node.data.prompt}
 })
 assert.equal(optimizationCount,3);assert(roleResult.prompt.includes('保留“川”字衣扣'))
 assert(roleResult.prompt.includes('米白外套'));assert(roleResult.prompt.includes('结构细化'))
 assert.equal(roleResult.history.versions.length,2);assert.equal(roleResult.history.events.at(-1).status,'success')
 assert.equal(roleResult.nodePrompt,undefined);assert.match(roleResult.result,/已优化并保存/)
 assert.deepEqual(errors,[])
 console.log('PASS 角色节点通过助手工具优化：更新真实角色提示词、保留身份/服装/刻字约束并保存历史')
 failOptimization=true
 await page.locator(propSelector).dispatchEvent('click')
 await page.locator(propSelector).getByRole('button',{name:'优化提示词',exact:true}).dispatchEvent('click')
 await poll(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return Object.values(useProjectStore().current.promptHistories).some(h=>h.events.some(e=>e.error?.includes('Fixture model rejected asset optimization')))})
 const failed=await page.evaluate(async(nodeId)=>{const {useProjectStore}=await import('/src/stores/index.ts');const p=useProjectStore();await p.save();return {event:p.current.promptHistories[nodeId].events.at(-1),prompt:p.current.props[0].sheetPrompt}},propNode)
 assert.equal(failed.event.status,'failed');assert.match(failed.event.error,/Fixture model rejected asset optimization/)
 assert(failed.event.finishedAt>=failed.event.createdAt);assert.equal(failed.prompt,manual)
 await page.locator(propSelector).getByRole('button',{name:'提示词历史',exact:true}).dispatchEvent('click')
 const historyDialog=page.getByRole('dialog',{name:'提示词历史',exact:true})
 await historyDialog.getByRole('alert').filter({hasText:'Fixture model rejected asset optimization'}).waitFor()
 const persistedFailure=JSON.parse(await fs.readFile(savedFile,'utf8')).promptHistories[propNode].events.at(-1)
 assert.match(persistedFailure.error,/Fixture model rejected asset optimization/)
 await page.screenshot({path:path.join(temp,'optimization-error-history.png'),fullPage:true})
 console.log('PASS API 400 原因写入历史并在弹窗显示，包含完成时间，失败不覆盖原稿且刷新后可回查')

 console.log('PASS 实际点击提炼角色：Responses 首次 400 自动协商，一次提取人物和道具，双剑纠正为道具节点并落盘')
 console.log('PASS 本地候选仍交模型核对；动物分类、超8人、同名旧图片保留；不创建分镜，无浏览器错误')
 console.log('PASS 重提缺失 props 数组时自动修复，完整分类后才保存')
 console.log('Evidence:',temp,'(isolated workspace, synthetic upstream only)')
} finally {await browser?.close();await vite?.close();model.closeAllConnections();await new Promise(resolve=>model.close(resolve))}
