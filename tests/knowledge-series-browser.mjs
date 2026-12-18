import assert from 'node:assert/strict'
import {mkdtemp,rm,readFile} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {createRequire} from 'node:module'
import {createServer} from 'vite'
import {createServer as localServer} from 'node:http'

const {chromium}=createRequire(import.meta.url)(process.env.JULIU_PLAYWRIGHT_PATH || 'playwright')
const dir=await mkdtemp(path.join(os.tmpdir(),'mesa-kb-ui-'))
Object.assign(process.env,{JULIU_EXECUTOR_DISABLED:'1',JULIU_WORKSPACE_DIR:path.join(dir,'workspaces'),JULIU_AGENT_DATA_DIR:path.join(dir,'agent')})
let vite,browser,fixture,rerankCalls=0
if(!process.env.MESA_KB_EMBED_URL){
  let busy=true
  fixture=localServer(async(req,res)=>{
    let raw=''
    for await(const chunk of req)raw+=chunk
    if(busy){busy=false;res.writeHead(503);res.end();return}
    const {input,documents}=JSON.parse(raw)
    if(req.url==='/rerank'){
      if(++rerankCalls===1){res.writeHead(503);res.end();return}
      res.end(JSON.stringify({results:documents.map((_,index)=>({index,score:index}))}))
      return
    }
    res.end(JSON.stringify({data:input.map((_,index)=>({index,embedding:[1,.25,0]}))}))
  })
  await new Promise(done=>fixture.listen(0,'127.0.0.1',done))
  process.env.MESA_KB_EMBED_URL='http://127.0.0.1:'+fixture.address().port+'/v1/embeddings'
  process.env.MESA_KB_RERANK_URL='http://127.0.0.1:'+fixture.address().port+'/rerank'
}
try {
  vite=await createServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(dir,'cache'),
    optimizeDeps:{entries:['index.html'],include:['vue','vue-router','pinia','naive-ui','@vue-flow/core','@vue-flow/background','@vue-flow/controls','@vue-flow/minimap','three']},
    server:{host:'127.0.0.1',port:5293,strictPort:false,watch:{ignored:['**/*']}}})
  await vite.listen()
  // Warm the isolated Vite cache before Chrome requests the app shell. A
  // cold transform can otherwise load two Vue runtimes during optimization.
  await vite.transformRequest('/src/main.ts')
  await vite.waitForRequestsIdle()
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',args:['--no-sandbox','--disable-dev-shm-usage']})
  const page=await browser.newPage({viewport:{width:1350,height:940}})
  page.setDefaultTimeout(9000)
  const errors=[]

  await page.route('**/src/services/ai/client.ts*',async route=>{
    const res=await route.fetch()
    const body=(await res.text()).replace(/\bconst\s+callLLM\s*=/,'let callLLM =')
    assert.match(body,/let callLLM =/)
    await route.fulfill({response:res,body:body+'\ncallLLM = req => window.fakeLLM(req);',contentType:'application/javascript'})
  })
  page.on('pageerror',e=>{console.log(e.stack);errors.push(e.message)})
  await page.goto(vite.resolvedUrls.local[0],{waitUntil:'networkidle'})
  await vite.waitForRequestsIdle()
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
  const badge=page.locator('.kb-heading')
  async function screenshot(s){
    if(!process.env.MESA_KB_SHOTS)return
    await page.locator('.toast').first().waitFor({state:'hidden'})
    await page.locator('.series-kb').screenshot({path:path.join(process.env.MESA_KB_SHOTS,s+'.png')})
  }
  await page.evaluate(()=>{
    window.calls=0
    window.fakeLLM=async req=>{
      if(!req.skipProjectContext)throw Error('提取请求携带了其他项目')
      window.calls++
      const txt={summary:'学艺，第一盏灯',looseEnd:'暴雨将至',entities:[{name:'阿澜',aliases:['小澜'],kind:'角色',fragment:1,description:'学徒'},{name:'青石渡',aliases:[],kind:'地点',fragment:1,description:'东岸'}],
        events:[{fragment:1,title:'学艺',description:'阿澜点亮第一盏岸灯',names:['阿澜','青石渡'],changes:[{name:'阿澜',key:'造型',value:'学徒短衣'}]}],
        relations:[{fragment:1,from:'阿澜',to:'青石渡',label:'居住'}]}
      return {content:JSON.stringify(txt)}
    }
  })
  await button('全剧知识库').click()
  await page.locator('.kb-welcome').waitFor()
  await screenshot('新建作品')
  await page.getByLabel('作品名称').fill('渡灯')
  await click('创建作品')
  const upload=async (text,replace=false)=>{
    // The hidden input mounts before the reader finishes loading. Follow the
    // user-facing control so we cannot inject a change during initialization.
    if(replace)await button('原著管理').click()
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),
      button(replace?'导入新版 TXT':'导入小说 TXT').click()])
    await chooser.setFiles({name:'渡灯.txt',mimeType:'text/plain',buffer:Buffer.from(text)})
    await page.getByText(/已导入 [0-9]+ 个目录条目/).waitFor()
  }
  const first='第一章 学艺\n阿澜在青石渡学艺。\n第二章 洪水\n暴雨冲断东栈桥。\n第三章 雾夜\n阿澜看到三盏岸灯。\n第四章 救人\n她救起落水人。'
  await upload(first)
  if(process.env.MESA_KB_EMBED_URL) {
    await click('搜索选项')
    await click('开启按剧情搜索')
    if(fixture){
      await page.getByText(/本机搜索服务正忙/).waitFor()
      await click('继续准备')
    }
    await page.getByText(/已开启按剧情搜索 · 4 个片段|搜索准备已暂停/).waitFor({timeout:90000})
    assert.equal(await page.locator('.kb-content [role=alert]').count(),0,await page.locator('.kb-content').innerText())
    await click('搜索选项')
    await byText('已就绪').waitFor()
    await click('完成')
  }
  if(fixture){
    await page.getByLabel('搜索原文').fill('火星探测车')
    await click('搜索')
    await page.getByText(/仅找到语义相近的片段，尚无明确依据/).first().waitFor()
    assert.equal(await page.getByText('仅语义相近',{exact:true}).count(),4)
    assert.equal(rerankCalls,0)
    await screenshot('语义候选')
    await button('按需重排').click()
    await page.getByText(/重排不可用，保留混合排序/).first().waitFor()
    assert.equal(await page.locator('.book article').count(),4)
    await button('按需重排').click()
    await byText('已按本机模型重排').waitFor()
    assert.equal(await page.getByText('仅语义相近',{exact:true}).count(),4)
    assert.equal(rerankCalls,2)
  }
  await page.getByLabel('搜索原文').fill('东栈桥')
  await click('搜索')
  await page.getByText('暴雨冲断东栈桥。',{exact:true}).waitFor()
  await byText('原文含完整关键词').waitFor()
  if(fixture){
    assert.equal(rerankCalls,2)
    await button('按需重排').waitFor()
  }
  await click('回到原文')
  await click('分析这一章')
  await click('取消')
  assert.equal(await page.evaluate(()=>window.calls),0)
  await setupText()
  await click('分析这一章')
  await page.getByText(/可能产生费用/).waitFor()
  await click('确认开始分析')
  await page.getByText(/已保存 1 批/).waitFor()
  await click('继续分析其他章节')
  await click('第二章 洪水 ⌄')
  await page.locator('dialog').getByText('第一章 学艺',{exact:true}).click()
  await page.getByText(/这些章节已经分析过/).waitFor()
  assert(await button('确认开始分析').isDisabled())
  await click('取消')
  assert.equal(await page.evaluate(()=>window.calls),1)
  await screenshot('分析完成')
  await click('开始核对 →')
  const confirm=async()=>{
    await click('核实并采用')
    await page.locator('.kb-facts .fact-reader').waitFor()
  }
  await page.getByText(/对照原文/).first().click()
  await page.locator('.source-box p').filter({hasText:'阿澜在青石渡学艺'}).waitFor()
  await screenshot('核对资料')
  await click('暂不采用')
  await byText('恢复待核实').waitFor()
  await click('恢复待核实')
  await byText('暂不采用').waitFor()
  await confirm()
  await page.getByRole('button',{name:/核对下一项.*青石渡/}).click()
  await confirm()
  await page.getByRole('button',{name:/核对下一项.*学艺/}).click()
  await confirm()
  await page.getByRole('button',{name:/核对下一项.*居住/}).click()
  await confirm()
  await button('全部工具').click()
  await button('关系与状态').click()
  await byText('造型 · 学徒短衣').waitFor()
  await page.getByText('居住 →',{exact:true}).waitFor()
  await screenshot('关系与状态')
  await button('分集与画布').click()
  await click('新建项目并关联')
  await byText('打开画布 ↗').waitFor()
  await screenshot('分集管理')
  await button('全部工具').click()
  await button('全书提纲').click()
  await byText('已确认事件').waitFor()
  await page.getByLabel('提纲关键词').fill('第一盏灯')
  await byText('对应分集').waitFor()
  const downloading=page.waitForEvent('download')
  await click('导出筛选结果 .md')
  const outline=await readFile(await (await downloading).path(),'utf8')
  assert.match(outline,/已确认事件/)
  assert.match(outline,/第 1 集/)
  assert.doesNotMatch(outline,/洪水/)
  await screenshot('全书提纲')
  await page.reload({waitUntil:'networkidle'})
  await badge.getByText(/1 集/).waitFor()
  await button('阅读与分析').click()
  await page.locator('.chapter h3').waitFor()
  await page.locator('.dock-items button[aria-label=阅读与分析]:enabled').waitFor()
  await upload(first.replace('冲断','淹没'),true)
  await click('原著管理')
  await page.getByText('原文 V2 · 当前').waitFor({state:'attached'})
  await button('关闭弹窗').click()
  await button('核对资料').click()
  await page.getByText(/对照原文/).first().click()
  await page.getByRole('button',{name:/查看整章/}).first().click()
  await button('回到最新版').waitFor()
  await page.getByText(/阿澜在青石渡学艺/).first().waitFor()
  await page.setViewportSize({width:375,height:812})
  for(const tab of ['阅读与分析','分集与画布','核对资料','关系与状态','资产定稿','全书提纲']){
    if(!await button(tab).isVisible())await page.locator('.kb-more').click()
    await button(tab).click()
    await page.waitForTimeout(120)
    const overflow=await page.locator('.series-kb').evaluate(el=>el.scrollWidth-el.clientWidth)
    assert.ok(overflow<=2,tab+' overflow '+overflow)
  }
  await button('分集与画布').click()
  await screenshot('手机分集')
  await button('新建作品').click()
  await page.getByLabel('作品名称').fill('多批续跑')
  await click('创建作品')
  await upload('第一章 雨夜\n'+Array.from({length:9},(_,n)=>'段'+n+'灯'.repeat(970)).join('\n'))
  await page.evaluate(()=>{
    window.calls=0
    window.fakeLLM=async req=>{
      window.calls++
      if(window.calls===2)return new Promise((_,reject)=>req.signal.addEventListener('abort',()=>reject(Error('暂停'))))
      return {content:JSON.stringify({summary:'首批',events:[]})}
    }
  })
  await setupText()
  await click('分析这一章')
  await click('确认开始分析')
  await page.waitForFunction(()=>window.calls===2)
  await page.locator('.kb-more').click()
  await button('全书提纲').click()
  await byText('部分提取').waitFor()
  await click('暂停分析')
  await page.getByText(/已暂停，已完成/).waitFor()
  await page.reload({waitUntil:'networkidle'})
  await page.evaluate(()=>{
    window.calls=0
    window.fakeLLM=async()=>{window.calls++;return {content:JSON.stringify({summary:'末批',events:[]})}}
  })
  await setupText()
  await click('继续上次分析')
  await click('确认开始分析')
  await page.getByText(/已保存 1 批，跳过 1/).waitFor()
  assert.equal(await page.evaluate(()=>window.calls),1)
  await page.locator('.kb-more').click()
  await button('全书提纲').click()
  await page.getByText(/首批.*末批/s).last().waitFor()
  await byText('已提取').waitFor()
  // Same shape as the long novel in the user's screenshot, with original synthetic prose.
  await page.setViewportSize({width:1500,height:1090})
  await button('新建作品').click()
  const body=['梅雨初歇','岸灯','夜渡','旧桥','一封家书','隔岸的火光','纸船','等风来','归人','天将明']
  const story='渡灯\n作者简介\n楔子\n多年后，她终于回到了故乡。\n'+Array.from({length:1568},(_,i)=>
    '第'+(i+1)+'章 '+(body[i]||'渡口')+'\n'+(i===0?
      '雨停的时候，渡口只剩最后一条船。\n阿澜抱着一盏蒙了油纸的灯，站在青石阶上。河面白茫茫的，沿岸的屋檐还在滴水。\n“趁天还亮，赶紧回去吧。”船夫把缆绳绕在木桩上。\n阿澜摇摇头。她从怀里掏出一张被雨水打湿的纸条，纸条上只写着一行字。\n今夜，替我点亮东岸的灯。\n那是师父的字迹。\n她抬头望向河对岸。风吹散一小片白雾，露出旧栈桥的一角。':
      '第'+(i+1)+'次渡河，只有一盏灯。')).join('\n')
  await page.locator('.kb-welcome input[type=file]').setInputFiles({name:'渡灯长篇.txt',mimeType:'text/plain',buffer:Buffer.from(story)})
  assert.equal(await page.getByLabel('作品名称').inputValue(),'渡灯长篇')
  await click('创建并导入')
  await page.locator('.chapter h3').filter({hasText:'第1章 梅雨初歇'}).waitFor()
  const wid=new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('work')
  const original=await page.evaluate(async id=>{
    const api=await import('/src/services/knowledge/api.ts')
    const work=await api.getWork(id)
    work.episodes=[{id:'e1',order:1,projectId:'',time:1,chapter:1,fromChapter:1,reveal:1,title:'第 1 集',brief:'',handoff:'',eventIds:[],branch:'主线'}]
    return await api.saveWork(work)
  },wid)
  await page.reload({waitUntil:'networkidle'})
  await badge.getByText(/1 集/).waitFor()
  await button('阅读与分析').click()
  await page.locator('.chapter h3').filter({hasText:'第1章 梅雨初歇'}).waitFor()
  assert.ok((await page.locator('.directory .kb-item').count())<=80)
  assert.doesNotMatch(await page.locator('.series-kb').innerText(),/向量|Reranker|Embedding|4777|混合检索|导入新版/)
  await screenshot('阅读与分析')
  await setupText()
  await click('分析这一章')
  const dialog=page.getByRole('dialog')
  assert.match(await dialog.innerText(),/第1章 梅雨初歇/)
  await click('连续 3 章')
  assert.match(await dialog.innerText(),/第3章 夜渡/)
  await screenshot('确认分析范围')
  await click('自选范围')
  await dialog.getByLabel('从哪章开始').click()
  await dialog.getByLabel('查找章节').fill('999')
  await dialog.locator('.kb-item').click()
  await dialog.getByLabel('从哪章开始').click()
  await dialog.getByLabel('查找章节').fill('1')
  await dialog.locator('.kb-item').click()
  assert.match(await dialog.innerText(),/选中 1 项/)
  await click('取消')
  await page.getByLabel('筛选章节').fill('1000')
  await page.locator('.directory .kb-item').click()
  await page.locator('.chapter h3').filter({hasText:'第1000章'}).waitFor()
  await page.getByLabel('筛选章节').fill('')
  await click('定位当前章')
  await page.locator('.directory .kb-item[aria-pressed=true]').filter({hasText:'第1000章'}).waitFor()
  await button('分集与画布').click()
  await button('改用推荐正文').waitFor()
  await screenshot('范围提醒')
  await button('全部工具').click()
  await button('全书提纲').click()
  await page.getByLabel('提纲关键词').fill('1')
  assert.deepEqual(await page.locator('article h4').allTextContents(),['第1章 梅雨初歇'])
  await button('全部工具').click()
  await button('关系与状态').click()
  await page.getByText(/本集原文截至「卷首资料」/).waitFor()
  await page.getByLabel('看到哪一集').selectOption('')
  assert.equal(await page.getByLabel('看到哪一章').inputValue(),'3')
  await button('分集与画布').click()
  await button('改用推荐正文').click()
  assert.match(await page.locator('.kb-content').innerText(),/第1章 梅雨初歇/)
  const unchanged=await page.evaluate(async id=>(await import('/src/services/knowledge/api.ts')).getWork(id),wid)
  assert.deepEqual(unchanged,original)
  await page.reload({waitUntil:'networkidle'})
  await page.setViewportSize({width:375,height:880})
  await button('阅读与分析').click()
  await button('查看目录').waitFor()
  await screenshot('手机阅读')
  await button('查看目录').click()
  await page.locator('.directory .kb-item').filter({hasText:'楔子'}).click()
  await page.locator('.chapter h3').filter({hasText:'楔子'}).waitFor()
  await page.getByRole('button',{name:/使用指南/}).click()
  await dialog.getByText(/为每一集.*本次引用/).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
  assert.deepEqual(errors,[])
  console.log('PASS 1570 entries, prologue, range safety, draft preservation, mobile guide')
  console.log('PASS home, create, upload, search, extraction, resume, entity, state, graph, episode, persistence, revision, provenance, 375px, outline export, two-batch abort, reload and resume')
} finally {
  fixture?.close()
  await browser?.close()
  await vite?.close()
  await rm(dir,{recursive:true,force:true})
}
