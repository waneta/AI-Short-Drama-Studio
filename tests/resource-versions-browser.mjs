/** Real stores, renderers and disk persistence; synthetic providers and isolated workspace only. */
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
const require = createRequire(import.meta.url)
const { chromium } = require(process.env.JULIU_PLAYWRIGHT_PATH || 'playwright')
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'juliu-resource-versions-test-'))
process.env.JULIU_EXECUTOR_DISABLED = '1'
process.env.JULIU_WORKSPACE_DIR = path.join(temp, 'workspaces')
process.env.JULIU_AGENT_DATA_DIR = path.join(temp, 'agent')
const evidence = process.env.JULIU_RESOURCE_EVIDENCE || path.join(temp, 'evidence')
await fs.mkdir(evidence, { recursive: true })
execFileSync('ffmpeg', ['-loglevel','error','-f','lavfi','-i','testsrc2=size=640x360:rate=24','-t','1','-c:v','libx264','-crf','18','-pix_fmt','yuv420p','-y',path.join(temp,'fixture.mp4')])
execFileSync('ffmpeg', ['-loglevel','error','-f','lavfi','-i','sine=frequency=440:duration=1','-y',path.join(temp,'fixture.wav')])
const video = 'data:video/mp4;base64,' + (await fs.readFile(path.join(temp,'fixture.mp4'))).toString('base64')
const audio = 'data:audio/wav;base64,' + (await fs.readFile(path.join(temp,'fixture.wav'))).toString('base64')
let vite, browser
const errors=[], checks=[]
const pass = name => { checks.push(name); console.log('PASS',name) }
try {
  vite = await createServer({ mode:'web', envDir:path.resolve('scripts/pack-env'), optimizeDeps:{entries:['index.html']},
    cacheDir:path.join(temp,'vite-cache'), server:{host:'127.0.0.1',port:5236,strictPort:true,watch:{ignored:['**/*']}} })
  await vite.listen()
  browser = await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
  const page = await browser.newPage({viewport:{width:1500,height:1050}})
  page.setDefaultTimeout(10000)
  page.on('pageerror', e => errors.push(e.message))
  for (const [module, override] of [
    ['ai/image.ts', 'generateImage = input => window.fixtureGenerate(input, "image")'],
    ['ai/video.ts', 'generateVideo = input => window.fixtureGenerate(input, "video")'],
    ['ai/tts.ts', 'generateSpeech = input => window.fixtureGenerate(input, "audio")'],
    ['ffmpeg/export.ts', 'exportVideo = input => window.fixtureGenerate(input, "final")']
  ]) await page.route('**/src/services/'+module+'*', async route => {
    const response = await route.fetch()
    const name=override.split(' ')[0],source=(await response.text()).replace(new RegExp('\\bconst\\s+'+name+'\\s*='),'let '+name+' =')
    await route.fulfill({response,body:source+'\n'+override+';\n',contentType:'application/javascript'})
  })
  await page.goto('http://127.0.0.1:5236')
  await page.waitForFunction(() => !!document.querySelector('#app')?.__vue_app__)
  if (await page.getByRole('button',{name:'跳过',exact:true}).count()) await page.getByRole('button',{name:'跳过',exact:true}).click()
  const id = await page.evaluate(async ({video,audio}) => {
    const stores = await import('/src/stores/index.ts'), core = await import('/src/services/canvas/resourceVersions.ts'), actions = await import('/src/services/canvas/resourceVersionActions.ts'), runner = await import('/src/services/canvas/runner.ts'), inputs = await import('/src/services/canvas/resourceInputs.ts'), cleanup = await import('/src/services/canvas/resourceCleanup.ts'), refs = await import('/src/services/canvas/references.ts')
    window.test = { ...stores, core, actions, runner, inputs, cleanup, refs }
    const canvas=document.createElement('canvas');canvas.width=256;canvas.height=256
    const ctx=canvas.getContext('2d'),pixels=ctx.createImageData(256,256)
    let seed=19;for(let i=0;i<pixels.data.length;i+=4){seed=(seed*1664525+1013904223)>>>0;pixels.data[i]=seed&255;pixels.data[i+1]=(seed>>>8)&255;pixels.data[i+2]=(seed>>>16)&255;pixels.data[i+3]=255}ctx.putImageData(pixels,0,0)
    window.fixtureImage=canvas.toDataURL('image/png');window.fixtureCalls=[]
    window.fixtureGenerate=async(input,kind)=>{
      const call={kind,prompt:input.prompt||input.text,seed:input.seed,images:await Promise.all([input.imageBlob,...(input.referenceImages||[]),input.lastFrameBlob].filter(Boolean).map(b=>b.size)),refs:input.referenceBindings?.map(r=>r.id),timeline:input.timeline?.map(c=>({id:c.id,assetId:c.assetId})),media:input.mediaMap&&[...input.mediaMap.keys()]}
      window.fixtureCalls.push(call)
      await input.onTaskSubmitted?.('fixture_task_'+window.fixtureCalls.length)
      if(window.fixtureDelay){window.fixtureDelay=false;await new Promise(resolve=>window.fixtureRelease=resolve)}
      if(window.fixtureFail || window.fixtureFailAt===window.fixtureCalls.length){window.fixtureFail=false;window.fixtureFailAt=null;throw Error('Fixture provider failure')}
      const blob=await(await fetch(kind==='image'?window.fixtureImage:kind==='audio'?audio:video)).blob()
      const generation={version:1,kind:kind==='final'?'video':kind,createdAt:Date.now(),model:'fixture-'+kind,prompt:input.prompt||input.text||'final',seed:input.seed,promptReferences:input.referenceBindings?.map((r,i)=>({assetId:r.id,kind:r.kind,number:r.number||i+1})),simulated:true,duration:1}
      return kind==='final'?blob:{blob,width:320,height:180,duration:1,prompt:input.prompt,text:input.text,generation,model:'fixture-'+kind,mimeType:blob.type}
    }
    const store=stores.useProjectStore(),settings=stores.useSettingsStore()
    const p=store.create('资源版本隔离验收');p.playApproved=true;p.pipelineMode='img2video'
    p.script={topic:'隔离测试',content:'林川手持铜钥匙，站在石厅。',style:'cinematic',playReady:true,workflowMode:'short-drama'}
    p.subjects=[{id:'hero',name:'林川',kind:'person',description:'黑发青年',props:'铜钥匙',sheetPrompt:'【16:9】林川四视图'}]
    p.props=[{id:'key',name:'铜钥匙',description:'旧铜钥匙',sheetPrompt:'【16:9】铜钥匙多角度'}]
    p.scenes=[{id:'hall',name:'石厅',description:'石柱与灰墙',props:'铜钥匙',platePrompt:'【16:9】石厅四宫格',propSheetPrompt:'【16:9】石厅铜钥匙'}]
    p.shots=[{id:'shot',index:0,title:'林川拿钥匙',visualPrompt:'林川站在石厅拿铜钥匙',subjectIds:['hero'],sceneId:'hall',propIds:['key'],duration:5,cameraMovement:'static',status:'draft',voiceover:'你好。',audioMode:'tts',compiledVideoPrompt:'林川拿起钥匙，固定镜头，无对白',startFramePrompt:'林川拿着钥匙，开始',endFramePrompt:'林川放下钥匙，结束'}]
    const types=[['subject','hero'],['prop','key'],['scene','hall'],['subjectProps','hero'],['sceneProps','hall'],['shotBoard','shot'],['shotImage','shot'],['shotFrames','shot'],['shotVideo','shot'],['audio','shot']]
    const nodes=types.map(([type,eid],i)=>({id:type+':'+eid,type,position:{x:80+(i%4)*300,y:80+Math.floor(i/4)*350},status:'idle',data:{label:type,subjectId:type.startsWith('subject')?eid:undefined,propId:type==='prop'?eid:undefined,sceneId:type.startsWith('scene')?eid:undefined,shotId:type.startsWith('shot')||type==='audio'?eid:undefined,videoModel:'h3',videoStillMode:'identity',videoProfileId:settings.config.video?.id}}))
    nodes.push({id:'free',type:'imageGen',position:{x:100,y:80},status:'idle',data:{label:'图片版本对比',prompt:'铜钥匙的近景',imageCount:1}}, {id:'consumer',type:'videoGen',position:{x:420,y:80},status:'idle',data:{label:'参考视频',prompt:'慢慢旋转',referenceSourceNodeIds:['free'],videoModel:'h3'}}, {id:'sound',type:'audioGen',position:{x:760,y:80},data:{label:'配音版本',prompt:'你好。'}}, {id:'final',type:'final',position:{x:1080,y:80},data:{label:'最终合成'}})
    p.canvas={nodes,edges:[{id:'edge',source:'free',target:'consumer'}],groups:[],viewport:{x:0,y:0,zoom:1}}
    await store.save();await stores.useAssetsStore().refresh()
    await document.querySelector('#app').__vue_app__.config.globalProperties.$router.replace({name:'studio'})
    return p.id
  }, {video,audio})
  const result = await page.evaluate(async()=>{
    const {useProjectStore:ps,core,runner,actions,refs}=window.test,s=ps(),p=s.current
    const a=await runner.generateFreeformImage('free');const first=p.canvas.nodes.find(n=>n.id==='free').data.outputAssetId
    const b=await runner.generateFreeformImage('free');const h=core.resourceHistory(p,{type:'imageGen',id:'free'})
    const before=refs.resolvedCanvasReferenceAssetIds(p,p.canvas.nodes.find(n=>n.id==='consumer'))
    await actions.adoptResult(p.id,{type:'imageGen',id:'free'},h.versions.find(v=>v.outputs.output===b.id).id)
    return {first,a:a.id,b:b.id,outputs:core.resourceOutputs(p,{type:'imageGen',id:'free'}),versions:h.versions.length,before,after:refs.resolvedCanvasReferenceAssetIds(p,p.canvas.nodes.find(n=>n.id==='consumer'))}
  })
  assert.equal(result.first,result.a);assert.equal(result.versions,2);assert.equal(result.outputs.output,result.b);assert.deepEqual(result.before,[result.a]);assert.deepEqual(result.after,[result.b]);pass('首个结果自动采用，后续候选不覆盖；明确采用才更新跟随参考')
  // An input version remains pinned across upstream adoption.
  await page.evaluate(async()=>{
    const {useProjectStore:ps,core}=window.test,p=ps().current
    p.resourcePins={['videoGen:consumer']:{[core.resourcePinKey('imageGen:free')]:{assetId:core.resourceHistory(p,{type:'imageGen',id:'free'}).versions[0].outputs.output}}};await ps().save()
  })
  const fixed=await page.evaluate(async()=>{
    const {useProjectStore:ps,runner,refs,core}=window.test,p=ps().current
    const a=await runner.generateFreeformVideo('consumer'),h=core.resourceHistory(p,{type:'videoGen',id:'consumer'}),version=h.versions.find(v=>v.outputs.output===a.id)
    return {refs:refs.resolvedCanvasReferenceAssetIds(p,p.canvas.nodes.find(n=>n.id==='consumer')),record:a.generation.promptReferences,input:version.input.references.map(r=>r.assetId),current:p.canvas.nodes.find(n=>n.id==='consumer').data.outputAssetId}
  })
  assert.deepEqual(fixed.refs,[result.a]);assert.equal(fixed.record[0].assetId,result.a);assert.equal(fixed.current.includes('video_'),true);assert.deepEqual(fixed.input,[result.a]);pass('固定参考贯穿实际视频请求、生成记录与结果输入快照')
  // Mid-run adoption is allowed; the late result must never override it.
  const concurrency = await page.evaluate(async()=>{
    const {useProjectStore:ps,runner,actions,core}=window.test,p=ps().current
    window.fixtureDelay=true;const pending=runner.generateFreeformImage('free')
    while(!window.fixtureRelease)await new Promise(r=>setTimeout(r,10))
    await actions.adoptResult(p.id,{type:'imageGen',id:'free'},core.resourceHistory(p,{type:'imageGen',id:'free'}).versions[0].id)
    const chosen=p.canvas.nodes.find(n=>n.id==='free').data.outputAssetId
    window.fixtureRelease();window.fixtureRelease=null;const out=await pending
    return {chosen,current:p.canvas.nodes.find(n=>n.id==='free').data.outputAssetId,late:out.id,count:core.resourceHistory(p,{type:'imageGen',id:'free'}).versions.length}
  })
  assert.equal(concurrency.current,concurrency.chosen);assert.notEqual(concurrency.current,concurrency.late);assert.equal(concurrency.count,3);pass('生成中采用旧版，迟到的新结果只进候选')
  const coverage=await page.evaluate(async()=>{
    const {useProjectStore:ps,runner,core}=window.test,p=ps().current,out=[]
    for(const [method,type,entity] of [['generateSubjectSheet','subject','subjects'],['generatePropSheet','prop','props'],['generateScenePlate','scene','scenes'],['generateSubjectPropSheet','subjectProps','subjects'],['generateScenePropSheet','sceneProps','scenes'],['generateShotImage','shotImage','shots'],['generateShotAudio','audio','shots']]){
      const item=p[entity][0],a=await runner[method](item),b=await runner[method](item),target={type,id:item.id},h=core.resourceHistory(p,target)
      out.push({type,first:a.id,second:b.id,current:core.resourceOutputs(p,target).output,count:h.versions.length})
    }
    const a=await runner.generateFreeformAudio('sound'),b=await runner.generateFreeformAudio('sound');out.push({type:'audioGen',first:a.id,second:b.id,current:core.resourceOutputs(p,{type:'audioGen',id:'sound'}).output,count:core.resourceHistory(p,{type:'audioGen',id:'sound'}).versions.length})
    return out
  })
  for(const row of coverage){assert.equal(row.current,row.first,row.type);assert.notEqual(row.second,row.first);assert.equal(row.count,2,row.type)}pass('角色、道具、场景、角色随身物品、场景道具、分镜图片及两类音频均使用候选机制')
  const frames=await page.evaluate(async()=>{
    const {useProjectStore:ps,runner,core}=window.test,p=ps().current,t={type:'shotFrames',id:'shot'}
    const pair=await runner.generateShotFramePair(p.shots[0]),before=core.resourceOutputs(p,t)
    const another=await runner.regenerateShotFrame(p.shots[0],'start'),after=core.resourceOutputs(p,t)
    return {before,after,pair:{first:pair.first.id,last:pair.last.id},another:another.id,versions:core.resourceHistory(p,t).versions.map(v=>({outputs:v.outputs,incomplete:v.incomplete}))}
  })
  assert.deepEqual(frames.before,frames.pair);assert.deepEqual(frames.after,frames.pair);assert(frames.versions.some(v=>v.outputs.first===frames.another&&v.outputs.last===frames.pair.last));pass('首尾帧完整组自动采用；单帧重画形成新的组合候选，旧帧原件保留')
  const frameRecord = await page.evaluate(async()=>{
    const {useProjectStore:ps,useAssetsStore:as}=window.test,p=ps().current
    return as().getMeta(p.shots[0].lastFrameAssetId).generation.promptReferences.map(r=>r.assetId)
  })
  assert(frameRecord.includes(frames.pair.first));pass('尾帧生成记录保留实际使用的新首帧原件')
  const shotVideos = await page.evaluate(async()=>{
    const {useProjectStore:ps,runner,core}=window.test,p=ps().current,t={type:'shotVideo',id:'shot'}
    const a=await runner.generateShotVideo(p.shots[0]),b=await runner.generateShotVideo(p.shots[0])
    // A default production profile can be reference-only. Bind a local fixture
    // supporting both modes for the explicit first / last frame assertion.
    const settings=window.test.useSettingsStore(),node=p.canvas.nodes.find(n=>n.type==='shotVideo')
    const previous=node.data.videoProfileId
    const fixture={id:'frame-pair-fixture',name:'frame-pair-fixture',provider:'custom',workflowId:'fixture-only',baseUrl:'http://127.0.0.1:1',apiKey:''}
    settings.config.videos.push(fixture)
    node.data.videoProfileId=fixture.id
    p.shots[0].h3GenMode='fl2va';await ps().save()
    const c=await runner.generateShotVideo(p.shots[0]);p.shots[0].h3GenMode=undefined
    node.data.videoProfileId=previous
    await ps().save()
    return {a:a.id,b:b.id,c:c.id,current:core.resourceOutputs(p,t).output,count:core.resourceHistory(p,t).versions.length,refs:c.generation.promptReferences.map(r=>r.assetId)}
  })
  assert.equal(shotVideos.current,shotVideos.a);assert.equal(shotVideos.count,3);assert.deepEqual(shotVideos.refs,[frames.pair.first,frames.pair.last]);pass('分镜参考图视频和首尾帧视频均保存候选，提交记录对应实际帧版本')
  const edgeCases = await page.evaluate(async()=>{
    const {useProjectStore:ps,runner,core,cleanup,useAssetsStore:as}=window.test,store=ps(),p=store.current
    store.addCanvasNode({id:'draft-edit',type:'imageGen',position:{x:2000,y:100},data:{prompt:'提交前的原提示词'}})
    window.fixtureDelay=true;const pending=runner.generateFreeformImage('draft-edit')
    while(!window.fixtureRelease)await new Promise(r=>setTimeout(r,10))
    store.setCanvasNodePrompt('draft-edit','生成期间修改的提示词');await store.save()
    window.fixtureRelease();window.fixtureRelease=null;const output=await pending
    const draft={output:core.resourceOutputs(p,{type:'imageGen',id:'draft-edit'}),record:output.generation.prompt,captured:JSON.parse(core.resourceHistory(p,{type:'imageGen',id:'draft-edit'}).versions[0].input.state).prompt}
    store.patchCanvasNode('draft-edit',{imageCount:4});const start=core.resourceHistory(p,{type:'imageGen',id:'draft-edit'}).versions.length
    const batch=await runner.generateFreeformImage('draft-edit');const count=core.resourceHistory(p,{type:'imageGen',id:'draft-edit'}).versions.length-start,adopted=core.resourceOutputs(p,{type:'imageGen',id:'draft-edit'}).output
    const original=core.resourceOutputs(p,{type:'shotFrames',id:'shot'})
    window.fixtureFailAt=window.fixtureCalls.length+2;let partialError
    try{await runner.generateShotFramePair(p.shots[0])}catch(e){partialError=e.message}
    const h=core.resourceHistory(p,{type:'shotFrames',id:'shot'}),partial=h.versions.at(-1),partialSafe=JSON.stringify(original)===JSON.stringify(core.resourceOutputs(p,{type:'shotFrames',id:'shot'}))
    const group=await runner.generateShotFramePair(p.shots[0]),context=await cleanup.cleanupContext(),plan=cleanup.resourceCleanupPlan(p,{type:'shotFrames',id:'shot'},context.projects,context.assets)
    const groupIds=plan.filter(v=>v.outputs.first===group.first.id).map(v=>v.id)
    await cleanup.cleanResourceVersions(p.id,{type:'shotFrames',id:'shot'},groupIds)
    const originals=[!!await as().getBlob(group.first.id),!!await as().getBlob(group.last.id)]
    const controller=new AbortController();controller.abort();try{await runner.generateFreeformImage('draft-edit',undefined,controller.signal)}catch{}
    return {draft,count,adopted,partialError,partial:partial.incomplete,partialSafe,groupCount:groupIds.length,originals,cancel:core.resourceHistory(p,{type:'imageGen',id:'draft-edit'}).attempts.at(-1).status}
  })
  assert.deepEqual(edgeCases.draft.output,{});assert.equal(edgeCases.draft.record,'提交前的原提示词');assert.equal(edgeCases.draft.captured,'提交前的原提示词');assert.equal(edgeCases.count,4);assert(edgeCases.adopted);assert.equal(edgeCases.partial,true);assert.equal(edgeCases.partialSafe,true);assert.match(edgeCases.partialError,/Fixture/);assert.equal(edgeCases.groupCount,2);assert.deepEqual(edgeCases.originals,[false,false]);assert.equal(edgeCases.cancel,'cancelled');pass('生成中改稿不自动采用；批量四版、半组失败、成组清理与取消记录正确')
  const failed=await page.evaluate(async()=>{
    const {useProjectStore:ps,runner,core}=window.test,p=ps().current,t={type:'imageGen',id:'free'},before=core.resourceOutputs(p,t)
    window.fixtureFail=true;let message;try{await runner.generateFreeformImage('free')}catch(e){message=e.message}
    const h=core.resourceHistory(p,t);return {before,after:core.resourceOutputs(p,t),status:h.attempts.at(-1).status,message}
  })
  assert.deepEqual(failed.after,failed.before);assert.equal(failed.status,'failed');assert.match(failed.message,/Fixture/);pass('生成失败有记录并保留已采用版本')
  const final=await page.evaluate(async()=>{
    const {useProjectStore:ps,core}=window.test,p=ps().current
    const {generateFinalCut}=await import('/src/services/canvas/exportFinal.ts')
    const a=await generateFinalCut(),b=await generateFinalCut();return {a:a.id,b:b.id,current:p.finalVideoAssetId,versions:core.resourceHistory(p,{type:'final',id:p.id}).versions.length}
  })
  assert.equal(final.current,final.a);assert.notEqual(final.a,final.b);assert.equal(final.versions,2);pass('最终合成同样保留版本和已采用成品')
  const editKeeps=await page.evaluate(async()=>{
    const {useProjectStore:ps}=window.test,s=ps(),shot=s.current.shots[0]
    s.assignShotVideo(shot.id,s.current.finalVideoAssetId);const before=s.current.shots[0].videoAssetId
    s.setShotVideoPrompt(shot.id,'修改后的提示词');s.invalidateShotAssets(shot.id,'image')
    await s.save();return {before,after:s.current.shots[0].videoAssetId}
  })
  assert.equal(editKeeps.after,editKeeps.before);pass('提示词和描述改动保留已采用成品，停止清空旧视频')
  // Space fixture nodes apart so comparison controls are not hidden under other nodes.
  await page.evaluate(async()=>{
    const s=window.test.useProjectStore(),g=s.current.canvas
    s.setCanvas({...g,nodes:g.nodes.map((n,i)=>({...n,position:n.id==='free'?{x:80,y:80}:n.id==='consumer'?{x:1000,y:80}:{x:i*1000,y:1800}}))});await s.save()
  })
  await page.evaluate(()=>{const s=window.test.useProjectStore();if(!s.current.canvas.nodes.some(n=>n.type==='shotFrames'))s.addCanvasNode({id:'verify-frames',type:'shotFrames',position:{x:1000,y:3500},data:{shotId:'shot',label:'首尾帧'}})})
  await page.locator('.vue-flow__node-shotFrames .resource-control').first().waitFor()
  await page.locator('.vue-flow__node-audio .resource-control').first().waitFor()
  pass('首尾帧与分镜口播节点均显示统一结果版本入口')
  // Previewing history uses UI selectors and does not modify the graph.
  if (await page.getByRole('button',{name:'跳过',exact:true}).count()) await page.getByRole('button',{name:'跳过',exact:true}).click()
  await page.evaluate(async()=>{const {activeCanvasControls}=await import('/src/services/canvas/canvasBridge.ts');await activeCanvasControls().fit(['free'])})
  await page.waitForTimeout(600)
  const free=page.locator('[data-id="free"] .resource-control').first()
  await free.getByRole('button',{name:'生成结果版本',exact:true}).click()
  const modal=page.getByRole('dialog',{name:'生成结果版本',exact:true})
  await modal.waitFor();await modal.screenshot({path:path.join(evidence,'resource-history-before.png')});await modal.getByLabel('查看版本',{exact:true}).selectOption({index:0})
  const unchanged=await page.evaluate(()=>window.test.core.resourceOutputs(window.test.useProjectStore().current,{type:'imageGen',id:'free'}).output)
  assert.equal(unchanged,concurrency.current);pass('真实历史对比选择不修改已采用版本')
  await modal.screenshot({path:path.join(evidence,'resource-history.png')})
  const previewVersion=await modal.locator('.version').first().getByRole('button',{name:'☆ 收藏',exact:true}).click()
  await modal.locator('.version').first().getByRole('button',{name:'★ 已收藏',exact:true}).click()
  await modal.locator('.version').first().getByRole('button',{name:'采用此版',exact:true}).click()
  await page.waitForFunction(()=>window.test.core.resourceOutputs(window.test.useProjectStore().current,{type:'imageGen',id:'free'}).output===window.test.core.resourceHistory(window.test.useProjectStore().current,{type:'imageGen',id:'free'}).versions.at(-1).outputs.output)
  const originalVersion=await page.evaluate(()=>window.test.core.resourceHistory(window.test.useProjectStore().current,{type:'imageGen',id:'free'}).versions[0].id)
  await modal.getByLabel('查看版本',{exact:true}).selectOption(originalVersion)
  await modal.locator('.version').first().getByRole('button',{name:'采用此版',exact:true}).click()
  await page.waitForFunction(id=>window.test.core.resourceOutputs(window.test.useProjectStore().current,{type:'imageGen',id:'free'}).output===id,concurrency.current)
  pass('版本窗口的收藏与明确采用按钮实际更新状态，采用旧版可回退')
  await modal.getByRole('button',{name:'关闭结果版本'}).click()
  await page.evaluate(async()=>{const {activeCanvasControls}=await import('/src/services/canvas/canvasBridge.ts');await activeCanvasControls().fit(['consumer'])});await page.waitForTimeout(600)
  await page.locator('[data-id="consumer"] .resource-control').first().getByRole('button',{name:'生成结果版本',exact:true}).click()
  await modal.getByText('下次生成使用的参考版本 · 1 项',{exact:true}).click()
  const pinSelect=modal.getByRole('combobox',{name:'图片版本对比参考版本',exact:true})
  await pinSelect.selectOption(result.b)
  await page.waitForFunction(id=>window.test.useProjectStore().current.resourcePins['videoGen:consumer']['imageGen:free#output'].assetId===id,result.b)
  await pinSelect.selectOption('');await modal.getByRole('status').filter({hasText:'已改为跟随'}).waitFor()
  await pinSelect.selectOption(result.a);await modal.getByRole('status').filter({hasText:'已固定'}).waitFor()
  await modal.getByRole('button',{name:'关闭结果版本'}).click();pass('下游版本窗口可切换固定来源版本与跟随采用版')
  const clean=await page.evaluate(async()=>{
    const {useProjectStore:ps,cleanup,core}=window.test,p=ps().current,t={type:'imageGen',id:'free'}
    const context=await cleanup.cleanupContext(),h=core.resourceHistory(p,t)
    const pinned=h.versions.find(v=>v.outputs.output===p.resourcePins['videoGen:consumer']['imageGen:free#output'].assetId)
    let refusal;try{await cleanup.cleanResourceVersions(p.id,t,[pinned.id])}catch(e){refusal=e.message}
    const candidates=cleanup.cleanupCandidates(p,t,context.protectedIds),target=candidates.at(-1)
    const bytes=target?await cleanup.cleanResourceVersions(p.id,t,[target.id]):0
    const v=target&&core.resourceHistory(p,t).versions.find(v=>v.id===target.id)
    return {refusal,bytes,cleaned:v?.cleanedAssetIds,preview:!!v?.previews?.[v.outputs.output],current:core.resourceOutputs(p,t).output,pinned:pinned.outputs.output,remaining:target&&!!(await window.test.useAssetsStore().getBlob(target.outputs.output))}
  })
  assert.match(clean.refusal,/使用|收藏|清理/);assert(clean.bytes>0);assert(clean.cleaned.length);assert.equal(clean.preview,true);assert.equal(clean.remaining,false);assert.equal(clean.current,concurrency.current);pass('固定与来源依赖阻止清理；候选清理释放原文件并保留缩略图与记录')
  await page.locator('[data-id="free"] .resource-control').first().waitFor()
  await page.evaluate(async()=>{const {activeCanvasControls}=await import('/src/services/canvas/canvasBridge.ts');await activeCanvasControls().fit(['free'])})
  await page.waitForTimeout(600)
  await page.locator('[data-id="free"] .resource-control').first().getByRole('button',{name:'生成结果版本',exact:true}).click()
  await page.setViewportSize({width:390,height:844})
  await page.waitForTimeout(400)
  await page.getByRole('dialog',{name:'生成结果版本'}).screenshot({path:path.join(evidence,'resource-history-narrow.png')})
  const overflow=await page.getByRole('dialog',{name:'生成结果版本'}).evaluate(el=>el.scrollWidth>el.clientWidth+2)
  assert.equal(overflow,false);pass('390px 窄屏版本窗口无横向溢出')
  await page.getByRole('dialog',{name:'生成结果版本'}).getByRole('button',{name:'关闭结果版本'}).click()
  await page.setViewportSize({width:1500,height:1050})
  const switched=await page.evaluate(async()=>{
    const {useProjectStore:ps,runner,core}=window.test,store=ps(),owner=store.current
    window.fixtureDelay=true;const pending=runner.generateShotVideo(owner.shots[0])
    while(!window.fixtureRelease)await new Promise(r=>setTimeout(r,10))
    const other=store.create('切换回填隔离项目');other.shots=[{id:'shot',index:0,duration:5,title:'新项目镜头',status:'draft'}];await store.save()
    window.fixtureRelease();window.fixtureRelease=null;const output=await pending
    const {loadProjectSnapshot}=await import('/src/services/storage/index.ts'),saved=await loadProjectSnapshot(owner.id)
    const result={otherCurrent:store.current.id===other.id,otherOutput:other.shots[0].videoAssetId,exists:core.resourceHistory(saved,{type:'shotVideo',id:'shot'}).versions.some(v=>v.outputs.output===output.id),adopted:saved.shots[0].videoAssetId,original:owner.shots[0].videoAssetId}
    await store.load(owner.id);return result
  })
  assert.equal(switched.otherCurrent,true);assert.equal(switched.otherOutput,undefined);assert.equal(switched.exists,true);assert.equal(switched.adopted,switched.original);pass('生成中切换到同名镜头的新项目，结果仍回存原项目且不覆盖采用版')
  const prerequisiteSwitch=await page.evaluate(async()=>{
    const {useProjectStore:ps,runner,core}=window.test,store=ps(),original=store.current,results=[]
    const {loadProjectSnapshot}=await import('/src/services/storage/index.ts')
    for(const method of ['generateShotImage','generateShotFramePair']){
      const owner=store.create('自动补参考归属测试')
      owner.pipelineMode='img2video';owner.script=JSON.parse(JSON.stringify(original.script));owner.subjects=[{id:'hero',name:'林川',kind:'person',description:'青年',sheetPrompt:'林川四视图'}]
      owner.shots=[{id:'shot',index:0,title:'镜头',visualPrompt:'青年站在厅内',subjectIds:['hero'],duration:5,status:'draft',h3GenMode:'fl2va',imagePrompt:'青年四宫格',startFramePrompt:'起始',endFramePrompt:'结束'}]
      owner.canvas={nodes:JSON.parse(JSON.stringify(original.canvas.nodes)),edges:[],groups:[]};await store.save()
      const before=window.fixtureCalls.length;window.fixtureDelay=true
      const pending=runner[method](owner.shots[0]).then(()=>({error:''}),e=>({error:e.message}))
      while(!window.fixtureRelease)await new Promise(r=>setTimeout(r,10))
      const other=store.create('同名目标隔离');other.subjects=[{id:'hero',name:'另一角色'}];other.shots=[{id:'shot',index:0,duration:5,status:'draft'}];await store.save()
      window.fixtureRelease();window.fixtureRelease=null;const finished=await pending,saved=await loadProjectSnapshot(owner.id)
      results.push({error:finished.error,calls:window.fixtureCalls.length-before,otherUntouched:!other.subjects[0].designSheetAssetId&&!other.shots[0].imageAssetId&&!other.shots[0].firstFrameAssetId,saved:core.resourceHistory(saved,{type:'subject',id:'hero'}).versions.length})
    }
    await store.load(original.id);return results
  })
  for(const row of prerequisiteSwitch){assert.match(row.error,/切换项目/);assert.equal(row.calls,1);assert.equal(row.otherUntouched,true);assert.equal(row.saved,1)}pass('自动补参考图中切换到同名节点项目，保留原项目参考候选并阻止串项目继续生成')
  const fixturePNG=await page.evaluate(()=>window.fixtureImage)
  await page.reload();await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__)
  const restored=await page.evaluate(async id=>{const {useProjectStore}=await import('/src/stores/index.ts');await useProjectStore().load(id);await document.querySelector('#app').__vue_app__.config.globalProperties.$router.replace({name:'studio'});const p=useProjectStore().current;return {histories:Object.keys(p.resourceHistories||{}).length,pins:p.resourcePins,output:p.canvas.nodes.find(n=>n.id==='free').data.outputAssetId,final:p.finalVideoAssetId}},id)
  assert(restored.histories>=12);assert.equal(restored.output,concurrency.current);assert.equal(restored.pins['videoGen:consumer']['imageGen:free#output'].assetId,result.a);assert.equal(restored.final,final.a);pass('刷新从磁盘恢复资源历史、采用状态、固定引用与最终成品')
  const desktopStorage=await page.evaluate(async()=>{
    const fs=await import('/src/services/storage/fs.ts'),prior=window.desktop,priorDir=fs.getActiveProjectDir()
    const p1='/isolated/owner',p2='/isolated/foreground',texts=new Map([[p1+'/project.json',JSON.stringify({id:'desktop-owner',folderPath:p1})],[p2+'/project.json',JSON.stringify({id:'desktop-other',folderPath:p2})]]),buffers=new Map()
    window.desktop={isDesktop:true,getRoot:async()=>'/isolated',listProjectDirs:async()=>[p1,p2],join:async(...p)=>p.join('/'),exists:async p=>texts.has(p)||buffers.has(p),readText:async p=>texts.get(p),writeText:async(p,t)=>texts.set(p,t),readBuffer:async p=>buffers.get(p),writeBuffer:async(p,b)=>buffers.set(p,b),remove:async p=>{texts.delete(p);buffers.delete(p)}}
    try{
      fs.setActiveProjectDir(p2)
      const meta={id:'desktop-image',kind:'image',mimeType:'image/png',filename:'test.png',source:'uploaded',createdAt:1,size:4,projectId:'desktop-owner',width:1,height:1}
      await fs.saveAsset(meta,new Blob(['test'],{type:'image/png'}))
      const read=await(await fs.loadAssetBlob(meta.id)).text(),active=fs.getActiveProjectDir(),placed=buffers.has(p1+'/assets/images/'+meta.id+'.png')&&!buffers.has(p2+'/assets/images/'+meta.id+'.png')
      await Promise.all([fs.saveAsset({...meta,id:'desktop-retained'},new Blob(['keep'])),fs.deleteAsset(meta.id,'desktop-owner')])
      return {read,active,placed,retained:!!(await fs.loadAssetBlob('desktop-retained')),deleted:!await fs.loadAssetBlob(meta.id),manifest:JSON.parse(texts.get(p1+'/assets/manifest.json')).map(a=>a.id),foreground:!texts.has(p2+'/assets/manifest.json')}
    }finally{window.desktop=prior;fs.setActiveProjectDir(priorDir)}
  })
  assert.equal(desktopStorage.read,'test');assert.equal(desktopStorage.active,'/isolated/foreground');assert.equal(desktopStorage.placed,true);assert.equal(desktopStorage.retained,true);assert.equal(desktopStorage.deleted,true);assert.deepEqual(desktopStorage.manifest,['desktop-retained']);assert.equal(desktopStorage.foreground,true);pass('桌面文件接口模拟验证：后台保存、读取与串行清理按资源所属项目执行')
  await page.evaluate(({video,audio,png})=>{
    window.fixtureGenerate=async(input,kind)=>{
      const blob=await(await fetch(kind==='image'?png:kind==='audio'?audio:video)).blob()
      const generation={version:1,kind:kind==='final'?'video':kind,createdAt:Date.now(),model:'fixture-'+kind,prompt:input.prompt||input.text||'final',simulated:true}
      return kind==='final'?blob:{blob,width:640,height:360,duration:1,prompt:input.prompt,text:input.text,generation,model:'fixture-'+kind,mimeType:blob.type}
    }
  },{video,audio,png:fixturePNG})
  const classicBefore=await page.evaluate(async()=>{
    const {useProjectStore}=await import('/src/stores/index.ts'),core=await import('/src/services/canvas/resourceVersions.ts'),p=useProjectStore().current
    return ['subject:hero','scene:hall','shotImage:shot','audio:shot','final:'+p.id].map(key=>{const t=core.parseResourceKey(key);return {key,adopted:core.resourceOutputs(p,t),count:core.resourceHistory(p,t).versions.length}})
  })
  await page.evaluate(async()=>{await document.querySelector('#app').__vue_app__.config.globalProperties.$router.replace({name:'images'})})
  for(const [key,name] of [['subject:hero','重新生成人设'],['scene:hall','重新生成底板'],['shotImage:shot','重新生成']]){
    const expected=classicBefore.find(row=>row.key===key).count+1
    if(name==='重新生成') page.once('dialog',dialog=>dialog.accept())
    await page.getByRole('button',{name:name==='重新生成'?/重新生成$/:name,exact:name!=='重新生成'}).click()
    await page.waitForFunction(async({key,expected})=>{const {useProjectStore}=await import('/src/stores/index.ts'),core=await import('/src/services/canvas/resourceVersions.ts');return core.resourceHistory(useProjectStore().current,core.parseResourceKey(key)).versions.length===expected},{key,expected})
  }
  await page.evaluate(async()=>{await document.querySelector('#app').__vue_app__.config.globalProperties.$router.replace({name:'caption'})})
  await page.getByRole('button',{name:'重新配音',exact:true}).first().click()
  await page.waitForFunction(async expected=>{const {useProjectStore}=await import('/src/stores/index.ts'),core=await import('/src/services/canvas/resourceVersions.ts');return core.resourceHistory(useProjectStore().current,{type:'audio',id:'shot'}).versions.length===expected},classicBefore.find(row=>row.key==='audio:shot').count+1)
  await page.evaluate(async()=>{await document.querySelector('#app').__vue_app__.config.globalProperties.$router.replace({name:'export'})})
  await page.getByRole('button',{name:/开始导出$/}).click()
  await page.getByRole('button',{name:/下载视频$/}).first().waitFor()
  const classicAfter=await page.evaluate(async()=>{
    const {useProjectStore}=await import('/src/stores/index.ts'),core=await import('/src/services/canvas/resourceVersions.ts'),p=useProjectStore().current
    return ['subject:hero','scene:hall','shotImage:shot','audio:shot','final:'+p.id].map(key=>{const t=core.parseResourceKey(key);return {key,adopted:core.resourceOutputs(p,t),count:core.resourceHistory(p,t).versions.length}})
  })
  for(let i=0;i<classicBefore.length;i++){assert.deepEqual(classicAfter[i].adopted,classicBefore[i].adopted,classicBefore[i].key);assert.equal(classicAfter[i].count,classicBefore[i].count+1,classicBefore[i].key)}
  pass('经典人设、场景、配图、字幕配音和导出按钮也只新增候选，不覆盖已采用版')
  assert.deepEqual(errors,[])
  await fs.writeFile(path.join(evidence,'validation.json'),JSON.stringify({checks,errors,workspace:process.env.JULIU_WORKSPACE_DIR},null,2))
  console.log('Evidence:',evidence)
} finally { await browser?.close(); await vite?.close() }
