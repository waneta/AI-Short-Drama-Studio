import assert from 'node:assert/strict'
import {mkdtemp,rm,realpath} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {createRequire} from 'node:module'
import {createServer} from 'vite'

const {chromium}=createRequire(import.meta.url)(process.env.JULIU_PLAYWRIGHT_PATH || 'playwright')
const dir=await mkdtemp(path.join(os.tmpdir(),'mesa-kb-screen-'))
Object.assign(process.env,{JULIU_EXECUTOR_DISABLED:'1',JULIU_WORKSPACE_DIR:path.join(dir,'workspaces'),JULIU_AGENT_DATA_DIR:path.join(dir,'agent')})
let vite,browser,page
try {
  vite=await createServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(dir,'cache'),
    optimizeDeps:{noDiscovery:true,include:['vue','vue-router','pinia','naive-ui','@vue-flow/core','@vue-flow/background','@vue-flow/controls','@vue-flow/minimap','three']},
    server:{fs:{allow:[process.cwd(),await realpath('node_modules/@ffmpeg')]},host:'127.0.0.1',port:5668,strictPort:false,watch:{ignored:['**/*']}}})
  await vite.listen()
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',args:['--no-sandbox','--disable-dev-shm-usage']})
  page=await browser.newPage({viewport:{width:1350,height:940}})
  page.setDefaultTimeout(15000)
  page.on('console',e=>{if(/FFmpeg.*decode_slice_header error/.test(e.text()))errors.push(e.text())})
  const shots=process.env.MESA_SCREEN_SHOTS||process.env.MESA_KB_SHOTS
  const snap=async name=>{
    if(shots)await page.screenshot({style:'.safe-update,.notice-banner{display:none!important}',path:path.join(shots,name+'.png')})
  }
  const errors=[],generation=[]
  await page.route('**/*',route=>{
    const req=route.request()
    if(!req.url().startsWith(vite.resolvedUrls.local[0]))return route.abort()
    if(/__juliu-(codex|pi-agent|tasks)\/(run|submit)/.test(req.url())){generation.push(req.method());return route.abort()}
    return route.continue()
  })

  // Force only the offline canvas renderer. The runner, request recorder,
  // prompt versions, resource adoption, disk readback and graph are real.
  await page.route('**/src/services/ai/{video,image}.ts*',async route=>{
    const response=await route.fetch()
    const body=(await response.text()).replaceAll(/getAIMode\(\)/g,'"mock"')
    assert.match(body,/"mock" === "mock"/)
    await route.fulfill({response,body,contentType:'application/javascript'})
  })
  await page.goto(vite.resolvedUrls.local[0],{waitUntil:'networkidle'})
  await vite.waitForRequestsIdle()
  page.on('pageerror',e=>errors.push(e.message))
  await page.reload({waitUntil:'networkidle'})
  await page.waitForFunction(()=>document.querySelector('#app')?.__vue_app__)
  const report=await page.evaluate(async()=>{
    const api=await import('/src/services/knowledge/api.ts')
    const {buildPacket,formatPacket}=await import('/src/services/knowledge/context.ts')
    const {adoptEdit,draftKey}=await import('/src/services/knowledge/edit.ts')
    const {productionTrace}=await import('/src/services/knowledge/productionTrace.ts')
    const {generateFinalCut}=await import('/src/services/canvas/exportFinal.ts')
    const {generateFreeformImage,generateFreeformVideo}=await import('/src/services/canvas/runner.ts')
    const {listProjects}=await import('/src/services/storage/index.ts')
    const {useProjectStore,useAssetsStore}=await import('/src/stores/index.ts')
    const store=useProjectStore()
    const p=store.create('徽章试拍')
    p.script={id:'script',content:'远处传来脚步声。',playReady:true,style:'cinematic'}
    p.shots=[{id:'other',index:1,sourceExcerpt:'叶子想起蓝色徽章。',title:'回忆',duration:2,status:'draft'}]
    p.canvas={nodes:[{id:'frame',type:'imageGen',position:{x:0,y:0},status:'idle',data:{label:'特写',prompt:'徽章',imageCount:1}}],edges:[],groups:[],viewport:{x:0,y:0,zoom:1}}
    p.canvas.nodes.push({id:"move",type:"videoGen",position:{x:350,y:0},status:"idle",data:{label:"跟拍",prompt:"跟拍",duration:2,videoCount:1}})
    Object.assign(p.settings,{width:320,height:180,fps:12,burnCaptions:false})
    await store.save()
    await useAssetsStore().refresh()
    let w=await api.createWork('蓝徽章')
    const info=await api.importBook(w.id,'蓝徽章.txt','第一章 风起\n叶子在窗下戴好蓝色徽章，然后走进雨里。\n第二章 云开\n雨后，街道一片宁静。')
    w=await api.getWork(w.id)
    w.episodes.push({id:'first',title:'风起',order:1,projectId:p.id,branch:'主线',time:1,reveal:1,fromChapter:1,chapter:1,eventIds:[],brief:'',handoff:''})
    const row={id:'badge',kind:'rule',text:'蓝色徽章',branch:'主线',evidence:'作者笔记不应外传',createdAt:Date.now(),start:0,reveal:0}
    const append=async(version,text,status)=>{
      w=await api.saveWork({...w,memories:[...w.memories||[],{...row,text,status,version}]},info.version)
    }
    await append(1,row.text,'draft')
    await append(2,row.text,'confirmed')
    const hits=await api.searchBook(w.id,'蓝色徽章',{mode:'text',chapter:1,version:info.version})
    const packet=buildPacket(p,'frame',w,{},hits,'蓝色徽章',info.version,info)
    packet.accepted=packet.rows.filter(r=>r.source).map(r=>r.id)
    const original='徽章',result='蓝色徽章特写'
    await adoptEdit({nodeId:'frame',projectId:p.id,result,original,beforeKey:draftKey(p,'frame'),
      evidence:formatPacket(packet),instruction:'调整颜色',range:[0,2]},packet,new AbortController().signal)
    const a=await generateFreeformImage('frame')

    store.patchCanvasNode('move',{referenceAssetIds:[a.id]})
    await store.save()
    const second=buildPacket(store.current,'move',w,{},[],'',info.version,info)
    await adoptEdit({nodeId:'move',projectId:p.id,result:'跟拍蓝色徽章',original:'跟拍',beforeKey:draftKey(store.current,'move'),
      evidence:formatPacket(second),instruction:'跟拍颜色',range:[0,2]},second,new AbortController().signal)
    const b=await generateFreeformVideo('move')
    const tc={shotId:'other',speed:1,volume:1,sourceIn:0,enabled:true,transitionIn:'none',transitionDuration:0}
    store.setTimeline([{...tc,id:'still',assetId:a.id,label:'亮相',duration:.5,startTime:0},
      {...tc,id:'action',assetId:b.id,label:'跟拍',duration:1,startTime:.5}])
    await store.save()
    const final=await generateFinalCut(undefined,'mp4')
    await append(3,'红色徽章','draft')
    await append(4,'红色徽章','confirmed')
    const trace=productionTrace(w,info,{kind:'memory',id:'badge',key:'memory:badge'},await listProjects(),[w],info,[final])
    return {wid:w.id,pid:p.id,trace,ids:[a.id,b.id,final.id],used:b.generation?.knowledgeInput?.used,
      source:a.generation.knowledgeInput.sources[0]?.source,measured:final.generation.composition.clipDurations}
  })
  assert.ok(report.used?.includes('memory:badge:v2'))
  assert.equal(report.trace.outputs.length,1)
  assert.equal(report.trace.videos.length,1)
  assert.equal(report.trace.screens.length,2)
  assert.equal(report.source?.version,1)
  assert.equal(report.measured?.length,2)
  assert.equal(report.trace.screens[1].start,report.measured[0].seconds)
  const stamp=new Date(report.measured[0].seconds*1000).toISOString().slice(11,23)
  assert.deepEqual(report.trace.screens[1].inputs.map(x=>x.assetId),[report.ids[1],report.ids[0]])
  assert.doesNotMatch(JSON.stringify(report.trace),/作者笔记|apiKey|baseUrl|Authorization/)
  const go=async(tab,release='')=>{
    await page.goto(vite.resolvedUrls.local[0]+'#/knowledge?work='+report.wid+'&tab='+tab+'&release='+encodeURIComponent(release))
    await page.reload({waitUntil:'networkidle'})
  }
  const btn=name=>page.getByRole('button',{name})
  await go('releases',report.trace.screens[1].target)
  await btn('锁定发布清单').waitFor()
  const panel=page.locator('.screen-releases')
  assert.equal(await panel.locator('output').textContent(),stamp)
  assert.match(await panel.innerText(),/按转码片段实测时长定位/)
  assert.match(await panel.innerText(),/含模拟生成/)
  await btn('查看成片').click()
  await page.waitForFunction(()=>document.querySelector('.screen-releases video')?.readyState>=1)
  await panel.locator('video').evaluate(el=>{el.currentTime=.95})
  await page.waitForFunction(()=>{
    const el=document.querySelector('.screen-releases video')
    return el?.readyState>=2&&el.currentTime>.85&&!el.seeking&&!el.error
  })
  await btn('收起视频').click()
  page.on('dialog',d=>d.accept())
  await btn('锁定发布清单').click()
  await btn('发布复盘').waitFor()
  await go('memories')
  await btn('查看改稿和出图').click()
  await page.locator('.trace .cut').nth(1).waitFor()
  assert.match(await page.locator('.trace').innerText(),/成片中匹配 2 个区间/)
  assert.match(await page.locator('.trace').innerText(),/旧版本，待复核/)
  await page.locator('.trace').evaluate(el=>el.scrollIntoView())
  await snap('screen-reverse')
  await page.locator('.trace .cut').nth(1).click()
  await btn('发布复盘').waitFor()
  assert.equal(await panel.locator('output').textContent(),stamp)
  await panel.getByRole('button',{name:/亮相/}).click()
  assert.equal(await panel.locator('output').textContent(),'00:00:00.000')
  await panel.getByRole('button',{name:/跟拍/}).click()
  assert.match(await panel.innerText(),/蓝色徽章/)
  const proof=await page.evaluate(async wid=>{
    const api=await import('/src/services/knowledge/api.ts')
    const w=await api.getWork(wid)
    const r=w.screenReleases[0]
    let modified=false
    try{r.clips[1].inputs[0].text='假证据';await api.saveWork(w,1);modified=true}catch{}
    return {modified,step:r.clips[1].records.length}
  },report.wid)
  assert.deepEqual(proof,{modified:false,step:2})
  const lockedBefore=await page.evaluate(async id=>(await (await import('/src/services/knowledge/api.ts')).getWork(id)).screenReleases,report.wid)
  await panel.getByRole('button',{name:'登记补充证据'}).click()
  await panel.getByLabel('证据类型').selectOption('receipt')
  await panel.getByLabel('出处',{exact:true}).fill('隔离测试回执')
  await panel.getByLabel('补充内容').fill('旧版任务的手工来源记录')
  await panel.getByLabel('回执编号').fill('fixture-receipt-1')
  await panel.getByRole('button',{name:'保存补证'}).click()
  await panel.getByText('旧版任务的手工来源记录',{exact:true}).waitFor()
  await panel.getByRole('button',{name:'撤回补证'}).click()
  await panel.getByLabel('撤回原因').fill('保留复核历史')
  await panel.getByRole('button',{name:'确认撤回补证'}).click()
  await panel.getByText('补充任务回执 · 已撤回').waitFor()
  const retained=await page.evaluate(async id=>{
    const current=await (await import('/src/services/knowledge/api.ts')).getWork(id)
    return {locked:current.screenReleases,supplements:current.productionSupplements.map(row=>row.status)}
  },report.wid)
  assert.deepEqual(retained.locked,lockedBefore)
  assert.deepEqual(retained.supplements,['recorded','withdrawn'])
  console.log('PASS 浏览器人工补证、撤回保留记录及旧清单不改写')
  await snap('screen')
  await page.setViewportSize({width:375,height:810})
  assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+2))
  await snap('screen-phone')
  await page.setViewportSize({width:1350,height:940})
  await btn('发布复盘').click()
  const feedback=page.locator('.kb-feedback')
  const scene=feedback.locator('.feedback-scene')
  const fill=async(name,text)=>page.locator('form [name='+name+']').fill(text)
  const sample=scene.first().getByRole('button',{name:'记录样本'})
  await feedback.getByRole('searchbox').fill('跟拍 蓝色徽章')
  await sample.waitFor()
  assert.equal(await scene.count(),1)
  await sample.click()
  await fill('channel','隔离测试 · 首次观看')
  await fill('sample','100')
  await fill('retained','68')
  await fill('note','模拟样本，下一轮验证镜头停留时长。')
  await btn('保存反馈').click()
  await scene.getByRole('button',{name:'更正'}).waitFor()
  assert.match(await scene.innerText(),/留存 68.0%/)
  await scene.getByRole('button',{name:'更正'}).click()
  await fill('retained','72')
  await fill('reason','剔除重复计数')
  await btn('保存更正').click()
  await scene.getByText(/留存 72.0%/).waitFor()
  await snap('screen-feedback')
  await scene.getByRole('button',{name:'撤回'}).click()
  await fill('reason','隔离样本不适用于发行')
  await btn('确认撤回').click()
  await scene.locator('.observation').waitFor({state:'detached'})
  const versions=await page.evaluate(async wid=>{
    const api=await import('/src/services/knowledge/api.ts')
    const w=await api.getWork(wid)
    return w.feedback.map(x=>[x.status,x.retained,x.releaseId===w.screenReleases[0].id,x.start===w.screenReleases[0].clips[1].start])
  },report.wid)
  assert.deepEqual(versions,[['live',68,true,true],['live',72,true,true],['withdrawn',72,true,true]])
  const importRow=await page.evaluate(async wid=>{
    const api=await import('/src/services/knowledge/api.ts')
    const release=(await api.getWork(wid)).screenReleases[0]
    return {releaseId:release.id,start:release.clips[1].start,end:release.clips[1].end,version:1,status:'live',
      sample:30,retained:21,note:'隔离导入样本',reason:'',imported:{platform:'fixture-platform',
        batch:'browser-sandbox',definition:'首次观看',releaseVersion:release.version,
        finalAssetId:release.finalAssetId,finalVersionId:release.finalVersionId}}
  },report.wid)
  const importSandbox=async rows=>feedback.getByLabel('导入反馈 JSON').setInputFiles({
    name:'feedback.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({format:1,rows})),
  })
  await importSandbox([importRow])
  await feedback.getByText('新增 1 条，跳过 0 条重复记录').waitFor()
  await feedback.getByRole('button',{name:'保存导入'}).click()
  await scene.getByText('隔离导入样本',{exact:true}).waitFor()
  await importSandbox([importRow])
  await feedback.getByText('新增 0 条，跳过 1 条重复记录').waitFor()
  await feedback.getByRole('button',{name:'关闭预览'}).click()
  await importSandbox([{...importRow,version:2,retained:23,reason:'沙箱更正'}])
  await feedback.getByRole('button',{name:'保存导入'}).click()
  await scene.getByText(/23 \/ 30 人/).waitFor()
  await importSandbox([{...importRow,version:3,retained:23,status:'withdrawn',reason:'沙箱撤回'}])
  await feedback.getByRole('button',{name:'保存导入'}).click()
  await scene.locator('.observation').waitFor({state:'detached'})
  console.log('PASS 本地反馈 JSON 预览、保存、去重、更正和撤回')
  await scene.getByRole('button',{name:'查看成片'}).click()
  await panel.locator('output').waitFor()
  assert.equal(await panel.locator('output').textContent(),stamp)
  console.log('PASS 旧版设定反查、跳转发布位置、按设定和镜头检索、反馈录入与更正、撤回留档、复盘回看')
  await panel.getByRole('button',{name:/原著 V1/}).click()
  await page.locator('#kb-focus').waitFor()
  assert.match(await page.locator('#kb-focus').innerText(),/叶子在窗下戴好蓝色徽章/)
  await snap('screen-source')
  const rerelease=await page.evaluate(async({pid,wid})=>{
    const api=await import('/src/services/knowledge/api.ts')
    const {generateFinalCut}=await import('/src/services/canvas/exportFinal.ts')
    const {adoptResourceVersion}=await import('/src/services/canvas/resourceVersions.ts')
    const {useProjectStore,useAssetsStore}=await import('/src/stores/index.ts')
    const store=useProjectStore()
    if(store.current?.id!==pid)await store.load(pid)
    await useAssetsStore().refresh()
    const active=store.current
    const old=active.finalVideoAssetId
    store.setTimeline([{...active.timeline[1],id:'recut',label:'新剪镜头',startTime:0,duration:.75}])
    await store.save()
    const output=await generateFinalCut(undefined,'mp4')
    const unmodified=old===store.current.finalVideoAssetId
    const h=store.current.resourceHistories['final:'+pid]
    const v=h.versions.find(item=>item.outputs.output===output.id)
    adoptResourceVersion(store.current,{type:'final',id:pid},v.id)
    store.markDirty()
    await store.save()
    const w=await api.getWork(wid)
    return {unmodified,older:w.screenReleases[0].finalAssetId,newer:output.id}
  },report)
  assert.ok(rerelease.unmodified)
  assert.notEqual(rerelease.older,rerelease.newer)
  await go('releases')
  await btn('读取当前成片').click()
  await btn('锁定发布清单').click()
  await btn('清单 V2').waitFor()
  await panel.getByText('新剪镜头',{exact:false}).first().waitFor()
  await panel.getByRole('button',{name:'清单 V1'}).click()
  await panel.getByRole('button',{name:/跟拍/}).click()
  assert.equal(await panel.locator('output').textContent(),stamp)
  await snap('screen-versions')
  console.log('PASS 经参考图回证原著具体段落、再次合成生成候选、选择采用后锁定新版、旧清单独立且时间码不变')
  await panel.getByRole('button',{name:/定位画布节点/}).click()
  await page.waitForURL(/productionNode=move/)
  await page.locator('.vue-flow__node[data-id="move"].selected').waitFor()
  assert.equal(generation.length,0)
  assert.deepEqual(errors,[])
  console.log('PASS 隔离浏览器实际改稿、离线模拟图生视频、FFmpeg 本地合成、区间定位、回看、清单追加和防改、手机布局、跳转画布')
}catch(e){
  console.error((await page?.locator('body').innerText())?.slice(-1000))
  throw e
}finally{
  await browser?.close()
  await vite?.close()
  await rm(dir,{recursive:true,force:true})
}
