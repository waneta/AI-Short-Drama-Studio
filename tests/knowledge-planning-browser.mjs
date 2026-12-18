import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {createRequire} from 'node:module'
import {createServer} from 'vite'

const {chromium}=createRequire(import.meta.url)(process.env.JULIU_PLAYWRIGHT_PATH || 'playwright')
const dir=await mkdtemp(path.join(os.tmpdir(),'mesa-kb-planning-ui-'))
Object.assign(process.env,{JULIU_EXECUTOR_DISABLED:'1',JULIU_WORKSPACE_DIR:path.join(dir,'workspaces'),JULIU_AGENT_DATA_DIR:path.join(dir,'agent')})
let vite,browser,page
try {
  vite=await createServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(dir,'cache'),
    optimizeDeps:{noDiscovery:true,include:['vue','vue-router','pinia','naive-ui','@vue-flow/core','@vue-flow/background','@vue-flow/controls','@vue-flow/minimap','three']},
    server:{host:'127.0.0.1',port:5397,strictPort:false,watch:{ignored:['**/*']}}})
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
  const setupText=()=>page.evaluate(async()=>{
    const settings=(await import('/src/stores/index.ts')).useSettingsStore()
    settings.config.assistantEngine='api'
    settings.addLlm({name:'本地测试',baseUrl:'http://127.0.0.1:1/v1',model:'fixture-text',models:['fixture-text'],provider:'custom'})
  })
  async function screenshot(s){
    if(!process.env.MESA_KB_SHOTS)return
    await page.locator('.toast').first().waitFor({state:'hidden'})
    await page.locator('.series-kb').screenshot({path:path.join(process.env.MESA_KB_SHOTS,s+'.png')})
  }

  const wid=await page.evaluate(async()=>{
    const api=await import('/src/services/knowledge/api.ts')
    const book=await api.createWork('渡灯')
    const info=await api.importBook(book.id,'渡灯.txt','第一章 学艺\n阿澜在青石渡学艺。\n第二章 洪水\n暴雨冲断东栈桥。\n第三章 雾夜\n阿澜看到三盏岸灯。\n第四章 救人\n她救起落水人。')
    const work=await api.getWork(book.id)
    const source=chapter=>({version:info.version,chapter,paragraph:1})
    const at=n=>({source:source(n),time:n,reveal:n,branch:'主线'})
    const entry=(id,kind,name,description,reveal=1,aliases=[])=>({id,kind,name,aliases,description,reveal,source:source(reveal)})
    const event=(id,n,title,description,entityIds,changes=[])=>({id,title,description,entityIds,changes,...at(n)})
    const edge=(id,from,to,label,n=1)=>({id,from,to,label,...at(n)})
    work.entities=[entry('hero','角色','阿澜','渡口学徒',1,['小澜']),entry('teacher','角色','师父','守灯人'),
      entry('ferry','地点','青石渡','东岸渡口'),entry('guest','角色','巡河使','神秘来客',4)]
    work.events=[
      event('light',1,'学艺','阿澜点亮第一盏岸灯。',['hero','ferry'],[{entityId:'hero',key:'造型',value:'学徒短衣'}]),
      event('rain',2,'洪水','暴雨冲断东栈桥。',['ferry'],[{entityId:'ferry',key:'栈桥',value:'东侧断裂'}]),
      event('mist',3,'雾夜','阿澜发现三盏岸灯。',['hero','ferry']),
      event('rescue',4,'救人','阿澜救起落水人。',['hero','guest']),
      {...event('secret',2,'密谈','师父交代了秘密口令。',['teacher']),knownBy:['teacher']},
      {...event('pending',2,'传闻','有人见过神灯。',['hero']),inferred:true}]
    work.relations=[edge('home','hero','ferry','居住'),edge('guide','teacher','hero','教导'),edge('saved','hero','guest','救起',4)]
    await api.saveWork(work)
    return work.id
  })
  const getWork=()=>page.evaluate(async id=>(await import('/src/services/knowledge/api.ts')).getWork(id),wid)
  const mock=async pause=>{
    await setupText()
    await page.evaluate(shouldPause=>{
      window.calls=[]
      window.fakeLLM=async req=>{
        if(!req.skipProjectContext)throw Error('规划不应携带其他项目资料')
        const input=JSON.parse(req.messages[1].content)
        if(/口令|传闻/.test(req.messages[1].content))throw Error('规划中出现限知或待核对事件')
        const arc=!!input.fragments
        window.calls.push(arc?'分集':'大纲')
        if(!arc&&shouldPause)return new Promise((_,reject)=>req.signal.addEventListener('abort',()=>reject(Error('暂停')),{once:true}))
        const data={title:'河岸篇',story:'阿澜学艺后在洪水中救人。',world:'三盏灯同时亮起时，渡口有人遇险。',
          clues:[{text:'三盏岸灯',planted:3,paidOff:4}]}
        if(arc)data.cards=[{end:input.fragments.length,title:'雾夜渡灯',brief:'阿澜循着灯光救起落水人。',
          goal:'找到落水人',conflict:'暴雨冲断东栈桥',climax:'阿澜跃入水中',hook:'来客的身份',reason:'用灯号串起三次转折',seconds:90,shots:12}]
        return {content:JSON.stringify(data)}
      }
    },pause)
  }
  const calls=()=>page.evaluate(()=>window.calls)
  const nav=async name=>{
    await page.locator('.kb-more').click()
    await page.getByRole('dialog').getByRole('button',{name,exact:true}).click()
  }
  const fit=async()=>assert.ok(await page.locator('.series-kb,.kb-content').evaluateAll(
    list=>list.length===2&&list.every(el=>el.scrollWidth<=el.clientWidth+2)),'手机页超宽')
  await mock(true)
  await button('全剧知识库').click()
  await nav('改编规划')
  await page.getByText(/3 章有正文 · 3 章可供 AI 规划 · 3 个确认事件/).waitFor()
  await screenshot('改编规划')
  await page.getByLabel('单集目标时长（秒）').fill('25')
  await click('本机试排')
  await byText('本机试排草稿').waitFor()
  assert.deepEqual(await calls(),[])
  assert.equal(await page.locator('.planner .kb-item').count(),3)
  await page.getByLabel('集名',{exact:true}).fill('第一盏岸灯')
  await page.getByLabel('结尾悬念').fill('岸边隐约传来雷声。')
  await click('后移')
  await click('前移')
  await screenshot('分集卡草稿')
  assert.equal((await getWork()).episodes.length,0)
  await click('采用分集草稿')
  await click('确认追加')
  await click('去分集与画布')
  await click('新建项目并关联')
  await byText('打开画布 ↗').waitFor()
  const before=await getWork()
  assert.equal(before.episodes.length,3)
  assert.equal(before.episodes[0].title,'第一盏岸灯')
  assert.equal(before.episodes[0].plan.hook,'岸边隐约传来雷声。')
  assert.ok(before.episodes[0].projectId)
  console.log('PASS local preview, reorder, adopt, link canvas')
  await nav('改编规划')
  await click('从全书规划')
  await page.getByLabel('单集目标时长（秒）').fill('90')
  await click('AI 规划')
  await byText('预计还需 2 次文字模型请求').waitFor()
  await click('取消')
  assert.deepEqual(await calls(),[])
  await click('AI 规划')
  await click('确认开始规划')
  await page.waitForFunction(()=>window.calls.length===2)
  await click('暂停规划')
  await byText('规划已暂停').waitFor()
  assert.deepEqual(await calls(),['分集','大纲'])
  assert.deepEqual(await getWork(),before)
  await page.reload({waitUntil:'networkidle'})
  await mock(false)
  await nav('改编规划')
  await byText('已完成 1 / 2 批').waitFor()
  await click('继续规划')
  await byText('预计还需 1 次文字模型请求').waitFor()
  await click('确认开始规划')
  await byText('AI 规划草稿').waitFor()
  assert.deepEqual(await calls(),['大纲'])
  await page.getByText(/故事大纲 · 1 个篇章 · 1 条伏笔/).click()
  assert.equal(await page.getByLabel('伏笔 1',{exact:true}).inputValue(),'三盏岸灯')
  await screenshot('篇章与伏笔')
  await click('采用分集草稿')
  assert.ok(await button('确认追加').isDisabled())
  await page.getByLabel('更新原有的大纲、篇章和伏笔表，保留原有分集').check()
  await click('确认追加')
  await button('去分集与画布').waitFor()
  const after=await getWork()
  assert.deepEqual(after.episodes.slice(0,3),before.episodes)
  assert.equal(after.episodes[3].plan.arc,'河岸篇')
  assert.equal(after.planning.clues[0].paidOff,4)
  await click('查看已保存大纲')
  await byText('阿澜学艺后在洪水中救人。').waitFor()
  console.log('PASS simulated AI, confirmation, abort, reload, resume, append and preserve existing canvas')
  await nav('关系与状态')
  await byText('造型 · 学徒短衣').waitFor()
  assert.equal(await page.getByLabel('看到哪一集').inputValue(),before.episodes[0].id)
  assert.doesNotMatch(await page.locator('.relations').innerText(),/巡河使|密谈|传闻/)
  await page.getByLabel('用谁的视角看').selectOption('@author')
  await button('定位档案 巡河使').waitFor()
  await screenshot('关系网络')
  await button('定位档案 青石渡').click()
  await click('从「青石渡」追踪间接关系')
  await page.getByLabel('查找另一份档案').fill('师父')
  await page.getByLabel('从前 40 项匹配中选择').selectOption('teacher')
  assert.equal(await page.locator('.network details article').count(),2)
  await click('事件时间轴')
  await page.getByLabel('按什么排序').selectOption('source')
  await byText('密谈').waitFor()
  assert.deepEqual(await page.locator('.rail h4').allTextContents(),['学艺','洪水','密谈','雾夜','救人'])
  await screenshot('事件时间轴')
  await page.getByLabel('查找剧情').fill('东侧断裂')
  await click('查看此时的状态')
  await byText('栈桥 · 东侧断裂').waitFor()
  assert.equal(await button('定位档案 青石渡').getAttribute('aria-pressed'),'true')
  await page.getByLabel('用谁的视角看').selectOption('')
  await click('事件时间轴')
  assert.deepEqual(await page.locator('.rail h4').allTextContents(),['学艺','洪水'])
  await page.setViewportSize({width:375,height:850})
  await fit()
  await click('关系网络')
  await fit()
  await nav('改编规划')
  await button('本机试排').waitFor()
  await fit()
  await screenshot('手机改编规划')
  await click('本机试排')
  await byText('本机试排草稿').waitFor()
  await fit()
  assert.deepEqual(await getWork(),after)
  console.log('PASS SVG graph, indirect path, timeline, state, viewer safety and 375px layout')
  const withAnalysis=await page.evaluate(async id=>{
    const api=await import('/src/services/knowledge/api.ts')
    const info=await api.sourceInfo(id)
    const w=await api.getWork(id)
    const progress={batches:{},summaries:{},chapterHash:{},complete:{}}
    for(const c of info.chapters){
      progress.summaries[c.number]='测试摘要'
      progress.chapterHash[c.number]=c.hash
      progress.complete[c.number]=c.number%2===1
    }
    w.analysis={progress}
    for(let i=1;i<=5;i++){
      const id='lamp'+i
      w.entities.push({id,kind:'道具',name:'岸灯'+i,aliases:[],description:'旧渡口',reveal:1})
      w.relations.push({id:'light'+i,from:'hero',to:id,label:'点亮',branch:'主线',time:1,reveal:1})
    }
    return api.saveWork(w,info.version)
  },wid)
  await page.reload({waitUntil:'networkidle'})
  await nav('关系与状态')
  await page.locator('.map.compact').waitFor()
  const chapter=page.getByLabel('看到哪一章'), viewer=page.getByLabel('用谁的视角看')
  assert.equal(await chapter.inputValue(),'3')
  assert.match(await page.locator('.graph-progress').innerText(),/完整分析 2 章[\s\S]*第三章 雾夜[\s\S]*1 章正文未完成分析/)
  assert.doesNotMatch(await page.locator('.relations').innerText(),/巡河使|密谈|传闻/)
  assert.equal(await button('回到最新').count(),0)
  await viewer.selectOption('teacher')
  await chapter.selectOption('1')
  assert.doesNotMatch(await page.locator('.graph-progress').innerText(),/雾夜/)
  await click('事件时间轴')
  assert.deepEqual(await page.locator('.rail h4').allTextContents(),['学艺'])
  await click('回到最新')
  assert.equal(await viewer.inputValue(),'teacher')
  assert.deepEqual(await page.locator('.rail h4').allTextContents(),['学艺','洪水','密谈','雾夜'])
  await page.getByLabel('看到哪一集').selectOption(before.episodes[0].id)
  assert.equal(await chapter.count(),0)
  await click('回到最新')
  assert.equal(await chapter.inputValue(),'3')
  assert.equal(await viewer.inputValue(),'teacher')
  await click('关系网络')
  await page.locator('.map.compact').waitFor()
  await page.getByRole('button',{name:/以阿澜为中心/}).click()
  assert.equal(await page.locator('.network-node').count(),5)
  await fit()
  assert(await page.locator('.map').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await click('下一组')
  assert.equal(await page.locator('.network-node').count(),4)
  assert.deepEqual(await getWork(),withAnalysis)
  assert.deepEqual(errors,[])
  console.log('PASS latest complete analysis, gaps, manual chapter and episode, viewer retention and narrow graph pagination')

  // Extend only this temporary workspace, after the small timeline fixture.
  const crowded=await page.evaluate(async id=>{
    const api=await import('/src/services/knowledge/api.ts')
    const w=await api.getWork(id)
    const first=w.events.find(e=>e.id==='light')
    for(let i=1;i<=46;i++)w.events.push({...first,id:'beat'+i,title:'渡口片段'+i,
      description:'阿澜举灯走过渡口。'.repeat(30),changes:[],boundary:i%10===0?'转场':undefined})
    w.events.push({...first,id:'hidden',title:'限知事件',knownBy:['teacher'],
      changes:[{entityId:'teacher',key:'口令',value:'渡头晚钟'}]})
    return api.saveWork(w,1)
  },wid)
  await page.reload({waitUntil:'networkidle'})
  await button('分集与画布').click()
  await page.locator('.episodes summary').filter({hasText:'本集事件'}).click()
  const meter=page.getByLabel('剧本固定引用容量')
  const alert=page.locator('.episodes .capacity [role="alert"]')
  const picked=()=>page.locator('.episodes .event-list input:checked').evaluateAll(els=>els.map(e=>e.value))
  assert.deepEqual(await picked(),['light'])
  await button('勾选可见事件').click()
  await alert.waitFor()
  const all=await picked()
  assert.equal(all.length,47)
  assert(!all.includes('hidden'))
  assert(await meter.evaluate(el=>el.value===el.max))
  assert(await page.locator('.episodes .batches button').count()>1)
  await fit()
  await screenshot('剧本容量与拆分建议')
  await button('只选第 1 组').click()
  await alert.waitFor({state:'hidden'})
  const subset=await picked()
  assert(subset.length>0&&subset.length<all.length)
  assert.deepEqual(subset,all.slice(0,subset.length))
  assert(await meter.evaluate(el=>el.value>0&&el.value<el.max))
  await button('恢复原勾选').click()
  await alert.waitFor()
  assert.deepEqual(await picked(),all)
  assert.deepEqual(await getWork(),crowded)
  assert.deepEqual(errors,[])
  console.log('PASS 47 visible events, capacity warning, select one group and restore selection without saving')
} catch(error) {
  if(page)console.error((await page.locator('body').innerText()).slice(-1200))
  throw error
} finally {
  await browser?.close()
  await vite?.close()
  await rm(dir,{recursive:true,force:true})
}
