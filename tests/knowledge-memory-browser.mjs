import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {createRequire} from 'node:module'
import {createServer} from 'vite'

const {chromium}=createRequire(import.meta.url)(process.env.JULIU_PLAYWRIGHT_PATH || 'playwright')
const dir=await mkdtemp(path.join(os.tmpdir(),'mesa-kb-memory-ui-'))
Object.assign(process.env,{JULIU_EXECUTOR_DISABLED:'1',JULIU_WORKSPACE_DIR:path.join(dir,'workspaces'),JULIU_AGENT_DATA_DIR:path.join(dir,'agent')})
let vite,browser,page
try {
  vite=await createServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(dir,'cache'),
    optimizeDeps:{noDiscovery:true,include:['vue','vue-router','pinia','naive-ui','@vue-flow/core','@vue-flow/background','@vue-flow/controls','@vue-flow/minimap','three']},
    server:{host:'127.0.0.1',port:5524,strictPort:false,watch:{ignored:['**/*']}}})
  await vite.listen()
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',args:['--no-sandbox','--disable-dev-shm-usage']})
  page=await browser.newPage({viewport:{width:1350,height:940}})
  page.setDefaultTimeout(9000)
  const errors=[],generation=[]
  await page.route('**/*',route=>{
    const req=route.request()
    if(!req.url().startsWith(vite.resolvedUrls.local[0]))return route.abort()
    if(/__juliu-(codex|pi-agent|tasks)\/(run|submit)/.test(req.url())){generation.push(req.method());return route.abort()}
    return route.continue()
  })

  await page.goto(vite.resolvedUrls.local[0],{waitUntil:'networkidle'})
  await vite.waitForRequestsIdle()
  page.on('pageerror',e=>{console.log(e.stack);errors.push(e.message)})
  await page.reload({waitUntil:'networkidle'})
  await page.waitForFunction(()=>document.querySelector('#app')?.__vue_app__)
  let cancel=false
  page.on('dialog',d=>cancel?d.dismiss():d.accept())

  const wid=await page.evaluate(async()=>{
    const api=await import('/src/services/knowledge/api.ts')
    const w=await api.createWork('豆包警长')
    w.entities.push({id:'dog',kind:'角色',name:'豆包',aliases:[],description:'宠物狗',time:1,reveal:1},
      {id:'other',kind:'角色',name:'未确认的角色',aliases:[],description:'候选',time:1,reveal:1,inferred:true})
    await api.saveWork(w,0)
    return w.id
  })
  const saved=()=>page.evaluate(async id=>(await (await import('/src/services/knowledge/api.ts')).getWork(id)).memories,wid)
  const main=page.locator('.series-kb .memories')
  const button=name=>page.getByRole('button',{name,exact:true})
  const label=name=>main.getByLabel(name,{exact:true})
  const body=label('记忆内容')
  const edit=async()=>{await button('编辑记忆').click();await body.waitFor()}
  const snap=async(name)=>{
    if(process.env.MESA_KB_SHOTS)await main.screenshot({style:'.safe-update,.notice-banner{display:none!important}',path:path.join(process.env.MESA_KB_SHOTS,name+'.png')})
  }
  const version=async title=>main.getByRole('heading',{name:title,exact:true}).waitFor()
  const text='豆包不会说人话，用耳朵和尾巴表达情绪。'
  await page.evaluate(id=>document.querySelector('#app').__vue_app__.config.globalProperties.$router.push({
    path:'/knowledge',query:{work:id,tab:'memories'}}),wid)
  await button('新建记忆').waitFor()
  assert.equal(await body.count(),0)
  await snap('memory-empty')
  await button('新建记忆').click()
  await body.fill(text)
  await label('来源笔记').fill('第一季设计手记')
  await label('关联档案').selectOption('dog')
  assert.equal(await label('关联档案').locator('option').count(),2)
  await main.locator('summary').filter({hasText:'适用范围'}).click()
  await label('开始时刻').fill('2')
  await label('何时可揭示').fill('3')
  await button('恢复草稿').waitFor()
  await page.reload({waitUntil:'networkidle'})
  await button('作品记忆').click()
  await button('恢复草稿').click()
  assert.equal(await body.inputValue(),text)
  assert.equal(await label('关联档案').inputValue(),'dog')
  assert.equal(await saved(),undefined)
  await button('保存为草稿').click()
  await version('待确认 · V1')
  const first=(await saved())[0]
  assert.equal(first.status,'draft')
  assert.equal(first.evidence,'第一季设计手记')
  assert.equal(first.start,2)
  assert.equal(first.reveal,3)
  assert.equal(first.entityId,'dog')
  assert.equal(await main.getByRole('button',{name:'查看图谱'}).count(),0)
  cancel=true
  await button('确认采用').click()
  assert.deepEqual(await saved(),[first])
  cancel=false
  await button('确认采用').click()
  await version('已采用 · V2')
  await button('查看图谱').click()
  await button('打开这条记忆').waitFor()
  assert.match(await page.locator('.graph-focus').innerText(),/豆包不会说人话/)
  await button('打开这条记忆').click()
  await version('已采用 · V2')
  assert.equal(await body.count(),0)
  assert.equal(await main.locator('.sentence').innerText(),text)
  await snap('memory-read')
  await edit()
  console.log('PASS 无小说创建记忆、本机恢复、关联和来源、确认与取消、跳转图谱及回到对应记忆')
  await body.fill('豆包用耳朵表达情绪。')
  cancel=true
  await button('保存为草稿').click()
  assert.equal((await saved()).length,2)
  cancel=false
  await button('保存为草稿').click()
  await version('待确认 · V3')
  await main.locator('summary').filter({hasText:'版本历史'}).click()
  await main.locator('article').filter({hasText:'V1'}).getByRole('button',{name:'恢复为草稿'}).click()
  await version('待确认 · V4')
  assert.equal(await main.locator('.sentence').innerText(),text)
  await button('确认采用').click()
  await version('已采用 · V5')
  await main.locator('summary').filter({hasText:'版本历史'}).click()
  await button('停用记忆').click()
  await version('已停用 · V6')
  await main.locator('.actions').getByRole('button',{name:'恢复为草稿'}).click()
  await version('待确认 · V7')
  const history=await saved()
  assert.deepEqual(history.map(r=>r.version),[1,2,3,4,5,6,7])
  assert.deepEqual(history.map(r=>r.status),['draft','confirmed','draft','draft','confirmed','archived','draft'])
  assert.deepEqual(history[0],first)
  assert.equal(history[6].text,text)
  assert.equal(new Set(history.map(r=>r.id)).size,1)
  await page.setViewportSize({width:375,height:812})
  await button('新建记忆').click()
  await label('记忆类型').selectOption('idea')
  await body.fill('厨房里突然出现扫地机器人')
  await button('保存为草稿').click()
  await version('待确认 · V1')
  await snap('memory-phone')
  await button('搜索与筛选').click()
  await label('按类型筛选').selectOption('rule')
  await label('按状态筛选').selectOption('draft')
  await label('搜索作品记忆').fill('第一季设计手记')
  assert.equal(await main.locator('.kb-item').count(),1)
  assert.match(await main.locator('.kb-item').innerText(),/V7/)
  await main.locator('.kb-item').click()
  await version('待确认 · V7')
  assert(await page.locator('.series-kb').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  assert.deepEqual(errors,[])
  assert.deepEqual(generation,[])
  console.log('PASS 编辑和取消、历史恢复、重新确认、停用、筛选、375px 宽度，无生成请求')
}catch(e){
  if(page)console.error((await page.locator('body').innerText()).slice(-1300))
  throw e
}finally{
  await browser?.close()
  await vite?.close()
  await rm(dir,{recursive:true,force:true})
}
