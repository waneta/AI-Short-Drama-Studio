import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {createRequire} from 'node:module'
import {createServer} from 'vite'

const {chromium}=createRequire(import.meta.url)(process.env.JULIU_PLAYWRIGHT_PATH || 'playwright')
const dir=await mkdtemp(path.join(os.tmpdir(),'mesa-kb-context-'))
Object.assign(process.env,{JULIU_EXECUTOR_DISABLED:'1',JULIU_WORKSPACE_DIR:path.join(dir,'workspaces'),JULIU_AGENT_DATA_DIR:path.join(dir,'agent')})
let vite,browser
try {
  vite=await createServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(dir,'cache'),
    optimizeDeps:{entries:['index.html'],include:['vue','vue-router','pinia','naive-ui','@vue-flow/core','@vue-flow/background','@vue-flow/controls','@vue-flow/minimap','three']},
    server:{host:'127.0.0.1',port:5286,strictPort:false,watch:null}})
  await vite.listen()
  // Warm the isolated Vite cache before Chrome requests the app shell. A
  // cold transform can otherwise load two Vue runtimes during optimization.
  await vite.transformRequest('/src/main.ts')
  await vite.waitForRequestsIdle()
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',args:['--no-sandbox','--disable-dev-shm-usage']})
  const page=await browser.newPage({viewport:{width:1350,height:940}})
  page.setDefaultTimeout(9000)
  const errors=[]
  const searchModes=[]
  page.on('request',req=>{
    if(req.method()!=='POST'||!req.url().endsWith('/__juliu-workspace/knowledge'))return
    const body=req.postDataJSON()
    if(body.op==='search')searchModes.push(body.options.mode)
  })
  page.on('pageerror',e=>{console.log(e.stack);errors.push(e.message)})
  await page.route('**/src/services/ai/client.ts*',async route=>{
    const res=await route.fetch()
    const body=(await res.text()).replace(/\bconst\s+callLLM\s*=/,'let callLLM =')
    assert.match(body,/let callLLM =/)
    await route.fulfill({response:res,body:body+'\ncallLLM = req => window.fakeLLM(req);',contentType:'application/javascript'})
  })
  await page.goto(vite.resolvedUrls.local[0],{waitUntil:'networkidle'})
  await vite.waitForRequestsIdle()
  await page.reload({waitUntil:'networkidle'})
  await page.waitForFunction(()=>document.querySelector('#app')?.__vue_app__)
  await page.evaluate(async()=>{
    const store=(await import('/src/stores/index.ts')).useProjectStore()
    const kb=await import('/src/services/knowledge/api.ts')
    const p=store.create('渡灯试拍')
    p.script={id:'s1',content:'阿澜神色平静。她望着渡口。',topic:'渡灯',playReady:true}
    p.playApproved=true
    await store.save()
    const w=await kb.createWork('渡灯')
    w.episodes.push({id:'e1',projectId:p.id,title:'雾夜',order:1,time:2,branch:'主线',reveal:2,chapter:2,fromChapter:1,brief:'岸灯',handoff:'',eventIds:['e']})
    w.entities.push({id:'hero',name:'阿澜',kind:'角色',aliases:[],description:'衣领有蓝纹',reveal:1})
    w.events.push({id:'e',time:2,reveal:2,branch:'主线',title:'湿衣',description:'渡口风急',entityIds:['hero'],changes:[{entityId:'hero',key:'衣服',value:'湿披风'}]})
    await kb.saveWork(w)
    await kb.importBook(w.id,'测试.txt','第一章 学艺\n阿澜站在渡口。\n第二章 断桥\n阿澜看着三盏灯。\n第三章 后来\n阿澜发现渔船真相。')
    window.fixture=[]
    window.fakeLLM=async req=>{
      window.fixture.push(req)
      return {content:'紧张'}
    }
    window.ps=store
    localStorage.setItem('aicut:guide:canvas','done')
    await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/studio')
  })
  const header=page.locator('.kb-header')
  await page.waitForFunction(()=>document.querySelector('.kb-header')?.textContent.includes('本次引用'))
  await header.click()
  const dialog=page.locator('.kb-dialog')
  await dialog.getByText('衣服＝湿披风').waitFor()
  assert(!(await dialog.innerText()).includes('渔船真相'))
  await dialog.locator('.item').filter({hasText:'衣领有蓝纹'}).locator('input').uncheck()
  await dialog.getByText('保存节点引用',{exact:true}).click()
  await dialog.locator('fieldset:not([disabled])').waitFor()
  await dialog.getByRole('button',{name:'关闭引用'}).click()
  await header.click()
  await dialog.getByText('衣服＝湿披风').waitFor()
  assert.equal(await dialog.locator('.item').filter({hasText:'衣领有蓝纹'}).locator('input').isChecked(),false)
  await dialog.getByLabel('原稿',{exact:true}).evaluate(e=>{e.setSelectionRange(4,6);e.dispatchEvent(new Event('select'))})
  await dialog.getByText('仅改选中的 2 字').waitFor()
  await dialog.getByLabel('本次改稿要求').fill('表情更紧张')
  await dialog.getByText('重新检索',{exact:true}).click()
  await dialog.getByText('生成改稿预览').click()
  await dialog.getByText('采用此稿').waitFor()
  assert.equal(await dialog.locator('.diff del').innerText(),'平静')
  assert.equal(await dialog.locator('.diff mark').innerText(),'紧张')
  assert.match(await page.evaluate(()=>window.ps.current.script.content),/平静/)
  const req=await page.evaluate(()=>JSON.stringify(window.fixture[0]))
  assert.match(req,/湿披风/);assert.doesNotMatch(req,/衣领有蓝纹|渔船真相/)
  await dialog.getByText('采用此稿').click()
  await dialog.waitFor({state:'detached'})
  assert.equal(await page.evaluate(()=>window.ps.current.script.content),'阿澜神色紧张。她望着渡口。')
  await header.click()
  await dialog.getByLabel('单独设置此节点').check()
  await dialog.getByLabel('故事时刻').fill('1')
  await dialog.getByLabel('截至目录序号').fill('1')
  await dialog.getByText('重新检索',{exact:true}).click()
  await dialog.getByText('正在准备本镜引用').waitFor({state:'hidden'})
  await dialog.getByText('衣服＝湿披风',{exact:true}).waitFor({state:'hidden'})
  await page.setViewportSize({width:365,height:710})
  assert(await dialog.evaluate(d=>d.scrollWidth <= d.clientWidth+1))
  await dialog.getByRole('button',{name:'关闭引用'}).click()
  await page.setViewportSize({width:1350,height:940})
  await page.evaluate(()=>{
    window.ps.addCanvasNode({id:'untagged',type:'imageGen',data:{prompt:'月色中',label:'夜景'},position:{x:400,y:330},status:'idle'})
  })
  await page.locator('.vue-flow__node[data-id="untagged"]').click({position:{x:65,y:65}})
  await header.click()
  await dialog.locator('.suggestions button').filter({hasText:'阿澜'}).waitFor()
  assert.equal(await dialog.getByRole('button',{name:'阿澜 ×',exact:true}).count(),0)
  assert.doesNotMatch(await dialog.innerText(),/湿披风|渔船真相/)
  await dialog.locator('.suggestions button').filter({hasText:'阿澜'}).click()
  await dialog.getByText('衣服＝湿披风').waitFor()
  assert.match(await dialog.locator('.capacity').innerText(),/10,000/)
  await dialog.getByText('保存节点引用',{exact:true}).click()
  await dialog.locator('fieldset:not([disabled])').waitFor()
  await dialog.getByRole('button',{name:'关闭引用'}).click()
  await header.click()
  await dialog.getByText('衣服＝湿披风').waitFor()
  assert.equal(await dialog.getByRole('button',{name:'阿澜 ×',exact:true}).count(),1)
  await dialog.getByLabel('本次改稿要求').fill('阿澜')
  await dialog.getByText('重新检索',{exact:true}).click()
  const rank=dialog.getByText('按需重排',{exact:true})
  await rank.waitFor()
  assert(searchModes.length>0&&searchModes.every(m=>m==='hybrid'))
  await rank.click()
  await dialog.locator('fieldset:not([disabled])').waitFor()
  assert.equal(searchModes.filter(m=>m==='rerank').length,1)
  await dialog.getByRole('button',{name:'关闭引用'}).click()
  const report=await page.evaluate(async()=>{
    const {retrievePacket}=await import('/src/services/knowledge/context.ts')
    const {previewEdit,adoptEdit}=await import('/src/services/knowledge/edit.ts')
    const {withProductionTask,prepareProductionText}=await import('/src/services/assistant/productionTask.ts')
    const p=window.ps.current
    const nodeId='img1'
    window.ps.addCanvasNode({id:nodeId,type:'imageGen',data:{prompt:'阿澜平静 @1',label:'学徒'},position:{x:20,y:30},status:'idle'})
    const packet=await retrievePacket(p,nodeId)
    const {signal}=new AbortController()
    const preview=()=>previewEdit(packet,'表情更紧张',[0,7],signal)
    window.fakeLLM=async()=>({content:'阿澜紧张 @2'})
    const refError=await preview().then(()=>null,e=>e.message)
    window.fakeLLM=async()=>({content:'阿澜紧张 @1'})
    const item=await preview()
    window.ps.setCanvasNodePrompt(nodeId,'阿澜离开 @1')
    const stale=await adoptEdit(item,packet,signal).then(()=>null,e=>e.message)
    const node=p.canvas.nodes.find(n=>n.id===nodeId)
    const afterStale=node.data.prompt
    await adoptEdit(await preview(),await retrievePacket(p,nodeId),signal)
    const scoped=await withProductionTask({key:'test-image',nodeId,label:'修改预览',summarize:()=>({content:'模拟完成'})},
      signal=>prepareProductionText({messages:[{role:'system',content:'制作要求'},{role:'user',content:'用户修改'}],signal}))
    return {refError,stale,afterStale,adopted:node.data.prompt,
      history:p.promptHistories[nodeId].versions.map(v=>v.text),messages:scoped.messages}
  })
  assert.match(report.refError,/素材引用/)
  assert.match(report.stale,/已被修改/)
  assert.equal(report.afterStale,'阿澜离开 @1')
  assert.equal(report.adopted,'阿澜紧张 @1')
  assert.deepEqual(report.history,['阿澜离开 @1','阿澜紧张 @1'])
  assert.match(report.messages[2].content,/湿披风/)
  assert.equal(report.messages[2].role,'user')
  assert.doesNotMatch(report.messages.filter(m=>m.role==='system').map(m=>m.content).join(''),/湿披风/)
  const changed=await page.evaluate(async()=>{
    const {retrievePacket,projectWork}=await import('/src/services/knowledge/context.ts')
    const {previewEdit,adoptEdit}=await import('/src/services/knowledge/edit.ts')
    const kb=await import('/src/services/knowledge/api.ts')
    const p=window.ps.current, w=await projectWork(p.id)
    const {signal}=new AbortController()
    const packet=await retrievePacket(p,'script','',w,{viewerId:'hero'})
    let count=0
    window.fakeLLM=async req=>{
      if(!count&&/她望着渡口|precedingContext|followingContext/.test(JSON.stringify(req.messages)))throw Error('限知改稿混入相邻正文')
      count++;return {content:'平静'}
    }
    const preview=ref=>previewEdit(ref,'改回平静',[4,6],signal)
    const result=await preview(packet)
    const failure=promise=>promise.then(()=>null,e=>e.message)
    await kb.importBook(w.id,'修订.txt','第一章 重新启程\n阿澜再次站在渡口。')
    const stalePreview=await failure(preview(packet))
    const staleAdopt=await failure(adoptEdit(result,packet,signal))
    const current=await retrievePacket(p,'script','',w)
    const fresh=await preview(current)
    await kb.saveWork({...w,episodes:[]})
    const other=await kb.createWork('另一作品')
    await kb.saveWork({...other,episodes:w.episodes})
    const oldLookup=await failure(retrievePacket(p,'script','',w))
    const wrongPreview=await failure(preview(current))
    const wrongAdopt=await failure(adoptEdit(fresh,current,signal))
    return {count,errors:[stalePreview,staleAdopt,oldLookup,wrongPreview,wrongAdopt],text:p.script.content}
  })
  assert.equal(changed.count,2)
  for(const e of changed.errors)assert.match(e,/已更新/)
  assert.equal(changed.text,'阿澜神色紧张。她望着渡口。')
  assert.deepEqual(errors,[])
  console.log('PASS 作品关联、选区差异、排除、改稿确认、闪回、窄屏、图片引用与历史、跨作品改绑、原著修订、过期改稿、制作任务资料隔离')
} finally {
  await browser?.close()
  await vite?.close()
  await rm(dir,{recursive:true,force:true})
}
