/** Real Chromium and local SQLite. All fixtures live in a fresh, disposable workspace. */
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {createRequire} from 'node:module'
import {createServer} from 'vite'

const {chromium}=createRequire(import.meta.url)(process.env.JULIU_PLAYWRIGHT_PATH||'playwright')
const dir=await mkdtemp(path.join(os.tmpdir(),'mesa-kb-library-'))
Object.assign(process.env,{JULIU_EXECUTOR_DISABLED:'1',JULIU_WORKSPACE_DIR:path.join(dir,'works'),JULIU_AGENT_DATA_DIR:path.join(dir,'agent')})
const errors=[],blocked=[]
let vite,browser,page
try{
  vite=await createServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(dir,'cache'),
    optimizeDeps:{noDiscovery:true,include:['vue','vue-router','pinia','naive-ui','@vue-flow/core','@vue-flow/background','@vue-flow/controls','@vue-flow/minimap','three']},
    server:{host:'127.0.0.1',port:5651,strictPort:false,watch:{ignored:['**/*']}}})
  await vite.listen()
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',args:['--no-sandbox','--disable-dev-shm-usage']})
  page=await browser.newPage({viewport:{width:1380,height:990}})
  page.setDefaultTimeout(9500)
  const site=vite.resolvedUrls.local[0]
  await page.route('**/*',async route=>{
    const req=route.request()
    if(!req.url().startsWith(site))return route.abort()
    if(req.method()==='POST'&&!req.url().startsWith(site+'__juliu-workspace/')&&
      !['heartbeat','leave'].some(op=>req.url()===site+'__juliu-maintenance/'+op)){
      blocked.push(new URL(req.url()).pathname)
      return route.abort()
    }
    return route.continue()
  })
  await page.goto(site,{waitUntil:'networkidle'})
  await vite.waitForRequestsIdle()
  page.on('pageerror',e=>errors.push(e.message))
  await page.reload({waitUntil:'networkidle'})
  await page.waitForFunction(()=>document.querySelector('#app')?.__vue_app__)
  const [a,b]=await page.evaluate(async()=>{
    const api=await import('/src/services/knowledge/api.ts')
    let a=await api.createWork('渡口前传'),b=await api.createWork('渡口续篇')
    for(const [kind,text] of [['preference','暮色中保留背光轮廓'],['rule','渡船只点一盏灯']]){
      for(const status of ['draft','confirmed']){
        const m={id:kind,kind,version:status==='draft'?1:2,createdAt:Date.now(),text,evidence:'不可传播的内部备注',
          branch:'主线',start:1,reveal:1,status}
        a=await api.saveWork({...a,memories:[...a.memories||[],m]},0)
      }
    }
    const ep={id:'ep',order:1,title:'出航',eventIds:[],branch:'主线',time:3,reveal:3,chapter:0,brief:'',projectId:'film'}
    b=await api.saveWork({...b,episodes:[ep]},0)
    return [a.id,b.id]
  })
  const btn=(name,root=page)=>root.getByRole('button',{name,exact:true})
  const open=async id=>{
    await page.evaluate(async work=>{
      const router=document.querySelector('#app').__vue_app__.config.globalProperties.$router
      await router.push('/')
      await router.push({path:'/knowledge',query:{work,tab:'library'}})
    },id)
    await page.locator('.library-view').waitFor()
    await btn('刷新授权').isEnabled()
  }
  const dialog=page.locator('dialog[open]')
  const shot=async name=>{if(process.env.MESA_KB_SHOTS)await page.screenshot({path:path.join(process.env.MESA_KB_SHOTS,name+'.png'),style:'.notice-banner,.safe-update{display:none!important}'})}
  await open(a)
  for(const kind of ['preference','rule']){
    await btn('授权给其他作品').click()
    await dialog.locator('select').first().selectOption(kind)
    if(kind==='rule')await dialog.locator('input:not([type])').fill('灯河')
    await btn('确认授权',dialog).click()
    await dialog.waitFor({state:'hidden'})
  }
  await open(b)
  const item=text=>page.locator('.library-view article').filter({hasText:text}).first()
  const pref=item('暮色中保留背光轮廓'),rule=item('渡船只点一盏灯')
  const decide=async(row,choice,why)=>{
    await btn(choice,row).click()
    await dialog.locator('input').fill(why)
    await btn('保存决定',dialog).click()
    await dialog.waitFor({state:'hidden'})
    await row.getByText(why,{exact:false}).first().waitFor()
  }
  await decide(pref,'拒绝','白天戏暂时不用')
  await decide(rule,'接收此版本','延续已确认的世界规则')
  await decide(pref,'接收此版本','本集新增黄昏场景')
  await shot('library')
  await page.setViewportSize({width:375,height:812})
  await shot('library-phone')
  assert(await page.locator('.library-view').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await page.setViewportSize({width:1380,height:990})
  const prior=await page.evaluate(async()=>{
    const {getStoryContext,formatPacket,budgetPacket}=await import('/src/services/knowledge/context.ts')
    const project={id:'film',subjects:[],props:[],shots:[],scenes:[],script:{content:'泛舟'},canvas:{nodes:[
      {id:'board',type:'shotBoard',data:{}},{id:'pic',type:'shotImage',data:{}},
      {id:'movie',type:'videoGen',data:{duration:7,h3GenMode:'fl2va',firstFrameAssetId:'first',lastFrameAssetId:'last'}},
      {id:'shotv',type:'shotVideo',data:{}}
    ],edges:[]}}
    const formats=[]
    for(const id of ['script','board','pic','movie','shotv']){
      const ctx=await getStoryContext(project,id)
      const auto=formatPacket(ctx)
      ctx.accepted=ctx.rows.filter(r=>r.needsConfirmation).map(r=>r.id)
      formats.push({auto,accepted:formatPacket(ctx),ids:budgetPacket(ctx).payload.map(r=>r.id)})
    }
    const flashback=await getStoryContext(project,'script','',undefined,{time:2})
    return {formats,flashback:formatPacket(flashback)}
  })
  for(const f of prior.formats){
    assert.match(f.auto,/渡船只点一盏灯/)
    assert.doesNotMatch(f.auto,/暮色中保留背光轮廓/)
    assert.match(f.accepted,/暮色中保留背光轮廓/)
    assert.doesNotMatch(f.accepted,/内部备注|渡口前传|世界规则|暂时不用|新增黄昏/)
  }
  assert.match(prior.formats[3].auto,/7 秒 · 首帧已指定 · 尾帧已指定/)
  assert.doesNotMatch(prior.flashback,/渡船只点一盏灯|暮色中保留背光轮廓/)
  await open(a)
  page.once('dialog',d=>d.accept())
  await btn('撤回授权',pref).click()
  await pref.getByText('已撤回').waitFor()
  const result=await page.evaluate(async({b,ids})=>{
    const {verifySharedInputs}=await import('/src/services/knowledge/grantsApi.ts')
    const {getStoryContext}=await import('/src/services/knowledge/context.ts')
    let rejected=false
    try{await verifySharedInputs(b,'film','script',ids)}catch(e){rejected=e.message.includes('授权已变化')}
    const now=await getStoryContext({id:'film',subjects:[],props:[],shots:[],scenes:[]},'script')
    return {rejected,now}
  },{b,ids:prior.formats[0].ids})
  assert(result.rejected)
  assert.doesNotMatch(JSON.stringify(result.now),/暮色中保留背光轮廓/)
  assert.match(JSON.stringify(result.now),/渡船只点一盏灯/)
  await open(b)
  await decide(rule,'停用','下一集改走陆路')
  assert.deepEqual(errors,[])
  assert.deepEqual(blocked,[])
  console.log('PASS 双向授权、拒绝后接收、个人与 IP、5 类任务、预览复核、撤权与停用、375px')
}finally{
  await browser?.close()
  await vite?.close()
  await rm(dir,{recursive:true,force:true})
}
