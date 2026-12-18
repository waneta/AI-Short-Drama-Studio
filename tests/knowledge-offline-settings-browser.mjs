import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdtemp,realpath,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {createServer} from 'vite'

const {chromium}=createRequire(import.meta.url)(process.env.JULIU_PLAYWRIGHT_PATH||'playwright')
const dir=await mkdtemp(path.join(tmpdir(),'mesa-offline-browser-'))
Object.assign(process.env,{JULIU_EXECUTOR_DISABLED:'1',JULIU_WORKSPACE_DIR:path.join(dir,'workspace'),
  JULIU_AGENT_DATA_DIR:path.join(dir,'agent')})
let vite,browser
try{
  vite=await createServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(dir,'cache'),
    optimizeDeps:{noDiscovery:true,include:['vue','vue-router','pinia','naive-ui','@vue-flow/core',
      '@vue-flow/background','@vue-flow/controls','@vue-flow/minimap','three']},
    server:{fs:{allow:[process.cwd(),await realpath('node_modules/@ffmpeg')]},host:'127.0.0.1',port:5791,strictPort:false,
      watch:{ignored:['**/*']}}})
  await vite.listen()
  const address=vite.resolvedUrls.local[0]
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',
    args:['--no-sandbox','--disable-dev-shm-usage']})
  const deviceA=await browser.newContext(),deviceB=await browser.newContext()
  let external=0
  for(const device of [deviceA,deviceB])await device.route('**/*',route=>{
    if(route.request().url().startsWith(address))return route.continue()
    external++
    return route.abort()
  })
  const a=await deviceA.newPage(),b=await deviceB.newPage()
  await a.goto(address,{waitUntil:'networkidle'})
  await vite.waitForRequestsIdle()
  await a.reload({waitUntil:'networkidle'})
  await a.waitForFunction(()=>document.querySelector('#app')?.__vue_app__)
  const id=await a.evaluate(async()=>{
    const api=await import('/src/services/knowledge/api.ts')
    return (await api.createWork('个人离线测试')).id
  })
  async function open(page){
    await page.goto(address+'#/knowledge?work='+encodeURIComponent(id)+'&tab=settings')
    await page.reload({waitUntil:'networkidle'})
    await page.getByLabel('作品名称',{exact:true}).waitFor()
  }
  await open(a)
  await open(b)
  const art='全剧通用的美术与制作要求'
  await deviceA.setOffline(true)
  await a.getByLabel('作品名称',{exact:true}).fill('离线设备改名')
  await a.getByLabel(art).fill('离线设备美术')
  await a.getByRole('button',{name:'保留离线草稿'}).click()
  await a.getByText('草稿已保存在本机，七天后过期。重连后可手动对照。').waitFor()
  await b.getByLabel(art).fill('在线设备美术')
  await b.getByRole('button',{name:'保存设定'}).click()
  await b.getByText('作品设定已保存',{exact:true}).waitFor()
  await deviceA.setOffline(false)
  await open(a)
  await a.getByRole('button',{name:'对照当前设定'}).click()
  await a.getByText('美术与制作要求同时发生修改').waitFor()
  await a.getByRole('radio',{name:/当前.*在线设备美术/}).check()
  await a.getByRole('button',{name:'提交离线草稿'}).click()
  await a.getByText('离线设定已保存',{exact:true}).waitFor()
  await open(b)
  assert.equal(await b.getByLabel('作品名称',{exact:true}).inputValue(),'离线设备改名')
  assert.equal(await b.getByLabel(art).inputValue(),'在线设备美术')
  assert.equal(external,0)
  console.log(JSON.stringify({status:'success',offlineBrowserContexts:2,manualConflictResolved:true,
    disjointChangesRetained:true,externalRequests:external}))
}finally{
  await browser?.close()
  await vite?.close()
  await rm(dir,{recursive:true,force:true})
}
