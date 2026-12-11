/** Actual extract-shot UI -> whole-film plan -> Pi Responses -> detail/audit/checkpoint/media matching. */
import assert from 'node:assert/strict'
import {createServer as httpServer} from 'node:http'
import {createServer as viteServer} from 'vite'
import {createRequire} from 'node:module'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
const require=createRequire(import.meta.url),{chromium}=require(process.env.JULIU_PLAYWRIGHT_PATH||'playwright')
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'juliu-shot-plan-'))
process.env.JULIU_EXECUTOR_DISABLED='1'
process.env.JULIU_WORKSPACE_DIR=path.join(temp,'workspaces');process.env.JULIU_AGENT_DATA_DIR=path.join(temp,'agent')
const direction={world:'西方史诗奇幻',shapeLanguage:'功能优先直线',palette:'米白灰蓝与铁灰',materials:'亚麻花岗岩与钢',rendering:'ARRI ALEXA 35 真人实拍'}
const subjects=Array.from({length:10},(_,i)=>({id:'character-real-'+i,name:i===0?'林川':i===9?'阿九':'阿'+i,kind:'person',description:'米白外套和深色长裤',voicePrompt:'青年清亮平缓的声线'}))
const scene={id:'bridge-real-id',name:'断桥',description:'断桥有灰色石柱，通道宽3米，黄昏主光从西侧照来。',mainAnchor:'灰色石柱',lighting:'黄昏西侧主光',visualDesign:{sourceFacts:['断桥'],additions:['石柱旁留有通行区'],layout:'石柱旁为原有通道，前中后景相连',scale:'通道宽3米，石柱高于矮墙',architecture:'石梁承托桥面',materials:'灰蓝花岗岩和铁销',landmarks:'灰色石柱固定在桥头',lighting:'黄昏主光从西侧斜射，投影朝东',continuity:'入口与主锚比例、材质和光向不随镜头改变',stateVariants:'单一黄昏状态'}}
const prop={id:'paired-swords-real',name:'双剑',description:'两柄同款银色直剑，深色握柄'}
const draft='# 断桥试剑\n**风格：**西方史诗奇幻，ARRI ALEXA 35 真人实拍。\n## 人物\n### 林川\n米白外套。\n### 阿九\n深色长裤。\n## 环境与场景\n### 断桥\n灰色石柱，通道宽3米。\n## 第1场｜断桥\n林川在石柱前举起双剑。\n**阿九：**「别碰冰棱！」\n双剑撞上冰棱。\n林川收回双剑。'
const requests=[];let fixtureFailure,plans=0,details=0,reviews=0,firstPlanInvalid=true,firstDetailInvalid=true,firstAuditIssue=true,failDetail=false,delayPlan=false,detailCalls=new Map(),lastPlanPayload
function payloadOf(body) {
 const item=body.input.findLast(i=>i.role==='user')
 const payload=JSON.parse((typeof item.content==='string'?item.content:item.content.map(p=>p.text||'').join('')).trim().split('\n')[0])
 if(!Array.isArray(payload))return payload
 for(const message of payload){if(message.role==='user'){try{const parsed=JSON.parse(message.content.trim().split('\n')[0]);if(parsed&&typeof parsed==='object')return parsed}catch{}}}
 throw Error('No fixture JSON payload')
}
function state(input) {return {positions:Object.fromEntries(input.assets.subjects.map(s=>[s.id,'灰色石柱旁原有通道'])),gaze:Object.fromEntries(input.assets.subjects.map(s=>[s.id,'看向桥面冰棱'])),propOwners:{[input.assets.props[0].id]:input.assets.subjects[0].id},environment:'黄昏西侧主光，石柱投影朝东'}}
function title(text){return text.includes('轻触')?'轻触石柱':text.includes('举起')?'举剑试探':text.includes('阿九')?'出声阻拦':text.includes('撞上')?'双剑撞冰':'收剑凝望'}
const upstream=httpServer(async(req,res)=>{
 try {
  const chunks=[];for await(const chunk of req)chunks.push(chunk)
  const body=JSON.parse(Buffer.concat(chunks));requests.push({url:req.url,body});assert.equal(req.url,'/v1/responses');assert.equal(body.tools,undefined)
  if(body.temperature!==undefined){res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({message:"Unsupported parameter: 'temperature' is not supported with this model.",param:'temperature',type:'invalid_request_error'}));return}
  const text=JSON.stringify(body.input),input=payloadOf(body);let output
  if(text.includes('你是全片分镜导演')) {
   plans++;lastPlanPayload=input
   assert.equal(input.assets.subjects.length,10);assert.equal(input.art.direction.world,'西方史诗奇幻');assert(input.assets.scenes[0].visualDesign.layout)
   assert.equal(input.assets.props[0].sheetPrompt,undefined,'generated asset layouts are not sent to the planner');assert.equal(input.assets.props[0].name,'双剑')
   output={shots:input.sourceBeats.map(beat=>({sourceBeatIds:[beat.id],title:title(beat.text),purpose:'拍摄原文动作与反应',cutReason:'视觉焦点和戏剧任务发生变化',transition:'continuous',duration:8,sceneId:input.assets.scenes[0].id,subjectIds:input.assets.subjects.map(s=>s.id),propIds:input.assets.props.map(p=>p.id),shotSize:'中景',cameraMovement:'static',startState:state(input),endState:state(input)}))}
   if(firstPlanInvalid){firstPlanInvalid=false;output.shots.pop()}
   if(delayPlan)await new Promise(resolve=>setTimeout(resolve,1000))
  } else if(text.includes('你是单镜分镜导演')) {
   details++;detailCalls.set(input.shot.id,(detailCalls.get(input.shot.id)||0)+1)
   assert.equal(input.assets.subjects.length,10);assert(input.assets.scene.visualDesign.lighting)
   if(failDetail&&input.sourceBeats.some(b=>b.text.includes('收回双剑'))){res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{type:'invalid_request_error',param:'model',message:'Fixture one shot detail rejected'}}));return}
   output={shotId:input.shot.id,visualPrompt:`断桥灰色石柱旁，林川穿既定米白外套，阿九保持原有站位观察双剑与冰棱。双剑保持两柄同款银色直剑，桥面通道宽3米，西侧黄昏光照亮花岗岩接缝。关键帧围绕原文「${input.sourceBeats[0].text}」选择一个瞬间，不合并多格画面。`,blocking:'人物位于石柱旁原有通道',eyeline:'看向桥面冰棱',propFocus:'双剑在林川手中，保持两柄同款',audioDescription:'金属轻响与桥面脚步声',performance:[{start:0,end:4,action:`人物承接起幅，呈现原文动作：${input.sourceBeats[0].text}`,camera:'固定中景交代人物关系',environment:'黄昏西侧主光保持一致',dialogueIds:input.dialogues.map(d=>d.id)},{start:4,end:8,action:'人物完成原文动作后落到既定末态，保留相对主锚的位置',camera:'固定机位看清动作末态',environment:'石柱投影继续朝东',dialogueIds:[]}]}
   if(firstDetailInvalid){firstDetailInvalid=false;output.performance[1].start=5}
  } else if(text.includes('你是全片分镜验收导演')) {
   reviews++;output={issues:[]}
   if(firstAuditIssue){firstAuditIssue=false;output.issues=[{shotIds:[input.plan.shots[1].id],stage:'detail',kind:'continuity',message:'请明确末态手部与道具位置保持连续'}]}
  } else throw Error('Unexpected fixture request '+text.slice(0,100))
  const result=JSON.stringify(output),item={id:'msg_'+requests.length,type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:result,annotations:[]}]}
  res.writeHead(200,{'Content-Type':'text/event-stream'})
  const send=e=>res.write('event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n')
  send({type:'response.created',response:{id:'resp_shots',status:'in_progress',output:[]}})
  send({type:'response.output_item.added',output_index:0,item:{...item,content:[]}})
  send({type:'response.output_text.delta',output_index:0,content_index:0,delta:result})
  send({type:'response.output_item.done',output_index:0,item})
  send({type:'response.completed',response:{id:'resp_shots',status:'completed',output:[item],usage:{input_tokens:100,output_tokens:100,total_tokens:200}}});res.end()
 }catch(error){fixtureFailure=error;if(!res.headersSent)res.writeHead(500,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:error.message}}))}
})
let vite,browser
try {
 await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve))
 vite=await viteServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(temp,'vite-cache'),server:{port:5215,strictPort:true,watch:null}});await vite.listen()
 browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
 const page=await browser.newPage({viewport:{width:1600,height:1100}}),pageErrors=[]
 page.on('pageerror',e=>pageErrors.push(e.message));await page.goto('http://127.0.0.1:5215');await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__)
 const projectId=await page.evaluate(async({draft,subjects,scene,prop,direction,endpoint})=>{
  localStorage.setItem('aicut:guide:canvas','done')
  const {useProjectStore,useSettingsStore}=await import('/src/stores/index.ts');const p=useProjectStore();await useSettingsStore().ensureHydrated();await p.ensureLoaded();await p.createNamed('全片分镜规划验收')
  useSettingsStore().update({assistantEngine:'api',llm:{baseUrl:endpoint,apiKey:'fixture-only',model:'gpt-6.2-sol'}})
  p.current.script={...p.current.script,content:draft,topic:'断桥试剑',playReady:true,shotDuration:8,targetDurationSec:32,assetArtDirection:direction,aesthetic:'已有全片美术方向'}
  p.setSubjects(subjects);p.setScenes([scene]);p.setProps([prop]);p.setShots([])
  p.addCanvasNode({id:'script',type:'script',position:{x:0,y:0},status:'idle',data:{label:'完整剧本'}})
  p.addCanvasNode({id:'keep-custom',type:'imageGen',position:{x:850,y:0},status:'idle',data:{label:'已有节点'}})
  await p.save();await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/studio');return p.current.id
 },{draft,subjects,scene,prop,direction,endpoint:`http://127.0.0.1:${upstream.address().port}/v1`})
 const snapshot=()=>page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');const p=useProjectStore();await p.save();return structuredClone(JSON.parse(JSON.stringify(p.current)))})
 async function waitDone(expected='success') {
  const deadline=Date.now()+30000
  while(Date.now()<deadline){if(fixtureFailure)throw fixtureFailure;const status=await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');const {isNodeRunning}=await import('/src/services/canvas/jobs.ts');const p=useProjectStore().current,n=p.canvas.nodes.find(n=>n.id==='script');return {running:isNodeRunning('script'),status:n.status,error:n.error}});if(!status.running&&status.status===expected)return;if(!status.running&&status.status==='failed'&&expected!=='failed')throw Error(status.error);await new Promise(r=>setTimeout(r,50))}throw Error('Timed out waiting for storyboard fixture')
 }
 const extract=async()=>{await page.evaluate(async()=>{const {revealCanvas}=await import('/src/services/canvas/canvasBridge.ts');revealCanvas('script')});await page.locator('.sdoc').waitFor();await page.locator('.vue-flow__node[data-id="script"]').dispatchEvent('click');await page.locator('.sdoc').getByRole('button',{name:'提炼分镜',exact:true}).first().dispatchEvent('click')}
 await page.locator('.sdoc').waitFor();await extract();await waitDone()
 const first=await snapshot()
 assert.equal(plans,2,'invalid coverage is repaired rather than truncated');assert.equal(details,6,'four details, one timeline repair, one targeted audit repair');assert.equal(reviews,2)
 assert.equal(first.shots.length,4);assert.equal(first.shots.reduce((n,s)=>n+s.duration,0),32)
 assert.equal(first.shots[1].voiceover,'阿九：别碰冰棱！');assert.equal(first.shots[1].speakerVoice,'青年清亮平缓的声线')
 assert(first.shots.every(s=>s.subjectIds.length===10&&s.subjectIds.includes('character-real-9')&&s.sceneId==='bridge-real-id'&&s.propIds[0]==='paired-swords-real'))
 assert(first.shots.every(s=>s.storyboardValidation==='verified'&&s.sourceExcerpt&&s.cutReason&&s.blocking&&s.eyeline&&s.continuity&&s.videoPrompt.includes('0–4秒')))
 assert.equal(first.script.aesthetic,'已有全片美术方向');assert.equal(first.script.shotPlanCheckpoint.reviewed,true);assert(first.canvas.nodes.some(n=>n.id==='keep-custom'))
 const referenceCheck=await page.evaluate(async()=>{
  const {useProjectStore}=await import('/src/stores/index.ts');const {boundSubjectIds,collectShotKeyframeRefIds}=await import('/src/utils/consistency.ts')
  const p=useProjectStore().current
  const shot={...p.shots[0],subjectIds:['character-real-0'],visualPrompt:'林川提到不在画面内的阿九',videoPrompt:'保持既定动作',propFocus:'两柄武器',propIds:['paired-swords-real']}
  const mock={...p,props:p.props.map(prop=>({...prop,designSheetAssetId:'synthetic-prop-sheet'}))}
  return {cast:boundSubjectIds(shot,p.subjects),props:collectShotKeyframeRefIds(shot,mock).ids,omitted:collectShotKeyframeRefIds({...shot,omittedRefAssetIds:['synthetic-prop-sheet']},mock).ids}
 })
 assert.deepEqual(referenceCheck.cast,['character-real-0']);assert(referenceCheck.props.includes('synthetic-prop-sheet'));assert(!referenceCheck.omitted.includes('synthetic-prop-sheet'))
 // Source/audit notes are visible on the actual shot node.
 const nodeId=first.canvas.nodes.find(n=>n.type==='shotVideo'&&n.data.shotId===first.shots[1].id).id
 await page.locator('.vue-flow__node[data-id="'+nodeId+'"]').dispatchEvent('click')
 const trace=page.locator('.vue-flow__node[data-id="'+nodeId+'"]').locator('details').filter({hasText:'全片分镜规划'})
 await trace.locator('summary').waitFor();await trace.locator('summary').dispatchEvent('click');assert((await trace.innerText()).includes('别碰冰棱！'));assert((await trace.innerText()).includes('提炼时校验通过'))
 await page.evaluate(async(nodeId)=>{const {revealCanvas}=await import('/src/services/canvas/canvasBridge.ts');revealCanvas(nodeId)},nodeId)
 await page.screenshot({path:path.join(temp,'shot-plan-trace.png'),fullPage:true})
 // Insert a shot before existing ones: keep media on its exact source shot.
 const oldId=first.shots[1].id,tailId=first.shots[3].id
 await page.evaluate(async({oldId,tailId})=>{const {useProjectStore}=await import('/src/stores/index.ts');const p=useProjectStore();p.updateShot(oldId,{imageAssetId:'speaker-image',videoAssetId:'speaker-video',compiledVideoPrompt:'手工视频稿：保留阿九的出声阻拦。'});p.updateShot(tailId,{imageAssetId:'tail-image'});p.setScript({...p.current.script,targetDurationSec:40,content:p.current.script.content.replace('林川在石柱前举起双剑。','林川轻触石柱。\n林川在石柱前举起双剑。')})},{oldId,tailId})
 await extract();await waitDone();const inserted=await snapshot()
 assert.equal(inserted.shots.length,5);assert.equal(inserted.shots[0].imageAssetId,undefined);assert.equal(inserted.shots[2].id,oldId);assert.equal(inserted.shots[2].videoAssetId,'speaker-video');assert.equal(inserted.shots[2].compiledVideoPrompt,'手工视频稿：保留阿九的出声阻拦。');assert.equal(inserted.shots[4].id,tailId);assert.equal(inserted.shots[4].imageAssetId,'tail-image')
 // Repeated detail failure preserves the complete plan and successful details.
 failDetail=true
 await extract();await waitDone('failed');const failed=await snapshot(),countsAtFailure={plans,details,reviews}
 assert.equal(failed.script.shotPlanCheckpoint.reviewed,false);assert.equal(Object.keys(failed.script.shotPlanCheckpoint.details).length,4)
 assert.match(failed.canvas.nodes.find(n=>n.id==='script').error,/Fixture one shot detail rejected/)
 failDetail=false;await extract();await waitDone();const resumed=await snapshot()
 assert.equal(plans,countsAtFailure.plans);assert.equal(details,countsAtFailure.details+1);assert.equal(reviews,countsAtFailure.reviews+1);assert.equal(resumed.shots.length,5);assert(resumed.shots.every(s=>s.storyboardValidation==='verified'))
 // Modified canonical scene art invalidates prior media, while keeping source-linked shot identity.
 await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');const p=useProjectStore();p.updateScene('bridge-real-id',{visualDesign:{...p.current.scenes[0].visualDesign,materials:'改为用户指定的粗糙青石'}})})
 await extract();await waitDone();const revisedArt=await snapshot();assert.equal(revisedArt.shots[2].id,oldId);assert.equal(revisedArt.shots[2].imageAssetId,undefined);assert.equal(revisedArt.shots[2].videoAssetId,undefined)
 // Editing while the planner runs must stop writes and preserve the edit.
 delayPlan=true;const planBefore=plans,detailBefore=details;await extract()
 for(let i=0;i<100&&plans===planBefore;i++)await new Promise(r=>setTimeout(r,20));assert.equal(plans,planBefore+1)
 await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');const p=useProjectStore();p.updateShot(p.current.shots[0].id,{compiledVideoPrompt:'运行中手工保留的新稿'})})
 await waitDone('failed');const guarded=await snapshot();assert.equal(guarded.shots[0].compiledVideoPrompt,'运行中手工保留的新稿');assert.equal(details,detailBefore);assert.match(guarded.canvas.nodes.find(n=>n.id==='script').error,/已变化/)
 const persisted=JSON.parse(await fs.readFile(path.join(temp,'workspaces',projectId,'project.json'),'utf8'));assert.equal(persisted.shots[0].compiledVideoPrompt,'运行中手工保留的新稿');assert.deepEqual(pageErrors,[])
 assert(requests.every(r=>r.url==='/v1/responses'));assert.equal(requests[0].body.temperature,0.3);assert(requests.slice(1).every(r=>r.body.temperature===undefined))
 console.log('PASS 实际提炼分镜按钮：全片规划→并发细化→全片校验；遗漏与时间轴修复、审查定向修复；10角色/道具/场景真实ID、原文对白和精确总时长落盘')
 console.log('PASS 插镜后旧图片/视频/手工稿仍匹配原文身份；失败断点仅补缺失镜头；场景设计变更清理失效素材绑定；运行中手工修改不被覆盖')
 console.log('PASS 实际节点可查看原文依据、切镜理由和提炼校验结果；Responses兼容，无真实模型或媒体请求')
 console.log('Evidence:',temp)
} finally{await browser?.close();await vite?.close();upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve))}
