import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {createRequire} from 'node:module'
import {createServer} from 'vite'

const {chromium}=createRequire(import.meta.url)(process.env.JULIU_PLAYWRIGHT_PATH || 'playwright')
const dir=await mkdtemp(path.join(os.tmpdir(),'mesa-kb-review-ui-'))
Object.assign(process.env,{JULIU_EXECUTOR_DISABLED:'1',JULIU_WORKSPACE_DIR:path.join(dir,'workspaces'),JULIU_AGENT_DATA_DIR:path.join(dir,'agent')})
let vite,browser,page
try {
  vite=await createServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(dir,'cache'),
    optimizeDeps:{noDiscovery:true,include:['vue','vue-router','pinia','naive-ui','@vue-flow/core','@vue-flow/background','@vue-flow/controls','@vue-flow/minimap','three']},
    server:{host:'127.0.0.1',port:5488,strictPort:false,watch:{ignored:['**/*']}}})
  await vite.listen()
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',args:['--no-sandbox','--disable-dev-shm-usage']})
  page=await browser.newPage({viewport:{width:1350,height:940}})
  page.setDefaultTimeout(9000)
  const errors=[]

  await page.goto(vite.resolvedUrls.local[0],{waitUntil:'networkidle'})
  await vite.waitForRequestsIdle()
  page.on('pageerror',e=>{console.log(e.stack);errors.push(e.message)})
  await page.reload({waitUntil:'networkidle'})
  await page.waitForFunction(()=>document.querySelector('#app')?.__vue_app__)
  page.on('dialog',d=>d.accept())
  const byText=s=>page.getByText(s,{exact:true}).first()
  const click=async s=>byText(s).click()
  const button=s=>page.getByRole('button',{name:s,exact:true}).first()
  const wid=await page.evaluate(async()=>{
    const api=await import('/src/services/knowledge/api.ts')
    const w=await api.createWork('青石渡')
    const info=await api.importBook(w.id,'渡灯.txt','第一章 学艺\n阿澜在青石渡学艺。')
    const chunk=(await api.readChapter(w.id,1,1))[0]
    const source={chapter:1,paragraph:chunk.paragraph,chunkId:chunk.chunkId,version:1,hashAtSource:info.chapters[0].hash}
    const proposal={time:1,reveal:1,inferred:true,source,aliases:[]}
    w.entities=[
      {...proposal,id:'a',kind:'角色',name:'阿澜',description:'学徒'},
      {...proposal,id:'f',kind:'地点',name:'青石渡',description:'渡口'},
      {...proposal,id:'s',kind:'角色',name:'船夫',aliases:['掌灯人'],description:'化名'}
    ]
    const event={time:1,reveal:1,branch:'主线',entityIds:['a'],changes:[],description:'渡口学艺'}
    w.events=[{...event,id:'first',title:'拜师'},{...event,id:'second',title:'点灯',changes:[{entityId:'a',key:'衣着',value:'学徒短衣'}]},
      {...event,id:'priv',title:'私下授令',knownBy:['a'],causeIds:['first']}]
    return (await api.saveWork(w,1)).id
  })
  await page.evaluate(id=>document.querySelector('#app').__vue_app__.config.globalProperties.$router.push({path:'/knowledge',query:{work:id}}),wid)
  const get=()=>page.evaluate(async id=>(await import('/src/services/knowledge/api.ts')).getWork(id),wid)
  await button('核对资料').click()
  await page.locator('details.batch summary').click()
  await button('可成组核对 2').waitFor()
  await button('需单独核对 1').click()
  assert.equal(await page.locator('.batch input[type=checkbox]').count(),0)
  await button('可成组核对 2').click()
  await button('勾选本页').click()
  await button('核实并采用 2 项').click()
  await byText('还剩 1 项待核实').waitFor()
  const saved=await get()
  assert.deepEqual(saved.entities.map(x=>x.inferred),[false,false,true])
  await button('事件').click()
  await page.locator('.kb-facts .kb-item').filter({hasText:'点灯'}).click()
  await button('编辑事件').click()
  await page.locator('.kb-facts summary').filter({hasText:'关联起因'}).click()
  await page.getByRole('button',{name:/＋ 拜师/}).click()
  await button('恢复草稿').waitFor()
  await page.reload({waitUntil:'networkidle'})
  await button('核对资料').click()
  await button('恢复草稿').click()
  await byText('关联起因 · 1 项').waitFor()
  await button('保存事件').click()
  await button('恢复草稿').waitFor({state:'hidden'})
  assert.deepEqual((await get()).events[1].causeIds,['first'])
  await button('全部工具').click()
  await button('关系与状态').click()
  await click('剧情因果图')
  await page.locator('.path button').filter({hasText:'点灯'}).click()
  await page.locator('.path button').filter({hasText:'拜师'}).waitFor()
  assert.doesNotMatch(await page.locator('.relations').innerText(),/私下授令/)
  await page.setViewportSize({width:375,height:812})
  assert(await page.locator('.series-kb').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await click('成长与变化')
  await byText('衣着 → 学徒短衣').waitFor()
  assert.deepEqual(errors,[])
  console.log('PASS 分组核对、疑点排除、核对草稿刷新恢复、手动关联起因与可见范围、窄屏和成长变化')
}finally{
  await browser?.close()
  await vite?.close()
  await rm(dir,{recursive:true,force:true})
}
