import {createServer as httpServer} from 'node:http'
import {execFileSync} from 'node:child_process'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {createRequire} from 'node:module'
import {createServer} from 'vite'

const {chromium}=createRequire(import.meta.url)(process.env.JULIU_PLAYWRIGHT_PATH || 'playwright')
const dir=await mkdtemp(path.join(os.tmpdir(),'mesa-kb-lab-ui-'))
Object.assign(process.env,{JULIU_EXECUTOR_DISABLED:'1',JULIU_WORKSPACE_DIR:path.join(dir,'workspaces'),JULIU_AGENT_DATA_DIR:path.join(dir,'agent')})
// Deliberately keep the default workflow unconfigured, then enable a private loopback fixture.
delete process.env.MESA_KB_IMAGE_MODEL
delete process.env.MESA_KB_IMAGE_URL
const requests=[]
const vision=httpServer(async(req,res)=>{
  let body=''
  for await(const chunk of req)body+=chunk
  const content=JSON.parse(body).messages[0].content[0]
  requests.push(content)
  const firstImage=content.type==='image_url'&&requests.filter(c=>c.type==='image_url').length===1
  res.setHeader('Content-Type','application/json')
  res.end(JSON.stringify({data:[{embedding:firstImage?[0,1]:[1,0]}]}))
})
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
    if(/__juliu-(codex|pi-agent|tasks)\/(run|submit)/.test(req.url())){generation.push(req.method());return route.abort()}
    return route.continue()
  })

  // Synthetic browser-only transport. No provider request, no user's settings or assets.
  await page.route('**/src/services/knowledge/labMedia.ts*',async route=>{
    const response=await route.fetch()
    const transformed=await response.text()
    const body=transformed.replace(/import \{ getImageConfig \} from [^\n]+/, 'const getImageConfig=()=>({model:"offline-test",id:"fixture"})')
      .replace(/const \{ generateImage \} = await import\([^\n]+/,'const generateImage=window.offlineShoot')
    await route.fulfill({response,body})
  })
  const clip=path.join(dir,'test.webm')
  execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc2=size=320x180:rate=16:duration=3','-c:v','libvpx','-threads','1',clip])
  await vite.transformRequest('/src/main.ts')
  await vite.waitForRequestsIdle()
  await page.goto(vite.resolvedUrls.local[0],{waitUntil:'networkidle'})
  await vite.waitForRequestsIdle()
  page.on('pageerror',e=>{console.log(e.stack);errors.push(e.message)})
  await page.reload({waitUntil:'networkidle'})
  await page.waitForFunction(()=>document.querySelector('#app')?.__vue_app__)
  let cancel=false
  page.on('dialog',d=>cancel?d.dismiss():d.accept())

  const lab=page.locator('.series-kb .lab')
  const btn=name=>lab.getByRole('button',{name,exact:true})
  const label=name=>lab.getByLabel(name,{exact:true})
  await page.goto(vite.resolvedUrls.local[0]+'#/knowledge',{waitUntil:'networkidle'})
  await page.getByRole('button',{name:/个人灵感夹/}).first().click()
  await btn('写一条笔记').waitFor()
  await label('导入灵感文件').setInputFiles(clip)
  await lab.locator('.lab-media video').waitFor()
  await label('观察与灵感').fill('先收藏，稍后决定。')
  await label('灵感标题').fill('个人片段')
  assert.equal(await label('发送给模型').count(),0)
  await btn('保存灵感').click()
  await lab.locator('.detail h3').waitFor()
  await btn('播放片段').waitFor()
  assert.equal(await btn('用它试拍 ↗').count(),0)
  assert.equal(await page.evaluate(async()=>(await (await import('/src/services/knowledge/api.ts')).listWorks()).length),0)
  await btn('返回').click()
  await page.goto(vite.resolvedUrls.local[0]+'#/',{waitUntil:'networkidle'})
  const wid=await page.evaluate(async()=>{
    window.shots=[]
    window.offlineShoot=async input=>{
      const blob=input.referenceImages[0]
      window.shots.push([blob.size,blob.type,input.prompt])
      return {blob,mimeType:'image/png',prompt:input.prompt,generation:{version:1,kind:'image',runId:crypto.randomUUID(),
        model:'offline-test',seed:input.seed,referenceCount:1,simulated:false,elapsedMs:1200,userPrompt:input.prompt,prompt:input.prompt}}
    }
    const {createWork}=await import('/src/services/knowledge/api.ts')
    const w=await createWork('豆包警长')
    await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push({path:'/knowledge',query:{work:w.id,tab:'lab'}})
    return w.id
  })
  const saved=()=>page.evaluate(async id=>(await import('/src/services/knowledge/api.ts')).getWork(id),wid)
  const snap=async name=>{
    if(process.env.MESA_KB_SHOTS)await page.screenshot({style:'.safe-update,.notice-banner{display:none!important}',path:path.join(process.env.MESA_KB_SHOTS,name+'.png')})
  }
  await btn('写一条笔记').click()
  await label('观察与灵感').fill('放慢脚步，停顿一拍。')
  await label('灵感标题').fill('脚步')
  await btn('保存灵感').click()
  await btn('确认试拍用途').waitFor()
  await label('导入灵感文件').setInputFiles(clip)
  await lab.locator('.lab-media video').waitFor()
  for(const [field,value] of [['起点','0.3'],['终点','1.6'],['参考帧','1.2']]){
    await label(field+'秒数').fill(value)
    await label(field+'秒数').press('Tab')
  }
  await btn('框选画面').click()
  const draw=lab.locator('.draw')
  await draw.scrollIntoViewIfNeeded()
  const {x,y,width,height}=await draw.boundingBox()
  await page.mouse.move(x+width*.17,y+height*.14)
  await page.mouse.down()
  await page.mouse.move(x+width*.73,y+height*.76,{steps:5})
  await page.mouse.up()
  await btn('预览试拍参考图').click()
  await lab.locator('img.preview').waitFor()
  await label('观察与灵感').fill('抬爪时耳朵突然立起。')
  await label('灵感标题').fill('抬爪')
  await label('用于制作').check()
  await label('发送给模型').check()
  await btn('保存灵感').click()
  await btn('播放片段').waitFor()
  await label('查找灵感').fill('耳朵 0:01.110')
  await btn('播放片段').click()
  await btn('参考帧 0:01.200').click()
  await snap('lab-clip')
  const src=(await saved()).lab.at(-1)
  assert.deepEqual(src.range,[300,1600]);assert.equal(src.frame,1200);assert.ok(src.box[2]>.54&&src.box[2]<.58)
  const createTrial=async()=>{
    await btn('用它试拍 ↗').click()
    await label('共同输入').fill('豆包站在草丛里，暖色逆光。')
    await label('A 版变化').fill('立刻抬爪')
    await label('B 版变化').fill('等一拍后抬爪')
    await btn('创建对照试拍').click()
    await btn('登记 A 版结果').waitFor()
  }
  await createTrial()
  for(const slot of ['A','B']){
    await btn('预览 '+slot+' 版生图').click()
    const submit=btn('确认生成 '+slot+' 版')
    await submit.waitFor()
    assert.equal(await lab.locator('img[alt="即将发送的试拍参考图"]').evaluate(e=>e.naturalWidth<230),true)
    cancel=true;await submit.click();cancel=false
    assert.equal(await page.evaluate(()=>window.shots.length),slot==='A'?0:1)
    await submit.click()
    await lab.locator('.take img').nth(slot==='A'?0:1).waitFor()
  }
  const shots=await page.evaluate(()=>window.shots)
  assert.equal(shots[0][1],'image/png');assert.match(shots[1][2],/等一拍/);assert.match(shots[0][2],/耳朵/)
  await btn('评选方案').click()
  await label('A 版理由').fill('落点太快')
  await label('B 版理由').fill('留出思考时间')
  await label('适用场景').fill('短镜头')
  await label('批准 B 版').check()
  await btn('确认评价').click()
  await btn('提炼试拍经验').click()
  await label('可复用的经验').fill('受惊停顿一拍，突出疑惑。')
  await btn('保存经验草稿').click()
  await btn('确认采用经验').click()
  await btn('授权其他作品 ↗').waitFor()
  await snap('lab-results')
  await page.setViewportSize({width:375,height:830})
  assert.ok(await lab.evaluate(e=>e.scrollWidth<=e.clientWidth+1))
  await snap('lab-mobile')
  await page.setViewportSize({width:1350,height:940})
  assert.equal((await saved()).memories.at(-1).status,'confirmed')
  await btn('灵感夹 · 2').click()
  await btn('编辑标注与用途').click()
  await label('发送给模型').uncheck()
  await btn('保存新版本').click()
  await btn('用它试拍 ↗').waitFor()
  await btn('对照试拍 · 1').click()
  await lab.getByText(/来源已修订或撤权/).waitFor()
  assert.equal(await btn('授权其他作品 ↗').count(),0)
  assert.equal(await btn('预览 A 版生图').count(),0)
  await btn('灵感夹 · 2').click()
  await createTrial()
  assert.equal(await btn('预览 A 版生图').count(),0)
  await btn('登记 A 版结果').click()
  await label('试拍记录').fill('已完成')
  await btn('保存本版结果').click()
  await btn('登记 B 版结果').click()
  await btn('试拍失败').click()
  await label('试拍记录').fill('跑偏')
  await btn('保存本版结果').click()
  await btn('评选方案').click()
  assert.ok(await label('批准 B 版').isDisabled())
  await label('A 版理由').fill('动作生动')
  await label('B 版理由').fill('跑偏')
  await label('适用场景').fill('短镜头')
  await btn('确认评价').click()
  await btn('修正评价').waitFor()
  assert.equal(await btn('提炼试拍经验').count(),0)
  assert.equal((await saved()).lab.at(-1).winner,-1)
  await btn('灵感夹 · 2').click()
  await lab.getByRole('button',{name:/V1 · 已选 B/}).click()
  await lab.getByText(/来源已修订或撤权/).waitFor()
  await btn('灵感夹 · 2').click()
  await btn('从个人灵感夹选取').click()
  await btn('复制到本作').click()
  await btn('确认试拍用途').waitFor()
  await btn('播放片段').waitFor()
  const copied=(await saved()).lab.at(-1)
  assert.deepEqual(copied.rights,[])
  const original=await page.evaluate(async()=>(await (await import('/src/services/knowledge/api.ts')).getPersonalLab()).lab[0])
  assert.equal(copied.copied.id,original.id)
  assert.notEqual(copied.media.key,original.media.key)
  assert.equal(copied.media.hash,original.media.hash)
  assert.equal(await page.evaluate(async()=>(await (await import('/src/services/knowledge/api.ts')).listWorks()).length),1)
  await btn('按画面查找').click()
  await lab.getByText(/未配置本机图文模型/).waitFor()
  assert.deepEqual(requests,[])
  await btn('收起并清除比对').click()
  await lab.locator('aside button').filter({hasText:'抬爪'}).click()
  await btn('编辑标注与用途').click()
  await label('发送给模型').check()
  await btn('保存新版本').click()
  await btn('用它试拍 ↗').waitFor()
  // Add a second authorized visual and retain the private copy as an unauthorized control.
  const png=await page.evaluate(()=>{
    const canvas=document.createElement('canvas')
    canvas.width=40;canvas.height=28
    canvas.getContext('2d').fillRect(0,0,40,28)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await label('导入灵感文件').setInputFiles({name:'still.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')})
  await lab.locator('.lab-media img').waitFor()
  await label('观察与灵感').fill('这行观察不发送')
  await label('灵感标题').fill('静态照片')
  await label('发送给模型').check()
  await btn('保存灵感').click()
  await lab.locator('.detail h3').filter({hasText:'静态照片'}).waitFor()
  await new Promise(resolve=>vision.listen(0,'127.0.0.1',resolve))
  process.env.MESA_KB_IMAGE_URL='http://127.0.0.1:'+vision.address().port+'/v1/embeddings'
  process.env.MESA_KB_IMAGE_MODEL='offline-embedding'
  await btn('按画面查找').click()
  await label('描述想找的画面').fill('暖色逆光')
  cancel=true;await btn('比对画面').click();cancel=false
  assert.deepEqual(requests,[])
  await btn('比对画面').click()
  const matches=lab.locator('.vision .matches button')
  await matches.nth(1).waitFor()
  assert.equal(await matches.count(),2)
  assert.match(await matches.first().innerText(),/抬爪.*0:01.200.*1.000/)
  assert.match(await matches.nth(1).innerText(),/静态照片.*0.000/)
  assert.equal(requests.length,3)
  assert.deepEqual(requests[0],{type:'text',text:'暖色逆光'})
  const sizes=await page.evaluate(async urls=>Promise.all(urls.map(async url=>{
    const image=new Image()
    image.src=url
    await image.decode()
    return [image.width,image.height]
  })),requests.slice(1).map(c=>c.image_url.url))
  assert.deepEqual(sizes[0],[40,28])
  assert.ok(sizes[1][0]>166&&sizes[1][0]<190&&sizes[1][1]<125)
  await matches.first().click()
  await lab.locator('.detail h3').filter({hasText:'抬爪'}).waitFor()
  await snap('lab-vision')
  await label('画面检索方式').selectOption('frame')
  await label('选择检索参考帧').selectOption(src.id)
  await btn('比对画面').click()
  await matches.first().waitFor()
  assert.equal(await matches.count(),1)
  assert.equal(requests.length,3)
  assert.match(await matches.first().innerText(),/静态照片/)
  // Another editor revokes the image usage. A stale ranking must not be actionable.
  await page.evaluate(async id=>{
    const {getWork,saveWork}=await import('/src/services/knowledge/api.ts')
    const w=await getWork(id)
    const s=w.lab.at(-1)
    await saveWork({...w,lab:[...w.lab,{...s,version:s.version+1,at:Date.now(),rights:[]}]},0)
  },wid)
  await matches.first().click()
  await lab.getByText(/作品或授权已变更/).waitFor()
  assert.equal(await matches.count(),0)
  await btn('比对画面').click()
  await lab.getByText(/作品或授权已变更/).waitFor()
  assert.equal(requests.length,3)
  console.log('PASS: opt-in, loopback vision fixture, no permission leakage, cropped video JPEG, image, ranking, frame query, session cache, stale revocation.')
  assert.deepEqual(generation,[]);assert.deepEqual(errors,[])
  console.log('PASS: video time range, crops, rights, frozen trial, fixture images x 2, review, memory, revocation, local failure, mobile, personal folder, explicit copy, backlinks.')
}catch(e){
  console.log((await page?.locator('body').innerText({timeout:1000}).catch(()=>''))?.slice(-1700))
  throw e
}finally{
  vision.close()
  await browser?.close()
  await vite?.close()
  await rm(dir,{recursive:true,force:true})
}
