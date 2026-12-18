/** Isolated Vite workspace. Real uploads, project saves, knowledge UI and scene storage.
 * Run with JULIU_PLAYWRIGHT_PATH set to Playwright and CHROME_BIN if needed. */
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,rm} from 'node:fs/promises'
import {createRequire} from 'node:module'
import path from 'node:path'
import os from 'node:os'
import {createServer} from 'vite'
const {chromium}=createRequire(import.meta.url)(process.env.JULIU_PLAYWRIGHT_PATH || 'playwright')
const shots=process.env.MESA_KB_SHOTS
const tmp=await mkdtemp(path.join(os.tmpdir(),'series-checklist-'))
Object.assign(process.env,{JULIU_EXECUTOR_DISABLED:'1',JULIU_WORKSPACE_DIR:path.join(tmp,'data'),JULIU_AGENT_DATA_DIR:path.join(tmp,'agent')})
let vite,browser
try {
  vite=await createServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(tmp,'cache'),
    optimizeDeps:{noDiscovery:true,include:['vue','vue-router','pinia','naive-ui','@vue-flow/core','@vue-flow/background','@vue-flow/controls','@vue-flow/minimap','three']},
    server:{host:'127.0.0.1',port:5374,strictPort:false,watch:{ignored:['**/*']}}})
  await vite.listen()
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN || process.env.MESA_CHROME || '/usr/bin/google-chrome',args:['--no-sandbox','--disable-dev-shm-usage']})
  const page=await browser.newPage({viewport:{width:1380,height:1140}})
  page.setDefaultTimeout(12000)
  const errors=[]
  const base=vite.resolvedUrls.local[0]
  if(shots) await mkdir(shots,{recursive:true})
  await page.route('**/*',route=>{
    const url=route.request().url()
    return url.startsWith(base)||/^(blob|data):/.test(url)?route.continue():route.abort()
  })
  await page.goto(base,{waitUntil:'networkidle'})
  await vite.waitForRequestsIdle()
  await page.reload({waitUntil:'networkidle'})
  page.on('pageerror',e=>errors.push(e.message))
  await page.waitForFunction(()=>document.querySelector('#app')?.__vue_app__)
  const setup=await page.evaluate(async()=>{
    const store=(await import('/src/stores/index.ts')).useProjectStore()
    const kb=await import('/src/services/knowledge/api.ts')
    const {publishAsset}=await import('/src/services/knowledge/assets.ts')
    const {newStage,newObject}=await import('/src/types/previs.ts')
    const {sceneFiles}=await import('/packages/previs-editor/storage.ts')
    let work=await kb.createWork('雨渡备料')
    const names=['阿宁','渡口','纸灯','木船']
    work.entities=names.map((name,i)=>({id:'person'+i,kind:['角色','地点','道具','道具'][i],name,aliases:[],description:'',reveal:1}))
    const at={time:1,reveal:1,chapter:1,branch:'主线'}
    work.events.push({...at,id:'evt',title:'夜渡',description:'借船',changes:[],entityIds:work.entities.map(e=>e.id)})
    for(let i=1;i<=2;i++) {
      const p=store.create('试作'+i)
      p.subjects=[{id:'hero',name:'阿宁',description:'',kind:'person'}]
      p.scenes=[{id:'pier',name:'渡口',description:''}]
      p.props=[{id:'lamp',name:'纸灯',description:''}]
      p.shots=[0,1].map(n=>({id:'shot'+n,index:n,title:n?'保留成片':'待拍',status:'draft',duration:5,subjectIds:['hero'],sceneId:'pier',propIds:['lamp'],
        ...(n?{videoAssetId:'keep'}:{})}))
      if(i===1) {
        const stage=newStage('16:9')
        stage.objects.push(newObject('tree','柳树'),newObject('actor','演员'))
        p.canvas={nodes:[{id:'stage',type:'directorStage',position:{x:0,y:0},data:{previsStage:stage,label:'外景'}},
          {id:'white',type:'trumanMap',position:{x:500,y:0},data:{label:'内景'}}],edges:[],groups:[],viewport:{x:0,y:0,zoom:1}}
      }
      await store.save()
      if(i===1) {
        const files=sceneFiles(p.id,'white')
        await files.read('scene.json')
        const origin={x:0,y:0,z:0},other={x:2,y:3,z:1}
        await files.write('scene.json',{version:1,view:{position:other,target:origin},gridVisible:false,objects:[
          {id:'o',name:'古桥',asset:{id:'b',kind:'primitive',name:'桥',shape:'box',category:'基础'},position:origin,rotation:origin,scale:other,color:'#ffffff',visible:true}
        ]})
      }
      work.episodes.push({...at,id:'ep'+i,title:p.name,projectId:p.id,order:i,fromChapter:1,brief:'',handoff:'',eventIds:['evt'],plan:{season:'第 '+i+' 季',arc:i===1?'雨夜篇':'归途篇',seconds:90,shots:2,sourceVersion:0}})
    }
    work=await kb.saveWork(work)
    const canvas=document.createElement('canvas');canvas.width=canvas.height=40
    for(let i=0;i<3;i++) {
      const ctx=canvas.getContext('2d')
      ctx.fillStyle=['#cfdfea','#38acc1','#efaf83'][i];ctx.fillRect(0,0,40,40)
      const png=await new Promise(resolve=>canvas.toBlob(resolve))
      const file=new File([png],names[i]+'.png',{type:'image/png'})
      const a=await publishAsset(work,{name:names[i],entityId:'person'+i,description:'',revision:false,sources:[{role:'main',file}]})
      work.assets.push(a)
    }
    work=await kb.saveWork(work)
    return {workId:work.id,projects:work.episodes.map(e=>e.projectId),images:work.assets.map(a=>a.libraryId)}
  })
  const button=name=>page.getByRole('button',{name,exact:true})
  const screen=async name=>{
    const kb=page.locator('.series-kb')
    const width=await kb.evaluate(el=>{el.scrollTop=0;return el.scrollWidth-el.clientWidth})
    assert.ok(width<=2,name+' 横向溢出 '+width)
    if(shots) {
      await page.locator('.toast').first().waitFor({state:'hidden'})
      await kb.screenshot({path:path.join(shots,name+'.png')})
    }
  }
  const navigate=async tab=>{
    await page.goto('about:blank')
    await page.goto(base+'#/knowledge?work='+setup.workId+'&episode=ep1&tab='+tab,{waitUntil:'networkidle'})
  }
  await navigate('match')
  await button('按季和篇章看缺项').click()
  await button('全部需求 4').waitFor()
  await button('有定稿 3').waitFor()
  await button('检查第 2 集 · 道具 · 木船').waitFor()
  await screen('全剧定稿需求')
  await page.getByLabel('筛选季').selectOption({label:'第 1 季'})
  await page.getByLabel('筛选篇章').selectOption({label:'雨夜篇'})
  assert.equal(await button('检查第 2 集 · 道具 · 木船').count(),0)
  await button('缺项 1').click()
  const download=page.waitForEvent('download')
  await button('导出本次清单 .txt').click()
  const text=await readFile(await (await download).path(),'utf8')
  assert.match(text,/第 1 季 · 雨夜篇 · 1 项/)
  assert.match(text,/木船/)
  assert.doesNotMatch(text,/试作2|纸灯/)
  await page.setViewportSize({width:375,height:1200})
  await screen('手机定稿需求')
  await button('检查第 1 集 · 道具 · 木船').click()
  await page.setViewportSize({width:1380,height:1140})
  await button('缺项 1').waitFor()
  await button('已保护 3').waitFor()
  assert.equal(await button('预览应用 · 0 项').isDisabled(),true)
  await button('勾选筛选结果中可用的 3 项').click()
  await screen('本集备料')
  await button('预览应用 · 3 项').click()
  await button('确认应用所选定稿').click()
  await button('已使用 3').waitFor()
  const read=id=>page.evaluate(async id=>(await import('/src/services/storage/index.ts')).loadProjectSnapshot(id),id)
  const saved=await read(setup.projects[0])
  assert.equal(saved.shots[0].subjectLooks.hero.assetId,setup.images[0])
  assert.equal(saved.resourcePins['shotImage:shot0']['scene:pier#output'].assetId,setup.images[1])
  assert.deepEqual(saved.shots[0].referenceAssetIds,[setup.images[2]])
  assert.equal(saved.shots[1].videoAssetId,'keep')
  assert.equal(saved.shots[1].subjectLooks,undefined)
  assert.equal((await read(setup.projects[1])).shots[0].subjectLooks,undefined)

  // Publish both real types from episode 1 and append independent nodes in episode 2.
  await page.goto(base,{waitUntil:'networkidle'})
  await navigate('stages')
  await button('编辑场景').click()
  await page.getByLabel('固定布局').fill('北岸有柳树')
  await page.getByLabel('定稿图').selectOption({index:1})
  await button('保存场景').click()
  await page.getByText('场景已保存。').waitFor()
  await page.locator('.tile img').waitFor()
  await page.locator('.tile-actions button').last().click()
  await page.getByLabel('来源分集').selectOption(setup.projects[0])
  await page.getByLabel('目标分集').selectOption(setup.projects[1])
  for(const nodeId of ['stage','white']) {
    await page.getByLabel('画布节点').selectOption(nodeId)
    await button('预览片场').click()
    await button('确认发布并关联状态').click()
    await page.getByText(/已发布「渡口」/).waitFor()
    await button('复制到目标画布').click()
    await page.getByText(/画布已新增/).waitFor()
  }
  await screen('跨集片场复用')
  const target=await read(setup.projects[1])
  const stage=target.canvas.nodes.find(n=>n.type==='directorStage')
  const white=target.canvas.nodes.find(n=>n.type==='trumanMap')
  assert.deepEqual(stage.data.previsStage.objects.map(o=>o.name),['柳树'])
  assert.equal((await read(setup.projects[0])).canvas.nodes.find(n=>n.id==='stage').data.previsStage.objects.length,2)
  const scene=await page.evaluate(async ([p,n])=>(await import('/packages/previs-editor/storage.ts')).sceneFiles(p,n).read('scene.json'),[target.id,white.id])
  assert.equal(scene.objects[0].name,'古桥')
  assert.notEqual(scene.objects[0].id,'o')
  assert.deepEqual(errors,[])
  console.log('已验证本集备料的预览、缺项、定稿实际落盘、成片保护及两个片场的跨集副本。')
} catch(error) {
  const page=browser?.contexts()[0]?.pages()[0]
  if(page) console.error((await page.locator('body').innerText({timeout:2000}).catch(()=>'' )).slice(-1600))
  throw error
} finally {
  await browser?.close()
  await vite?.close()
  await rm(tmp,{recursive:true,force:true})
}
