import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {createRequire} from 'node:module'
import {createServer} from 'vite'

const {chromium}=createRequire(import.meta.url)(process.env.JULIU_PLAYWRIGHT_PATH || 'playwright')
const dir=await mkdtemp(path.join(os.tmpdir(),'mesa-kb-workbench-ui-'))
Object.assign(process.env,{JULIU_EXECUTOR_DISABLED:'1',JULIU_WORKSPACE_DIR:path.join(dir,'workspaces'),JULIU_AGENT_DATA_DIR:path.join(dir,'agent')})
let vite,browser,page
try {
  vite=await createServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(dir,'cache'),
    optimizeDeps:{noDiscovery:true,include:['vue','vue-router','pinia','naive-ui','@vue-flow/core','@vue-flow/background','@vue-flow/controls','@vue-flow/minimap','three']},
    server:{host:'127.0.0.1',port:5399,strictPort:false,watch:{ignored:['**/*']}}})
  await vite.listen()
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',args:['--no-sandbox','--disable-dev-shm-usage']})
  page=await browser.newPage({viewport:{width:1350,height:940}})
  page.setDefaultTimeout(9000)
  const errors=[]

  await page.route('**/src/services/ai/client.ts*',async route=>{
    const res=await route.fetch()
    const body=(await res.text()).replace(/\bconst\s+callLLM\s*=/,'let callLLM =')
    assert.match(body,/let callLLM =/)
    await route.fulfill({response:res,body:body+'\ncallLLM = req => window.fakeLLM(req);',contentType:'application/javascript'})
  })
  await page.goto(vite.resolvedUrls.local[0],{waitUntil:'networkidle'})
  await vite.waitForRequestsIdle()
  page.on('pageerror',e=>{console.log(e.stack);errors.push(e.message)})
  await page.reload({waitUntil:'networkidle'})
  await page.waitForFunction(()=>document.querySelector('#app')?.__vue_app__)
  page.on('dialog',d=>d.accept())
  const byText=s=>page.getByText(s,{exact:true}).first()
  const click=async s=>byText(s).click()
  const button=s=>page.getByRole('button',{name:s,exact:true}).first()
  const nav=async name=>{
    await page.locator('.kb-more').click()
    await page.getByRole('dialog').getByRole('button',{name,exact:true}).click()
  }
  const wid=await page.evaluate(async()=>{
    const api=await import('/src/services/knowledge/api.ts')
    const w=await api.createWork('渡灯')
    await api.importBook(w.id,'渡灯.txt','第一章 学艺\n阿澜在青石渡学艺，也曾走过东栈桥。\n第二章 洪水\n暴雨冲断东栈桥。')
    w.entities=[{id:'hero',kind:'角色',name:'阿澜',aliases:[],description:'学徒',reveal:1,source:{version:1,chapter:1,paragraph:1}}]
    w.events=['短衣','青衫'].map((value,i)=>({id:'ev'+i,entityIds:['hero'],time:2,reveal:2,branch:'主线',title:i?'过河':'出门',description:'清晨的渡口',changes:[{entityId:'hero',key:'服装',value}],source:i?undefined:{chapter:2,version:1,paragraph:1}}))
    w.episodes=[{id:'ep',projectId:'',title:'断桥',branch:'主线',order:1,reveal:2,time:2,fromChapter:1,chapter:2,sourceVersion:1,eventIds:['ev0','ev1'],handoff:'',brief:'冒雨过河'}]
    return (await api.saveWork(w)).id
  })
  const snap=async(name,selector='.series-kb')=>{
    if(process.env.MESA_KB_SHOTS)await page.locator(selector).screenshot({path:path.join(process.env.MESA_KB_SHOTS,name+'.png')})
  }
  await page.getByRole('tab',{name:'系列作品'}).click()
  await page.locator('.shelf summary').filter({hasText:'更多制作工具'}).click()
  await button('制作决定').waitFor()
  await snap('首页系列作品','.shelf')
  await button('制作决定').click()
  await button('裁定此项').click()
  await page.getByLabel('采用的设定').fill('薄棉外套')
  await page.getByLabel('决定理由').fill('沿用已拍版本')
  await button('确认制作决定').click()
  await byText('已采用 薄棉外套').waitFor()
  await snap('制作决定')
  const packet=await page.evaluate(async wid=>{
    const {getWork}=await import('/src/services/knowledge/api.ts')
    const {buildPacket,formatPacket}=await import('/src/services/knowledge/context.ts')
    const w=await getWork(wid)
    const p={id:'',subjects:[],scenes:[],shots:[]}
    return formatPacket(buildPacket(p,'script',w,{},[],'',1))
  },wid)
  assert.match(packet,/服装＝薄棉外套/)
  assert.doesNotMatch(packet,/服装＝青衫|沿用已拍版本/)
  const searches=[]
  page.on('request',req=>{
    if(req.method()!=='POST'||!req.url().endsWith('/__juliu-workspace/knowledge'))return
    const data=req.postDataJSON()
    if(data?.op==='search')searches.push(data.options.mode)
  })
  await nav('检索测试')
  await page.getByLabel('测试关键词或问题').fill('东栈桥')
  await button('开始对比').click()
  await button('按需重排').waitFor()
  assert.deepEqual(searches,['text','hybrid'])
  assert.equal(await page.locator('.methods section').count(),2)
  await page.getByText('原文含完整关键词',{exact:true}).first().waitFor()
  await button('核为依据').click()
  assert.equal(await page.getByText(/已核为依据/).count(),2)
  await snap('检索测试')
  await button('按需重排').click()
  await page.waitForFunction(()=>document.querySelectorAll('.methods section').length===3)
  assert.deepEqual(searches,['text','hybrid','rerank'])
  assert.equal(await page.getByText(/已核为依据/).count(),3)
  await page.getByLabel('结束序号').fill('1')
  assert.equal(await page.locator('.methods section').count(),0)
  await button('开始对比').click()
  await byText('候选不足两条，无需重排').waitFor()
  assert.equal(await page.getByText(/已核为依据/).count(),0)
  assert.equal(await button('按需重排').count(),0)
  assert.deepEqual(searches,['text','hybrid','rerank','text','hybrid'])
  await page.setViewportSize({width:375,height:812})
  for(const label of ['检索测试','制作决定']){
    await nav(label)
    await page.locator(label==='检索测试'?'.search-check':'.decisions').waitFor()
    assert(await page.locator('.series-kb').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  }
  await button('分集与画布').click()
  await button('新建项目并关联').click()
  await button('打开画布 ↗').waitFor()
  await page.evaluate(async wid=>{
    const api=await import('/src/services/knowledge/api.ts')
    const p=(await import('/src/stores/index.ts')).useProjectStore().current
    if(p.script.content!=='冒雨过河')throw Error('分集梗概未写入新画布')
    await api.importBook(wid,'渡灯.txt','第一章 学艺\n阿澜在青石渡学艺，也曾走过东栈桥。\n第二章 洪水\n暴雨淹没东栈桥。',1)
  },wid)
  await page.reload({waitUntil:'networkidle'})
  await button('去复核').click()
  await page.getByText('还剩 1 项待核实').waitFor()
  await page.getByLabel('已核对出处，继续引用旧版').check()
  await button('保存事件').click()
  await page.getByText('还剩 1 项待核实').waitFor({state:'hidden'})
  await button('分集与画布').click()
  await page.getByText(/这集对应的原文已变/).waitFor()
  await button('保存分集').click()
  await page.getByText(/这集对应的原文已变/).waitFor({state:'hidden'})
  assert.deepEqual(errors,[])
  console.log('PASS 系列作品入口、冲突裁定和引用、检索对比、375px、梗概带入、换版只复核受影响事件及分集')
} catch(e) {
  if(page)console.log((await page.locator('body').innerText()).slice(0,840))
  throw e
} finally {await browser?.close();await vite?.close();await rm(dir,{recursive:true,force:true})}
