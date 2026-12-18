/** Offline regression. The independent worker receives only a fake, local text connection. */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {createServer} from 'node:http'
import {createHash} from 'node:crypto'
import {createRequire} from 'node:module'
import {build} from 'esbuild'
import {createServer as viteServer} from 'vite'
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'kb-background-'))
const root=path.join(temp,'tasks'),workspace=path.join(temp,'workspace')
Object.assign(process.env,{JULIU_EXECUTOR_DIR:root,JULIU_WORKSPACE_DIR:workspace,JULIU_AGENT_DATA_DIR:path.join(temp,'agent'),JULIU_EXECUTOR_DISABLED:'0'})
const {chromium}=createRequire(import.meta.url)(process.env.JULIU_PLAYWRIGHT_PATH||'playwright')
let calls=0,release,service,vite,browser,page
const fixture=createServer(async(req,res)=>{
  for await(const _ of req){}
  calls++
  if(calls===1)await new Promise(resolve=>{release=resolve})
  res.writeHead(200,{'Content-Type':'text/event-stream'})
  const chunk=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture',choices:[{index:0,delta,finish_reason}]})+'\n\n')
  chunk({role:'assistant',content:JSON.stringify({summary:'第'+calls+'批摘要',events:[]})})
  chunk({},'stop')
  res.end('data: [DONE]\n\n')
})
const until=async fn=>{
  const stop=Date.now()+90000
  while(Date.now()<stop){
    if(await fn())return
    await new Promise(resolve=>setTimeout(resolve,150))
  }
  throw Error('Timed out waiting for '+fn)
}
const start=async()=>{
  vite=await viteServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(temp,'cache'),
    optimizeDeps:{noDiscovery:true,include:['vue','vue-router','pinia','naive-ui','@vue-flow/core','@vue-flow/background','@vue-flow/controls','@vue-flow/minimap','three']},
    server:{host:'127.0.0.1',port:5495,strictPort:true,watch:{ignored:['**/*']}}})
  await vite.listen()
  page=await browser.newPage()
  page.setDefaultTimeout(16000)
  await page.goto(vite.resolvedUrls.local[0],{waitUntil:'networkidle'})
  await vite.waitForRequestsIdle()
  await page.reload({waitUntil:'networkidle'})
}
const show=async id=>{
  await page.evaluate(async id=>{
    await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push({path:'/knowledge',query:{work:id}})
  },id)
  const read=page.getByRole('button',{name:'阅读与分析',exact:true}).first()
  if(await read.isVisible())await read.click()
}
try{
  // Avoid copying gigabytes of dependencies or writing a marker into node_modules.
  const lock=createHash('sha256').update(await fs.readFile('package-lock.json')).digest('hex').slice(0,24)
  const dependencies=path.join(root,'dependencies',lock,'node_modules')
  await fs.mkdir(dependencies,{recursive:true})
  for(const name of await fs.readdir('node_modules')){
    if(!name.startsWith('.'))await fs.symlink(path.resolve('node_modules',name),path.join(dependencies,name))
  }
  await fs.writeFile(path.join(dependencies,'.complete'),'test')
  process.env.JULIU_EXECUTOR_DEPENDENCIES=path.join(root,'dependencies')
  await fs.symlink(path.resolve('node_modules'),path.join(temp,'node_modules'))
  const outfile=path.join(temp,'server.mjs')
  await build({entryPoints:['scripts/executor/server.ts'],bundle:true,packages:'external',platform:'node',format:'esm',target:'node22',outfile})
  const {startTaskServer}=await import(pathToFileURL(outfile).href)
  await new Promise(resolve=>fixture.listen(0,'127.0.0.1',resolve))
  service=await startTaskServer({root,workspace})
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',args:['--no-sandbox','--disable-dev-shm-usage']})
  await start()
  const id=await page.evaluate(async endpoint=>{
    const settings=(await import('/src/stores/index.ts')).useSettingsStore()
    settings.update({assistantEngine:'api'})
    settings.addLlm({name:'测试',baseUrl:endpoint,apiKey:'fixture-test-key',model:'fixture',models:['fixture'],provider:'custom'})
    const api=await import('/src/services/knowledge/api.ts')
    const w=await api.createWork('离线测试')
    const info=await api.importBook(w.id,'离线.txt','第一章 出门\n阿澜走出小屋。\n第二章 渡河\n阿澜坐船。\n第三章 抵达\n阿澜抵达。')
    const jobs=await import('/src/services/knowledge/jobs.ts')
    if(!await jobs.backgroundAvailable())throw Error('未接入执行器')
    return w.id
  },'http://127.0.0.1:'+fixture.address().port+'/v1')
  await show(id)
  await page.getByRole('button',{name:'分析这一章',exact:true}).click()
  const modal=page.getByRole('dialog',{name:'确认分析范围'})
  await modal.getByText('连续 3 章').click()
  await modal.locator('summary').click()
  const amount=modal.getByLabel('本轮预算上限（元）')
  const confirm=modal.getByRole('button',{name:'确认开始分析'})
  await amount.pressSequentially('1e')
  assert(await confirm.isDisabled())
  await amount.press('Control+a')
  await amount.press('Backspace')
  await modal.getByLabel('本轮最多批次').fill('2')
  await modal.getByLabel('独立后台分析').check()
  assert(await confirm.isEnabled())
  await confirm.click()
  const latest=()=>service.tasks.list('executor-kb-'+id)[0]
  await until(async()=>{
    const error=await page.evaluate(async()=>(await import('/src/services/knowledge/jobs.ts')).seriesJob.error)
    if(error||latest()?.error)throw Error(error||latest().error)
    return !!release
  })
  assert(!JSON.stringify(latest()).includes('fixture-test-key'))
  assert.equal(latest().operation,'knowledge.analyze')
  await page.reload({waitUntil:'networkidle'})
  await show(id)
  await page.getByText(/可关闭页面/).first().waitFor()
  await page.close()
  await vite.close();vite=undefined
  release()
  await until(()=>!!latest().finishedAt)
  assert.match(latest().error,/2 批上限/)
  assert.equal(calls,2)
  assert(!String(await fs.readFile(path.join(root,'tasks.sqlite'))).includes('fixture-test-key'))
  console.log('PASS 后台分析刷新重连，关闭前端后完成两章，下一批发出前停在上限')
  await start()
  const result=await page.evaluate(async id=>{
    const api=await import('/src/services/knowledge/api.ts')
    const jobs=await import('/src/services/knowledge/jobs.ts')
    const work=await api.getWork(id),info=await api.sourceInfo(id)
    await jobs.beginSeriesJob(work,info,[1,3],{inputPrice:1,outputPrice:1,yuan:.0001},false)
    return {progress:work.analysis.progress,error:jobs.seriesJob.error,checkpoint:jobs.unfinished(id,info,work)}
  },id)
  assert.deepEqual(result.progress.complete,{'1':true,'2':true})
  assert.equal(result.checkpoint.chapter,3)
  assert.match(result.error,/超过.*本批未发送/)
  assert.equal(calls,2)
  console.log('PASS 重启后原文批次复用，金额预算不足不发出请求')
  const observed=await page.evaluate(async id=>{
    const jobs=await import('/src/services/knowledge/jobs.ts')
    const api=await import('/src/services/knowledge/api.ts')
    const w=await api.getWork(id),src=await api.sourceInfo(id)
    const native=window.fetch,marker='mesa-series-range:'+id+':1'
    let missing=false
    try{
      window.fetch=async(url,...rest)=>{
        if(String(url).includes('/__juliu-tasks/list?'))return Response.json({tasks:[{operation:'knowledge.analyze',id:'test',status:'running'}]})
        if(String(url).includes('/__juliu-tasks/task?')){
          if(missing)return Response.json({error:'任务不存在'},{status:400})
          localStorage.setItem(marker,JSON.stringify({chapter:3,stop:3,owner:'other'}))
          return Response.json({status:'succeeded'})
        }
        return native(url,...rest)
      }
      await jobs.reconnectSeriesJob(w,src)
      const owner=JSON.parse(localStorage.getItem(marker)||'null')?.owner
      missing=true
      await jobs.reconnectSeriesJob(w,src)
      return {owner,active:!!jobs.seriesJob.controller,error:jobs.seriesJob.error}
    }finally{window.fetch=native}
  },id)
  assert.equal(observed.owner,'other')
  assert(!observed.active)
  assert.match(observed.error,/找不到原任务/)
  console.log('PASS 拦截非法数字、旧窗口不清除新范围、任务缺失时解除占用')
}finally{
  release?.()
  await browser?.close()
  await vite?.close()
  await service?.close()
  fixture.closeAllConnections();fixture.close()
  await fs.rm(temp,{recursive:true,force:true,maxRetries:8,retryDelay:150})
}
