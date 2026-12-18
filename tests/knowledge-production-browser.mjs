/** Full desktop UI, isolated Vite workspace and browser. No external model calls. */
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdir,mkdtemp,readFile,rm} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {createServer} from 'vite'
import {execFileSync} from 'node:child_process'

const {chromium}=createRequire(import.meta.url)(process.env.JULIU_PLAYWRIGHT_PATH||'playwright')
const dir=await mkdtemp(path.join(os.tmpdir(),'mesa-production-ui-'))
const shots=process.env.MESA_KB_SHOTS
Object.assign(process.env,{JULIU_EXECUTOR_DISABLED:'1',JULIU_WORKSPACE_DIR:path.join(dir,'workspaces'),
  JULIU_AGENT_DATA_DIR:path.join(dir,'agent'),MESA_KB_EMBED_URL:'',MESA_KB_RERANK_URL:'',MESA_KB_IMAGE_URL:''})
let vite,browser,page
try {
  if(shots)await mkdir(shots,{recursive:true})
  vite=await createServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(dir,'cache'),
    optimizeDeps:{noDiscovery:true,include:['vue','vue-router','pinia','naive-ui','@vue-flow/core','@vue-flow/background','@vue-flow/controls','@vue-flow/minimap','three']},
    server:{host:'127.0.0.1',port:5397,strictPort:false,watch:{ignored:['**/*']}}})
  await vite.listen()
  const base=vite.resolvedUrls.local[0]
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',args:['--no-sandbox','--disable-dev-shm-usage']})
  page=await browser.newPage({viewport:{width:1440,height:1000},acceptDownloads:true})
  page.setDefaultTimeout(10000)
  const errors=[]
  page.on('dialog',d=>d.accept())
  await page.route('**/*',route=>{
    const url=route.request().url()
    if(url.startsWith(base)||/^(blob|data):/.test(url))return route.continue()
    return route.abort()
  })
  await page.route('**/src/services/ai/client.ts*',async route=>{
    const res=await route.fetch()
    const body=(await res.text()).replace(/\bconst\s+callLLM\s*=/,'let callLLM =')
    assert.match(body,/let callLLM =/)
    await route.fulfill({response:res,body:body+'\ncallLLM = req => window.fakeLLM(req);',contentType:'application/javascript'})
  })
  await page.goto(base,{waitUntil:'networkidle'})
  await vite.waitForRequestsIdle()
  page.on('pageerror',e=>{errors.push(e.message);console.error(e.stack)})
  await page.reload({waitUntil:'networkidle'})
  await page.waitForFunction(()=>document.querySelector('#app')?.__vue_app__)
  const button=name=>page.getByRole('button',{name,exact:true}).first()
  const click=name=>button(name).click()
  const nav=async name=>{
    await page.locator('.kb-more').click()
    await page.getByRole('dialog').getByRole('button',{name,exact:true}).click()
  }
  const text=name=>page.getByText(name,{exact:true}).first()
  const label=name=>page.getByLabel(name,{exact:true})
  const form=name=>page.locator('label').filter({hasText:name}).locator('select').first()
  const kb=page.locator('.series-kb')
  async function screen(name,top=true){
    const overflow=await kb.evaluate((el,top)=>{if(top)el.scrollTop=0;return el.scrollWidth-el.clientWidth},top)
    assert.ok(overflow<=2,name+' 横向溢出 '+overflow)
    if(!shots)return
    await page.locator('.toast').first().waitFor({state:'hidden'})
    await kb.screenshot({path:path.join(shots,'制作-'+name+'.png')})
  }
  // Two-colour clip and short tone, produced locally without any source media.
  const ffmpeg=process.env.FFMPEG_PATH||'ffmpeg'
  const clipPath=path.join(dir,'fixture.webm'), tonePath=path.join(dir,'fixture.wav')
  execFileSync(ffmpeg,['-loglevel','error','-f','lavfi','-i',
    'color=blue:s=160x90:d=0.5[b];color=orange:s=160x90:d=0.5[o];[b][o]concat=n=2:v=1:a=0',
    '-c:v','libvpx-vp9','-threads','1','-speed','6',clipPath])
  execFileSync(ffmpeg,['-loglevel','error','-f','lavfi','-i','sine=frequency=660:duration=1.5',tonePath])
  const clip=await readFile(clipPath),tone=await readFile(tonePath)
  const ids=await page.evaluate(async({video,audio})=>{
    const api=await import('/src/services/knowledge/api.ts')
    const {newStage,newObject}=await import('/src/types/previs.ts')
    const {emptyCanvas}=await import('/src/types/canvas.ts')
    const {useSettingsStore,useProjectStore,useAssetsStore}=await import('/src/stores/index.ts')
    const settings=useSettingsStore(),store=useProjectStore(),assets=useAssetsStore()
    settings.config.assistantEngine='api'
    const model=name=>({name,baseUrl:'http://127.0.0.1:1/v1',model:name,models:[name],provider:'custom'})
    settings.addLlm(model('fixture-text'))
    settings.addVision(model('fixture-vision'))
    window.calls=[]
    window.fakeLLM=async req=>{
      if(!req.skipProjectContext)throw Error('携带无关上下文')
      const picture=JSON.stringify(req.messages[1]).includes('data:image/')
      window.calls.push({provider:req.provider,picture})
      return {content:JSON.stringify({summary:picture?'灯已亮，水面映出暖光。':'阿澜走到渡口。',review:'导演私记'})}
    }
    const work=await api.createWork('渡灯')
    const txt='渡灯\r\n作者：青河\r\n第一章 初学\r\n阿澜在青石渡学引灯术。\r\n请记住本站网址 https://example.test\r\n第二章 归舟\r\n一叶扁舟靠岸。'
    await api.importBook(work.id,'模拟小说.txt',txt)
    work.entities=[['alan','阿澜','角色','守渡学徒'],['light','引灯术','招式','引燃岸灯'],['dock','青石渡','地点','北岸渡口']]
      .map(([id,name,kind,description])=>({id,name,kind,description,aliases:[],time:1,reveal:1}))
    work.events=['学会引灯术','归舟靠岸'].map((title,index)=>({
      title,id:'event'+(index+1),time:index+1,reveal:index+1,description:title,branch:'主线',
      entityIds:index?['dock']:['alan','light','dock'],changes:[]
    }))
    const canvas=document.createElement('canvas')
    canvas.width=320;canvas.height=180
    const ctx=canvas.getContext('2d')
    ctx.fillStyle='#254C54';ctx.fillRect(0,0,320,180);ctx.fillStyle='#ffcd85'
    ctx.beginPath();ctx.arc(160,72,25,0,Math.PI*2);ctx.fill()
    ctx.fillRect(120,116,80,2);ctx.fillRect(136,127,48,2)
    const image=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'))
    const projects=[]
    for(const i of [2,1]){
      const p=store.create(i===1?'第一集 初学':'第二集 归舟')
      p.canvas=emptyCanvas()
      p.pipelineMode='standard'
      p.script={id:'script'+i,topic:p.name,content:i===1?'阿澜站在渡口，点亮岸灯。':'一叶扁舟靠岸。'}
      p.playApproved=true
      p.subjects=[{id:'person',name:'阿澜',kind:'person',description:'守渡学徒'}]
      p.scenes=[{id:'riverside',name:'青石渡',description:'岸边'}]
      const shot={id:'s'+i,title:'渡口',index:0,duration:6,sceneId:'riverside',subjectIds:['person'],status:'draft',
        continuity:'阿澜提灯走到石阶。',voiceover:'等我回来。',audioDescription:'铃响',
        endState:{positions:{person:'石阶左边'},environment:'晚霞'},startState:{environment:'夜色'}}
      if(i===2){
        const stage=newStage('16:9')
        stage.objects=[newObject('wall','渡口石墙'),newObject('actor','原集演员')]
        p.canvas.nodes.push({type:'directorStage',id:'stage',position:{x:0,y:0},data:{previsStage:stage,label:'渡口片场',aspectRatio:'16:9'}})
      }else{
        await store.save()
        const asset=await assets.add(image,'image','uploaded',{filename:'试灯.png',projectId:p.id})
        shot.imageAssetId=asset.id
        const blob=(b64,type)=>new Blob([Uint8Array.from(atob(b64),c=>c.charCodeAt(0))],{type})
        shot.audioAssetId=(await assets.add(blob(audio,'audio/wav'),'audio','uploaded',{filename:'铃.wav',projectId:p.id})).id
        const generation={composition:{timeline:[{id:'clip1',shotId:shot.id,enabled:true,duration:1}]},
          promptReferences:[{kind:'image',assetId:asset.id,number:1}]}
        p.finalVideoAssetId=(await assets.add(blob(video,'video/webm'),'video','uploaded',{filename:'试灯.webm',projectId:p.id,generation})).id
      }
      p.shots=[shot]
      store.markDirty()
      await store.save()
      projects[i]=p.id
      work.episodes.unshift({id:'ep'+i,title:p.name,order:i,projectId:p.id,branch:'主线',time:i,reveal:i,chapter:i+1,fromChapter:i+1,
        brief:p.script.content,handoff:'',eventIds:['event'+i],plan:{season:'第一季',arc:i===1?'初学':'归舟',seconds:60,shots:10}})
    }
    await api.saveWork(work)
    window.fixture={api,store,read:()=>api.getWork(work.id),projects:async()=> (await import('/src/services/storage/index.ts')).listProjects()}
    return {work:work.id,projects,txt}
  },{video:clip.toString('base64'),audio:tone.toString('base64')})
  await click('全剧知识库')
  await page.locator('.overview .line').filter({hasText:'已成片'}).first().waitFor()
  await click('整季预览 · 1')
  await page.waitForFunction(()=>document.querySelector('.overview video')?.duration>0)
  await click('关闭弹窗')
  await click('阅读与分析')
  await click('原著管理')
  await page.getByText(/作者 · 青河/).waitFor()
  await click('预览清理建议')
  assert.ok(await button('保存为新版本').isDisabled())
  await page.getByRole('checkbox',{name:/移除原文第/}).check()
  await screen('原著清理')
  await click('保存为新版本')
  await page.getByText(/已保存原文第 2 版/).waitFor()
  const versions=await page.evaluate(async id=>Promise.all([1,2].map(i=>window.fixture.api.originalText(id,i))),ids.work)
  assert.equal(versions[0],ids.txt)
  assert.equal(versions[1],ids.txt.replace('请记住本站网址 https://example.test\r\n',''))
  console.log('PASS 清理预览与原著版本保护')
  await nav('角色造型')
  await label('成长阶段').fill('守渡学徒')
  await label('造型名称').fill('渡口常服')
  await label('不变的辨识特征').fill('左眉细痣，圆脸')
  await label('服装细节').fill('靛蓝短衣')
  await label('配饰细节').fill('铜铃')
  await label('发型').fill('高束发髻')
  await click('保存造型')
  await button('派生造型').waitFor()
  await screen('角色造型')
  await click('派生造型')
  await label('造型名称').fill('披蓑衣')
  await click('保存造型')
  await page.locator('aside .kb-item').filter({hasText:'披蓑衣'}).waitFor()
  const looks=await page.evaluate(async()=>(await window.fixture.read()).designs.looks)
  assert.equal(looks[1].parentId,looks[0].id)
  await page.locator('aside .kb-item strong').filter({hasText:/^渡口常服$/}).first().click()
  await text('在分集画布制作六张设定图').click()
  await label('造型制作项目').selectOption(ids.projects[1])
  await click('创建造型组并打开')
  await page.waitForURL('**/#/studio')
  const nodes=await page.evaluate(async id=>(await window.fixture.projects()).find(p=>p.id===id).canvas.nodes
    .filter(n=>n.data.lookRole).map(n=>({role:n.data.lookRole,prompt:n.data.prompt,status:n.status,output:n.data.outputAssetId})),ids.projects[1])
  assert.deepEqual(nodes.map(n=>n.role).sort(),['accessory','body','costume','expression','portrait','turnaround'])
  assert.ok(nodes.every(n=>n.prompt.includes('靛蓝短衣')&&!n.output))
  await page.evaluate(()=>{location.hash='/knowledge'})
  console.log('PASS 造型保存、派生与六张设定图节点落盘')
  await nav('招式与特效')
  await label('等级名称').fill('初引')
  await form('习得或突破事件').selectOption('event1')
  await label('起手和动作').fill('阿澜提灯，指尖向河面轻引。')
  await label('特效表现').fill('灯芯先亮，水面浮起一条金色光带。')
  await label('声音与节奏').fill('铜铃一响，延续两秒')
  await click('保存等级')
  await text('1 阶 · 初引').waitFor()
  await screen('招式等级')
  await click('＋ 安排一次施展')
  await form('开始集').selectOption('ep1')
  await form('结束集').selectOption('ep2')
  await label('留下的结果').fill('岸灯点亮')
  await label('持续的余效').fill('保留金色光带')
  await page.getByText(/承接上次施展/).waitFor()
  await click('保存施展')
  await button('移除记录').waitFor()
  await screen('跨集施展')
  const designs=await page.evaluate(async()=>(await window.fixture.read()).designs)
  assert.equal(designs.skills[0].eventId,'event1')
  assert.equal(designs.casts[0].levelId,designs.skills[0].id)
  assert.equal(designs.casts[0].to,'ep2')
  console.log('PASS 习得事件与跨集施展记录')

  await nav('场景与片场')
  await form('查看分集').selectOption('ep1')
  await click('编辑场景')
  await label('固定布局').fill('石阶朝南，向西是凉亭。')
  await label('布景状态').fill('渡口暮色')
  await label('天气与光线').fill('薄雾，灯光暖黄')
  await label('持续变化').fill('岸灯亮起')
  await screen('编辑场景')
  await click('保存场景')
  await text('场景已保存。').waitFor()
  await click('＋ 新建地点')
  await label('地点名').fill('小凉亭')
  await form('上级地点').selectOption('dock')
  await label('固定布局').fill('亭子背靠西山。')
  await click('＋ 添加路线')
  await label('路线说明').fill('沿石阶向东')
  await click('保存场景')
  await text('小凉亭').waitFor()
  await screen('场景图库')
  await click('出现集次')
  assert.equal(await page.locator('td button').filter({hasText:'渡口暮色'}).count(),2)
  await screen('出现集次')
  await click('片场版本 · 0')
  await form('当前地点').selectOption('dock')
  await form('来源分集').selectOption(ids.projects[2])
  await form('目标分集').selectOption(ids.projects[1])
  await label('片场名称').fill('渡口实景')
  await click('预览片场')
  await page.getByText(/将保留 1 件布景.*排除 1 个对象/).waitFor()
  await screen('发布片场',false)
  await click('确认发布并关联状态')
  await click('复制到目标画布')
  await page.getByText(/画布已新增/).waitFor()
  const stage=await page.evaluate(async(id)=>{
    const {stages}=await window.fixture.read()
    const project=(await window.fixture.projects()).find(p=>p.id===id)
    return {stages,nodes:project.canvas.nodes.filter(n=>n.type==='directorStage'),looks:project.canvas.nodes.filter(n=>n.data.lookRole).length}
  },ids.projects[1])
  assert.equal(stage.stages.places.length,2)
  assert.equal(stage.stages.sets.length,1)
  assert.equal(stage.nodes.length,1)
  assert.equal(stage.looks,6)
  assert.doesNotMatch(JSON.stringify(stage),/原集演员/)
  assert.match(JSON.stringify(stage.nodes),/渡口石墙/)
  console.log('PASS 位置、连接与状态、出现集次、片场发布与跨集复用')

  await nav('交接与审核')
  await click('按制作记录起草')
  const draft=label('交接给下一集')
  assert.match(await draft.inputValue(),/石阶左边/)
  await click('AI 整理文字')
  await click('取消')
  assert.equal(await page.evaluate(()=>window.calls.length),0)
  await click('AI 整理文字')
  await click('确认发送')
  await click('保留原稿')
  assert.match(await draft.inputValue(),/石阶左边/)
  await click('末镜参考图')
  await page.getByAltText('末镜参考图').waitFor()
  await click('末镜配音')
  await page.waitForFunction(()=>document.querySelector('.delivery audio')?.duration>0)
  await click('本机检查末尾声音')
  await page.getByText(/末镜配音 · 直到结尾附近仍有声音/).waitFor()
  await button('把测量结果加到草稿').evaluate(el=>el.scrollIntoView({block:'center'}))
  await screen('声音延续',false)
  await click('把测量结果加到草稿')
  assert.match(await draft.inputValue(),/末镜配音 · 直到结尾附近仍有声音/)
  assert.equal(await page.evaluate(()=>window.calls.length),1)
  await click('本集成片尾帧')
  const ending=page.getByAltText('本集成片近尾帧')
  await ending.waitFor()
  const color=await ending.evaluate(async img=>{
    await img.decode()
    const canvas=document.createElement('canvas')
    const ctx=canvas.getContext('2d')
    ctx.drawImage(img,0,0)
    return [...ctx.getImageData(20,20,1,1).data]
  })
  assert.ok(color[0]>200 && color[2]<50,'expected orange near the end of clip')
  await ending.evaluate(el=>el.scrollIntoView({block:'center'}))
  await screen('片尾取帧',false)
  await click('让 AI 对照这张图')
  await click('确认发送')
  await text('灯已亮，水面映出暖光。').waitFor()
  await click('填入草稿')
  assert.equal((await page.evaluate(async()=>(await window.fixture.read()).episodes[0].handoff)),'')
  await draft.fill('灯已亮，阿澜站在石阶左边，右手提灯。')
  await click('确认并交接')
  await page.getByText(/已确认交接/).waitFor()
  await screen('片尾交接')
  await draft.evaluate(el=>el.scrollIntoView({block:'center'}))
  await screen('导演确认',false)
  assert.deepEqual(await page.evaluate(()=>window.calls),[{provider:'llm',picture:false},{provider:'vision',picture:true}])
  await click('连续性审核')
  await text('前后镜状态变化').or(page.getByText(/第二集 归舟 · 前后镜状态变化/)).first().waitFor()
  await screen('连续性审核')
  await label('筛选审核问题').fill('前后镜状态变化')
  await click('查看这集')
  assert.equal(await draft.inputValue(),'')
  await click('打包交付')
  await label('筛选季').selectOption('第一季')
  await label('筛选篇章').selectOption('初学')
  await screen('打包交付')
  const download=async name=>{
    const pending=page.waitForEvent('download')
    await click(name)
    return readFile(await (await pending).path())
  }
  const manifest=JSON.parse((await download('导出审核清单')).toString('utf8'))
  assert.equal(manifest.episodes.length,1)
  assert.equal(manifest.episodes[0].reviewed,true)
  assert.equal(manifest.episodes[0].hasFinal,true)
  assert.equal(manifest.episodes[0].timingSource,'成片记录')
  assert.match(manifest.episodes[0].handoff,/右手提灯/)
  const zip=await download('下载交付包')
  assert.equal(zip.readUInt32LE(0),0x04034b50)
  assert.ok(zip.includes(clip),'archive missing original video')
  assert.match(zip.toString(),/E001-第一集 初学.webm/)
  assert.match(zip.toString(),/E001-第一集 初学-已验收剧本.txt/)
  assert.doesNotMatch(zip.toString(),/导演私记|第二集 归舟/)
  await page.reload({waitUntil:'networkidle'})
  await nav('交接与审核')
  await page.getByText(/已交接 1 集/).waitFor()
  assert.match(await draft.inputValue(),/右手提灯/)
  await page.setViewportSize({width:375,height:812})
  await screen('手机交接')
  await click('连续性审核')
  await screen('手机审核')
  await click('打包交付')
  await screen('手机交付')
  for(const tab of ['角色造型','场景与片场','招式与特效']){
    await nav(tab)
    await page.waitForTimeout(150)
    await screen('手机'+tab)
  }
  const inherited=await page.evaluate(async id=>{
    const {loadProjectSnapshot,saveProject}=await import('/src/services/storage/index.ts')
    const {retrievePacket}=await import('/src/services/knowledge/context.ts')
    const w=await (await import('/src/services/knowledge/api.ts')).getWork(id)
    const first=await loadProjectSnapshot(w.episodes[0].projectId)
    const next=await loadProjectSnapshot(w.episodes[1].projectId)
    const before=await retrievePacket(next,'script')
    first.finalVideoAssetId=undefined
    await saveProject(first)
    const after=await retrievePacket(next,'script')
    return [before.rows.find(r=>r.id==='handoff')?.text,after.rows.some(r=>r.id==='handoff'),after.warnings]
  },new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('work'))
  assert.match(inherited[0],/右手提灯/)
  assert.equal(inherited[1],false)
  assert.match(inherited[2].join(''),/前集制作记录变更/)
  console.log('PASS 确认后下一集自动读取，前集成片变化后旧交接被隔离')
  console.log('PASS 短片实际取帧、声音预览、视频原件打包、375px 交接及设计页')
  console.log('PASS 片尾交接、模拟文字与视觉、人工核对、跨集审核、按篇章导出 JSON 和 ZIP、刷新恢复')
  assert.deepEqual(errors,[])
} catch(error) {
  if(page&&!page.isClosed()){
    console.error(page.url(),(await page.locator('body').innerText()).slice(-1500))
    if(shots)await page.screenshot({path:path.join(shots,'制作-失败诊断.png')})
  }
  throw error
} finally {
  await browser?.close()
  await vite?.close()
  await rm(dir,{recursive:true,force:true})
}
