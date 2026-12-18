import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {createRequire} from 'node:module'
import {createServer} from 'vite'

const {chromium}=createRequire(import.meta.url)(process.env.JULIU_PLAYWRIGHT_PATH || 'playwright')
const dir=await mkdtemp(path.join(os.tmpdir(),'mesa-kb-graph-ui-'))
Object.assign(process.env,{JULIU_EXECUTOR_DISABLED:'1',JULIU_WORKSPACE_DIR:path.join(dir,'workspaces'),JULIU_AGENT_DATA_DIR:path.join(dir,'agent')})
let vite,browser,page
try {
  vite=await createServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(dir,'cache'),
    optimizeDeps:{noDiscovery:true,include:['vue','vue-router','pinia','naive-ui','@vue-flow/core','@vue-flow/background','@vue-flow/controls','@vue-flow/minimap','three']},
    server:{host:'127.0.0.1',port:5748,strictPort:false,watch:{ignored:['**/*']}}})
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
  const novel='第一章 夜巡\n豆包在门口巡逻。\n第二章 礼物\n邮差带来一封信。'
  const rule='豆包用耳朵和尾巴表达情绪'
  const wid=await page.evaluate(async({novel,rule})=>{
    const api=await import('/src/services/knowledge/api.ts')
    const w=await api.createWork('豆包警长')
    const info=await api.importBook(w.id,'两章.txt',novel)
    for(const c of info.chapters){
      const n=c.number,chunk=(await api.readChapter(w.id,n,1))[0]
      const base={time:n,reveal:n,source:{chapter:n,version:1,paragraph:1,chunkId:chunk.chunkId,hashAtSource:c.hash}}
      w.entities.push({...base,id:'p'+n,name:n===1?'豆包':'邮差',kind:'角色',aliases:n===1?['小警长']:[],description:n===1?'胆小又爱面子，认真守护家门。':'送信人'})
      const title=n===1?'门口巡逻':'神秘来信'
      w.events.push({...base,id:'e'+n,title,branch:'主线',entityIds:['p'+n],changes:[],causeIds:n===2?['e1']:[],description:'正式剧情'})
      w.episodes.push({id:'ep'+n,order:n,title,projectId:'',branch:'主线',chapter:n,fromChapter:n,sourceVersion:1,handoff:'',
        time:n,reveal:n,brief:'本集任务',eventIds:['e'+n]})
    }
    w.events.push({...w.events[0],id:'hidden',title:'暗号揭晓',knownBy:['p1']})
    w.entities.push({id:'prop',kind:'道具',name:'蓝徽章',reveal:1,aliases:[],description:'巡逻的标记'})
    w.relations.push({id:'r',from:'p1',to:'prop',label:'佩戴',branch:'主线',time:1,reveal:1})
    for(let i=1;i<=23;i++)w.events.push({id:'f'+i,branch:'主线',entityIds:['prop'],time:i,reveal:i,title:'徽章线索 '+i,description:'',changes:[]})
    const base=await api.saveWork(w,1)
    const draft={id:'memory1',kind:'rule',version:1,status:'draft',entityId:'p1',text:rule,evidence:'作者手记',branch:'主线',start:1,reveal:1,createdAt:Date.now()}
    const saved=await api.saveWork({...base,memories:[draft]},1)
    await api.saveWork({...saved,memories:[draft,{...draft,version:2,status:'confirmed'}]},1)
    return w.id
  },{novel,rule})
  const graph=page.locator('.graph-explorer'),results=graph.locator('.graph-results .kb-item')
  const label=name=>graph.getByLabel(name,{exact:true})
  const range=label('图谱查看范围'),viewer=label('图谱角色视角'),filter=label('图谱资料类型'),search=label('搜索图谱')
  const btn=name=>page.getByRole('button',{name,exact:true}).first()
  const focus=title=>graph.locator('.graph-focus').getByRole('heading',{name:title,exact:true}).waitFor()
  const settled=()=>graph.locator('.graph-content[aria-busy="false"]').waitFor()
  const filters=async()=>{
    const picker=btn('筛选与视角')
    if(await picker.getAttribute('aria-expanded')!=='true')await picker.click()
  }
  const inspect=async()=>graph.evaluate(el=>el.innerHTML)
  const open=async()=>{
    await page.goto('about:blank')
    await page.goto(vite.resolvedUrls.local[0]+'#/knowledge?work='+wid+'&tab=graph',{waitUntil:'networkidle'})
    await focus('豆包')
  }
  const snap=async name=>{
    if(!process.env.MESA_KB_SHOTS)return
    const size=page.viewportSize()
    await page.setViewportSize({...size,height:Math.ceil((await graph.boundingBox()).height+600)})
    await graph.screenshot({path:path.join(process.env.MESA_KB_SHOTS,name+'.png')})
    await page.setViewportSize(size)
  }
  await open()
  await btn('围绕此项构思').waitFor()
  await search.fill('小警长')
  await settled()
  assert.equal(await results.count(),1)
  await focus('豆包')
  assert.equal(await graph.locator('.graph-episodes button').count(),2)
  await graph.getByRole('button',{name:'豆包 → 佩戴 → 蓝徽章',exact:true}).waitFor()
  await graph.locator('.graph-map button').filter({hasText:'门口巡逻'}).click()
  await focus('门口巡逻')
  await graph.locator('.graph-map button').filter({hasText:'神秘来信'}).click()
  await focus('神秘来信')
  await btn('返回上一项').click()
  await focus('门口巡逻')
  await btn('返回上一项').click()
  await focus('豆包')
  await graph.locator('.graph-map button').filter({hasText:rule}).click()
  await focus(rule)
  assert.equal(await btn('围绕此项构思').count(),0)
  await btn('打开这条记忆').click()
  await page.locator('.memories').getByText(rule,{exact:true}).first().waitFor()
  await btn('查看图谱').click()
  await focus(rule)
  await graph.locator('.graph-map button').filter({hasText:'豆包'}).click()
  await focus('豆包')
  await snap('graph')
  await btn('放大图谱').click()
  assert.equal(await btn('复位图谱').innerText(),'115%')
  const map=graph.locator('.graph-map'),rect=await map.boundingBox()
  const start=await map.locator('.anchor').boundingBox()
  await page.mouse.move(rect.x+25,rect.y+rect.height/2)
  await page.mouse.down()
  await page.mouse.move(rect.x+85,rect.y+rect.height/2,{steps:4})
  await page.mouse.up()
  assert.ok((await map.locator('.anchor').boundingBox()).x>start.x+40)
  await btn('复位图谱').click()
  assert.equal(await btn('复位图谱').innerText(),'100%')
  await graph.locator('.graph-evidence summary').first().click()
  await graph.locator('.claim-audit summary').first().waitFor()
  await graph.locator('.graph-evidence summary').first().click()
  console.log('PASS 别名、因果与关联分集、沿节点往返、已确认的记忆双向跳转')
  await filters()
  await filter.selectOption('event')
  await settled()
  await btn('浏览资料').click()
  assert.equal(await results.count(),20)
  await btn('下一页').click()
  await settled()
  assert.equal(await results.count(),6)
  await search.fill('蓝徽章')
  await graph.getByText('当前范围内没有匹配资料。').waitFor()
  await filters()
  await filter.selectOption('')
  await focus('蓝徽章')
  await graph.locator('.graph-links summary').click()
  await btn('下页关联').click()
  await settled()
  assert.equal(await graph.locator('.graph-links button.kb-item').count(),4)
  await btn('上一组').click()
  await settled()
  assert.equal(await graph.locator('.graph-map button').count(),5)
  assert.equal(await graph.locator('.graph-links button.kb-item').count(),20)
  await graph.locator('.graph-links summary').click()
  await filters()
  await range.selectOption('ep1')
  await settled()
  assert.doesNotMatch(await inspect(),/暗号揭晓|邮差|神秘来信|尾巴|回看原文|作者手记|围绕此项构思/)
  assert.equal(await viewer.locator('option').count(),2)
  await viewer.selectOption('p1')
  await settled()
  assert.match(await inspect(),/暗号揭晓/)
  assert.doesNotMatch(await inspect(),/邮差|神秘来信|尾巴/)
  await page.setViewportSize({width:375,height:812})
  assert(await page.locator('.series-kb').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  assert(await graph.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await btn('收起筛选').click()
  await snap('graph-phone')
  await filters()
  await viewer.selectOption('')
  await search.fill('暗号')
  await graph.getByText('当前范围内没有匹配资料。').waitFor()
  console.log('PASS 结果及邻居翻页、切换视角隔离秘密与后文、375 像素')
  await page.setViewportSize({width:1350,height:940})
  await filters()
  await range.selectOption('')
  await settled()
  // Delay an author response across a scope switch. An older request must
  // never put the author's private information back onto a restricted view.
  await page.evaluate(()=>{
    const original=window.fetch
    window.fetch=async(url,opt)=>{
      const res=await original(url,opt)
      if(typeof opt?.body==='string'&&opt.body.includes('邮差')){
        window.fetch=original
        await new Promise(resolve=>{window.resumeAuthor=resolve})
      }
      return res
    }
  })
  await search.fill('邮差')
  await page.waitForFunction(()=>!!window.resumeAuthor)
  await filters()
  await range.selectOption('ep1')
  await settled()
  await page.evaluate(async()=>{window.resumeAuthor();await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame)})
  assert.doesNotMatch(await inspect(),/邮差|暗号揭晓|尾巴|神秘来信/)
  await filters()
  await range.selectOption('')
  await focus('豆包')
  await graph.locator('.graph-map button').filter({hasText:'门口巡逻'}).click()
  await focus('门口巡逻')
  // Reader content can be ready before the optional model status arrives.
  const modelGate=Promise.withResolvers()
  await page.route('**/__juliu-workspace/knowledge',async route=>{
    if(route.request().postDataJSON()?.op==='models')await modelGate.promise
    await route.fallback()
  })
  await btn('回看原文').click()
  await page.locator('#kb-focus').filter({hasText:'豆包在门口巡逻'}).waitFor()
  const returnLink=page.getByRole('button',{name:/返回刚才的图谱/})
  try{assert(await returnLink.isDisabled())}finally{modelGate.resolve()}
  await returnLink.click()
  await focus('门口巡逻')
  await graph.locator('.graph-episodes summary').click()
  await graph.locator('.graph-episodes button').filter({hasText:'神秘来信'}).click()
  assert.equal(await page.getByLabel('集名',{exact:true}).inputValue(),'神秘来信')
  console.log('PASS 延迟作者结果不覆盖受限视角、定位原段、进入第二集')
  await page.evaluate(async({wid,novel})=>{
    const api=await import('/src/services/knowledge/api.ts')
    await api.importBook(wid,'新版.txt',novel.replace('一封信','一件礼物'),1)
  },{wid,novel})
  await open()
  await search.fill('邮差')
  await graph.getByText('当前范围内没有匹配资料。').waitFor()
  await filters()
  await range.selectOption('ep2')
  await graph.getByRole('alert').waitFor()
  assert.match(await graph.getByRole('alert').innerText(),/复核/)
  await filters()
  await range.selectOption('ep1')
  await focus('豆包')
  await page.evaluate(async id=>{
    const api=await import('/src/services/knowledge/api.ts')
    const w=await api.getWork(id)
    // First entry alone has no events. A stale character and a prop have
    // more apparent events than the lead. Neither is a valid initial focus.
    w.entities.unshift({id:'without',name:'尚未出场',kind:'角色',aliases:[],description:'',reveal:1})
    for(let i=0;i<8;i++)w.events.push({...w.events[0],id:'extra'+i,entityIds:['p2']})
    await api.saveWork(w,2)
  },wid)
  await open()
  await focus('豆包')
  assert.equal(await graph.locator('.graph-map button').count(),4)
  console.log('PASS 默认聚焦已采用且有效出场最多的角色，排除过期档案和高频道具')
  const timelineWork=await page.evaluate(async()=>{
    const api=await import('/src/services/knowledge/api.ts')
    const w=await api.createWork('渡灯')
    const chapter=Array.from({length:60},(_,i)=>i===50?'阿澜披上灰斗篷。':i===56?'阿澜换成红斗篷。':'灯火照亮渡口。')
    await api.importBook(w.id,'渡灯.txt',['第一章 雨夜',...chapter].join('\n'))
    w.entities.push({id:'a',name:'阿澜',kind:'角色',description:'渡船人',aliases:[],reveal:1})
    for(const [paragraph,value] of [[51,'灰斗篷'],[57,'红斗篷'],[59,'待确认'],[60,'限知变化']]){
      w.events.push({id:'e'+paragraph,entityIds:['a'],title:'更衣',branch:'主线',time:5,reveal:6,description:'',
        source:{version:1,chapter:1,paragraph},changes:[{entityId:'a',key:'衣着',value}],
        inferred:paragraph===59,knownBy:paragraph===60?['a']:undefined})
    }
    await api.saveWork(w,1)
    return w.id
  })
  await page.goto('about:blank')
  await page.goto(vite.resolvedUrls.local[0]+'#/knowledge?work='+timelineWork+'&tab=graph',{waitUntil:'networkidle'})
  await focus('阿澜')
  await btn('状态变化 · 2 处').click()
  await graph.locator('.claim-timeline button[data-paragraph="51"]').waitFor()
  await btn('全部记录').click()
  await graph.locator('.claim-audit > summary').click()
  await graph.locator('.graph-evidence > summary').click()
  await graph.locator('.graph-evidence > summary').click()
  const audit=graph.locator('.claim-audit')
  await audit.locator('> summary').click()
  await btn('按时刻核对').click()
  const stages=audit.locator('.claim-timeline button[data-chapter="1"]')
  assert.equal(await stages.count(),2)
  assert.equal(await audit.locator('.claim-manual').evaluate(el=>el.open),false)
  const state=()=>audit.locator('article strong').filter({hasText:'衣着'}).innerText()
  for(const [n,expect] of [[51,'灰斗篷'],[57,'红斗篷'],[51,'灰斗篷']]){
    await audit.locator('.claim-timeline button[data-paragraph="'+n+'"]').click()
    assert.equal(await state(),'阿澜 · 衣着 → '+expect)
    assert.equal(await label('核对剧情时刻').inputValue(),'5')
    assert.equal(await label('核对揭示位置').inputValue(),'6')
    assert.equal(await label('核对原文段落').inputValue(),String(n))
  }
  await audit.locator('.claim-manual > summary').click()
  await label('核对原文段落').fill('57')
  assert.equal(await state(),'阿澜 · 衣着 → 红斗篷')
  await label('核对知情范围').selectOption('a')
  assert.equal(await stages.count(),3)
  await audit.locator('.claim-timeline button[data-paragraph="60"]').click()
  assert.equal(await state(),'阿澜 · 衣着 → 限知变化')
  console.log('PASS 角色状态时间线一键切换第 51、57 段，手动调整、知情人和待确认过滤')
  assert.deepEqual(generation,[])
  assert.deepEqual(errors,[])
  console.log('PASS 原著换版后剔除相关档案、拒绝已变更分集、允许未受影响的分集')
}catch(e){
  if(page)console.error((await page.locator('body').innerText()).slice(-1200))
  throw e
}finally{
  await browser?.close()
  await vite?.close()
  await rm(dir,{recursive:true,force:true})
}
