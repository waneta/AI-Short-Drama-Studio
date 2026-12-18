/** All mutations target a fresh Vite work directory and a synthetic novel. */
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {createRequire} from 'node:module'
import {createServer} from 'vite'

const {chromium}=createRequire(import.meta.url)(process.env.JULIU_PLAYWRIGHT_PATH || 'playwright')
const dir=await mkdtemp(path.join(os.tmpdir(),'mesa-kb-recycle-ui-'))
Object.assign(process.env,{JULIU_EXECUTOR_DISABLED:'1',JULIU_WORKSPACE_DIR:path.join(dir,'workspaces'),JULIU_AGENT_DATA_DIR:path.join(dir,'agent')})
let vite,browser,page
try {
  vite=await createServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(dir,'cache'),
    optimizeDeps:{noDiscovery:true,include:['vue','vue-router','pinia','naive-ui','@vue-flow/core','@vue-flow/background','@vue-flow/controls','@vue-flow/minimap','three']},
    server:{host:'127.0.0.1',port:5417,strictPort:false,watch:{ignored:['**/*']}}})
  await vite.listen()
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',args:['--no-sandbox','--disable-dev-shm-usage']})
  page=await browser.newPage({viewport:{width:1350,height:940}})
  page.setDefaultTimeout(10000)
  const url=vite.resolvedUrls.local[0]
  await page.route('**/*',route=>route.request().url().startsWith(url)?route.continue():route.abort())
  await page.goto(url,{waitUntil:'networkidle'})
  await vite.waitForRequestsIdle()
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.reload({waitUntil:'networkidle'})
  await page.waitForFunction(()=>document.querySelector('#app')?.__vue_app__)

  const title='渡灯'
  const id=await page.evaluate(async title=>{
    const api=await import('/src/services/knowledge/api.ts')
    if((await api.listWorks()).length || (await api.listTrash()).length)throw Error('测试工作区应为空')
    const w=await api.createWork(title)
    const info=await api.importBook(w.id,'渡灯.txt','第一章 学艺\n阿澜在青石渡学艺。\n第二章 洪水\n暴雨冲断东栈桥。')
    w.entities=[{id:'hero',kind:'角色',name:'阿澜',aliases:[],description:'学徒',reveal:1,source:{version:1,chapter:1,paragraph:1}}]
    w.analysis={progress:{batches:{},summaries:{1:'渡口学艺'},chapterHash:{1:info.chapters[0].hash}}}
    w.episodes=[{id:'ep',projectId:'',title:'断桥',branch:'主线',order:1,reveal:2,time:2,fromChapter:1,chapter:2,sourceVersion:1,eventIds:[],handoff:'',brief:'冒雨过河'}]
    return (await api.saveWork(w)).id
  },title)
  const button=name=>page.getByRole('button',{name,exact:true})
  const modal=page.locator('dialog[open]').last()
  const typed=page.getByLabel('输入作品名确认',{exact:true})
  const welcome=page.locator('.kb-welcome')
  const work=()=>page.evaluate(async id=>(await import('/src/services/knowledge/api.ts')).getWork(id),id)
  const source=()=>page.evaluate(async id=>(await import('/src/services/knowledge/api.ts')).sourceInfo(id),id)
  const trash=()=>page.evaluate(async ()=>(await import('/src/services/knowledge/api.ts')).listTrash())
  async function snap(name) {
    for(const target of [modal,page.locator('.series-kb')]){
      const overflow=await target.evaluate(el=>el.scrollWidth-el.clientWidth)
      assert.ok(overflow<=2,name+' overflow '+overflow)
    }
    if(process.env.MESA_KB_SHOTS){
      await page.locator('.toast').first().waitFor({state:'hidden'})
      await page.screenshot({path:path.join(process.env.MESA_KB_SHOTS,name+'.png')})
    }
  }
  await page.getByRole('tab',{name:'系列作品'}).click()
  await button('作品设定').click()
  await button('删除作品').waitFor()
  assert.equal(await page.getByLabel('作品名称').inputValue(),title)
  await button('取消').click()
  await button('← 项目').click()
  await button('全剧知识库').click()
  await button('分集与画布').click()
  await button('新建项目并关联').click()
  await button('打开画布 ↗').waitFor()
  const before=await work()
  const projectId=before.episodes[0].projectId
  assert.ok(projectId)
  async function canvas(linked) {
    const state=await page.evaluate(async projectId=>{
      const {loadProjectSnapshot}=await import('/src/services/storage/index.ts')
      const {isSeriesProject}=await import('/src/services/knowledge/membership.ts')
      const p=await loadProjectSnapshot(projectId)
      return {script:p?.script?.content,linked:isSeriesProject(projectId)}
    },projectId)
    assert.deepEqual(state,{script:'冒雨过河',linked})
  }
  async function open(action) {
    await button('作品设定').click()
    if(action==='清空知识库')await snap('作品设定')
    await button(action).click()
    await typed.waitFor()
  }
  async function confirm(name) {
    const submit=button(name)
    await typed.fill(title+'续')
    assert.ok(await submit.isDisabled(),name+' should reject a similar name')
    await typed.fill(title)
    await submit.click()
    await typed.waitFor({state:'hidden'})
  }
  async function restore(kind) {
    const entries=await trash()
    assert.equal(entries.length,1)
    assert.equal(entries[0].workId,id)
    assert.equal(entries[0].kind,kind)
    await button('回收站').click()
    await button('恢复').waitFor()
    if(kind==='work')await snap('手机回收站')
    await button('恢复').click()
    await button('确认恢复').click()
    await modal.waitFor({state:'hidden'})
    await button('阅读与分析').click()
    await button('原著管理').waitFor()
    const w=await work()
    assert.deepEqual(w.episodes,before.episodes)
    assert.deepEqual(w.entities,before.entities)
    assert.deepEqual(w.analysis,before.analysis)
    assert.equal((await source()).chapters.length,2)
    assert.deepEqual(await trash(),[])
    await canvas(true)
  }
  await canvas(true)
  await page.evaluate(id=>localStorage.setItem('mesa-series-range:'+id+':1',JSON.stringify({chapter:1,stop:1})),id)
  await open('清空知识库')
  await confirm('确认清空')
  await button('原著管理').waitFor()
  const cleared=await work()
  assert.equal(await page.evaluate(id=>localStorage.getItem('mesa-series-range:'+id+':1'),id),null)
  assert.deepEqual(cleared.entities,[])
  assert.ok(!cleared.analysis?.progress?.summaries?.[1])
  assert.equal(cleared.episodes[0].projectId,projectId)
  assert.equal((await source()).chapters.length,2)
  await restore('clear')

  await open('删除原著')
  await confirm('确认删除原著')
  await button('导入小说 TXT').waitFor()
  assert.equal(await source(),null)
  assert.deepEqual((await work()).entities,before.entities)
  await restore('source')

  const current=await work()
  await open('删除作品')
  await snap('删除作品')
  await typed.fill(title)
  await page.keyboard.press('Escape')
  await typed.waitFor({state:'hidden'})
  if(await modal.isVisible())await page.keyboard.press('Escape')
  await modal.waitFor({state:'hidden'})
  assert.deepEqual(await work(),current)
  assert.deepEqual(await trash(),[])

  await page.setViewportSize({width:375,height:812})
  await open('删除作品')
  await snap('手机删除作品')
  await confirm('确认删除作品')
  await welcome.waitFor()
  await canvas(false)
  await page.reload({waitUntil:'networkidle'})
  await welcome.waitFor()
  assert.equal(await page.getByLabel('切换作品').count(),0)
  assert.ok(!page.url().includes(id))
  await restore('work')

  await open('删除作品')
  await confirm('确认删除作品')
  await welcome.waitFor()
  await button('回收站').click()
  await button('永久删除').click()
  await confirm('确认永久删除')
  await modal.getByText('回收站为空',{exact:true}).waitFor()
  assert.deepEqual(await trash(),[])
  assert.deepEqual(await page.evaluate(async ()=>(await import('/src/services/knowledge/api.ts')).listWorks()),[])
  await canvas(false)
  await button('关闭弹窗').click()
  await button('← 项目').click()
  await page.getByRole('tab',{name:'系列作品'}).click()
  await button('回收站').click()
  await modal.getByText('回收站为空',{exact:true}).waitFor()
  assert.deepEqual(errors,[])
  console.log('PASS 清空知识库、删除原著、整部移入回收站、逐项恢复、名称校验、取消、移除最后一本、刷新、永久删除、独立画布与 375px 布局')
} catch(e) {
  if(page&&!page.isClosed())console.log((await page.locator('body').innerText()).slice(-1200))
  throw e
} finally {
  await browser?.close()
  await vite?.close()
  await rm(dir,{recursive:true,force:true})
}
