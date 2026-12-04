/** Actual scene extraction and optimization buttons through Pi/Responses in an isolated workspace. */
import assert from 'node:assert/strict'
import {createServer as httpServer} from 'node:http'
import {createServer as viteServer} from 'vite'
import {createRequire} from 'node:module'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
const require=createRequire(import.meta.url),{chromium}=require(process.env.JULIU_PLAYWRIGHT_PATH||'playwright')
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'juliu-scene-design-'))
process.env.JULIU_WORKSPACE_DIR=path.join(temp,'workspaces');process.env.JULIU_AGENT_DATA_DIR=path.join(temp,'agent')
const direction={world:'西方史诗奇幻',shapeLanguage:'岩层直线与克制圆弧',palette:'灰蓝石材、土褐地面与铁灰接合件',materials:'花岗岩、石灰砂浆与锻铁',rendering:'ARRI ALEXA 35 真人实拍'}
const names=['断桥','深谷','峡口','石厅','桥楼','崖顶','河床','石阶','旧塔']
const draft='# 断桥归途\n**风格：**西方史诗奇幻，ARRI ALEXA 35 真人实拍。\n## 人物\n### 林川\n铸剑师，穿米白外套。\n## 环境与场景\n'+names.map(name=>'### '+name+'\n'+name+'有灰色石柱与花岗岩地面，通道宽3米，黄昏光从西方照来。').join('\n')+'\n## 场景一\n外景｜断桥｜黄昏\n林川走到石柱前。'
const manual='【16:9】「断桥」无人四宫格，通道宽3米，保留石柱刻字“归”。参考 @1 锁定石柱位置。'
const requests=[];let fixtureFailure,designCount=0,discoveryCount=0,optimizationCount=0,delayOptimization=false,failOptimization=false,invalidDesign=false,lastOptimization
function inputPayload(body) {
 const user=body.input.findLast(item=>item.role==='user')
 const payload=JSON.parse((typeof user.content==='string'?user.content:user.content.map(p=>p.text||'').join('')).trim().split('\n')[0])
 return Array.isArray(payload)?JSON.parse(payload.findLast(item=>item.role==='user').content.trim().split('\n')[0]):payload
}
const model=httpServer(async(req,res)=>{
 try {
  const chunks=[];for await(const c of req)chunks.push(c)
  const body=JSON.parse(Buffer.concat(chunks));requests.push({url:req.url,body});assert.equal(req.url,'/v1/responses')
  if(body.temperature!==undefined) {res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({message:"Unsupported parameter: 'temperature' is not supported with this model.",param:'temperature',type:'invalid_request_error'}));return}
  const system=JSON.stringify(body.input);let content
  if(system.includes('你是影视场景美术设计师')) {
   designCount++;const input=inputPayload(body)
   content={direction:input.existingDirection||direction,designs:input.scenes.map(scene=>({sceneKey:scene.sceneKey,sourceFacts:[scene.name],additions:['主锚附近地面模块按相同比例延展'],layout:'以前景石柱为固定参照，中央是原有通道，后景为既有地形；通道连续可走',scale:'通道宽3米，石柱高于低矮边墙，地面模块相对尺度一致',architecture:scene.name==='深谷'?'保留自然花岗岩坡面与岩层，不增添建筑':'原有石柱连接石基，入口与通道连通；不新增房间或出口',materials:'灰蓝花岗岩粗糙断口，石灰接缝，铁灰连接件，延续全片材质',landmarks:'灰色石柱固定在原通道入口旁，地面接缝朝通道深处延伸',lighting:'黄昏主光从西侧斜上方照入，石柱投影朝东；地面反射形成微弱辅光',continuity:'石柱与通道的相对位置、石材接缝、通道尺度和世界光向在四格中固定',stateVariants:'单一黄昏状态'}))}
   if(invalidDesign)content.designs[0].sourceFacts=['剧本中不存在的黄金宫殿']
  } else if(system.includes('你是影视场景空间美术设计师')) {
   optimizationCount++;const input=inputPayload(body);lastOptimization=input
   if(failOptimization){res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{type:'invalid_request_error',param:'model',message:'Fixture scene optimization rejected'}}));return}
   content=input.source.replace(/(^|[\s；;：:])[1-4][.．、][ \t]*(?=全景空镜|主锚近景|地面与站位区|光源或次锚)/gm,'$1')+'\n空间细化：以石柱基座为固定参照，地面接缝延向原有通道；同一天气状态维持西侧主光和东向投影。'
   if(delayOptimization)await new Promise(resolve=>setTimeout(resolve,1200))
  } else if(system.includes('你是场景事实提炼助手')) {
   discoveryCount++;content={scenes:[{name:'断桥',description:'断桥有灰色石柱，通道宽3米，黄昏光从西方照来。',mainAnchor:'灰色石柱',anchors:'全景；灰色石柱；通道；西侧天光',lighting:'黄昏西侧天光'}]}
  } else throw Error('Unexpected fixture request: '+system.slice(0,150))
  const text=typeof content==='string'?content:JSON.stringify(content),item={id:'msg_scene_'+requests.length,type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text,annotations:[]}]}
  res.writeHead(200,{'Content-Type':'text/event-stream'})
  const send=e=>res.write('event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n')
  send({type:'response.created',response:{id:'resp_scene',status:'in_progress',output:[]}})
  send({type:'response.output_item.added',output_index:0,item:{...item,content:[]}})
  send({type:'response.output_text.delta',output_index:0,content_index:0,delta:text})
  send({type:'response.output_item.done',output_index:0,item})
  send({type:'response.completed',response:{id:'resp_scene',status:'completed',output:[item],usage:{input_tokens:100,output_tokens:100,total_tokens:200}}});res.end()
 } catch(error){fixtureFailure=error;if(!res.headersSent)res.writeHead(500,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:error.message}}))}
})
let vite,browser
try {
 await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve))
 vite=await viteServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(temp,'vite-cache'),server:{port:5213,strictPort:true,watch:null}});await vite.listen()
 browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
 const page=await browser.newPage({viewport:{width:1600,height:1100}}),errors=[]
 page.on('pageerror',e=>errors.push(e.message));await page.goto('http://127.0.0.1:5213');await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__)
 const projectId=await page.evaluate(async({draft,direction,manual,endpoint})=>{
  localStorage.setItem('aicut:guide:canvas','done')
  const {useProjectStore,useSettingsStore}=await import('/src/stores/index.ts')
  const p=useProjectStore();await useSettingsStore().ensureHydrated();await p.ensureLoaded();await p.createNamed('场景空间美术验收')
  useSettingsStore().update({assistantEngine:'api',llm:{baseUrl:endpoint,apiKey:'fixture-only',model:'gpt-6.2-sol'}})
  p.current.script={...p.current.script,topic:'断桥归途',content:draft,playReady:true,assetArtDirection:direction,aesthetic:'已有美术方向不得覆盖',h3Aesthetic:'Existing production direction',lightingNote:'保留逐场光线设计'}
  p.current.subjects=[{id:'lin',name:'林川',kind:'person',description:'铸剑师，米白外套'}]
  p.current.scenes=[{id:'old-bridge',name:'断桥',description:'旧场景',platePrompt:manual,propSheetPrompt:'已有场景道具手工稿',plateAssetId:'existing-plate',plateHistoryIds:['older-plate'],referenceAssetIds:['scene-ref-one'],propSheetAssetId:'old-props',propReferenceAssetIds:['prop-ref']}]
  p.addCanvasNode({id:'script',type:'script',position:{x:0,y:0},status:'idle',data:{label:'完整剧本'}})
  p.addCanvasNode({id:'keep-custom',type:'imageGen',position:{x:850,y:0},status:'idle',data:{label:'已有节点'}})
  await p.save();await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/studio');return p.current.id
 },{draft,direction,manual,endpoint:`http://127.0.0.1:${model.address().port}/v1`})
 async function poll(predicate,{allowFailure=false}={}) {const until=Date.now()+30000;while(Date.now()<until){if(fixtureFailure)throw fixtureFailure;if(await page.evaluate(predicate))return;if(!allowFailure){const failure=await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');const n=useProjectStore().current.canvas.nodes.find(n=>n.id==='script');return n?.status==='failed'?n.error:''});if(failure)throw Error(failure)}await new Promise(r=>setTimeout(r,50))}throw Error('Timed out waiting for scene fixture')}
 const extract=()=>page.locator('.sdoc').getByRole('button',{name:'提炼场景',exact:true}).first().dispatchEvent('click')
 await page.locator('.sdoc').waitFor();await extract()
 await poll(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');const {isNodeRunning}=await import('/src/services/canvas/jobs.ts');const p=useProjectStore().current;return !isNodeRunning('script')&&p.scenes.length===9&&p.scenes.every(s=>s.visualDesign)&&p.canvas.nodes.find(n=>n.id==='script').status==='success'})
 const snapshot=await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');const p=useProjectStore();await p.save();return {scenes:p.current.scenes,script:p.current.script,nodes:p.current.canvas.nodes,shots:p.current.shots}})
 assert.equal(designCount,1);assert.equal(discoveryCount,0);assert.equal(requests.length,2)
 assert.deepEqual(snapshot.script.assetArtDirection,direction);assert.equal(snapshot.script.aesthetic,'已有美术方向不得覆盖');assert.equal(snapshot.script.h3Aesthetic,'Existing production direction');assert.equal(snapshot.script.lightingNote,'保留逐场光线设计')
 assert.equal(snapshot.scenes.length,9);assert.equal(snapshot.shots.length,0)
 const old=snapshot.scenes.find(s=>s.name==='断桥')
 assert.equal(old.id,'old-bridge');assert.equal(old.platePrompt,manual);assert.equal(old.propSheetPrompt,'已有场景道具手工稿');assert.equal(old.plateAssetId,'existing-plate');assert.deepEqual(old.plateHistoryIds,['older-plate']);assert.deepEqual(old.referenceAssetIds,['scene-ref-one']);assert.equal(old.propSheetAssetId,'old-props');assert.deepEqual(old.propReferenceAssetIds,['prop-ref'])
 assert(snapshot.scenes.every(s=>s.description.includes('空间布局')&&s.visualDesign.layout&&s.visualDesign.lighting))
 assert(snapshot.scenes.find(s=>s.name==='深谷').visualDesign.architecture.includes('自然'))
 assert(snapshot.nodes.some(n=>n.id==='keep-custom'));assert.deepEqual(errors,[])
 const nodeId=snapshot.nodes.find(n=>n.type==='scene'&&n.data.sceneId===snapshot.scenes.find(s=>s.name==='深谷').id).id
 const selector='.vue-flow__node[data-id="'+nodeId+'"]'
 await page.locator(selector).dispatchEvent('click')
 await page.locator(selector).getByRole('button',{name:'优化提示词',exact:true}).waitFor()
 const before=await page.evaluate(async(nodeId)=>{const {useProjectStore}=await import('/src/stores/index.ts');const {getPromptTarget}=await import('/src/services/canvas/promptHistory.ts');return getPromptTarget(useProjectStore().current,nodeId).text},nodeId)
 assert(before.includes('空间布局'));assert(before.includes('西方史诗奇幻'));assert(!before.includes('纯白'))
 await page.locator(selector).getByRole('button',{name:'优化提示词',exact:true}).dispatchEvent('click')
 await poll(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.scenes.some(s=>s.platePrompt?.includes('空间细化'))})
 const getState=()=>page.evaluate(async(nodeId)=>{const {useProjectStore}=await import('/src/stores/index.ts');const p=useProjectStore();await p.save();const n=p.current.canvas.nodes.find(n=>n.id===nodeId);return {scene:p.current.scenes.find(s=>s.id===n.data.sceneId),history:p.current.promptHistories[nodeId],nodePrompt:n.data.prompt}},nodeId)
 const optimized=await getState();assert.equal(optimizationCount,1);assert.equal(optimized.nodePrompt,undefined);assert.equal(optimized.history.events.at(-1).status,'success');assert.equal(optimized.history.versions.length,2)
 await page.evaluate(async({nodeId,versionId})=>{const {restorePromptVersion}=await import('/src/services/canvas/promptHistory.ts');await restorePromptVersion(nodeId,versionId)},{nodeId,versionId:optimized.history.versions[0].id})
 assert.equal((await getState()).scene.platePrompt,before)
 // Preserve a manual edit made while an optimization is in flight.
 delayOptimization=true
 const pending=page.evaluate(async(nodeId)=>{const {optimizeScenePlatePrompt}=await import('/src/services/canvas/runner.ts');try{await optimizeScenePlatePrompt(nodeId);return ''}catch(e){return e.message}},nodeId)
 for(let i=0;i<100&&optimizationCount<2;i++)await new Promise(r=>setTimeout(r,20));assert.equal(optimizationCount,2)
 const edited='【16:9】深谷的手工新稿：维持原有岩层。'
 await page.evaluate(async({nodeId,edited})=>{const {useProjectStore}=await import('/src/stores/index.ts');const p=useProjectStore(),n=p.current.canvas.nodes.find(n=>n.id===nodeId);p.updateScene(n.data.sceneId,{platePrompt:edited})},{nodeId,edited})
 assert.match(await pending,/提示词已变化/);assert.equal((await getState()).scene.platePrompt,edited)
 delayOptimization=false
 // The tool uses entity reference slots, rather than empty free-node data references.
 const oldNodeId=snapshot.nodes.find(n=>n.type==='scene'&&n.data.sceneId==='old-bridge').id
 const toolResult=await page.evaluate(async(nodeId)=>{const {executeRegisteredTool}=await import('/src/services/canvas/toolRegistry.ts');return executeRegisteredTool({tool:'optimize_node_prompt',nodeId,text:'细化原有材质，不改变石柱位置和尺寸'},{onLog:()=>{}})},oldNodeId)
 assert.match(toolResult,/已优化并保存/);assert.equal(lastOptimization.context.references[0].number,1);assert(lastOptimization.context.references[0].label.includes('scene-ref-one'));assert(lastOptimization.source.includes('@1'));assert.deepEqual(lastOptimization.direction,direction)
 // Failure reason appears in the actual history dialog and persists to disk.
 failOptimization=true
 await page.locator(selector).dispatchEvent('click');await page.locator(selector).getByRole('button',{name:'优化提示词',exact:true}).dispatchEvent('click')
 await poll(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return Object.values(useProjectStore().current.promptHistories).some(h=>h.events.some(e=>e.error?.includes('Fixture scene optimization rejected')))})
 const failed=await getState();assert.equal(failed.scene.platePrompt,edited);assert.equal(failed.history.events.at(-1).status,'failed');assert.match(failed.history.events.at(-1).error,/Fixture scene optimization rejected/)
 await page.locator(selector).getByRole('button',{name:'提示词历史',exact:true}).dispatchEvent('click')
 const dialog=page.getByRole('dialog',{name:'提示词历史',exact:true});await dialog.getByRole('alert').filter({hasText:'Fixture scene optimization rejected'}).waitFor()
 await page.screenshot({path:path.join(temp,'scene-optimization-history.png'),fullPage:true})
 await page.keyboard.press('Escape');failOptimization=false
 // Invalid evidence: bounded repair fails; preserve all prior scenes.
 const prior=await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.scenes})
 invalidDesign=true;await extract()
 await poll(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');const {isNodeRunning}=await import('/src/services/canvas/jobs.ts');const p=useProjectStore().current;return !isNodeRunning('script')&&p.canvas.nodes.find(n=>n.id==='script').status==='failed'},{allowFailure:true})
 assert.equal(designCount,3);assert.deepEqual(await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.scenes}),prior)
 invalidDesign=false
 // No parser headings: discovery is followed by art design; missing direction gets established.
 await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');const p=useProjectStore();p.setScript({...p.current.script,assetArtDirection:undefined,content:'# 归途\n**风格：**西方史诗奇幻，ARRI ALEXA 35 真人实拍。\n林川穿米白外套，走过断桥。断桥有灰色石柱，通道宽3米，黄昏光从西方照来。'})})
 await extract();await poll(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');const {isNodeRunning}=await import('/src/services/canvas/jobs.ts');const p=useProjectStore().current;return !isNodeRunning('script')&&p.scenes.length===1&&!!p.script.assetArtDirection&&p.canvas.nodes.find(n=>n.id==='script').status==='success'},{allowFailure:true})
 assert.equal(discoveryCount,1);assert.equal(designCount,4)
 const final=await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');const p=useProjectStore();await p.save();return {scenes:p.current.scenes,script:p.current.script}})
 assert(final.scenes[0].visualDesign.layout);assert.equal(final.scenes[0].id,'old-bridge');assert(final.scenes[0].platePrompt.includes('空间细化'));assert.deepEqual(final.script.assetArtDirection,direction)
 const saved=JSON.parse(await fs.readFile(path.join(temp,'workspaces',projectId,'project.json'),'utf8'));assert(saved.scenes[0].visualDesign.layout);assert(saved.promptHistories[nodeId].events.some(e=>e.error?.includes('Fixture scene optimization rejected')))
 assert.deepEqual(errors,[])
 console.log('PASS 真实提炼场景按钮：解析地点仍走美术设计，完整9地点不截断；保留手工稿/图片/参考/全片方向；新空间设计持久化')
 console.log('PASS 场景优化按钮/助手工具/实体引用/历史恢复/400原因显示；优化中手工修改保护；无效证据修复失败不覆盖旧场景')
 console.log('PASS 无地点清单时先事实提炼再空间设计；无全片方向时建立共享方向；无真实模型/图片请求与项目数据修改')
 console.log('Evidence:',temp)
} finally {await browser?.close();await vite?.close();model.closeAllConnections();await new Promise(resolve=>model.close(resolve))}
