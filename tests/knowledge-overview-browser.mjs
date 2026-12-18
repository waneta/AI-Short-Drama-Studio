import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {createRequire} from 'node:module'
import {createServer} from 'vite'

const {chromium}=createRequire(import.meta.url)(process.env.JULIU_PLAYWRIGHT_PATH || 'playwright')
const dir=await mkdtemp(path.join(os.tmpdir(),'mesa-kb-overview-ui-'))
Object.assign(process.env,{JULIU_EXECUTOR_DISABLED:'1',JULIU_WORKSPACE_DIR:path.join(dir,'workspaces'),JULIU_AGENT_DATA_DIR:path.join(dir,'agent')})
let vite,browser,page
try {
  vite=await createServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(dir,'cache'),
    optimizeDeps:{noDiscovery:true,include:['vue','vue-router','pinia','naive-ui','@vue-flow/core','@vue-flow/background','@vue-flow/controls','@vue-flow/minimap','three']},
    server:{host:'127.0.0.1',port:5461,strictPort:false,watch:{ignored:['**/*']}}})
  await vite.listen()
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',args:['--no-sandbox','--disable-dev-shm-usage']})
  page=await browser.newPage({viewport:{width:1350,height:940}})
  page.setDefaultTimeout(9000)
  const errors=[],generation=[]
  await page.route('**/*',route=>{
    const req=route.request()
    if(!req.url().startsWith(vite.resolvedUrls.local[0]))return route.abort()
    if(req.url().includes('/__juliu-codex/')){generation.push(req.method());return route.abort()}
    return route.continue()
  })

  await page.goto(vite.resolvedUrls.local[0],{waitUntil:'networkidle'})
  await vite.waitForRequestsIdle()
  page.on('pageerror',e=>{console.log(e.stack);errors.push(e.message)})
  await page.reload({waitUntil:'networkidle'})
  await page.waitForFunction(()=>document.querySelector('#app')?.__vue_app__)
  let cancel=false
  page.on('dialog',d=>cancel?d.dismiss():d.accept())
  const byText=s=>page.getByText(s,{exact:true}).first()
  const button=s=>page.getByRole('button',{name:s,exact:true}).first()
  const novel='第一章 拜师\n阿澜初到渡口。\n第二章 暴雨\n船夫登船。\n第三章 西岸\n客人看灯。\n第四章 归来\n渔女回家。'
  const {wid,pid}=await page.evaluate(async text=>{
    const api=await import('/src/services/knowledge/api.ts')
    const store=(await import('/src/stores/index.ts')).useProjectStore()
    const p=await store.createNamed('已有剧本')
    store.setScript({id:'keep',topic:'开场',content:'原剧本保留',createdAt:Date.now(),keywords:[],style:'cinematic',aspectRatio:'16:9',shotDuration:5})
    await store.save()
    await store.refreshList()
    const w=await api.createWork('渡灯')
    const info=await api.importBook(w.id,'渡灯.txt',text)
    const progress={summaries:{1:'初到渡口'},batches:{},complete:{1:true},chapterHash:{1:info.chapters[0].hash}}
    w.analysis={progress}
    for(const chapter of info.chapters){
      const n=chapter.number,title=['拜师','登船','看灯','归来'][n-1]
      const source={chapter:n,paragraph:1,version:1,hashAtSource:chapter.hash}
      const base={time:n,reveal:n,source}
      w.entities.push({...base,id:'p'+n,name:['阿澜','船夫','客人','渔女'][n-1],kind:'角色',description:'渡口人物',aliases:[]})
      w.events.push({...base,id:'ev'+n,title,description:'第'+n+'件事',entityIds:['p'+n],changes:[],branch:'主线'})
      w.episodes.push({id:'ep'+n,projectId:'',order:n,title,chapter:n,fromChapter:n,time:n,reveal:n,branch:'主线',
        brief:'第'+n+'集梗概',sourceVersion:1,handoff:'',eventIds:['ev'+n],
        plan:{sourceVersion:1,season:n<3?'春':'夏',arc:'河岸',seconds:60,shots:12,goal:'渡河',conflict:'风',climax:'雨',hook:'灯',reason:''}})
    }
    w.relations.push({id:'r',from:'p1',to:'p2',label:'遇见',time:2,reveal:2,branch:'主线',source:w.events[1].source})
    await api.saveWork(w,1)
    return {wid:w.id,pid:p.id}
  },novel)
  const loc=s=>page.locator(s), main=loc('.overview')
  const rows=main.locator('article.line'),row=title=>rows.filter({hasText:title})
  const label=s=>page.getByLabel(s,{exact:true})
  const title=label('集名')
  const get=()=>page.evaluate(async id=>(await import('/src/services/knowledge/api.ts')).getWork(id),wid)
  const script=id=>page.evaluate(async id=>(await (await import('/src/services/storage/index.ts')).loadProjectSnapshot(id)).script.content,id)
  const progress=()=>main.locator('progress').evaluateAll(nodes=>nodes.map(n=>[n.value,n.max]))
  const reload=async()=>{await page.reload({waitUntil:'networkidle'});await main.locator('.spot button:enabled').waitFor()}
  const snap=async name=>{
    if(!process.env.MESA_KB_SHOTS)return
    const size=page.viewportSize()
    await page.setViewportSize({...size,height:Math.ceil((await main.boundingBox()).height+550)})
    await main.screenshot({path:path.join(process.env.MESA_KB_SHOTS,name+'.png')})
    await page.setViewportSize(size)
  }
  await page.evaluate(id=>document.querySelector('#app').__vue_app__.config.globalProperties.$router.push({path:'/knowledge',query:{work:id}}),wid)
  await main.locator('.spot button:enabled').waitFor()
  assert.deepEqual(await progress(),[[1,4],[9,9],[4,4],[0,4],[0,4]])
  assert.equal(await rows.count(),4)
  await button('全部工具').click()
  assert.equal(await loc('.finder .toolset button strong span').count(),2)
  await page.keyboard.press('Escape')
  await loc('.finder').waitFor({state:'hidden'})
  assert(await button('整季预览 · 0').isDisabled())
  await button('查看待办 · 4').click()
  await label('筛选分集进度').fill('第3集')
  assert.equal(await rows.count(),1)
  assert.match(await rows.first().innerText(),/看灯/)
  await label('筛选分集进度').fill('')
  await label('总览选择季').selectOption('春')
  assert.equal(await rows.count(),2)
  assert.deepEqual((await progress()).slice(3),[[0,2],[0,2]])
  await button('继续制作 →').click()
  assert.equal(await title.inputValue(),'拜师')
  await page.getByLabel('关联单集画布').selectOption(pid)
  await button('保存分集').click()
  await button('打开画布 ↗').waitFor()
  assert.equal((await get()).episodes[0].projectId,pid)
  assert.equal(await script(pid),'原剧本保留')
  console.log('PASS 真实分母、进度与待办筛选、按季统计、继续制作、已有项目剧本未覆盖')

  await title.fill('渡口初见')
  await button('恢复草稿').waitFor()
  await reload()
  await row('拜师').locator('.identity').click()
  assert.equal(await title.inputValue(),'拜师')
  await button('恢复草稿').click()
  assert.equal(await title.inputValue(),'渡口初见')
  await title.fill('第二份本地草稿')
  await page.waitForFunction(()=>document.querySelectorAll('.local-history option').length>1)
  await label('草稿历史版本').selectOption({index:1})
  await button('恢复草稿').click()
  assert.equal(await title.inputValue(),'渡口初见')
  assert.equal((await get()).episodes[0].title,'拜师')
  const before=await get()
  await page.evaluate(async({wid,text})=>{
    const api=await import('/src/services/knowledge/api.ts')
    await api.importBook(wid,'新版.txt',text,1)
  },{wid,text:novel.replace('船夫登船','船夫下船')})
  await reload()
  assert.match(await row('登船').innerText(),/核对换版或关联资料/)
  assert.doesNotMatch(await row('拜师').innerText(),/核对换版或关联资料/)
  assert.deepEqual((await progress())[1],[6,9])
  await row('拜师').locator('.identity').click()
  await loc('.local-history summary').click()
  assert.equal(await button('恢复草稿').count(),0)
  assert.match(await loc('.local-history pre').innerText(),/渡口初见/)
  assert.equal(await title.inputValue(),'拜师')
  await title.fill('第一集新标题')
  await button('保存分集').click()
  await loc('.episodes .kb-item strong').filter({hasText:'第一集新标题'}).waitFor()
  assert.equal(await button('恢复草稿').count(),0)
  assert.match(await loc('.local-history pre').textContent(),/渡口初见/)
  const after=await get()
  assert.equal(after.episodes[0].title,'第一集新标题')
  assert.equal(after.episodes[0].sourceVersion,2)
  assert.deepEqual(after.episodes.slice(1),before.episodes.slice(1))
  for(const k of ['entities','relations','events'])assert.deepEqual(after[k],before[k])
  console.log('PASS 本地草稿、刷新恢复和版本选择、旧稿只读、无关集可继续保存、换版时临时标记未写回')

  await button('整剧制作总览').click()
  await main.locator('.spot button:enabled').waitFor()
  await button('批量建画布').click()
  assert.deepEqual(await main.locator('.batch input').evaluateAll(xs=>xs.map(x=>x.value)),['ep3','ep4'])
  await button('全选可建集').click()
  const batch=button('创建 2 个画布并填入梗概')
  cancel=true
  await batch.click()
  assert.deepEqual(await get(),after)
  cancel=false
  await batch.click()
  await byText('已创建 2 / 2 集').waitFor()
  await main.locator('.spot button:enabled').waitFor()
  const complete=await get()
  assert.equal(complete.projectIds.length,3)
  assert.equal(new Set(complete.projectIds).size,3)
  assert.deepEqual(complete.episodes.slice(0,2),after.episodes.slice(0,2))
  assert.equal(await script(pid),'原剧本保留')
  for(const e of complete.episodes.slice(2)){
    assert.equal(await script(e.projectId),e.brief)
    assert.match(await row(e.title).innerText(),/确认剧本/)
  }
  assert.equal(await button('批量建画布').count(),0)
  await reload()
  await snap('整剧制作总览')
  await page.setViewportSize({width:375,height:812})
  assert(await loc('.series-kb').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await snap('手机制作总览')
  await reload()
  assert.deepEqual(await get(),complete)
  assert.deepEqual(errors,[])
  assert.deepEqual(generation,[])
  console.log('PASS 取消和批量建画布、跳过已关联及待复核分集、梗概独立保存、刷新和窄屏，无生成请求')
}catch(e){
  if(page)console.error((await page.locator('body').innerText()).slice(-1300))
  throw e
}finally{
  await browser?.close()
  await vite?.close()
  await rm(dir,{recursive:true,force:true})
}
