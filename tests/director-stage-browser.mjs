import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'vite'

const { chromium } = createRequire(import.meta.url)(process.env.JULIU_PLAYWRIGHT_PATH || 'playwright')
const dir = await mkdtemp(path.join(os.tmpdir(), 'mesa-previs-'))
process.env.JULIU_EXECUTOR_DISABLED = '1'
process.env.JULIU_WORKSPACE_DIR = path.join(dir, 'workspaces')
process.env.JULIU_AGENT_DATA_DIR = path.join(dir, 'agent')
let vite, browser
try {
  vite = await createServer({
    mode: 'web',
    envDir: path.resolve('scripts/pack-env'),
    cacheDir: path.join(dir, 'vite-cache'),
    server: { host: '127.0.0.1', port: 5278, strictPort: true, watch: null }
  })
  await vite.listen()
  browser = await chromium.launch({
    executablePath: '/usr/bin/google-chrome',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  })
  const page = await browser.newPage({ viewport: { width: 1500, height: 960 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/src/services/ai/image.ts*', async (route) => {
    const response = await route.fetch()
    const source = (await response.text()).replace(/\bconst\s+generateImage\s*=/, 'let generateImage =')
    await route.fulfill({
      response,
      contentType: 'application/javascript',
      body:
        source +
        `\ngenerateImage = async input => { if(!input.referenceImages?.length || !input.prompt.includes('参考绑定:'))throw Error('缺少白模参考');return {blob:input.referenceImages[0],mimeType:'image/png',prompt:input.prompt} };`
    })
  })
  await page.goto('http://127.0.0.1:5278')
  await page.waitForFunction(() => document.querySelector('#app')?.__vue_app__)
  await page.evaluate(async () => {
    const { useProjectStore } = await import('/src/stores/index.ts')
    const store = useProjectStore()
    await store.createNamed('导演台验收')
    store.current.scenes = [{ id: 'bridge', name: '断桥', description: '雨后的青石桥面' }]
    store.current.shots = [
      { id: 'shot1', index: 0, title: '隔湖', sceneId: 'bridge', subjectIds: [], status: 'draft', duration: 6 }
    ]
    localStorage.setItem('aicut:guide:canvas', 'done')
    await store.save()
    await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/studio')
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.locator('.canvas-activity-rail').getByTitle('添加节点').click()
  await button('添加 3D 导演台').click()
  await button('打开导演台').click()
  await button('添加物件').click()
  await page.getByLabel('物件类型').selectOption('actor')
  await button('添加物件').click()
  await page.getByLabel('关联场景').selectOption('bridge')
  await page.getByLabel('机位名称').fill('断桥环境')
  await button('发送草图到图片节点').click()
  await button('更新图片节点草图').waitFor()
  async function outputs() {
    return page.evaluate(async () => {
      const { useProjectStore, useAssetsStore } = await import('/src/stores/index.ts')
      const p = useProjectStore().current,
        assets = useAssetsStore()
      return Promise.all(
        p.canvas.nodes
          .filter((n) => n.data.previsSource)
          .map(async (n) => {
            const id = n.data.previsSource.draftId,
              blob = await assets.getBlob(id),
              bitmap = await createImageBitmap(blob)
            const canvas = document.createElement('canvas')
            canvas.width = 64
            canvas.height = 64
            const ctx = canvas.getContext('2d')
            ctx.drawImage(bitmap, 0, 0, 64, 64)
            const pixels = ctx.getImageData(0, 0, 64, 64).data
            let colors = new Set()
            for (let i = 0; i < pixels.length; i += 4) colors.add(pixels.slice(i, i + 3).join(','))
            const result = {
              id: n.id,
              draft: id,
              width: bitmap.width,
              height: bitmap.height,
              colors: colors.size,
              prompt: n.data.prompt,
              refs: n.data.referenceAssetIds
            }
            bitmap.close()
            return result
          })
      )
    })
  }
  const [first] = await outputs()
  assert.deepEqual([first.width, first.height], [1280, 720])
  assert(first.colors > 3)
  assert.match(first.prompt, /参考绑定:/)
  assert.match(first.prompt, /雨后的青石/)
  await page.evaluate(async (id) => {
    const { runCanvasNode } = await import('/src/services/canvas/runner.ts')
    await runCanvasNode(id)
  }, first.id)
  await button('采用当前成图为场景锚点').click()
  const anchor = await page.evaluate(async () => {
    const { useProjectStore } = await import('/src/stores/index.ts')
    return useProjectStore().current.scenes[0].plateAssetId
  })
  assert(anchor && anchor !== first.draft)
  await button('＋ 从当前视角新增机位').click()
  await page.getByLabel('拍摄用途').selectOption('start')
  await page.getByLabel('关联分镜').selectOption('shot1')
  await page.getByLabel('画幅', { exact: true }).selectOption('9:16')
  await page.getByLabel('X', { exact: true }).fill('2')
  await page.getByLabel('X', { exact: true }).press('Tab')
  await button('发送草图到图片节点').click()
  await button('更新图片节点草图').waitFor()
  const [, shot] = await outputs()
  assert.deepEqual([shot.width, shot.height], [720, 1280])
  assert(shot.colors > 3)
  assert(shot.refs.includes(anchor))
  await button('更新图片节点草图').click()
  await button('更新图片节点草图').waitFor()
  const revised = await outputs()
  assert.equal(revised.length, 2)
  assert.equal(revised[0].draft, first.draft)
  assert.equal(revised[1].id, shot.id)
  assert(!revised[1].refs.includes(shot.draft))
  await button('保存并返回画布').click()
  await page.reload()
  await button('打开导演台').click()
  await button('机位视角').click()
  assert.equal(await page.getByLabel('机位名称').inputValue(), '机位 2')
  await page.getByRole('button', { name: '人物 1', exact: true }).click()
  assert.equal(await page.getByLabel('X', { exact: true }).inputValue(), '2')
  await button('导演视角').click()
  assert.equal(await page.getByLabel('X', { exact: true }).inputValue(), '0')
  await button('资源').click()
  await button('＋ 球体').click()
  await button('场景').click()
  await button('球体 1').waitFor()
  async function number(label, value) {
    const input = page.getByLabel(label, { exact: true })
    await input.fill(String(value))
    await input.press('Tab')
  }
  await button('移动 V').click()
  async function dragXAxis(dx, dy) {
    const gizmo = await page.getByLabel('三维预演视窗').evaluate((canvas) => {
      const readback = document.createElement('canvas')
      readback.width = canvas.width
      readback.height = canvas.height
      const ctx = readback.getContext('2d')
      ctx.drawImage(canvas, 0, 0)
      const { data } = ctx.getImageData(0, 0, readback.width, readback.height)
      const pixels = []
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] < 180 || data[i + 1] > 95 || data[i + 2] > 95) continue
        const index = i / 4
        pixels.push([index % readback.width, Math.floor(index / readback.width)])
      }
      if (!pixels.length) throw Error('变换手柄没有绘制 X 轴')
      pixels.sort((a, b) => a[0] - b[0])
      const [x, y] = pixels[Math.floor(pixels.length * 0.87)]
      const rect = canvas.getBoundingClientRect()
      return [rect.left + x * rect.width / readback.width, rect.top + y * rect.height / readback.height]
    })
    await page.mouse.move(...gizmo)
    await page.mouse.down()
    await page.mouse.move(gizmo[0] + dx, gizmo[1] + dy, { steps: 8 })
    await page.mouse.up()
  }
  const xBeforeDrag = await page.getByLabel('X', { exact: true }).inputValue()
  await dragXAxis(75, 0)
  assert.notEqual(await page.getByLabel('X', { exact: true }).inputValue(), xBeforeDrag)
  await button('旋转 R').click()
  await dragXAxis(35, -52)
  assert.notEqual(await page.getByLabel('旋转 X °', { exact: true }).inputValue(), '0')
  await number('旋转 X °', 30)
  await button('缩放 F').click()
  await dragXAxis(50, 0)
  assert.notEqual(await page.getByLabel('缩放 宽', { exact: true }).inputValue(), '1')
  await number('缩放 宽', 1)
  await number('缩放 高', 1)
  await number('等比缩放（目标高度）', 1.5)
  assert.equal(await page.getByLabel('缩放 宽', { exact: true }).inputValue(), '1.5')
  await button('人物 1').click()
  await button('姿势').click()
  await button('T型').click()
  await page.getByText('左肩', { exact: true }).click()
  assert.equal(await page.getByLabel('左肩 Z 角度').inputValue(), '90')
  await number('左肩 Z 角度', 70)
  await button('动画时间轴').click()
  await button('添加关键帧').click()
  await number('时长（秒）', 2)
  await number('时间（秒）', 2)
  await button('招手').click()
  await button('添加关键帧').click()
  await number('时间（秒）', 1)
  assert.equal(await page.getByLabel('左肩 Z 角度').inputValue(), '39.5')
  await button('机位 2 分镜起幅').click()
  await button('回到起点').click()
  await button('添加关键帧').click()
  await number('时间（秒）', 2)
  await number('机位 X', 3)
  await button('添加关键帧').click()
  await number('时间（秒）', 1)
  assert.equal(await page.getByLabel('机位 X', { exact: true }).inputValue(), '5')
  await button('画幅').click()
  await button('9:16').click()
  await page.locator('.view-tools').getByRole('button', { name: '截图', exact: true }).click()
  await page.getByRole('link', { name: '下载 PNG' }).waitFor()
  const screenshot = await page.locator('.selected-capture').evaluate(async (image) => {
    await image.decode()
    return [image.naturalWidth, image.naturalHeight]
  })
  assert.deepEqual(screenshot, [720, 1280])
  await button('播放').click()
  await button('暂停').waitFor()
  await button('播放').waitFor()
  await button('保存并返回画布').click()
  await page.reload()
  await button('打开导演台').click()
  await button('动画时间轴').click()
  await button('机位 · 机位 2').waitFor()
  await button('物件 · 人物 1').waitFor()
  await button('导出视频到画布').click()
  await page.waitForSelector('dialog.studio', { state: 'detached', timeout: 30_000 })
  const clip = await page.evaluate(async () => {
    const { useProjectStore, useAssetsStore } = await import('/src/stores/index.ts')
    const node = useProjectStore().current.canvas.nodes.find((entry) => entry.data.label?.endsWith('白模动画'))
    const blob = node && await useAssetsStore().getBlob(node.data.outputAssetId)
    return { type: node?.type, status: node?.status, size: blob?.size }
  })
  assert.equal(clip.type, 'videoGen')
  assert.equal(clip.status, 'success')
  assert(clip.size > 1000)
  await button('打开导演台').click()
  await button('机位视角').click()
  await button('机位 2 分镜起幅').click()
  await page.getByRole('button', { name: /打开图片节点/ }).click()
  await page.waitForSelector('dialog.studio', { state: 'detached' })
  assert.deepEqual(errors, [])
  console.log(
    'PASS · real 3D rendering, landscape and portrait PNGs, prompt binding, scoped re-export, saved camera and actor placement, model library, transforms, posing, tracks, screenshot and video'
  )
} finally {
  await browser?.close()
  await vite?.close()
  await rm(dir, { recursive: true, force: true })
}
