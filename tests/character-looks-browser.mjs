import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { createRequire } from 'node:module'
import { createServer } from 'vite'

const { chromium } = createRequire(import.meta.url)(process.env.JULIU_PLAYWRIGHT_PATH || 'playwright')
const dir = await mkdtemp(path.join(os.tmpdir(), 'mesa-character-looks-'))
process.env.JULIU_EXECUTOR_DISABLED = '1'
process.env.JULIU_WORKSPACE_DIR = path.join(dir, 'workspaces')
process.env.JULIU_AGENT_DATA_DIR = path.join(dir, 'agent')
let vite, browser
try {
  vite = await createServer({ mode: 'web', envDir: path.resolve('scripts/pack-env'), cacheDir: path.join(dir, 'cache'),
    server: { host: '127.0.0.1', port: 5267, strictPort: true, watch: null } })
  await vite.listen()
  browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  const page = await browser.newPage({ viewport: { width: 1520, height: 1050 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/src/services/ai/image.ts*', async route => {
    const response = await route.fetch()
    const source = (await response.text()).replace(/\bconst\s+generateImage\s*=/, 'let generateImage =')
    await route.fulfill({ response, body: source + '\ngenerateImage = input => window.generateFixture(input);', contentType: 'application/javascript' })
  })
  await page.goto('http://127.0.0.1:5267')
  await page.waitForFunction(() => document.querySelector('#app')?.__vue_app__)
  await page.evaluate(async () => {
    const { useProjectStore, useAssetsStore } = await import('/src/stores/index.ts')
    const store = useProjectStore()
    const p = store.create('角色造型验收')
    p.playApproved = true
    p.script = { topic: '剧本', content: '林秋换上晚宴装。', playReady: true }
    p.subjects = [{ id: 'hero', name: '林秋', kind: 'person', description: '短发' }]
    p.shots = ['first', 'second'].map((id, index) => ({ id, index, title: '林秋出场', subjectIds: ['hero'], duration: 5, status: 'draft' }))
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 256
    const png = await new Promise(resolve => canvas.toBlob(resolve))
    await store.save()
    const portrait = await useAssetsStore().add(png, 'image', 'uploaded', { filename: '定妆头像.png', projectId: p.id })
    window.testCalls = []
    window.generateFixture = async input => {
      window.testCalls.push({ prompt: input.prompt, count: input.referenceImages?.length })
      if (window.testCalls.length === 3) throw Error('模拟转身图失败')
      return { blob: png, mimeType: png.type, prompt: input.prompt }
    }
    window.projectStore = store
    window.portraitId = portrait.id
    window.navigate = name => document.querySelector('#app').__vue_app__.config.globalProperties.$router.push(name)
    localStorage.setItem('aicut:guide:canvas', 'done')
    await store.save()
    await window.navigate('/images')
  })
  await page.getByRole('button', { name: '创建造型', exact: true }).click()
  await page.getByLabel('造型名称').fill('晚宴装')
  await page.getByRole('button', { name: '选用已有头像' }).click()
  await page.locator('.grid .card').first().click()
  await page.getByRole('button', { name: /选用$/, exact: false }).last().click()
  await page.getByRole('button', { name: '创建造型组' }).click()
  const groupButton = page.locator('.gframe-actions button').filter({ hasText: /先选定头像和全身图|生成缺少的表情图和转身图|造型图已齐备/ })
  await groupButton.first().waitFor()
  assert(await groupButton.isDisabled())
  const first = await page.evaluate(async () => {
    const p = window.projectStore.current
    const group = p.canvas.nodes.find(n => n.data.lookSubjectId)
    const nodes = p.canvas.nodes.filter(n => n.parentGroupId === group.id)
    const body = nodes.find(n => n.data.lookRole === 'body')
    const runner = await import('/src/services/canvas/runner.ts')
    await runner.runCanvasNode(body.id)
    return { count: nodes.length, label: group.data.label, picked: nodes.find(n => n.data.lookRole === 'portrait').data.outputAssetId === window.portraitId }
  })
  assert.deepEqual(first, { count: 4, label: '林秋 · 晚宴装', picked: true })
  await groupButton.click()
  await page.waitForFunction(() => window.testCalls.length === 3 && document.querySelector('.custom-group .gen')?.disabled === false)
  await groupButton.click()
  await page.getByRole('button', { name: '造型图已齐备' }).waitFor()
  assert.deepEqual(await page.evaluate(() => window.testCalls.map(c => c.count)), [1, 2, 2, 2])
  await page.evaluate(() => window.navigate('/storyboard'))
  const select = page.getByLabel('林秋 · 本镜造型').first()
  await select.selectOption({ label: '林秋 · 晚宴装' })
  const results = await page.evaluate(async () => {
    const store = window.projectStore
    const { collectShotBoardRefIds, collectShotKeyframeRefIds, collectShotVideoRefIds } = await import('/src/utils/consistency.ts')
    const { createCharacterLook } = await import('/src/services/canvas/characterLooks.ts')
    const p = store.current, shot = p.shots[0], chosen = shot.subjectLooks.hero
    const turn = p.canvas.nodes.find(n => n.data.lookRole === 'turnaround')
    const { resolvedCanvasReferenceAssetIds } = await import('/src/services/canvas/references.ts')
    const child = role => p.canvas.nodes.find(n => n.parentGroupId === chosen.groupId && n.data.lookRole === role)
    const refs = resolvedCanvasReferenceAssetIds(p, turn)
    const ordered = refs[0] === child('portrait').data.outputAssetId && refs[1] === child('body').data.outputAssetId
    const picked = chosen.assetId === turn.data.outputAssetId
    store.assignCanvasNodeAsset(turn.id, window.portraitId)
    const other = createCharacterLook(p, p.subjects[0], '日常装')
    store.setCanvas(other.graph)
    const ids = [collectShotBoardRefIds, collectShotKeyframeRefIds, collectShotVideoRefIds].map(fn => fn(shot, p).ids)
    const otherShot = collectShotVideoRefIds(p.shots[1], p).ids
    await store.save()
    return { ordered, picked, asset: chosen.assetId, ids, otherShot }
  })
  assert(results.picked && results.ordered)
  assert.deepEqual(results.ids, Array(3).fill([results.asset]))
  assert.deepEqual(results.otherShot, [])
  await page.reload()
  await page.getByLabel('林秋 · 本镜造型').first().waitFor()
  assert.match(await page.getByLabel('林秋 · 本镜造型').first().locator('option:checked').innerText(), /晚宴装（已选版本）/)
  assert.equal(await page.getByLabel('林秋 · 本镜造型').first().locator('option').filter({ hasText: '日常装' }).evaluate(option => option.disabled), true)
  const recovered = page.getByLabel('林秋 · 本镜造型').first()
  await recovered.selectOption({ label: '默认人设' })
  assert.equal(await recovered.inputValue(), '')
  assert.deepEqual(errors, [])
  console.log('PASS 头像选用、四节点、参考顺序、失败续作、多套造型、分镜引用与版本持久化')
} finally {
  await browser?.close()
  await vite?.close()
  await rm(dir, { recursive: true, force: true })
}
