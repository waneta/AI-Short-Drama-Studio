import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {createRequire} from 'node:module'
import {createServer} from 'vite'

const {chromium}=createRequire(import.meta.url)(process.env.JULIU_PLAYWRIGHT_PATH || 'playwright')
const dir=await mkdtemp(path.join(os.tmpdir(),'mesa-kb-arc-ui-'))
Object.assign(process.env,{JULIU_EXECUTOR_DISABLED:'1',JULIU_WORKSPACE_DIR:path.join(dir,'workspaces'),JULIU_AGENT_DATA_DIR:path.join(dir,'agent')})
let vite,browser,page
try {
  vite=await createServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(dir,'cache'),
    optimizeDeps:{noDiscovery:true,include:['vue','vue-router','pinia','naive-ui','@vue-flow/core','@vue-flow/background','@vue-flow/controls','@vue-flow/minimap','three']},
    server:{host:'127.0.0.1',port:5823,strictPort:false,watch:{ignored:['**/*']}}})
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
  const question=input('构思想法')
  let cancel=true
  page.on('dialog',d=>cancel?d.dismiss():d.accept())

  const id=await page.evaluate(async()=>{
    window.calls=[]
    window.fakeLLM=req=>{
      window.calls.push(JSON.parse(req.messages[1].content))
      return {content:'这两处能形成呼应。'}
    }
    const kb=await import('/src/services/knowledge/api.ts')
    const w=await kb.createWork('桥上遇故人')
    const info=await kb.importBook(w.id,'故事.txt','第一章 相遇\n河边捡到手帕。\n第二章 追赶\n清溪桥上追赶失主。\n第三章 重逢\n手帕物归原主。\n第四章 未整理\n此章尚未整理。',0)
    w.entities=[{id:'p',name:'小北',description:'',kind:'角色',aliases:[],reveal:1},
      {id:'pond',name:'清溪',kind:'地点',description:'',aliases:[],reveal:1}]
    w.events=['捡到手帕','追赶失主','物归原主'].map((title,i)=>({id:'e'+(i+1),title,branch:'主线',description:'记录'+(i+1),
      source:{version:1,chapter:i+1,paragraph:1},entityIds:['p','pond'],
      changes:i?[]:[{entityId:'p',key:'目标',value:'找到失主'}],
      ...i?{}:{boundary:'悬念'},causeIds:i===1?['e1']:[],time:i+1,reveal:i+1}))
    w.events.push({...w.events[1],id:'secret',title:'私密想法',knownBy:['p']})
    w.episodes=[1,2,3].map(n=>({id:'ep'+n,title:'作者分集'+n,order:n,projectId:'',sourceVersion:1,fromChapter:n,
      chapter:n,branch:'主线',time:n,reveal:n,brief:'',handoff:'',eventIds:n===2?['e2','secret']:['e'+n]}))
    await kb.saveWork(w,info.version)
    await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push({path:'/knowledge',query:{work:w.id,tab:'atlas'}})
    return w.id
  })
  const report=page.locator('.story-report')
  const tab=i=>report.locator('.tabs button').nth(i).click()
  await btn('全剧报告').click()
  await report.locator('.levels').getByText('章节',{exact:true}).click()
  assert.equal(await report.locator('.pick').count(),3)
  const n=await report.locator('.tabs button').first().innerText()
  await btn('查看待补位置').click()
  assert.equal(await report.locator('.pick').count(),4)
  assert.equal(await report.locator('.tabs button').first().innerText(),n)
  await report.locator('.levels').getByText('范围总览',{exact:true}).click()
  await tab(1)
  assert.match(await report.innerText(),/目标轨迹/)
  await tab(2)
  assert.match(await report.innerText(),/清溪/)
  await tab(3)
  assert.match(await report.innerText(),/捡到手帕 → 追赶失主/)
  await tab(0)
  await btn('＋ 标记剧情').click()
  await btn('伏笔').click()
  await input('剧情标记内容').fill('手帕之谜')
  await btn('确认标记').click()
  await report.locator('.saved').waitFor()
  await tab(4)
  await btn('标记回收').click()
  await input('回收事件').selectOption('e3')
  await btn('确认标记').click()
  await report.locator('.headline').filter({hasText:'已回收'}).waitFor()
  await btn('带着依据构思').click()
  await page.locator('.references summary').click()
  const proof=await page.locator('.references').innerText()
  assert.match(proof,/手帕之谜/)
  assert.match(proof,/物归原主/)
  assert.doesNotMatch(proof,/追赶失主|私密想法/)
  cancel=false
  await question.fill('这个回收合理吗？')
  await btn('和 AI 讨论').click()
  await page.waitForFunction(()=>window.calls.length===1)
  const sent=await page.evaluate(()=>window.calls[0])
  assert.deepEqual(sent.notes.map(n=>n.id),['report:scope','event:e1','event:e3'])
  await btn('从全剧选范围').click()
  await report.locator('.headline').filter({hasText:'已回收'}).waitFor()
  console.log('PASS 作者报告、角色目标、跨章线索、明确因果、伏笔保存和回收，选题证据透传模拟讨论及返回定位')
  await btn('观众预览').click()
  await input('观众看到哪一集').selectOption('ep2')
  await page.setViewportSize({width:375,height:920})
  for(let i=0;i<4;i++){
    await tab(i)
    assert.doesNotMatch(await report.innerHTML(),/手帕之谜|作者分集|核对原文|带着依据构思|物归原主|私密想法/)
    assert.ok(await page.locator('.story-atlas').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  }
  await btn('退出预览，回到作者视角').click()
  await tab(4)
  assert.ok(await page.locator('.story-atlas').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await btn('撤回').click()
  await report.locator('.saved').filter({hasText:'已撤回'}).waitFor()
  const marks=await page.evaluate(async id=>(await (await import('/src/services/knowledge/api.ts')).getWork(id)).storyMarks,id)
  assert.deepEqual(marks.map(m=>m.version),[1,2,3])
  assert.equal(marks[2].retired,true)
  await tab(0)
  await report.getByRole('button',{name:/核对原文/}).first().click()
  assert.match(await page.locator('#kb-focus').innerText(),/捡到手帕/)
  assert.deepEqual(errors,[])
  assert.deepEqual(generation,[])
  console.log('PASS 观众预览公开事件隔离、375px 窄屏、撤回留痕与原文回跳')
}catch(err){
  console.error((await page?.locator('body').innerText())?.slice(-1300))
  throw err
}finally{
  await browser?.close()
  await vite?.close()
  await rm(dir,{recursive:true,force:true})
}
