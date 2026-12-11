import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { createServer } from 'vite'

const dir = await mkdtemp(path.join(os.tmpdir(), 'mesa-asset-bindings-'))
const { chromium } = createRequire(import.meta.url)(process.env.JULIU_PLAYWRIGHT_PATH || 'playwright')
process.env.JULIU_EXECUTOR_DISABLED = '1'
process.env.JULIU_WORKSPACE_DIR = path.join(dir, 'projects')
process.env.JULIU_AGENT_DATA_DIR = path.join(dir, 'agent')
let vite, browser
try {
  vite = await createServer({ mode: 'web', envDir: path.resolve('scripts/pack-env'), cacheDir: path.join(dir, 'cache'),
    server: { host: '127.0.0.1', port: 5268, strictPort: true, watch: null } })
  await vite.listen()
  browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox','--disable-dev-shm-usage'] })
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/src/services/ai/video.ts*', async route => {
    const response = await route.fetch()
    const original = await response.text()
    const code = original.replace(/\bconst\s+generateVideo\s*=/, 'let generateVideo =')
    assert.notEqual(code, original)
    await route.fulfill({ response, contentType:'application/javascript', body:code + `
      generateVideo = async input => {
        if (input.videoProfileId === 'fixture-wan') return generateVideoLocal(input)
        window.lastVideoInput = { audio: input.referenceAudioBlobs?.length, refs: input.referenceBindings, prompt: composeVideoPrompt(input) }
        throw Error('fixture captured request')
      }` })
  })
  // Capture the actual serialized Wan request at the transport boundary.
  await page.route('**/api/v1/uploads?**', async route => {
    assert.equal(route.request().method(),'GET')
    assert.match(route.request().url(),/action=getPolicy&model=wan3.0-video/)
    await route.fulfill({json:{data:{upload_host:'https://dashscope-file-fixture.oss-cn-beijing.aliyuncs.com',
      upload_dir:'dashscope-instant/fixture',policy:'fixture',signature:'fixture',oss_access_key_id:'fixture',
      x_oss_object_acl:'private',x_oss_forbid_overwrite:'true'}}})
  })
  await page.route('**/api/v1/services/aigc/video-generation/video-synthesis', async route => {
    await page.evaluate(({body,resolve})=>{window.wanRequest=body;window.ossResolve=resolve},{
      body:route.request().postDataJSON(),resolve:route.request().headers()['x-dashscope-ossresourceresolve'] === 'enable'
    })
    await route.fulfill({json:{code:'fixture',message:'fixture captured Wan request'}})
  })
  await page.route('**/src/services/ai/image.ts*', async route => {
    const response = await route.fetch()
    const original = await response.text()
    const code = original.replace(/\bconst\s+generateImage\s*=/, 'let generateImage =')
    assert.notEqual(code, original)
    await route.fulfill({ response, contentType:'application/javascript', body:code + `
      generateImage = async input => {
        window.lastImageInput = { count:input.referenceImages?.length, prompt:input.prompt }
        throw Error('fixture captured request')
      }` })
  })
  await page.goto('http://127.0.0.1:5268')
  await page.waitForFunction(() => document.querySelector('#app')?.__vue_app__)
  let uploads = 0
  await page.route('**/*dashscope-file-fixture*', async route => {
    assert.equal(route.request().method(),'POST')
    assert.match(route.request().postDataBuffer().toString('latin1'),/RIFF/)
    assert(!route.request().headers().authorization)
    uploads++
    await route.fulfill({status:200,body:''})
  })
  const wav = execFileSync('ffmpeg', ['-loglevel','error','-f','lavfi','-i','anullsrc=r=16000:cl=mono','-t','2','-f','wav','pipe:1']).toString('base64')
  await page.evaluate(async wav => {
    const { useProjectStore, useSettingsStore, useAssetsStore } = await import('/src/stores/index.ts')
    const store = useProjectStore(), settings = useSettingsStore()
    const p = store.create('资产绑定隔离验收')
    await store.save()
    const config = { ...settings.config.video, id: 'fixture-h3', name:'H3测试', provider: 'autodl', workflowId: 'minimax_h3_zm_u24', baseUrl: 'https://www.autodl.art', adapter: undefined }
    settings.config.videos.push(config)
    const assets = useAssetsStore()
    const canvas = document.createElement('canvas')
    const png = await new Promise(resolve => canvas.toBlob(resolve))
    const img = name => assets.add(png, 'image', 'uploaded', { filename: name + '.png', projectId: p.id })
    const face = await img('定妆'), horse = await img('坐骑')
    const voice = await assets.add(await (await fetch('data:audio/wav;base64,' + wav)).blob(), 'audio', 'uploaded', { filename:'音色.wav', projectId:p.id })
    const sub = { id:'hero', kind:'person', name:'王昭君', referenceAssetIds:[face.id,horse.id], referencePurposes:{[horse.id]:"坐骑旧用途"}, designSheetAssetId:face.id, voiceRefAssetId:voice.id }
    p.subjects = [sub]
    p.scenes = [{ id:'road', name:'中路', referenceAssetIds:[horse.id], plateAssetId:horse.id }]
    p.shots = [{ id:'shot', index:0, title:'中路相遇', subjectIds:['hero'], sceneId:'road', voiceover:'王昭君：我们走吧。', audioMode:'h3-dialogue', duration:5, status:'draft', compiledVideoPrompt:'人物走向中路', videoProfileId:config.id }]
    p.playApproved = true
    const { rebuildCanvasGraph } = await import('/src/services/canvas/layout.ts')
    store.setCanvas(rebuildCanvasGraph(p))
    const n = p.canvas.nodes.find(item => item.type === 'shotVideo')
    store.patchCanvasNode(n.id, { videoProfileId:config.id })
    await store.save()
    window.fixture = { store, face:face.id, horse:horse.id, voice:voice.id, nodeId:n.id }
    window.navigate = name => document.querySelector('#app').__vue_app__.config.globalProperties.$router.push(name)
    await window.navigate('/images')
  }, wav)
  const character = page.getByRole('textbox', {name:'角色出图提示词'})
  const scene = page.getByRole('textbox', {name:'场景出图提示词'})
  assert.match(await character.inputValue(), /@2：坐骑旧用途/)
  assert.match(await scene.inputValue(), /@1：中路的空间与光线参考/)
  await character.fill('参考图分工：\n@1：五官和发型\n@2：蓝方坐骑的外形\n\n白底人物设定。')
  await scene.fill('中路石桥，保持纵深。')
  assert.equal(await page.locator('fieldset.binding-fields').count(), 0)
  const sheet = await page.evaluate(async () => {
    const { store, face, horse } = window.fixture
    const { runCanvasNode } = await import('/src/services/canvas/runner.ts')
    store.updateSubject('hero',{ referenceAssetIds:[horse,face] })
    await Promise.resolve()
    const captured = []
    for (const type of ['subject','scene']) {
      const node = store.current.canvas.nodes.find(n=>n.type === type)
      window.lastImageInput = undefined
      try { await runCanvasNode(node.id) } catch (err) { if (!window.lastImageInput) throw err }
      captured.push(window.lastImageInput)
    }
    return captured
  })
  assert.equal(sheet[0].count,2)
  assert.match(sheet[0].prompt, /@1：蓝方坐骑的外形/)
  assert.match(sheet[0].prompt, /@2：五官和发型/)
  assert.equal(sheet[1].count,1)
  assert.equal(sheet[1].prompt,'中路石桥，保持纵深。')
  await page.evaluate(() => window.navigate('/videos'))
  await page.getByRole('button',{name:'移除 音频 3'}).click()
  await page.getByLabel('引用角色音色').selectOption('hero')
  const editor = page.getByRole('textbox', {name:'视频提示词'})
  await editor.getByText('♫ 音频 3').waitFor()
  assert.match(await editor.innerText(), /王昭君的音色参考/)
  assert.match(await editor.innerText(), /中路的空间布局与光线参考/)
  // Use the same input event as a manual edit, keeping the inline reference chip.
  await editor.evaluate(el => {
    for (const text of el.childNodes) if (text.nodeType === 3)
      text.textContent = text.textContent.replace('王昭君的音色参考', '只参考王昭君的说话音色')
    el.dispatchEvent(new InputEvent('input', { bubbles: true }))
  })
  const result = await page.evaluate(async () => {
    const { store, nodeId, face, horse, voice } = window.fixture
    store.patchCanvasNode(nodeId,{videoReferenceOrder:[voice, horse, face]})
    store.syncCanvasFromProject()
    store.addCanvasNode({ id:'free-video', type:'videoGen', position:{x:0,y:0}, data:{
      prompt:'王昭君抬头', videoProfileId:'fixture-h3', videoGenerationMode:'omni', referenceAssetIds:[face],
      referenceAudioAssetIds:[voice], referencePurposes:{ [voice]:'音色来自样片' }
    } })
    store.addCanvasNode({ id:'free-image', type:'imageGen', position:{x:0,y:0}, data:{
      prompt:'参考图分工：\n@1 只参考衣领颜色。', referenceAssetIds:[face]
    } })
    const { runCanvasNode } = await import('/src/services/canvas/runner.ts')
    const captured = []
    for (const id of [nodeId,'free-video','free-image']) {
      const field = id === 'free-image' ? 'lastImageInput' : 'lastVideoInput'
      window[field] = undefined
      try { await runCanvasNode(id) } catch (err) { if (!window[field]) throw err }
      captured.push(window[field])
    }
    await store.save()
    return captured
  })
  assert.equal(result[0].audio, 1)
  assert.match(result[0].prompt, /<Audio 1>：只参考王昭君的说话音色/)
  assert.match(result[0].prompt, /<Picture 1>：中路的空间布局与光线参考/)
  assert.match(result[0].prompt, /<Picture 2>：王昭君的外观与本镜造型参考/)
  assert.equal(result[0].prompt.match(/参考绑定:/g).length, 1)
  assert.equal(result[1].audio, 1)
  assert.match(result[1].prompt, /<Audio 1>：音色来自样片/)
  assert.equal(result[2].prompt, '参考绑定:\n@1 只参考衣领颜色。')
  const official = await page.evaluate(async () => {
    const { composeH3VideoPrompt } = await import('/src/services/ai/h3Prompt.ts')
    const input = { duration:5, mode:'R2VA', audioReferenceCount:1, prompt:'[Shot 1] The rider enters.' }
    const draft = composeH3VideoPrompt(input)
    const withNotes = composeH3VideoPrompt({ ...input, prompt:'参考绑定:\n<Audio 1>：只参考呼吸节奏。\n\n' + draft })
    return composeH3VideoPrompt({ ...input, prompt:withNotes })
  })
  assert.match(official, /<Audio 1>：只参考呼吸节奏。/)
  assert.equal(official.match(/参考绑定:/g).length, 1)
  assert.match(official, /The rider enters/)
  await page.reload()
  await editor.getByText('♫ 音频 1').waitFor()
  assert.match(await editor.innerText(), /只参考王昭君的说话音色/)
  await editor.fill('整体镜头稳定')
  const afterDeletion = await page.evaluate(async () => {
    const {store, nodeId} = window.fixture || {}
    const project = store || (await import('/src/stores/index.ts')).useProjectStore()
    const node = project.current.canvas.nodes.find(n => n.type === 'shotVideo')
    await project.save()
    const { runCanvasNode } = await import('/src/services/canvas/runner.ts')
    try { await runCanvasNode(nodeId || node.id) } catch (err) { if (!window.lastVideoInput) throw err }
    return window.lastVideoInput
  })
  assert.equal(afterDeletion.audio, 1)
  assert.doesNotMatch(afterDeletion.prompt, /参考绑定|资产绑定|音色参考|只参考王昭君/)
  await page.reload()
  await editor.waitFor()
  assert.equal(await editor.innerText(), '整体镜头稳定')
  assert.equal(await page.locator('.binding-fields').count(), 0)
  const ids = await page.evaluate(async () => {
    const {useProjectStore, useSettingsStore, useAssetsStore} = await import('/src/stores/index.ts')
    const store = useProjectStore(), settings = useSettingsStore(), p = store.current
    settings.config.videos.push({...settings.config.video, id:'fixture-wan', name:'Wan 测试', provider:'dashscope',
      workflowId:'wan3.0-video', apiKey:'fixture', adapter:undefined, baseUrl:'http://127.0.0.1:5268'})
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d')
    const extra = []
    for (let i = 0; i < 7; i++) {
      ctx.fillStyle = 'rgb(' + i * 30 + ',0,0)'
      ctx.fillRect(0,0,20,20)
      const blob = await new Promise(resolve => canvas.toBlob(resolve))
      extra.push((await useAssetsStore().add(blob,'image','uploaded',{projectId:p.id,filename:'参考' + i + '.png'})).id)
    }
    const [keyframe, ...extras] = extra
    const ids = [keyframe,p.subjects[0].designSheetAssetId,p.scenes[0].plateAssetId,...extras]
    const node = p.canvas.nodes.find(n => n.type === 'shotVideo')
    store.patchCanvasNode(node.id,{videoModel:'h3',videoProfileId:'fixture-wan',videoStillMode:'keyframe',videoGenerationMode:'reference',
      referenceAudioAssetIds:[],referenceAudioAssetId:undefined,videoReferenceOrder:ids})
    store.updateShot(node.data.shotId,{videoProfileId:'fixture-wan',audioMode:'none',voiceover:'',imageAssetId:keyframe,
      referenceAssetIds:extras,compiledVideoPrompt:'参考图分工：\n@1：本镜关键帧，保留原构图。\n\n镜头推近。',
      promptReferenceIds:ids})
    await store.save()
    return ids
  })
  await editor.getByText('图片 9', {exact:true}).waitFor()
  assert.equal(await page.locator('.reference-strip .reference-tile').count(),9)
  assert.equal(await editor.locator('.reference-chip').count(),9)
  const notes = await editor.innerText()
  assert.match(notes, /^参考绑定:/)
  assert.match(notes,/本镜关键帧，保留原构图。/)
  assert.match(notes,/王昭君的外观与本镜造型参考/)
  assert.match(notes,/中路的空间布局与光线参考/)
  assert.equal(notes.match(/参考绑定:/g).length,1)
  // A saved legacy binding can need new wording even when every input ID is unchanged.
  await page.evaluate(async () => {
    const store = (await import('/src/stores/index.ts')).useProjectStore(), shot = store.current.shots[0]
    store.updateShot(shot.id,{ cameraMovement:'push', compiledVideoPrompt:shot.compiledVideoPrompt.replace(
      '本镜关键帧，保留原构图。','本镜关键帧') + '\n备注：本镜关键帧' })
  })
  await editor.getByText(/随动作连续推近/).first().waitFor()
  const wan = await page.evaluate(async ids => {
    const {useProjectStore,useAssetsStore} = await import('/src/stores/index.ts')
    const node = useProjectStore().current.canvas.nodes.find(n => n.type === 'shotVideo')
    const {runCanvasNode} = await import('/src/services/canvas/runner.ts')
    try { await runCanvasNode(node.id) } catch (err) { if (!window.wanRequest) throw err }
    const input = window.wanRequest.input
    const blobs = await Promise.all(ids.map(id => useAssetsStore().getBlob(id)))
    const expected = await Promise.all(blobs.map(blob => new Promise(resolve => {
      const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsDataURL(blob)
    })))
    return { prompt:input.prompt, match:input.media.every((item,i) => item.type === 'reference_image' && item.url === expected[i]), count:input.media.length }
  }, ids)
  assert.match(wan.prompt,/图 1：按左上、右上、左下、右下的顺序参考四格中的构图和动作。视频从第一帧起就是全屏单画面：以左上格的构图开场，随动作连续推近。全程不出现分屏、格线或整张分镜板。/)
  assert.match(wan.prompt,/备注：本镜关键帧/)
  assert.equal(wan.count,9)
  assert(wan.match)
  for (let i = 1; i <= 9; i++) assert.match(wan.prompt,new RegExp('图 ' + i + '：'))
  assert.doesNotMatch(wan.prompt,/\[\[ref:|参考图分工/)
  await page.reload()
  await editor.getByText('图片 9',{exact:true}).waitFor()
  assert.equal(await editor.locator('.reference-chip').count(),9)
  async function chooseMode(name) {
    await page.getByRole('button',{name:'视频生成模式',exact:true}).click()
    await page.getByRole('option',{name:new RegExp(name)}).click()
  }
  async function captureWan() {
    return page.evaluate(async () => {
      const {useProjectStore} = await import('/src/stores/index.ts')
      const store = useProjectStore(), node = store.current.canvas.nodes.find(n=>n.type === 'shotVideo')
      const {runCanvasNode} = await import('/src/services/canvas/runner.ts')
      window.wanRequest = undefined
      try { await runCanvasNode(node.id) } catch(err) { if (!window.wanRequest) throw err }
      return { types:window.wanRequest.input.media?.map(m=>m.type) || [], prompt:window.wanRequest.input.prompt, resolve:window.ossResolve }
    })
  }
  await chooseMode('全能参考')
  await editor.getByText('♫ 音频 10',{exact:true}).waitFor()
  assert.match(await editor.innerText(),/王昭君的音色参考/)
  const omni = await captureWan()
  assert.deepEqual(omni.types,[...Array(9).fill('reference_image'),'reference_audio'])
  assert(omni.resolve && uploads === 1)
  assert.match(omni.prompt,/音频 1：王昭君的音色参考/)
  await chooseMode('文生视频')
  assert.deepEqual((await captureWan()).types,[])
  await chooseMode('图生视频')
  assert.deepEqual((await captureWan()).types,['first_frame'])
  await page.evaluate(async id => {
    const store = (await import('/src/stores/index.ts')).useProjectStore()
    store.updateShot(store.current.shots[0].id,{lastFrameAssetId:id})
  },ids[1])
  await chooseMode('首尾帧')
  assert.deepEqual((await captureWan()).types,['first_frame','last_frame'])
  await page.evaluate(async () => {
    const store = (await import('/src/stores/index.ts')).useProjectStore()
    store.syncCanvasFromProject()
    await store.save()
  })
  await page.reload()
  assert.match(await page.getByRole('button',{name:'视频生成模式'}).innerText(),/首尾帧/)
  await chooseMode('全能参考')
  await editor.getByText('♫ 音频 10',{exact:true}).waitFor()
  const manual = await page.evaluate(async () => {
    const {useProjectStore} = await import('/src/stores/index.ts')
    const store = useProjectStore(), node = store.current.canvas.nodes.find(n => n.id === 'free-video')
    store.patchCanvasNode(node.id,{videoProfileId:'fixture-wan',videoGenerationMode:'omni'})
    const {runCanvasNode} = await import('/src/services/canvas/runner.ts')
    window.wanRequest = undefined
    try { await runCanvasNode(node.id) } catch (err) { if (!window.wanRequest) throw err }
    return window.wanRequest.input
  })
  assert.deepEqual(manual.media.map(m=>m.type),['reference_image','reference_audio'])
  assert.match(manual.prompt,/音频 1：音色来自样片/)
  await page.evaluate(async ids => {
    const store = (await import('/src/stores/index.ts')).useProjectStore(), p = store.current
    const [key,hero,scene,second,third,bear,horse,prop,extra] = ids
    p.subjects = [p.subjects[0], ...[[second,'干将'],[third,'莫邪'],[bear,'战熊'],[horse,'马']].map(([id,name],i)=>({
      id:'actor-'+i,kind:i<2?'person':'animal',name,designSheetAssetId:id
    }))]
    p.props=[{id:'sword',name:'双剑',designSheetAssetId:prop}]
    const s=p.shots[0]
    store.updateShot(s.id,{index:1,sourceKey:'planned',subjectIds:p.subjects.map(sub=>sub.id),propIds:['sword'],
      subjectLooks:{'actor-0':{label:'干将战袍',assetId:second}},referenceAssetIds:[extra],voiceover:'',
      firstFrameAssetId:key,imagePrompt:'镜头原文，保留四宫格布局。',boardPrompt:'故事看板原文。',startFramePrompt:'首帧原文。',endFramePrompt:'尾帧原文。'})
    p.shots.push({id:'previous',title:'前一镜',index:0,subjectIds:[],duration:5,lastFrameAssetId:key})
    await store.save()
    await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/images')
  },ids)
  const shotEditor = page.getByRole('textbox',{name:'分镜配图提示词'}).first()
  await shotEditor.getByText('图片 8',{exact:true}).waitFor()
  assert.equal(await shotEditor.locator('.reference-chip').count(),8)
  const shotText=await shotEditor.innerText()
  for(const label of ['干将战袍','战熊的体型','马的体型','中路的空间','双剑的道具','补充画面细节','镜头原文']) assert(shotText.includes(label),label)
  await shotEditor.evaluate(el=>{
    for(const child of el.childNodes) if(child.nodeType===3)child.textContent=child.textContent.replace('战熊的体型、毛色与外观参考','锁住战熊肩背上的白毛')
    el.dispatchEvent(new InputEvent('input',{bubbles:true}))
  })
  const shotRequests=await page.evaluate(async()=>{
    const {useProjectStore}=await import('/src/stores/index.ts')
    const store=useProjectStore(),p=store.current,s=p.shots[0]
    const runner=await import('/src/services/canvas/runner.ts')
    store.updateShot(s.id,{omittedRefAssetIds:[p.subjects[0].designSheetAssetId]})
    const requests=[]
    for(const run of [()=>runner.generateShotImage(s),()=>runner.generateShotBoard(s),
      ()=>runner.regenerateShotFrame(s,'start'),()=>runner.regenerateShotFrame(s,'end')]){
      window.lastImageInput=undefined
      try{await run()}catch(e){if(!window.lastImageInput)throw e}
      requests.push(window.lastImageInput)
    }
    await store.save()
    return requests
  })
  for(const input of shotRequests){
    assert.equal(input.prompt.match(/参考绑定:/g)?.length,1)
    assert.equal(input.prompt.match(/^@\d+：/gm)?.length,input.count)
    assert.doesNotMatch(input.prompt,/音色参考|王昭君的外观/)
  }
  assert.match(shotRequests[0].prompt,/@3：锁住战熊肩背上的白毛/)
  assert.match(shotRequests[0].prompt,/镜头原文，保留四宫格布局。/)
  assert.match(shotRequests[2].prompt,/@8：衔接上一镜结束时的构图/)
  assert.match(shotRequests[3].prompt,/@8：保持本镜首帧的机位/)
  await page.reload()
  await shotEditor.getByText('图片 7',{exact:true}).waitFor()
  assert.match(await shotEditor.innerText(),/图片 3：锁住战熊肩背上的白毛/)
  console.log('PASS 分镜图片编辑器、五个出场角色、场景道具与补图、编辑后编号重排、首尾衔接和真实生成入口')
  assert.deepEqual(errors,[])
  console.log('PASS 正文编辑、旧用途迁移、角色场景出图、音色引用、刷新及 Wan 九图提交顺序')
} finally {
  await browser?.close()
  await vite?.close()
  await rm(dir,{recursive:true,force:true})
}
