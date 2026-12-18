import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {createRequire} from 'node:module'
import {createServer} from 'vite'

const {chromium}=createRequire(import.meta.url)(process.env.JULIU_PLAYWRIGHT_PATH || 'playwright')
const dir=await mkdtemp(path.join(os.tmpdir(),'mesa-kb-discussion-ui-'))
Object.assign(process.env,{JULIU_EXECUTOR_DISABLED:'1',JULIU_WORKSPACE_DIR:path.join(dir,'workspaces'),JULIU_AGENT_DATA_DIR:path.join(dir,'agent')})
let vite,browser,page
try {
  vite=await createServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(dir,'cache'),
    optimizeDeps:{noDiscovery:true,include:['vue','vue-router','pinia','naive-ui','@vue-flow/core','@vue-flow/background','@vue-flow/controls','@vue-flow/minimap','three']},
    server:{host:'127.0.0.1',port:5587,strictPort:false,watch:{ignored:['**/*']}}})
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
  const btn=name=>page.getByRole('button',{name,exact:true}).first()
  const input=name=>page.getByLabel(name,{exact:true})
  const question=input('构思想法'),idea='豆包用耳朵和尾巴表达情绪'
  let cancel=true
  page.on('dialog',d=>cancel?d.dismiss():d.accept())
  const init=()=>page.evaluate(idea=>{
    window.calls=[]
    window.fakeLLM=req=>{
      if(!req.skipProjectContext)throw Error('unexpected project')
      window.calls.push(JSON.parse(req.messages[1].content))
      return {content:idea}
    }
  },idea)
  const calls=()=>page.evaluate(()=>window.calls)
  const ask=async q=>{
    await question.fill(q)
    await btn('和 AI 讨论').click()
    await page.waitForFunction(()=>document.querySelector('[aria-label="构思想法"]').value==='')
    return (await calls()).at(-1)
  }
  await init()
  await page.evaluate(()=>document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/knowledge').then(()=>{}))
  await input('作品名称').fill('豆包警长')
  await btn('从灵感开始原创').click()
  const shot=async (element,name)=>{
    if(!process.env.MESA_KB_SHOTS)return
    const viewport=page.viewportSize()
    await page.setViewportSize({...viewport,height:Math.ceil((await element.boundingBox()).height)+580})
    try{
      await page.locator('.series-kb').evaluate(el=>el.scrollTo({top:0,behavior:'instant'}))
      await element.screenshot({path:path.join(process.env.MESA_KB_SHOTS,name+'.png')})
    }finally{await page.setViewportSize(viewport)}
  }
  await question.waitFor()
  await shot(page.locator('.discussion'),'discussion-start')
  const starter=page.locator('.starters button').first()
  const proposal=(await starter.innerText()).trim()
  await starter.click()
  assert.equal(await question.inputValue(),proposal)
  await page.locator('.starters button').nth(1).click()
  assert.notEqual(await question.inputValue(),proposal)
  assert.deepEqual(await calls(),[])
  await question.press('Enter')
  assert.deepEqual(await calls(),[])
  await question.fill('小狗不说人话怎么办')
  assert.ok(await starter.isDisabled())
  await btn('和 AI 讨论').click()
  assert.deepEqual(await calls(),[])
  cancel=false
  assert.deepEqual(await ask('小狗不说人话怎么办'),{work:'豆包警长',question:'小狗不说人话怎么办',notes:[],conversation:[]})
  await shot(page.locator('.discussion'),'discussion-chat')
  await btn('整理为记忆草稿').click()
  assert.equal(await input('记忆内容').inputValue(),idea)
  assert.equal(await input('记忆类型').inputValue(),'idea')
  assert.match(await input('来源笔记').inputValue(),/AI 提案/)
  await input('记忆类型').selectOption('rule')
  await btn('保存为草稿').click()
  await btn('确认采用').click()
  await btn('查看图谱').waitFor()
  await btn('一起构思').click()
  const again=await ask('下一集')
  assert.deepEqual(again.conversation,[])
  assert.equal(again.notes.length,1)
  assert.equal(again.notes[0].value,idea)
  assert.doesNotMatch(JSON.stringify(again),/AI 提案|不说人话/)
  console.log('PASS 无原著新建原创、取消不发请求、讨论转记忆、作者确认、旧版讨论和来源隔离')
  const wid=await page.evaluate(async()=>{
    const kb=await import('/src/services/knowledge/api.ts')
    const w=await kb.getWork((await kb.listWorks())[0].id)
    w.entities=[{id:'p',name:'豆包',description:'胆小的小狗',kind:'角色',aliases:[],reveal:1}]
    w.events=[{id:'e',title:'门口巡逻',description:'认真守护家门',time:1,reveal:1,branch:'主线',changes:[],entityIds:['p']}]
    await kb.saveWork(w,0)
    return w.id
  })
  await page.goto('about:blank')
  await page.goto(vite.resolvedUrls.local[0]+'#/knowledge?work='+wid+'&tab=graph',{waitUntil:'networkidle'})
  await init()
  await btn('围绕此项构思').click()
  const area=page.locator('.discussion')
  await area.locator('.references summary').click()
  await area.getByRole('checkbox',{name:/设定/}).uncheck()
  const r=await ask('写个意外结尾')
  assert.deepEqual(r.notes.map(n=>n.id),['entity:p','event:e'])
  assert.doesNotMatch(JSON.stringify(r),/耳朵|来源笔记/)
  assert.equal((await ask('换一个')).conversation.length,1)
  await area.getByRole('checkbox',{name:/本轮不带上文/}).check()
  assert.deepEqual((await ask('再想想')).conversation,[])
  await shot(area,'discussion-thread')
  await btn('从全剧选范围').click()
  await btn('围绕此范围构思').click()
  const global=await ask('巡逻如何推动故事')
  assert.deepEqual(global.conversation,[])
  assert.equal(global.notes[0].id,'atlas:scope')
  assert.ok(global.notes.some(n=>n.id==='event:e'))
  assert.doesNotMatch(JSON.stringify(global),/耳朵|来源笔记/)
  await area.locator('.references summary').click()
  console.log('PASS 全剧脉络提纲可选送讨论，其他话题上文与记忆未混入')
  await btn('清空讨论').click()
  await area.locator('article').waitFor({state:'detached'})
  await question.fill('怎么用一个无对白的反转，让观众喜欢上这只小狗？')
  await shot(area,'discussion')
  await page.setViewportSize({width:375,height:920})
  assert.ok(await area.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await area.locator('.references summary').click()
  await shot(area,'discussion-phone')
  await btn('记为创意草稿').click()
  assert.match(await input('记忆内容').inputValue(),/无对白/)
  assert.equal((await calls()).length,4)
  await page.setViewportSize({width:1420,height:1024})
  await page.evaluate(async id=>{
    const kb=await import('/src/services/knowledge/api.ts')
    const w=await kb.getWork(id)
    const names=['豆包','阿梨','黑糖','饼干']
    const chapters=['第一章 雨夜来客','第二章 消失的铃铛','第三章 小巷追踪','第四章 清晨的礼物']
    const titles=['窗台上的响动','不速之客','门口的水迹','豆包主动请缨','铃铛不见了','脚印通向后院','一条陌生的围巾','发现第一个线索','沿着小巷出发','转角的黑影','黑糖交还铃铛','一场误会','推开木门','猫咪醒来','豆包的奖章','又一个雨夜']
    const descriptions=['雨声盖过了窗外的抓挠声。豆包竖起一只耳朵，从毯子里探出头，看见一双湿漉漉的爪子。','一只小猫从窗台跳下来，躲到阿梨的书桌下。','豆包追到门口，只看见一串不断变小的水印。','它叼起手电筒，向阿梨摇了摇尾巴。']
    const text=chapters.map((title,i)=>[title,...titles.slice(i*4,i*4+4)].join('\n')).join('\n')
    const info=await kb.importBook(id,'故事.txt',text,0)
    w.entities=names.map((name,i)=>({id:'c'+i,name,kind:'角色',description:'',aliases:[],reveal:1}))
    w.events=titles.map((title,i)=>({id:'step'+i,title,branch:'主线',description:descriptions[i%4],
      source:{version:1,chapter:1+Math.floor(i/4),paragraph:i%4+1},entityIds:['c0','c'+(i%3+1)],changes:[],
      causeIds:i===0||i%2?[]:['step'+(i-2)],time:i+1,reveal:i+1}))
    w.episodes=chapters.map((title,i)=>({id:'episode'+i,title,order:i+1,projectId:'',sourceVersion:1,fromChapter:i+1,
      chapter:i+1,branch:'主线',time:i*4+4,reveal:i*4+4,brief:'',handoff:'',eventIds:titles.slice(i*4,i*4+4).map((_,j)=>'step'+(i*4+j))}))
    await kb.saveWork(w,info.version)
  },wid)
  await page.goto('about:blank')
  await page.goto(vite.resolvedUrls.local[0]+'#/knowledge?work='+wid+'&tab=atlas',{waitUntil:'networkidle'})
  await init()
  const atlas=page.locator('.story-atlas')
  await atlas.locator('.thread .entry').first().waitFor()
  assert.equal(await atlas.locator('.chapter-strip button').count(),4)
  await shot(atlas,'story-atlas')
  await atlas.locator('.chapter-strip button').nth(1).click()
  await atlas.locator('.entry').nth(1).click()
  assert.match(await atlas.locator('.active .entry').innerText(),/脚印通向后院/)
  await btn('在图谱中查看').click()
  await page.locator('.graph-focus h3').filter({hasText:'脚印通向后院'}).first().waitFor()
  await btn('全剧脉络').click()
  assert.match(await atlas.locator('.active .entry').innerText(),/脚印通向后院/)
  await atlas.locator('.switcher button').nth(1).click()
  assert.ok(await atlas.locator('.connection').count()>0)
  await btn('只看这段').click()
  assert.equal(await input('总览范围').inputValue(),'chapters')
  assert.equal(await atlas.locator('.chapter-strip button').count(),1)
  await input('总览范围').selectOption('episode')
  await input('选择分集').selectOption('episode1')
  await btn('围绕此范围构思').click()
  await area.locator('.references summary').click()
  const referenceText=await area.locator('.references').innerText()
  assert.match(referenceText,/脚印通向后院/)
  assert.doesNotMatch(referenceText,/窗台上的响动|猫咪醒来/)
  assert.deepEqual(await calls(),[])
  await btn('从全剧选范围').click()
  await input('总览范围').selectOption('all')
  await page.setViewportSize({width:375,height:900})
  await atlas.locator('.entry').first().waitFor()
  assert.ok(await atlas.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await shot(atlas,'story-atlas-phone')
  console.log('PASS 点选起手问题不发送，章节、事件与图谱往返，阅读位置保留，因果浏览，分集讨论范围及窄屏')
  assert.deepEqual(errors,[])
  assert.deepEqual(generation,[])
  console.log('PASS 图谱选题、邻居与已确认记忆可排除、上文控制、清空、375px、离线记录草稿')
}catch(e){
  if(page)console.error((await page.locator('body').innerText()).slice(-1200))
  throw e
}finally{
  await browser?.close()
  await vite?.close()
  await rm(dir,{recursive:true,force:true})
}
