/** Real Chromium and local SQLite. All fixtures live in a fresh, disposable workspace. */
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {createRequire} from 'node:module'
import {createServer} from 'vite'

const {chromium}=createRequire(import.meta.url)(process.env.JULIU_PLAYWRIGHT_PATH||'playwright')
const dir=await mkdtemp(path.join(os.tmpdir(),'mesa-kb-experience-'))
Object.assign(process.env,{JULIU_EXECUTOR_DISABLED:'1',JULIU_WORKSPACE_DIR:path.join(dir,'works'),JULIU_AGENT_DATA_DIR:path.join(dir,'agent')})
const errors=[],blocked=[]
let vite,browser,page,delay
try{
  vite=await createServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(dir,'cache'),
    optimizeDeps:{noDiscovery:true,include:['vue','vue-router','pinia','naive-ui','@vue-flow/core','@vue-flow/background','@vue-flow/controls','@vue-flow/minimap','three']},
    server:{host:'127.0.0.1',port:5583,strictPort:false,watch:{ignored:['**/*']}}})
  await vite.listen()
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',args:['--no-sandbox','--disable-dev-shm-usage']})
  page=await browser.newPage({viewport:{width:1380,height:990}})
  page.setDefaultTimeout(9500)
  const site=vite.resolvedUrls.local[0]
  const api='/__juliu-workspace/knowledge'
  const payload=req=>req.url().endsWith(api)&&req.method()==='POST'?req.postDataJSON():null
  await page.route('**/*',async route=>{
    const req=route.request()
    if(!req.url().startsWith(site))return route.abort()
    if(req.method()==='POST'&&!req.url().startsWith(site+'__juliu-workspace/')&&
      !['heartbeat','leave'].some(op=>req.url()===site+'__juliu-maintenance/'+op)){
      blocked.push(new URL(req.url()).pathname)
      return route.abort()
    }
    const body=payload(req)
    const gate=delay
    if(gate&&body?.op==='graph'&&body.workId===gate.work&&body.query?.query===gate.keyword){
      const response=await route.fetch()
      await gate.ready
      return route.fulfill({response})
    }
    return route.continue()
  })
  await page.goto(site,{waitUntil:'networkidle'})
  await vite.waitForRequestsIdle()
  page.on('pageerror',e=>errors.push(e.message))
  await page.reload({waitUntil:'networkidle'})
  await page.waitForFunction(()=>document.querySelector('#app')?.__vue_app__)
  const fixture=await page.evaluate(async()=>{
    const api=await import('/src/services/knowledge/api.ts')
    const a=await api.createWork('灯河夜航')
    const person=(id,name,extra={})=>({id,name,aliases:[],description:name+'的已核对简介',kind:'角色',time:1,reveal:1,...extra})
    const event=(id,title,reveal,entityIds,extra={})=>({id,title,reveal,time:10-reveal,entityIds,branch:'主线',
      description:title+'的记录',changes:[],...extra})
    a.entities=[
      person('boat','舟伯'),person('hero','阿澜',{aliases:['小灯芯']}),person('friend','小满'),
      person('guest','青禾'),person('tail','林叔'),person('dock','芦苇渡口',{kind:'地点'}),
      person('guess','未核甲',{inferred:true}),person('reject','未核乙',{rejected:true}),
      person('source','未核丙',{source:{version:1,chapter:1,paragraph:1}}),
      ...Array.from({length:14},(_,i)=>person('token-'+i,'玉牌'+i,{kind:'道具'}))
    ]
    a.events=[
      event('last','星灯归来',5,['hero','friend']),event('journey','星灯启航',1,['hero','dock']),
      event('paper','折纸寄信',3,['hero']),event('food','船家开饭',2,['boat']),
      event('letter','收下回信',4,['hero']),event('no','未核剧情',1,['hero'],{inferred:true}),
      event('removed','未核废案',2,['boat'],{rejected:true}),event('dependent','未核参与者',1,['guess','hero']),
      event('missing','未核缺档案',2,['ghost']),event('old','未核缺原著',3,['source'])
    ]
    const first=await api.saveWork(a,0)
    const b=await api.createWork('雪山远行')
    // Intentionally reuse local IDs and an alias to catch accidental cross-work caches.
    b.entities=[person('hero','阿雪',{aliases:['小灯芯']})]
    b.events=[event('journey','踏雪进山',1,['hero'])]
    const second=await api.saveWork(b,0)
    await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push({
      path:'/knowledge',query:{work:first.id,tab:'overview'}})
    return [first,second].map(w=>({id:w.id,revision:w.revision}))
  })
  const [a,b]=fixture
  const by=(scope,name)=>scope.getByRole('button',{name,exact:true})
  const kb=page.locator('.series-kb'),dock=kb.locator('.work-dock'),story=kb.locator('.story-window')
  const shelf=story.locator('.shelf'),thread=story.locator('.thread'),labels=thread.locator('button.story')
  const headline=name=>thread.getByRole('heading',{name,exact:true}).waitFor()
  const graphTitle=name=>kb.locator('.graph-focus').getByRole('heading',{name,exact:true}).waitFor()
  const finder=kb.locator('.finder'),query=finder.getByLabel('快速查找',{exact:true})
  const hits=finder.locator('.hit strong'),tools=by(finder,'全部工具'),library=by(finder,'查作品资料 · 作者视角')
  const close=by(kb,'关闭弹窗'),work=kb.getByLabel('切换作品',{exact:true})
  const snap=async(el,name)=>{
    if(process.env.MESA_KB_SHOTS)await el.screenshot({path:path.join(process.env.MESA_KB_SHOTS,name+'.png'),
      style:'.notice-banner,.safe-update{display:none!important}'})
  }
  const fits=async el=>assert(await el.evaluate(e=>e.scrollWidth<=e.clientWidth+1),'Unexpected horizontal overflow')
  const ready=async()=>{
    await query.waitFor()
    assert(await query.evaluate(el=>el===document.activeElement),'Finder must focus the search field')
  }
  const openTools=async()=>{
    await page.keyboard.press('Control+k')
    await ready()
    assert.equal(await tools.getAttribute('aria-pressed'),'true')
  }
  const loaded=async()=>finder.locator('.options [role=status]').filter({hasText:/ · \d+ 项/}).waitFor()
  const overview=async()=>{await by(dock,'整剧制作总览').click();await headline('剧情片段')}
  const find=async keyword=>{
    await query.fill(keyword)
    await loaded()
  }
  // Hold the original server response until a different search has completed.
  // This avoids fixed timing assumptions about either debouncing or SQLite.
  async function hold(keyword){
    const latch=Promise.withResolvers()
    delay={work:a.id,keyword,ready:latch.promise,release:latch.resolve}
    const matches=req=>{const r=payload(req);return r?.op==='graph'&&r.workId===a.id&&r.query?.query===keyword}
    const started=page.waitForRequest(matches)
    await query.fill(keyword)
    await started
    return async()=>{
      const received=page.waitForResponse(r=>matches(r.request()))
      delay.release()
      delay=undefined
      await (await received).finished()
      await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))
    }
  }
  await headline('剧情片段')
  const left=await shelf.boundingBox(),right=await thread.boundingBox()
  assert.ok(right.x>=left.x+left.width&&Math.abs(right.y-left.y)<2)
  assert.equal(await shelf.locator('.profile').count(),4)
  assert.match(await shelf.locator('.profile').first().innerText(),/阿澜[\s\S]*4 个事件/)
  assert.doesNotMatch(await story.innerText(),/未核/)
  assert.deepEqual(await labels.allInnerTexts(),['星灯启航','船家开饭','折纸寄信','收下回信'])
  await by(story,'下一组剧情').click()
  assert.deepEqual(await labels.allInnerTexts(),['星灯归来'])
  await by(story,'查看阿澜的剧情').click()
  await headline('阿澜的剧情')
  assert.deepEqual(await labels.allInnerTexts(),['星灯启航','折纸寄信','收下回信','星灯归来'])
  await snap(story,'experience-story')
  await by(story,'查看舟伯的剧情').click()
  assert.deepEqual(await labels.allInnerTexts(),['船家开饭'])
  await by(story,'看全部').click()
  await by(story,'下一组档案').click()
  assert.deepEqual(await shelf.locator('.profile strong').allInnerTexts(),['林叔'])
  await by(story,'查看林叔的剧情').click()
  await thread.getByText('还没有关联的已确认事件。').waitFor()
  await story.locator('.types button').filter({hasText:'地点'}).click()
  await by(story,'查看芦苇渡口的剧情').click()
  assert.deepEqual(await labels.allInnerTexts(),['星灯启航'])
  await labels.first().click()
  await graphTitle('星灯启航')
  await overview()
  await by(story,'查看阿澜的剧情').click()
  await by(story,'看阿澜的关系 ↗').click()
  await graphTitle('阿澜')
  console.log('PASS 总览双栏、按揭示顺序、档案与事件翻页、联动与无事件、排除未核资料、正确打开图谱')
  await openTools()
  assert.equal(await finder.locator('.current').getAttribute('aria-label'),'整剧制作总览')
  await query.press('ArrowUp')
  assert.equal(await finder.locator('.current').getAttribute('aria-label'),'检索测试')
  await query.press('ArrowDown')
  await query.press('ArrowDown')
  assert.equal(await finder.locator('.current').getAttribute('aria-label'),'创作图谱')
  await query.fill('作品记忆')
  await query.press('Enter')
  await kb.locator('.memories').waitFor()
  await openTools()
  await query.press('Escape')
  await finder.waitFor({state:'hidden'})
  await openTools()
  await library.click()
  await loaded()
  assert.match(await finder.innerText(),/展示前 20 项/)
  assert.doesNotMatch(await finder.innerText(),/未核/)
  await find('未核')
  assert.equal(await hits.count(),0)
  await find('小灯芯')
  assert.deepEqual(await hits.allInnerTexts(),['阿澜'])
  await by(finder,'再查两跳内的关联资料 →').click()
  await finder.getByText(/以下是关联线索/).waitFor()
  assert((await hits.allInnerTexts()).includes('小满'))
  assert.doesNotMatch(await finder.innerText(),/未核|踏雪进山/)
  await find('星灯')
  const names=await hits.allInnerTexts()
  assert.deepEqual([...names].sort(),['星灯启航','星灯归来'].sort())
  await query.press('ArrowDown')
  assert.equal(await finder.locator('.hit.current strong').innerText(),names[1])
  await query.press('Enter')
  await graphTitle(names[1])
  console.log('PASS Ctrl K、焦点、上下循环与回车、Esc、工具筛选、别名检索、未核资料过滤、结果上限及资料跳转')
  await overview()
  await by(story,'查找资料').click()
  await ready()
  const releaseOld=await hold('小灯芯')
  await find('舟伯')
  await releaseOld()
  assert.deepEqual(await hits.allInnerTexts(),['舟伯'])
  const releaseWork=await hold('星灯')
  await close.click()
  await work.selectOption(b.id)
  await by(story,'查看阿雪的剧情').waitFor()
  await by(kb,'快速查找工具和资料').click()
  await ready()
  assert.equal(await query.inputValue(),'')
  await find('小灯芯')
  await releaseWork()
  assert.deepEqual(await hits.allInnerTexts(),['阿雪'])
  assert.doesNotMatch(await finder.innerText(),/星灯|阿澜|灯河夜航/)
  await query.press('Enter')
  await graphTitle('阿雪')
  console.log('PASS 旧查询延迟回包、关闭查找换作品、同编号同别名隔离')
  await page.setViewportSize({width:375,height:812})
  await overview()
  await by(story,'查看阿雪的剧情').click()
  await headline('阿雪的剧情')
  const top=await shelf.boundingBox(),bottom=await thread.boundingBox()
  assert.ok(bottom.y>=top.y+top.height-1)
  await fits(kb)
  await fits(story)
  await snap(story,'experience-story-phone')
  await by(dock,'全部工具').click()
  await ready()
  await fits(finder)
  await snap(finder,'experience-tools-phone')
  await library.click()
  await find('踏雪')
  await fits(finder)
  await finder.locator('.hit').click()
  await graphTitle('踏雪进山')
  await fits(kb)
  await page.setViewportSize({width:1380,height:990})
  await by(dock,'核对资料').click()
  const facts=kb.locator('.kb-facts'),reader=facts.locator('.fact-reader')
  await reader.getByText('阿雪的已核对简介',{exact:true}).waitFor()
  assert.equal(await facts.locator('form input,form textarea').count(),0)
  await by(reader,'编辑档案').click()
  const description=facts.getByLabel('基础设定')
  await description.fill('暂时改为城中人')
  page.once('dialog',dialog=>dialog.dismiss())
  await by(facts,'取消编辑').click()
  assert.equal(await description.inputValue(),'暂时改为城中人')
  page.once('dialog',dialog=>dialog.accept())
  await by(facts,'取消编辑').click()
  await reader.getByText('阿雪的已核对简介',{exact:true}).waitFor()
  await by(facts,'＋ 新建档案').click()
  await facts.getByLabel('名称',{exact:true}).fill('试建的角色')
  page.once('dialog',dialog=>dialog.accept())
  await by(facts,'取消编辑').click()
  await reader.getByText('阿雪的已核对简介',{exact:true}).waitFor()
  await by(facts,'事件').click()
  await reader.getByText('踏雪进山',{exact:true}).waitFor()
  await by(reader,'编辑事件').click()
  await by(facts,'取消编辑').click()
  await reader.getByText('踏雪进山',{exact:true}).waitFor()
  const saved=await page.evaluate(async()=>{
    const api=await import('/src/services/knowledge/api.ts')
    return (await api.listWorks()).map(({id,revision})=>({id,revision}))
  })
  assert.deepEqual(saved.sort((a,b)=>a.id.localeCompare(b.id)),fixture.sort((a,b)=>a.id.localeCompare(b.id)))
  assert.deepEqual(errors,[])
  assert.deepEqual(blocked,[])
  console.log('PASS 375px 上下布局、移动工具与资料跳转、作品修订不变、无生成请求')
  console.log('PASS 档案与事件的阅读模式、编辑与放弃、取消新建均不写入')
  await work.selectOption(a.id)
  await headline('剧情片段')
  await by(dock,'核对资料').click()
  await facts.locator('.kb-item').filter({hasText:'青禾'}).click()
  await by(reader,'编辑档案').click()
  await facts.getByText('同名档案的拆分与合并',{exact:true}).click()
  await facts.getByLabel('选择保留的档案').selectOption('tail')
  page.once('dialog',dialog=>dialog.accept())
  await by(facts,'合并到目标').click()
  await reader.getByText('林叔',{exact:true}).waitFor()
  assert.equal(await facts.locator('.kb-item').filter({hasText:'青禾'}).count(),0)
  await by(facts,'撤销上次合并').click()
  await facts.locator('.kb-item').filter({hasText:'青禾'}).waitFor()
  assert.deepEqual(errors,[])
  assert.deepEqual(blocked,[])
  console.log('PASS 合并后直接显示保留档案，撤销可恢复原档案')
}catch(e){
  if(page)console.error((await page.locator('body').innerText()).slice(-1600))
  throw e
}finally{
  delay?.release()
  await browser?.close()
  await vite?.close()
  await rm(dir,{recursive:true,force:true})
}
