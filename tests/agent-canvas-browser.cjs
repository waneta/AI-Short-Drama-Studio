// Run against a local Vite dev server. Playwright can also be supplied via NODE_PATH.
const {chromium}=require('playwright')
const assert=require('node:assert/strict')
;(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_BIN || '/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
 try{
 const page=await browser.newPage({viewport:{width:1500,height:1000}})
 page.on('pageerror',e=>console.log('PAGE ERROR',e.message))
 const origin=process.env.JULIU_TEST_URL || 'http://127.0.0.1:5176'
 const planningSteps=[], unexpected=[]
 const attachment='合成验收：银杏邮局里的一封退信。'
 let phase='discuss', answered, recovery, retries=0
 const firstCard={title:'分镜前确认',question:'银杏邮局的退信故事怎样呈现？',fields:[
   {field:'duration',title:'总时长',type:'radio',required:true,options:['60秒','90秒']},
   {field:'style',title:'视觉元素',type:'checkbox',required:true,options:['逆光','冰雾']},
   {field:'extra',title:'增加镜头数',type:'inputNumber'},
   {field:'adapt',title:'改动对白',type:'switch'},
   {field:'note',title:'结尾要求',type:'textarea'}
 ]}
 const expectedValues={style:['逆光','冰雾'],extra:0,adapt:false,note:'保留退信特写'}
 const secondCard={title:'分镜交付规格',question:'保留退信特写，这次交付什么？',fields:[
   {field:'format',title:'交付内容',type:'select',required:true,options:['只要文字分镜','分镜和提示词']}
 ]}
 const chosenPrompt='雨夜，窗外是冷光，室内只亮一盏灯。'
 const question='银杏邮局的故事，你想让谁担任主角？'
 const respond=(route,content)=>route.fulfill({json:{choices:[{message:{role:'assistant',content},finish_reason:'stop'}]}})
 const requestTool=(route,id,name,args)=>route.fulfill({json:{choices:[{finish_reason:'tool_calls',message:{role:'assistant',content:null,reasoning_content:'fixture reasoning',tool_calls:[{id,type:'function',function:{name,arguments:JSON.stringify(args)}}]}}]}})
 await page.route('**/*',async route=>{
   const url=new URL(route.request().url())
   if(url.origin===origin) return route.continue()
   if(!['https://fixture-api.invalid','https://fixture-other.invalid'].includes(url.origin)) {unexpected.push(url.origin);return route.abort()}
   const {messages,tools,response_format}=route.request().postDataJSON(), last=messages.at(-1)
   if (phase==='blank') {
     if (last.role==='user') return requestTool(route,'blank-card','askUser',{...firstCard,title:'暂缓决定'})
     assert.equal(JSON.parse(last.content).skipped,true)
     return respond(route,'这一组留待后续决定。')
   }
   assert.equal(response_format,undefined)
   if (phase==='workflow' || phase==='skip') {
     if (phase==='skip') {
       if (last.role==='user') {
         assert.ok(messages[0].content.includes('保留退信特写'))
         return requestTool(route,'skip-card','askUser',{question:'要补充邮局设定吗？',options:['沿用附件','调整']})
       }
       const answer=JSON.parse(last.content)
       assert.equal(answer.skipped,true)
       assert.equal(answer.values,undefined)
       return respond(route,'已跳过，沿用已确认的要求。')
     }
     if (last.role==='user') {
       assert.ok(last.content.includes(attachment))
       return requestTool(route,'list','skillOperator',{action:'list'})
     }
     const data=JSON.parse(last.content)
     switch(last.tool_call_id) {
       case 'list':
         assert.ok(data.skills.some(s=>s.name==='workflow'))
         assert.ok(data.skills.every(s=>!s.body && !s.content))
         return requestTool(route,'workflow','skillOperator',{action:'read',name:'workflow'})
       case 'workflow':
         assert.ok(data.content.includes('先读本轮附件'))
         assert.ok(data.references.includes('references/storyboard.md'))
         return requestTool(route,'reference','skillOperator',{action:'read',name:'workflow',path:'references/storyboard.md'})
       case 'reference':
         assert.ok(data.content.includes('哪些对白必须原样保留'))
         return requestTool(route,'creative','askUser',firstCard)
       case 'creative':
         assert.deepEqual(data.values,expectedValues)
         assert.ok(data.answer.includes('视觉元素：逆光、冰雾'))
         return requestTool(route,'delivery','askUser',secondCard)
       case 'delivery':
         assert.deepEqual(data.values,{})
         assert.equal(data.supplement,'只要文字分镜，按场次分组')
         return respond(route,'文字分镜已交付，最后一镜为退信特写。')
       default: throw Error('unexpected workflow step '+last.tool_call_id)
     }
   }
   if (phase==='stalled') {
     retries++
     if (retries>3) return respond(route,'重复执行未停止')
     return requestTool(route,'bad-'+retries,'nodeTools',{nodeId:'A',operation:'nonexistent',args:{}})
   }
   if (phase==='decision' || phase==='cancel-question') {
     if (last.role==='user') return requestTool(route,'decision','askUser',{question:'这张分镜选哪种光线？',options:['日光','雨夜']})
     const data=JSON.parse(last.content)
     if (last.tool_call_id==='decision') {
       answered=data
       return requestTool(route,'bad-field','nodeTools',{nodeId:'A',operation:'setPrompt',args:{prompt:'错误字段'}})
     }
     if (last.tool_call_id==='bad-field') {
       recovery=data
       return requestTool(route,'fix','nodeTools',{nodeId:'A',operation:'set_node_prompt',args:{text:chosenPrompt}})
     }
     if (last.tool_call_id==='fix') return requestTool(route,'verify','nodeTools',{nodeId:'A',operation:'getConfig',args:{}})
     if (last.tool_call_id==='verify' && data[0]?.prompt===chosenPrompt) return respond(route,'已核对分镜提示词。')
     return respond(route,'校验失败 '+JSON.stringify(data))
   }
   if (phase!=='edit') {
     const names=tools.map(t=>t.function.name)
     assert.ok(['skillOperator','askUser','getNodeTools'].every(name=>names.includes(name)))
     assert.ok(!names.includes('canvas_edit') && !names.includes('project_action'))
     if (phase==='discuss') {assert.ok(last.content.includes(attachment));return respond(route,question)}
     const hasAttachment=messages.slice(0,-1).some(m=>m.content.includes(attachment))
     assert.equal(hasAttachment,phase==='follow')
     return respond(route,phase==='follow'?'好，主角是邮递员。':'我们先确认新题材。')
   }
   assert.ok(tools.some(t=>t.function.name==='getCanvasNodes'))
   if(last.role==='user') {planningSteps.push('query');return requestTool(route,'read1','findCanvasNodes',{selectedOnly:true})}
   assert.equal(last.role,'tool')
   assert.equal(messages.at(-2).reasoning_content,'fixture reasoning')
   const actual=JSON.parse(last.content)
   if(last.tool_call_id==='read1') {
     assert.deepEqual(actual.items.map(n=>n.nodeId).sort(),['A','B','C'])
     planningSteps.push('edit')
     return requestTool(route,'write1','canvas_edit',{operation:'prepareVideos',args:{duration:5,arrange:true}})
   }
   assert.equal(last.tool_call_id,'write1')
   assert.equal(actual.receipts.length,3)
   if (!planningSteps.includes('replay')) {
     planningSteps.push('replay')
     return requestTool(route,'write1','canvas_edit',{operation:'prepareVideos',args:{duration:5,arrange:true}})
   }
   planningSteps.push('done')
   return respond(route,'画布操作已完成')
 })
 await page.goto(origin + '/#/')
 await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__)
 const catalogCoverage=await page.evaluate(async()=>{
   const {operateSkill}=await import('/src/skills/skillOperator.ts')
   const {parseProjectSkill,resolveSkillRequest,normalizeProjectSkills}=await import('/src/skills/projectSkills.ts')
   const names=['workflow','canvas','cinematic-director-zh','leos-six-department-directing-team-skill-v1','impact-frame-studio','manju-laoli-skill','v118workflow']
   const loaded=new Map()
   const read=(name,path,project,scope)=>operateSkill({action:'read',name,path,scope},project,loaded)
   const catalog=await operateSkill({action:'list'},[],loaded)
   const check=(ok,msg)=>{if (!ok) throw Error(msg)}
   check(!loaded.size && catalog.skills.every(entry=>!entry.content && !entry.body),'list must return summaries')
   let references=0
   for (const name of names) {
     check(catalog.skills.filter(item=>item.name===name).length===1,name+' catalog')
     const selected=resolveSkillRequest('/skill:'+name+' 验收',[])
     const main=await read(name)
     check(selected.skills[0]?.body===main.content && main.references.length,name+' explicit and natural entry')
     for (const path of main.references) {
       const ref=await read(name,path)
       check(ref.content.trim() && loaded.get(name+'/'+path)?.body===ref.content,path+' tool and nested action context')
       references++
     }
     if(name==='manju-laoli-skill') check(main.references.filter(p=>p.startsWith('references/engines/')).length===13,'13 production routes')
   }
   let denied=false
   try {await read('canvas','../workflow/references/video.md')} catch {denied=true}
   check(denied,'reject a reference belonging to another skill')
   const custom=parseProjectSkill('---\nname: workflow\nversion: 1.0.0\n---\n项目交付规则','SKILL.md',[])
   const project=normalizeProjectSkills([custom])
   const latest=(await read('workflow',undefined,project)).content
   check(latest==='项目交付规则' && resolveSkillRequest('/skill:workflow 续作',project).skills[0]?.body===latest,'project override')
   check((await read('workflow',undefined,project,'global')).content!==latest,'builtin lookup')
   check(!(await read('workflow',undefined,project)).references.length,'overrides must not mix in builtin references')
   return {entries:names.length,references}
 })
 console.log('PASS skill catalog, explicit commands, recursive references and project precedence',catalogCoverage)
 await page.evaluate(async()=>{
  const {useProjectStore,useSettingsStore}=await import('/src/stores/index.ts')
  localStorage.setItem('aicut:guide:canvas','done')
  window.p=useProjectStore(); window.s=useSettingsStore();p.create('画布验收')
  s.update({assistantEngine:'api',llm:{baseUrl:'https://fixture-api.invalid/v1',apiKey:'fixture',model:'fixture'}})
  await p.save();await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/studio')
 })
 await page.locator('.vue-flow').waitFor()
 await page.evaluate(async()=>{
  window.api=await import('/src/services/canvas/toolRegistry.ts')
  window.controls=(await import('/src/services/canvas/canvasBridge.ts')).activeCanvasControls()
  for(const [id,x] of [['B',600],['A',200],['C',1000],['unrelated',2200]])p.addCanvasNode({id,type:'imageGen',position:{x,y:80},data:{label:'分镜 '+id,outputAssetId:'asset-'+id},status:'success'})
  await p.save()
  await controls.select(['B','C','A'])
 })
 if(await page.locator('.agent-toggle').isVisible()) await page.locator('.agent-toggle').click()
 const composer=page.locator('.composer textarea')
 const state=()=>page.evaluate(()=>JSON.stringify([p.current.script,p.current.canvas.nodes,p.current.canvas.edges]))
 const before=await state()
 await page.locator('[aria-label="上传故事文本"]').setInputFiles({name:'银杏邮局.txt',mimeType:'text/plain',buffer:Buffer.from(attachment)})
 await page.locator('.attach-chip').waitFor()
 async function send(text,reply) {
   await composer.fill(text);await composer.press('Enter')
   await page.getByText(reply,{exact:true}).first().waitFor({timeout:12000})
 }
 await send('请先和我确认故事题材、主角、核心冲突、时长和画面风格，再一起打磨剧本。',question)
 phase='follow'
 await send('主角是邮递员。先和我确认时长。','好，主角是邮递员。')
 phase='switch'
 await page.evaluate(()=>s.update({llm:{...s.config.llm,baseUrl:'https://fixture-other.invalid/v1'}}))
 await send('先和我确认新故事题材。','我们先确认新题材。')
 assert.equal(await state(),before)
 assert.deepEqual(unexpected,[])
 console.log('PASS text attachment, discussion without canvas writes, follow-up history and endpoint isolation')
 const card=page.getByRole('form',{name:'助手提问'})
 phase='workflow'
 await page.locator('[aria-label="上传故事文本"]').setInputFiles({name:'退信.txt',mimeType:'text/plain',buffer:Buffer.from(attachment)})
 await page.locator('.attach-chip').waitFor()
 await composer.fill('先和我确认如何把附件整理成分镜，再给我文字。');await composer.press('Enter')
 await card.getByText(firstCard.title,{exact:true}).waitFor()
 assert.equal(await card.locator('[required]').count(),0)
 await card.getByRole('radio',{name:'60秒'}).check()
 await card.getByRole('radio',{name:'暂不选择'}).check()
 await card.getByRole('checkbox',{name:'逆光'}).check()
 await card.getByRole('checkbox',{name:'冰雾'}).check()
 await card.getByLabel('增加镜头数').fill('0')
 await card.getByLabel('改动对白').selectOption('no')
 await card.getByLabel('结尾要求').fill('保留退信特写')
 await card.getByRole('button',{name:'提交回答'}).click()
 await card.getByText(secondCard.title,{exact:true}).waitFor()
 await card.getByLabel('补充回答').fill('只要文字分镜，按场次分组')
 await card.getByRole('button',{name:'提交回答'}).click()
 await page.getByText('文字分镜已交付，最后一镜为退信特写。',{exact:true}).first().waitFor()
 phase='skip'
 await composer.fill('继续，先和我确认是否补充。');await composer.press('Enter')
 await card.getByRole('button',{name:'跳过'}).click()
 await page.getByText('已跳过，沿用已确认的要求。',{exact:true}).first().waitFor()
 assert.equal(await state(),before)
 console.log('PASS attached script, workflow discovery and reference reading, grouped decisions, typed values and skip')
 phase='blank'
 await composer.fill('先和我确认下一组问题。');await composer.press('Enter')
 await card.getByRole('button',{name:'提交回答'}).click()
 await page.getByText('这一组留待后续决定。',{exact:true}).first().waitFor()
 phase='decision'
 await composer.fill('先问我选什么光线，再修改分镜 A 的提示词，只改文字。')
 await composer.press('Enter')
 await card.waitFor()
 assert.equal(await state(),before)
 assert.equal(await card.locator('[required]').count(),0)
 await card.getByRole('radio',{name:'雨夜'}).check()
 await card.getByRole('textbox',{name:'补充回答'}).fill('室内只亮一盏灯，不出图')
 await card.getByRole('button',{name:'提交回答'}).click()
 await page.getByText('已核对分镜提示词。',{exact:true}).first().waitFor({timeout:12000})
 assert.equal(answered.choice,'雨夜')
 assert.equal(answered.supplement,'室内只亮一盏灯，不出图')
 assert.equal(recovery.success,false)
 assert.ok(recovery.recovery.actions.some(a=>a.tool==='set_node_prompt'))
 assert.equal(await page.evaluate(()=>p.current.canvas.nodes.find(n=>n.id==='A').data.prompt),chosenPrompt)
 phase='cancel-question'
 const beforeCancel=await state()
 await composer.fill('先问我光线，再修改分镜 B。')
 await composer.press('Enter')
 await card.waitFor()
 await card.getByRole('button',{name:'停止本轮'}).click()
 await page.waitForFunction(()=>!document.querySelector('.assistant-question') && !document.querySelector('.composer .box.busy'))
 assert.equal(await state(),beforeCancel)
 console.log('PASS real decision form, selection plus supplement, invalid tool recovery, node readback and cancellation')
 phase='stalled'
 await composer.fill('检查 A 的节点配置')
 await composer.press('Enter')
 await page.getByText(/同一操作两次未完成/).last().waitFor()
 assert.equal(retries,3)
 assert.equal(await state(),beforeCancel)
 phase='edit'
 await composer.fill('把我选中的三张分镜图各接一个 5 秒视频节点，按原图从左到右排好，先别生成。')
 await composer.press('Enter')
 try{await page.locator('.canvas-results button').nth(2).waitFor({timeout:12000})}
 catch(e){console.log((await page.locator('.agent').innerText()).slice(-1800)); throw e}
 assert.deepEqual(planningSteps,['query','edit','replay','done'])
 const rows=await page.locator('.canvas-results button').allTextContents()
 assert.deepEqual(rows.map(t=>t.slice(0,4)),['分镜 A','分镜 B','分镜 C'])
 assert.deepEqual(unexpected,[])
 console.log('PASS three selected nodes from real composer, left to right')
 const checks=await page.evaluate(async()=>{
  const results=[]
  const call=(operation,args,tool='canvas_edit')=>api.executeRegisteredTool({tool,operation,args},{projectId:p.current.id,onLog(){}})
  const graph=()=>p.current.canvas
  const targets=()=>graph().nodes.filter(n=>n.type==='videoGen')
  const require=(v,m)=>{if(!v) throw Error(m);results.push(m)}
  const selected=['A','B','C']
  const refs=await import('/src/services/canvas/references.ts')
  require(targets().length===3 && targets().every((n,i)=>!i || targets()[i-1].position.x<n.position.x),'exactly three video nodes placed left to right')
  require(targets().every((n,i)=>n.data.duration===5 && refs.resolvedCanvasReferenceAssetIds(p.current,n)[0]==='asset-'+selected[i] && n.status==='idle'),'durations and actual reference asset IDs, zero generation')
  require(graph().nodes.find(n=>n.id==='unrelated').position.x===2200,'unrelated node stationary')
  const initial=targets().map(n=>n.id)
  await call('prepareVideos',{nodeIds:selected,duration:5})
  require(targets().map(n=>n.id).join()===initial.join(),'repeat request reuses all nodes')
  if (!graph().nodes.some(n=>n.type==='script')) await call('addNode',{type:'script'})
  const look=JSON.parse(await call('getNodeTools',{nodeIds:['script']},'canvas_query'))
  require(look[0].actions.some(a=>a.extractStage==='scenes') && look[0].actions.some(a=>a.tool==='continue_play'),'script node discovery')
  await call('renameNodes',{renames:[{nodeId:'A',label:'左镜'}]})
  await call('moveNodes',{moves:[{nodeId:'A',x:11,y:22}]})
  require(graph().nodes.find(n=>n.id==='A').position.x===11,'batch movement and rename')
  const edge=graph().edges.find(e=>e.source==='A' && e.target===initial[0])
  await call('deleteEdges',{edgeIds:[edge.id]})
  require(!refs.resolvedCanvasReferenceAssetIds(p.current,targets()[0]).length,'disconnect drops reference')
  await call('connectNodes',{connections:[{source:'A',target:initial[0],sourceHandle:'out',targetHandle:'in'}]})
  const before=JSON.stringify(graph().edges)
  try{await call('connectNodes',{connections:[{source:'B',target:initial[0],sourceHandle:'out',targetHandle:'in'},{source:'C',target:initial[0],sourceHandle:'bad',targetHandle:'in'}]})}catch{}
  require(JSON.stringify(graph().edges)===before && targets()[0].data.referenceSourceNodeIds.length===1,'invalid batch is atomic')
  const video=targets()[0];video.data.referenceAssetIds=Array.from({length:8},(_,i)=>'manual-'+i)
  try{await call('connectNodes',{connections:[{source:'C',target:video.id,sourceHandle:'out',targetHandle:'in'}]})}catch{}
  require(!graph().edges.some(e=>e.source==='C' && e.target===video.id),'full reference slots prevent misleading wire')
  await p.save()
  return results
 })
 console.log('PASS',checks)
 await page.reload();await page.locator('.vue-flow').waitFor()
 if(await page.locator('.agent-toggle').isVisible()) await page.locator('.agent-toggle').click()
 await page.locator('.canvas-results button').first().click()
 const savedAnswers=await page.evaluate(async()=>{
   const {getAgentState}=await import('/src/services/canvas/taskStore.ts')
   return getAgentState().messages.flatMap(m=>m.decision ? [m.decision.answer] : [])
 })
 assert.deepEqual(savedAnswers[0].values,expectedValues)
 assert.equal(savedAnswers[1].supplement,'只要文字分镜，按场次分组')
 assert.equal(savedAnswers[2].skipped,true)
 assert.equal(savedAnswers[3].skipped,true)
 await page.locator('.answered-question').filter({hasText:'分镜前确认'}).waitFor()
 console.log('PASS saved receipts after reload and clickable focus')
 const calls=[]
 const observed=[]
 const actions=[
  {tool:'skillOperator',args:{action:'list'}},
  {tool:'skillOperator',args:{action:'read',name:'workflow',path:'references/storyboard.md'}},
  {tool:'askUser',args:{question:'需要如何排列？',fields:[{field:'order',title:'排列方向',type:'radio',options:['从左到右','从右到左'],required:true}]}},

  {tool:'canvas_query',operation:'findCanvasNodes',args:{selectedOnly:true}},
  {tool:'canvas_edit',operation:'prepareVideos',args:{duration:5}},
  {tool:'nodeTools',nodeId:'A',operation:'run_node',args:{}}
 ]
 await page.route('**/__juliu-codex/**',async route=>{
   const req=route.request(), url=new URL(req.url())
   const payload=req.postDataJSON()
   if (url.pathname.endsWith('/tool-result')) console.log('Codex tool result',payload.callId,payload.success)
   if(url.pathname.endsWith('/tool-result')) { observed.push(payload);return route.fulfill({json:{accepted:true}}) }
   if(url.pathname.endsWith('/run')) {
     calls.push(payload.kind)
     const events=[{type:'started',runId:'isolated',token:'fixture'},...actions.map((action,i)=>({type:'tool',tool:'juliu_action',callId:'c'+i,arguments:{action}})),{type:'done',text:'画布验收结束',model:'fixture'}]
     return route.fulfill({contentType:'application/x-ndjson',body:events.map(e=>JSON.stringify(e)).join('\n')+'\n'})
   }
   return route.fulfill({json:{available:true,authenticated:true,models:[]}})
 })
 const codex=await page.evaluate(async()=>{
   const stores=await import('/src/stores/index.ts'), settings=stores.useSettingsStore(), p=stores.useProjectStore()
   const count=p.current.canvas.nodes.length
   settings.update({assistantEngine:'codex'})
   try {
     const {runAssistantTurn}=await import('/src/services/assistant/codexEngine.ts')
     const result=await runAssistantTurn([],'给选中的图各接一个5秒视频节点，先别生成',()=>{},{selectedNodeIds:['B','C'],autonomy:'autopilot',askUser:async()=>({supplement:'从左到右，按我补充的方向摆放'})})
     return [result.results.filter(r=>r.ok).length,p.current.canvas.nodes.length===count]
   } finally {settings.update({assistantEngine:'api'})}
 })
 assert.deepEqual(codex,[2,true])
 assert.deepEqual(calls,['agent'])
 assert.ok(observed.some(r=>r.success && JSON.stringify(r).includes('哪些对白必须原样保留')))
 assert.ok(observed.some(r=>r.success && JSON.stringify(r).includes('从左到右')))
 assert.ok(observed.some(r=>r.success===false && JSON.stringify(r).includes('先不生成')))
 console.log('PASS Codex tool bridge, selection, retry reuse and no-generation guard')
 const md='# 灯铺\n\n## 人物\n### 小满\n小满，灯铺学徒。\n\n## 环境与场景\n### 灯铺柜台\n木柜临窗。\n\n## 第一场\n小满：“点灯。”'
 const chooser=page.waitForEvent('filechooser')
 await page.getByRole('button',{name:/导入剧本.*文件/}).evaluate(el=>el.click())
 await (await chooser).setFiles({name:'灯铺.md',mimeType:'text/markdown',buffer:Buffer.from(md)})
 await page.getByRole('button',{name:'提炼场景',exact:true}).waitFor({state:'attached'})
 const scenes=await page.evaluate(async()=>{
   const project=(await import('/src/stores/index.ts')).useProjectStore()
   const api=await import('/src/services/canvas/toolRegistry.ts')
   const raw={tool:'nodeTools',nodeId:'script',operation:'extract_cast',args:{extractStage:'scenes'}}
   const action=api.validateToolAction(raw)
   const detail=await api.executeRegisteredTool(action,{projectId:project.current.id,onLog(){}})
   const verify=api.verifyRegisteredTool(action)
   return {name:project.current.scenes[0]?.name,subjects:project.current.subjects.length,shots:project.current.shots.length,verify,detail}
 })
 assert.deepEqual([scenes.name,scenes.subjects,scenes.shots,scenes.verify],['灯铺柜台',0,0,null])
 await page.getByRole('button',{name:'提炼角色',exact:true}).evaluate(el=>el.click())
 await page.waitForFunction(async()=>{
   const p=(await import('/src/stores/index.ts')).useProjectStore().current
   return p.subjects?.some(n=>n.name==='小满') && !!p.scenes?.length && !p.shots.length
 })
 await page.evaluate(()=>document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/script'))
 await page.waitForURL(/#\/script/)
 await page.reload()
 const classic=await page.evaluate(async()=>{
   const store=(await import('/src/stores/index.ts')).useProjectStore()
   return {body:store.current?.script?.content,scenes:store.current?.scenes?.length}
 })
 assert.ok(classic.body.includes('点灯')); assert.equal(classic.scenes,1)
 console.log('PASS manual import -> assistant scene function -> manual cast -> classic page after refresh')

 const models=await page.evaluate(async()=>{
   const {useProjectStore,useSettingsStore}=await import('/src/stores/index.ts')
   const {editCanvas,queryCanvas}=await import('/src/services/canvas/canvasOperations.ts')
   const settings=useSettingsStore()
   settings.update({images:[{id:'fixture-img',name:'测试模型接入',model:'fixture-image',models:['fixture-image'],provider:'custom'}]})
   const project=JSON.parse(JSON.stringify(useProjectStore().current))
   const shot={id:'test-shot',index:0,title:'晨光',subjectIds:[],imagePrompt:'晨光',duration:5}
   const types=['imageGen','shotImage','shotBoard','shotFrames']
   project.shots=[shot]
   project.canvas.nodes=types.map(type=>({id:type,type,status:'idle',position:{x:0,y:0},data:{shotId:shot.id,label:type}}))
   project.canvas.edges=[]
   const tools=queryCanvas(project,'getNodeTools',{nodeIds:types},[])
   project.canvas=editCanvas(project,'setImageModel',{nodeIds:types,imageModel:'fixture-image'},[]).graph
   return {models:queryCanvas(project,'getCanvasNodes',{nodeIds:types},[]).map(n=>n.image.model),
     discovered:tools.every(row=>row.actions.some(a=>a.tool==='update_node' && a.imageModel))}
 })
 assert.ok(models.discovered)
 assert.deepEqual(models.models,Array(4).fill('fixture-image'))
 console.log('PASS model discovery and readback for free images, shot images, boards and frame pairs')

 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
