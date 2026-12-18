/** Cross-project media tests, isolated Vite workspace and synthetic images only. */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer as httpServer } from 'node:http'
import path from 'node:path'
import os from 'node:os'
import { createRequire } from 'node:module'
import { createServer } from 'vite'

const {chromium} = createRequire(import.meta.url)(process.env.JULIU_PLAYWRIGHT_PATH || 'playwright')
const tmp = await mkdtemp(path.join(os.tmpdir(), 'mesa-series-assets-'))
process.env.JULIU_EXECUTOR_DISABLED = '1'
process.env.JULIU_WORKSPACE_DIR = path.join(tmp,'workspaces')
process.env.JULIU_AGENT_DATA_DIR = path.join(tmp,'agent')
const requests=[]
const embeddings = httpServer(async (req,res) => {
  let data=''
  for await (const chunk of req) data+=chunk
  const content = JSON.parse(data).messages[0].content[0]
  requests.push(content.type)
  res.setHeader('Content-Type','application/json')
  res.end(JSON.stringify({data:[{embedding:content.type==='image_url'?[1,1,0]:[0,1,0]}]}))
})
await new Promise(resolve => embeddings.listen(0,'127.0.0.1',resolve))
process.env.MESA_KB_IMAGE_URL='http://127.0.0.1:'+embeddings.address().port+'/v1/embeddings'
process.env.MESA_KB_IMAGE_MODEL='mock-image'
const fixture = {
  name:'series-test',
  configureServer(server) {
    server.middlewares.use('/fixture.html', (_,res)=>{
      res.setHeader('content-type','text/html')
      res.end('<meta charset="utf-8"><div id="app"></div><script type="module" src="/series-fixture.js"></script>')
    })
  },
  resolveId(id) { if (id==='/series-fixture.js') return id },
  load(id) {
    if(id!=='/series-fixture.js')return
    return `
      import {createApp, h, shallowRef} from 'vue'
      import {createPinia, setActivePinia} from 'pinia'
      import {useProjectStore, useAssetsStore, useLibraryStore} from '/src/stores/index.ts'
      import * as kb from '/src/services/knowledge/api.ts'
      import * as media from '/src/services/knowledge/assets.ts'
      import * as storage from '/src/services/storage/index.ts'
      import * as shots from '/src/utils/consistency.ts'
      import {resourceInputProject} from '/src/services/canvas/resourceVersions.ts'
      import {createCharacterLook} from '/src/services/canvas/characterLooks.ts'
      import SeriesAssets from '/src/components/knowledge/SeriesAssets.vue'
      import '/src/style.css'
      const pinia = createPinia()
      setActivePinia(pinia)
      const project = useProjectStore(), assets=useAssetsStore(), library=useLibraryStore(), work=shallowRef()
      const persist = async w => work.value=await kb.saveWork(w)
      const init = () => createApp({render(){return h(SeriesAssets,{work:work.value,persist,projects:project.allProjects})}}).use(pinia).mount('#app')
      window.fixture = {project, assets, library, media, storage, shots, kb, work, persist, init, resourceInputProject, createCharacterLook}
    `
  }
}
let vite, browser
try {
  vite=await createServer({ mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(tmp,'cache'),
    plugins:[fixture],optimizeDeps:{entries:[],include:['vue','pinia','vue-router','naive-ui']},server:{host:'127.0.0.1',port:5395,watch:null}})
  await vite.listen()
  browser=await chromium.launch({executablePath:process.env.MESA_CHROME || '/usr/bin/google-chrome'})
  const page=await browser.newPage({viewport:{width:1280,height:850}})
  page.setDefaultTimeout(10000)
  const errors=[]
  page.on('pageerror',e=>{errors.push(e.message);console.error(e)})
  page.on('console',m=>{if (m.type()==='error') console.error(m.text().slice(0,200))})
  await page.goto(vite.resolvedUrls.local[0]+'fixture.html')
  await page.waitForFunction(()=>window.fixture)
  const setup=await page.evaluate(async()=>{
    const {project, assets, kb, persist, init, createCharacterLook, shots}=window.fixture
    const work=await kb.createWork('渡灯')
    work.entities.push({id:'A',name:'阿澜',kind:'角色',aliases:[],description:'守渡人',reveal:1})
    for(let n=1;n<=2;n++){
      const p=project.create('第'+n+'集')
      p.shots=[1,2].map((i,index)=>({id:'s'+i,index,title:'试灯',duration:5,subjectIds:['sub_1'],status:'draft',sceneId:'dock'}))
      p.subjects=[{id:'sub_1',name:'阿澜',description:'少年',kind:'person'}]
      p.scenes=[{id:'dock',name:'栈桥'}]
      await project.save()
      work.episodes.push({id:'e'+n,projectId:p.id,order:n,title:p.name,branch:'主线',time:n,reveal:n,chapter:n})
    }
    const fallback=shots.sceneAssetForShot({id:'missing',title:'空'},project.current)?.id
    await persist(work)
    const isolated=shots.sceneAssetForShot({id:'missing',title:'空'},project.current)?.id
    await project.load(work.episodes[0].projectId)
    const p=project.current
    const {graph,group}=createCharacterLook(p,p.subjects[0],'学徒')
    const canvas=document.createElement('canvas')
    canvas.width=canvas.height=32
    const ctx=canvas.getContext('2d')
    for(const n of graph.nodes.filter(n=>n.parentGroupId===group.id)){
      ctx.fillStyle=n.data.lookRole==='portrait'?'#e54130':'#2c4dab'
      ctx.fillRect(0,0,32,32)
      const png=await new Promise(resolve=>canvas.toBlob(resolve))
      const result=await assets.add(png,'image','uploaded',{filename:n.data.lookRole+'.png',projectId:p.id})
      n.data.outputAssetId=result.id
    }
    project.setCanvas(graph)
    await project.save()
    const png=await new Promise(resolve=>canvas.toBlob(resolve))
    for(const e of work.episodes){
      const prompt=e.order===1?'雨夜，阿澜手持红灯':'晴天，岸边停靠蓝舟'
      await assets.add(png,'image','ai-generated',{filename:'历史图片'+e.order+'.png',projectId:e.projectId,shotId:'s1',
        generation:{version:1,simulated:true,kind:'image',model:'fixture-'+e.order,createdAt:Date.now(),prompt}})
    }
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.copied=text}}})
    init()
    return {fallback,isolated,groupId:group.id}
  })
  assert.equal(setup.fallback,'dock');assert.equal(setup.isolated,undefined)
  const btn=name=>page.getByRole('button',{name, exact:true})
  await btn('历史出图').click()
  const history=page.getByLabel('历史出图检索',{exact:true})
  await history.getByText('本剧历史出图 · 2 张').waitFor()
  await page.getByLabel('检索历史出图').fill('晴天 蓝舟')
  assert.equal(await history.locator('article').count(),1)
  await history.locator('img').waitFor()
  await btn('复制提示词').click()
  assert.equal(await page.evaluate(()=>window.copied),'晴天，岸边停靠蓝舟')
  await page.getByLabel('历史出图模型').selectOption('fixture-1')
  assert.equal(await history.locator('article').count(),0)
  await page.getByLabel('检索历史出图').fill('')
  assert.equal(await history.locator('article').count(),1)
  await btn('收起历史出图').click()
  console.log('PASS 跨分集检索已生成图片、排除上传素材、检索提示词与模型、预览和复制')
  await btn('＋ 发布定稿').click()
  await page.getByLabel('定稿名称').fill('学徒短衣')
  await page.getByLabel('关联档案').selectOption('A')
  await page.getByLabel('来源').selectOption('group')
  await page.getByLabel('本集造型组',{exact:true}).selectOption(setup.groupId)
  await btn('确认发布').click()
  await page.getByText('已发布 学徒短衣',{exact:false}).waitFor()
  await page.getByLabel('本集角色').selectOption('sub_1')
  await btn('选未制作且未固定的镜头').click()
  await btn('确认应用').click()
  await page.getByText('已应用到 第1集',{exact:false}).waitFor()
  const v1=await page.evaluate(async()=>{
    const {work,project,library}=window.fixture
    const a=work.value.assets[0]
    return {count:a.parts.length,primary:a.libraryId,shots:project.current.shots.map(s=>s.subjectLooks.sub_1.assetId),visible:library.all.length}
  })
  assert.equal(v1.count,4);assert.equal(v1.visible,0)
  assert.deepEqual(v1.shots,[v1.primary,v1.primary])
  await btn('修订版本').click()
  await page.getByLabel('来源').selectOption('project')
  await page.getByLabel('本集已有素材',{exact:true}).selectOption({index:1})
  await btn('确认发布').click()
  await page.getByText('已发布 学徒短衣 · V2',{exact:false}).waitFor()
  await page.getByLabel('当前分集').selectOption({index:2})
  await page.getByLabel('本集角色').selectOption('sub_1')
  await page.locator('.shots input').first().check()
  await btn('确认应用').click()
  await page.getByText('已应用到 第2集',{exact:false}).waitFor()
  const result=await page.evaluate(async()=>{
    const {work,project,media,shots,storage,resourceInputProject}=window.fixture
    const w=work.value,[a,b]=w.assets,p=project.current
    const s=p.shots[0]
    const old=await storage.loadProjectSnapshot(w.episodes[0].projectId)
    const output={newPrimary:b.libraryId,
      old:old.shots[0].subjectLooks.sub_1.assetId, next:s.subjectLooks.sub_1.assetId,
      unselected:p.shots[1].subjectLooks===undefined,
      used:media.assetUsage(p,b),unused:media.assetUsage(p,a),
      refs:shots.collectShotKeyframeRefIds(s,p).ids}
    media.applySeriesAsset(p,w,a.id,{mode:'scene',targetId:'dock',shots:['s1'],libraryId:a.libraryId})
    const snap=resourceInputProject(p,{type:'shotImage',id:'s1'})
    output.plate=shots.sceneAssetForShot(snap.shots[0],snap).plateAssetId
    output.other=shots.sceneAssetForShot(p.shots[1],p)?.plateAssetId
    const selection={mode:'look',targetId:'sub_1',shots:['s1'],libraryId:a.libraryId}
    try{media.applySeriesAsset({...p,id:'unrelated'},w,a.id,selection)}catch{output.blocked=true}
    const batch = {...p,canvas:{nodes:[{id:'past',data:{shotId:'s2'}}]}}
    const past = {...w,bindings:{[p.id]:{past:{shotId:'s2',reveal:0}}}}
    try{media.applySeriesAsset(batch,past,a.id,{...selection,shots:['s1','s2']})}catch{output.flashbackBlocked=true}
    output.unchanged=s.subjectLooks.sub_1.assetId===b.libraryId && !p.shots[1].subjectLooks
    const preview={...p}
    media.applySeriesAsset(preview,w,a.id,{...selection,mode:'template'})
    const template=preview.canvas.nodes.filter(n=>n.data.lookRole)
    output.template=template.length===4 && template.every(n=>!n.data.outputAssetId && !n.data.prompt.includes(a.name))
    media.applySeriesAsset(preview,w,a.id,{...selection,mode:'group'})
    const sheets=preview.canvas.nodes.filter(n=>n.data.lookRole && n.data.outputAssetId)
    const republished=await media.publishAsset(w,{parentId:a.id,revision:true,entityId:'A',name:'组内重用',description:'',projectId:p.id,
      sources:sheets.map(n=>({role:n.data.lookRole,sourceId:n.data.outputAssetId}))})
    output.sheets=republished.parts.length===4 && republished.libraryId===a.libraryId
    const derived=await media.publishAsset(w,{parentId:b.id,revision:false,entityId:'A',name:'守渡披风',description:'',
      sources:[{role:'body',file:new File([await media.partBlob(w,b.parts[0])],'x.png',{type:'image/png'})}]})
    output.derived=[derived.version,derived.familyId!==b.familyId,derived.parts.length]
    await project.save()
    await project.remove(old.id)
    output.afterDelete=(await media.partBlob(w,a.parts[0])).size>0
    try {await storage.updateLibraryAssetMeta(a.libraryId,{filename:'更改原件'})}catch{output.locked=true}
    try {await window.fixture.kb.saveWork({...w,assets:[{...a,description:'覆盖原版'},b]})}catch{output.immutable=true}
    try {await storage.deleteLibraryAsset(a.libraryId)}catch{output.protected=true}
    return output
  })
  assert.notEqual(result.newPrimary,v1.primary);assert.equal(result.old,v1.primary)
  assert.equal(result.next,result.newPrimary);assert.equal(result.unselected,true)
  assert.deepEqual(result.used,['第1镜']);assert.deepEqual(result.unused,[])
  assert.equal(result.plate,v1.primary);assert.equal(result.other,undefined)
  assert.deepEqual(result.refs,[result.newPrimary]);assert.deepEqual(result.derived,[1,true,4])
  assert(result.blocked && result.afterDelete && result.protected && result.locked && result.immutable)
  assert(result.flashbackBlocked && result.unchanged && result.template && result.sheets)
  console.log('PASS 闪回镜头阻止整批改绑，空白模板无源造型，编辑组可沿用已发布的造型图')
  console.log('PASS 作品隔离、四图定稿、修订派生、逐镜应用和反查、场景固定、来源集移走后可读、原件保护')
  await btn('查找相似图').click()
  await btn('全部版本').waitFor()
  assert.match(await page.locator('.gallery button').first().innerText(),/1\.00/)
  await btn('全部版本').click()
  await page.getByText('多模态 · mock-image').click()
  await page.getByLabel('定稿检索').fill('橙色')
  await btn('以文搜图').click()
  await btn('全部版本').waitFor()
  assert(requests.includes('text') && requests.includes('image_url'))
  assert.deepEqual(errors,[])
  if(process.env.SERIES_SCREENSHOT) await page.screenshot({path:process.env.SERIES_SCREENSHOT})
  await page.setViewportSize({width:350,height:700})
  assert(await page.evaluate(()=>document.body.scrollWidth<=window.innerWidth))
  console.log('PASS 离线图像构图排序、模拟本机图文模型、窄屏布局，无外部模型请求')
  const bookId=await page.evaluate(()=>window.fixture.work.value.id)
  const imageCalls=()=>requests.filter(x=>x==='image_url').length
  const count=imageCalls()
  assert.equal(count,5)
  const search=()=>page.evaluate(async id=>{
    const {kb,media}=window.fixture
    const w=await kb.getWork(id)
    const result=await media.similarImages(w,'红灯',await media.imageModel(),()=>{},()=>false)
    return result.map(r=>r.score)
  },bookId)
  const scores=await search()
  assert.equal(imageCalls(),count)
  await page.reload({waitUntil:'networkidle'})
  await page.waitForFunction(()=>window.fixture)
  assert.deepEqual(await search(),scores)
  assert.equal(imageCalls(),count,'刷新后应复用已发布原件的向量')
  await page.route('**/__juliu-workspace/info',async route=>{
    const response=await route.fetch()
    await route.fulfill({response,json:{...await response.json(),id:'second-workspace'}})
  })
  assert.deepEqual(await search(),scores)
  assert.equal(imageCalls(),count*2,'切换工作区后必须隔离缓存')
  process.env.MESA_KB_IMAGE_MODEL='mock-image-v2'
  assert.deepEqual(await search(),scores)
  assert.equal(imageCalls(),count*3,'更换模型版本不得沿用旧索引')
  await page.evaluate(()=>{Object.defineProperty(window,'indexedDB',{get(){throw Error('禁用缓存')}})})
  process.env.MESA_KB_IMAGE_MODEL='mock-image-v3'
  assert.deepEqual(await search(),scores)
  assert.equal(imageCalls(),count*4,'停用持久缓存时仍应能检索')
  assert.deepEqual(errors,[])
  console.log('PASS 刷新后复用定稿向量、工作区隔离、模型版本失效、缓存禁用回退')
} finally {
  await browser?.close()
  await vite?.close()
  embeddings.close()
  await rm(tmp,{recursive:true,force:true})
}
