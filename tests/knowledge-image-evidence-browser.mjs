import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {createRequire} from 'node:module'
import {createServer} from 'vite'

const {chromium}=createRequire(import.meta.url)(process.env.JULIU_PLAYWRIGHT_PATH || 'playwright')
const dir=await mkdtemp(path.join(os.tmpdir(),'mesa-kb-image-evidence-'))
Object.assign(process.env,{JULIU_EXECUTOR_DISABLED:'1',JULIU_WORKSPACE_DIR:path.join(dir,'workspaces'),JULIU_AGENT_DATA_DIR:path.join(dir,'agent')})
let vite,browser,page
try {
  vite=await createServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(dir,'cache'),
    optimizeDeps:{noDiscovery:true,include:['vue','vue-router','pinia','naive-ui','@vue-flow/core','@vue-flow/background','@vue-flow/controls','@vue-flow/minimap','three']},
    server:{host:'127.0.0.1',port:5567,strictPort:false,watch:{ignored:['**/*']}}})
  await vite.listen()
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',args:['--no-sandbox','--disable-dev-shm-usage']})
  page=await browser.newPage({viewport:{width:1350,height:940}})
  page.setDefaultTimeout(9000)
  const errors=[],generation=[]
  await page.route('**/*',route=>{
    const req=route.request()
    if(!req.url().startsWith(vite.resolvedUrls.local[0]))return route.abort()
    if(/__juliu-(codex|pi-agent|tasks)\/(run|submit)/.test(req.url())){generation.push(req.method());return route.abort()}
    return route.continue()
  })

  // Force only the offline canvas renderer. The runner, request recorder,
  // prompt versions, resource adoption, disk readback and graph are real.
  await page.route('**/src/services/ai/image.ts*',async route=>{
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
    const {generateFreeformImage}=await import('/src/services/canvas/runner.ts')
    const {listProjects}=await import('/src/services/storage/index.ts')
    const {useProjectStore,useAssetsStore}=await import('/src/stores/index.ts')
    const store=useProjectStore()
    const p=store.create('徽章试拍')
    p.script={id:'script',content:'远处传来脚步声。',playReady:true,style:'cinematic'}
    p.shots=[{id:'other',index:1,sourceExcerpt:'叶子想起蓝色徽章。',title:'回忆',duration:2,status:'draft'}]
    p.canvas={nodes:[{id:'frame',type:'imageGen',position:{x:0,y:0},status:'idle',data:{label:'特写',prompt:'徽章',imageCount:1}}],edges:[],groups:[],viewport:{x:0,y:0,zoom:1}}
    await store.save()
    await useAssetsStore().refresh()
    let w=await api.createWork('蓝徽章')
    w.episodes.push({id:'first',title:'风起',order:1,projectId:p.id,branch:'主线',time:1,reveal:1,fromChapter:0,chapter:0,eventIds:[],brief:'',handoff:''})
    const row={id:'badge',kind:'rule',text:'蓝色徽章',branch:'主线',evidence:'作者笔记不应外传',createdAt:Date.now(),start:0,reveal:0}
    const append=async(version,text,status)=>{
      w=await api.saveWork({...w,memories:[...w.memories||[],{...row,text,status,version}]},0)
    }
    await append(1,row.text,'draft')
    await append(2,row.text,'confirmed')
    const packet=buildPacket(p,'frame',w,{})
    const original='徽章',result='蓝色徽章特写'
    await adoptEdit({nodeId:'frame',projectId:p.id,result,original,beforeKey:draftKey(p,'frame'),
      evidence:formatPacket(packet),instruction:'调整颜色',range:[0,2]},packet,new AbortController().signal)
    const a=await generateFreeformImage('frame')
    const b=await generateFreeformImage('frame')
    store.setCanvasNodePrompt('frame','手工改为黄色')
    await store.save()
    const manual=await generateFreeformImage('frame')
    await append(3,'红色徽章','draft')
    await append(4,'红色徽章','confirmed')
    const trace=productionTrace(w,null,{kind:'memory',id:'badge',key:'memory:badge'},await listProjects(),[w],null)
    return {wid:w.id,trace,ids:[a.id,b.id,manual.id],manual:!!manual.generation?.knowledgeInput}
  })
  assert.equal(report.trace.entries.length,1)
  assert.equal(report.trace.mentions.length,1)
  assert.equal(report.trace.mentions[0].shotId,'other')
  assert.equal(report.manual,false)
  assert.equal(report.trace.outputs.length,2)
  assert.ok(report.trace.outputs.every(o=>o.nodeLabel==='特写'))
  assert.ok(report.trace.outputs.every(o=>o.simulated&&o.memories[0].version===2))
  assert.deepEqual(report.trace.outputs.filter(o=>o.adopted).map(o=>o.assetId),[report.ids[0]])
  assert.doesNotMatch(JSON.stringify(report.trace.outputs),/作者笔记|apiKey|baseUrl|Authorization/)
  assert.equal(generation.length,0)
  assert.deepEqual(errors,[])
  console.log('PASS 隔离浏览器采用蓝色设定、真实图片节点离线模拟三次、磁盘回读、手改不归因、候选和当前采用、第二镜只提及、红色新版反查')
}finally{
  await browser?.close()
  await vite?.close()
  await rm(dir,{recursive:true,force:true})
}
