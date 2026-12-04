/** Asset sheet background contract through real canvas pixels and synthetic image/LLM endpoints. */
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { createServer as httpServer } from 'node:http'
import { createRequire } from 'node:module'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
const require = createRequire(import.meta.url)
const { chromium } = require(process.env.JULIU_PLAYWRIGHT_PATH || 'playwright')
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'juliu-asset-background-'))
process.env.JULIU_WORKSPACE_DIR = path.join(temp, 'workspaces')
process.env.JULIU_AGENT_DATA_DIR = path.join(temp, 'agent')
let vite, browser
const requests = [], errors = [], blocked = []
let fixture, imageFailure = false, respondWithUrl = false, llmCalls = 0
const model = httpServer(async (req, res) => {
  for await (const chunk of req) { /* Drain the synthetic text request. */ }
  llmCalls++
  const text = '【16:9】「林川」角色四视图，背景纯白（#FFFFFF）。衣领以窄布条包边，前襟扣袢连接内外两层。'
  const item = { id:'msg_background', type:'message', role:'assistant', status:'completed', content:[{ type:'output_text', text, annotations:[] }] }
  res.writeHead(200, { 'Content-Type':'text/event-stream' })
  const send = event => res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n')
  send({ type:'response.created', response:{ id:'resp_background', status:'in_progress', output:[] } })
  send({ type:'response.output_item.added', output_index:0, item:{ ...item, content:[] } })
  send({ type:'response.output_text.delta', output_index:0, content_index:0, delta:text })
  send({ type:'response.output_item.done', output_index:0, item })
  send({ type:'response.completed', response:{ id:'resp_background', status:'completed', output:[item], usage:{ input_tokens:100, output_tokens:100, total_tokens:200 } } })
  res.end()
})
try {
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve))
  vite = await createServer({ mode: 'web', envDir: path.resolve('scripts/pack-env'), cacheDir: path.join(temp, 'vite-cache'), server: { host: '127.0.0.1', port: 5234, strictPort: true, watch: null } })
  await vite.listen()
  const origin = 'http://127.0.0.1:5234'
  browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  const page = await browser.newPage()
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url())
    if (url.origin === origin && url.pathname === '/background-fixture.png') return route.fulfill({ contentType: 'image/png', body: Buffer.from(fixture, 'base64') })
    if (url.origin === origin) return route.continue()
    if (url.origin !== 'https://asset-background.invalid') { blocked.push(url.href); return route.abort() }
    if (url.pathname === '/v1/chat/completions') return route.fulfill({ json: { choices: [{ message: { role: 'assistant', content: '【16:9】「林川」角色四视图，背景纯白（#FFFFFF）。衣领以窄布条包边，前襟扣袢连接内外两层。' }, finish_reason: 'stop' }] } })
    if (!url.pathname.startsWith('/v1/images/')) { blocked.push(url.href); return route.abort() }
    requests.push({ path: url.pathname, type: req.headers()['content-type'], body: req.postData() })
    if (imageFailure) return route.fulfill({ status: 400, json: { error: { message: 'fixture rejected', param: 'background' } } })
    return route.fulfill({ json: { data: [respondWithUrl ? { url: origin + '/background-fixture.png' } : { b64_json: fixture }] } })
  })
  await page.goto(origin)
  await page.waitForFunction(() => !!document.querySelector('#app')?.__vue_app__)
  fixture = await page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 96
    const ctx = canvas.getContext('2d'), pixels = ctx.createImageData(160, 96)
    let seed = 123456789
    for (let y = 10; y < 86; y++) for (let x = 10; x < 150; x++) {
      const i = (y * 160 + x) * 4
      for (let c = 0; c < 3; c++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; pixels.data[i + c] = seed >>> 24 }
      pixels.data[i + 3] = 255
    }
    pixels.data.set([255, 0, 0, 128], (1 * 160 + 1) * 4)
    pixels.data.set([20, 40, 60, 255], (48 * 160 + 80) * 4)
    ctx.putImageData(pixels, 0, 0)
    const b64 = canvas.toDataURL('image/png').split(',')[1]
    window.fixtureBlob = new Blob([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], { type: 'image/png' })
    window.inspectPixels = async blob => {
      const image = await createImageBitmap(blob), c = document.createElement('canvas'); c.width = image.width; c.height = image.height
      const context = c.getContext('2d'); context.drawImage(image, 0, 0); image.close()
      const data = context.getImageData(0, 0, c.width, c.height).data
      let minAlpha = 255
      for (let i = 3; i < data.length; i += 4) minAlpha = Math.min(minAlpha, data[i])
      return { width: c.width, height: c.height, minAlpha, corner: [...data.slice(0, 4)], edge: [...data.slice(644, 648)], subject: [...data.slice((48 * 160 + 80) * 4, (48 * 160 + 80) * 4 + 4)] }
    }
    return b64
  })
  const white = info => { assert.equal(info.width, 160); assert.equal(info.height, 96); assert.equal(info.minAlpha, 255); assert.deepEqual(info.corner, [255,255,255,255]); assert.deepEqual(info.subject, [20,40,60,255]); assert.equal(info.edge[0], 255); assert(Math.abs(info.edge[1] - 127) <= 1); assert(Math.abs(info.edge[2] - 127) <= 1) }
  const pixelChecks = await page.evaluate(async () => {
    const { ensureOpaqueWhiteBackground } = await import('/src/services/ai/imageBackground.ts')
    const output = await ensureOpaqueWhiteBackground(fixtureBlob)
    const canvas = document.createElement('canvas'); canvas.width = 7; canvas.height = 5; const ctx = canvas.getContext('2d'); ctx.fillStyle = '#123456'; ctx.fillRect(0, 0, 7, 5)
    const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
    const jpg = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg'))
    let bad = ''
    try { await ensureOpaqueWhiteBackground(new Blob(['not an image'])) } catch (e) { bad = e.message }
    return { output: await inspectPixels(output), samePng: (await ensureOpaqueWhiteBackground(png)) === png, sameJpg: (await ensureOpaqueWhiteBackground(jpg)) === jpg, bad }
  })
  white(pixelChecks.output); assert(pixelChecks.samePng && pixelChecks.sameJpg); assert(pixelChecks.bad.includes('图片已生成'))
  console.log('PASS 透明/半透明像素合成白底、主体与原尺寸保留、不透明 PNG/JPEG 原样返回、损坏文件明确报错')
  const promptChecks = await page.evaluate(async () => {
    const { compileAssetSheetPrompt, assetStyleBrief } = await import('/src/utils/assetSheetPrompt.ts')
    const { ensureAssetSheetWhiteBackground } = await import('/src/utils/assetSheetBackground.ts')
    const { lookFromTexts } = await import('/src/utils/visualStyle.ts')
    const script = { style: 'photorealistic', aesthetic: '一场暴风雪突然袭来', content: '**影像：** 西方史诗奇幻、真人实拍质感，ARRI Alexa 35、4K。暖黄夕阳侧逆光。\n林川说：“水彩风格”。' }
    const prompt = compileAssetSheetPrompt({ id:'s', kind:'person', name:'林川', description:'穿米白外套' }, 'subject', script)
    const manual = '【16:9】手工设计，背景必须是无缝纯白（#FFFFFF）。衣扣刻字“归”，保持服装颜色。'
    const locked = ensureAssetSheetWhiteBackground(manual)
    return { prompt, explicit: assetStyleBrief(script), weather: lookFromTexts('photorealistic', '一场暴风雪突然袭来'), custom: lookFromTexts('cinematic', '黏土风'), stable: locked === ensureAssetSheetWhiteBackground(locked), preserved: locked.includes(manual), first: locked.startsWith('背景必须为不透明') }
  })
  assert(promptChecks.prompt.indexOf('不透明') < promptChecks.prompt.indexOf('全片美术方向') || promptChecks.prompt.indexOf('全片美术方向') < 0)
  assert(promptChecks.prompt.includes('各视图清晰合焦')); assert(promptChecks.explicit.includes('真人实拍')); assert(!promptChecks.explicit.includes('夕阳')); assert(!promptChecks.prompt.includes('一场暴风')); assert(!promptChecks.prompt.includes('水彩'))
  assert.equal(promptChecks.weather.userNamed, false); assert.equal(promptChecks.custom.medium, '黏土风'); assert(promptChecks.stable && promptChecks.preserved && promptChecks.first)
  console.log('PASS 影像元数据正确识别、天气不再误作媒介、保留自定义画风及手工提示词、白底约束幂等')
  await page.evaluate(async endpoint => {
    const { useProjectStore, useSettingsStore } = await import('/src/stores/index.ts')
    const p = useProjectStore(), s = useSettingsStore(); await s.ensureHydrated(); await p.ensureLoaded(); await p.createNamed('资产白底隔离验收')
    const profile = { id:'background-fixture', name:'模拟图片接口', provider:'openai', baseUrl:'https://asset-background.invalid/v1', apiKey:'fixture-only', model:'gpt-image-2.5-flare' }
    s.update({ aiMode:'real', images:[profile], image:profile, activeImageId:profile.id, assistantEngine:'api' }); s.patchLlm({ baseUrl:endpoint, apiKey:'fixture-only', model:'gpt-6.2-sol' }); await s.flush()
    window.imageInput = { prompt:'【16:9】「林川」角色四视图，背景纯白（#FFFFFF）。', style:'photorealistic', width:1536, height:864, aspectRatio:'16:9' }
  }, `http://127.0.0.1:${model.address().port}/v1`)
  const direct = await page.evaluate(async () => {
    const { generateImage } = await import('/src/services/ai/image.ts')
    const output = await generateImage({ ...imageInput, outputBackground:'white' })
    return { pixels:await inspectPixels(output.blob), record:output.generation }
  })
  white(direct.pixels); assert.equal(JSON.parse(requests.at(-1).body).background, 'opaque'); assert.equal(direct.record.outputBackground, 'white'); assert.equal(direct.record.whiteBackgroundComposited, true); assert(direct.record.prompt.includes('禁止透明'))
  const edit = await page.evaluate(async () => {
    const { generateImage } = await import('/src/services/ai/image.ts')
    return inspectPixels((await generateImage({ ...imageInput, outputBackground:'white', referenceImages:[fixtureBlob] })).blob)
  })
  white(edit); assert.equal(requests.at(-1).path, '/v1/images/edits'); assert.match(requests.at(-1).body, /name="background"\r\n\r\nopaque/); assert.match(requests.at(-1).body, /name="image\[\]"/)
  respondWithUrl = true
  white(await page.evaluate(async () => { const { generateImage } = await import('/src/services/ai/image.ts'); return inspectPixels((await generateImage({ ...imageInput, outputBackground:'white' })).blob) }))
  respondWithUrl = false
  const free = await page.evaluate(async () => { const { generateImage } = await import('/src/services/ai/image.ts'); const output=await generateImage(imageInput); return { pixels:await inspectPixels(output.blob), record:output.generation } })
  assert.equal(free.pixels.minAlpha, 0); assert.equal(JSON.parse(requests.at(-1).body).background, undefined); assert.equal(free.record.outputBackground, undefined)
  white(await page.evaluate(async () => { const { generateImage } = await import('/src/services/ai/image.ts'); return inspectPixels((await generateImage({ ...imageInput, outputBackground:'white', model:'doubao-seedream-5.0-flash' })).blob) }))
  assert.equal(JSON.parse(requests.at(-1).body).background, undefined)
  console.log('PASS GPT 文生图 JSON / 参考图 multipart 请求 opaque，忽略参数的接口及 URL 返回仍得到白底；Seedream不收额外参数，自由生图保留透明')
  const optimized = await page.evaluate(async () => {
    const { optimizeAssetImagePrompt } = await import('/src/services/ai/assetPromptOptimization.ts')
    return optimizeAssetImagePrompt(imageInput.prompt, { assetType:'subject', asset:{ id:'s', name:'林川', kind:'person', description:'米白外套' }, script:'林川穿米白外套。', style:'写实摄影', context:{} })
  })
  assert.equal(llmCalls, 1); assert(optimized.startsWith('背景必须为不透明')); assert(optimized.includes('衣领以窄布条包边'))
  const generated = await page.evaluate(async () => {
    const { useProjectStore, useAssetsStore } = await import('/src/stores/index.ts')
    const { generateSubjectSheet, generatePropSheet } = await import('/src/services/canvas/runner.ts')
    const p = useProjectStore(), assets = useAssetsStore()
    const ref = await assets.add(fixtureBlob, 'image', 'uploaded', { projectId:p.current.id, filename:'reference.png' })
    p.current.script = { ...p.current.script, style:'photorealistic', content:'**影像：**真人实拍。\n林川穿米白外套，双剑是两柄直剑。', playReady:true }
    p.current.subjects = [{ id:'s', kind:'person', name:'林川', description:'穿米白外套', referenceAssetIds:[ref.id] }]
    p.current.props = [{ id:'p', name:'双剑', description:'成对银色直剑' }]
    p.syncCanvasFromProject(); await p.save()
    const subject = await generateSubjectSheet(p.current.subjects[0])
    const prop = await generatePropSheet(p.current.props[0])
    return { subject:await inspectPixels(await assets.getBlob(subject.id)), prop:await inspectPixels(await assets.getBlob(prop.id)), records:[subject.generation, prop.generation], projectId:p.current.id }
  })
  white(generated.subject); white(generated.prop); assert(generated.records.every(g => g.outputBackground === 'white' && g.whiteBackgroundComposited)); assert.equal(requests.at(-2).path, '/v1/images/edits'); assert.equal(requests.at(-1).path, '/v1/images/generations')
  const manifest = JSON.parse(await fs.readFile(path.join(temp,'workspaces',generated.projectId,'assets/manifest.json'),'utf8'))
  assert.equal(manifest.filter(a => a.generation?.whiteBackgroundComposited).length, 2)
  console.log('PASS 角色与成套道具经完整节点生成和素材保存流程均为白底，历史记录注明本地合成')
  imageFailure = true; const before = requests.length
  const rejected = await page.evaluate(async () => { const { generateImage } = await import('/src/services/ai/image.ts'); try { await generateImage({ ...imageInput, outputBackground:'white' }); return false } catch { return true } })
  assert(rejected); assert.equal(requests.length, before + 1); assert.deepEqual(errors, []); assert.deepEqual(blocked, [])
  console.log('PASS 上游失败仅提交一次；隔离临时项目，无真实推理、无用户项目改动')
} finally {
  await browser?.close(); await vite?.close(); await new Promise(resolve => model.close(resolve)); await fs.rm(temp, { recursive:true, force:true })
}
