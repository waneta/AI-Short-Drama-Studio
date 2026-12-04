// Run against the Vite dev server in an isolated Playwright browser context.
const { chromium } = require('playwright')
const assert = require('node:assert/strict')

async function main() {
  const origin = process.env.JULIU_TEST_URL || 'http://127.0.0.1:5173'
  const model = 'gpt-image-2.5-flare'
  const ids = Array.from({ length: 5 }, (_, i) => 'subject:sub_' + (i + 1))
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', args: ['--no-sandbox'] })
  try {
    const page = await browser.newPage()
    const imageCalls = [], videoCalls = [], unexpected = [], steps = []
    await page.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin === origin && route.request().method() === 'GET') return route.continue()
      if (url.origin === 'https://subject-image.invalid' && url.pathname === '/v1/images/generations') {
        imageCalls.push(route.request().postDataJSON().model)
        return route.fulfill({ status: 400, json: { error: { message: 'fixture image request captured' } } })
      }
      if (url.origin === 'https://video-fixture.invalid' && url.pathname.endsWith('/video-synthesis')) {
        const { model, parameters } = route.request().postDataJSON()
        videoCalls.push([model, parameters.duration])
        return route.fulfill({ status: 400, json: { message: 'fixture video request captured' } })
      }
      if (url.origin !== 'https://subject-chat.invalid') {
        unexpected.push(url.pathname)
        return route.abort()
      }
      const { messages } = route.request().postDataJSON()
      const last = messages.at(-1)
      let message, finish_reason = 'tool_calls'
      const call = (id, name, args) => ({ role: 'assistant', content: null, tool_calls: [
        { id, type: 'function', function: { name, arguments: JSON.stringify(args) } }
      ] })
      if (last.role === 'user') {
        message = call('find', 'findCanvasNodes', { type: 'subject' })
      } else if (last.tool_call_id === 'find') {
        const targets = JSON.parse(last.content).items.map(n => n.nodeId)
        steps.push(targets)
        message = call('bind', 'canvas_edit', { operation: 'setSubjectImageModel', args: { nodeIds: targets, imageProfileName: 'OpenAI', imageModel: model } })
      } else {
        steps.push(JSON.parse(last.content).receipts)
        finish_reason = 'stop'
        message = { role: 'assistant', content: '五个角色模型设置完成。' }
      }
      return route.fulfill({ json: { choices: [{ message, finish_reason }] } })
    })
    await page.goto(origin)
    await page.waitForFunction(() => !!document.querySelector('#app')?.__vue_app__)
    await page.evaluate(async model => {
      const { useProjectStore, useSettingsStore } = await import('/src/stores/index.ts')
      const p = useProjectStore(), s = useSettingsStore()
      const endpoint = (id, name, provider, model, models) => ({
        id, name, provider, model, models, apiKey: 'fixture', baseUrl: 'https://' + id + '.invalid/v1'
      })
      const primary = endpoint('unused-default', '默认', 'custom', 'other', [])
      const openai = endpoint('subject-image', '测试图片接入', 'openai', 'fixture-first', [model])
      s.update({ assistantEngine: 'api', aiMode: 'real', llm: { apiKey: 'fixture', model: 'fixture', baseUrl: 'https://subject-chat.invalid/v1' },
        image: primary, activeImageId: primary.id, images: [primary, openai] })
      localStorage.setItem('aicut:guide:canvas', 'done')
      p.create('角色模型隔离测试')
      p.setSubjects(Array.from({ length: 5 }, (_, i) => ({ id: 'sub_' + (i + 1), name: '演员' + i,
        kind: 'person', description: '邮递员', designSheetAssetId: 'old-' + i, designSheetHistoryIds: ['history-' + i] })))
      p.syncCanvasFromProject()
      await p.save()
      await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/studio')
      const api = await import('/src/services/canvas/toolRegistry.ts')
      window.action = action => api.executeRegisteredTool(action, { projectId: p.current.id, onLog() {} })
      window.query = (operation, args) => window.action({ tool: 'canvas_query', operation, args }).then(JSON.parse)
    }, model)
    await page.locator('.vue-flow').waitFor()
    const initial = await page.evaluate(async ids => ({
      free: (await query('findCanvasNodes', { type: 'imageGen' })).items,
      tools: (await query('getNodeTools', { nodeIds: ids })).every(row => row.actions.some(a => a.tool === 'update_node' && a.imageModel)),
      defaults: (await query('getCanvasNodes', { nodeIds: ids })).map(row => row.image)
    }), ids)
    assert.deepEqual(initial.free, [])
    assert.ok(initial.tools && initial.defaults.every(v => v.profileName === '默认' && v.model === 'other'))
    if (await page.locator('.agent-toggle').isVisible()) await page.locator('.agent-toggle').click()
    const composer = page.locator('.composer textarea')
    await composer.fill('把这五个角色的人设图模型改成 OpenAI 的 ' + model + '，只改设置，不出图。')
    await composer.press('Enter')
    await page.getByText('五个角色模型设置完成。', { exact: true }).first().waitFor()
    assert.deepEqual(steps[0], ids)
    assert.deepEqual(steps[1].map(r => r.nodeId), ids)
    assert.deepEqual(imageCalls, [])
    const checks = await page.evaluate(async ({ ids, model }) => {
      const { useProjectStore, useSettingsStore } = await import('/src/stores/index.ts')
      const p = useProjectStore(), s = useSettingsStore()
      const read = () => query('getCanvasNodes', { nodeIds: ids })
      const set = args => action({ tool: 'canvas_edit', operation: 'setSubjectImageModel', args })
      const failures = []
      async function expectFailure(fn) {
        try { await fn() } catch (e) { failures.push(e.message); return }
        throw Error('Expected tool to reject')
      }
      await action({ tool: 'update_node', nodeId: ids[0], imageProfileName: model })
      await action({ tool: 'nodeTools', operation: 'update_node', nodeId: ids[1], args: { imageModel: model } })
      await expectFailure(() => set({ nodeIds: [ids[0], 'script'], imageModel: 'other' }))
      await expectFailure(() => set({ nodeIds: ids, imageModel: 'missing' }))
      s.config.images.push({ ...s.config.images[1], id: 'duplicate', name: '另一个接入' })
      await expectFailure(() => set({ nodeIds: ids, imageModel: model }))
      s.config.images.pop()
      p.syncCanvasFromProject()
      await p.save()
      await p.load(p.current.id)
      return { images: (await read()).map(r => r.image), failures, active: s.config.activeImageId,
        assets: p.current.subjects.map(sub => [sub.designSheetAssetId, ...sub.designSheetHistoryIds]) }
    }, { ids, model })
    assert.ok(checks.images.every(image => image.model === model && image.profileName === '测试图片接入' && !image.inherited))
    assert.deepEqual(checks.assets, ids.map((_, i) => ['old-' + i, 'history-' + i]))
    assert.equal(checks.active, 'unused-default')
    assert.match(checks.failures[1], /找不到/)
    assert.match(checks.failures[2], /多个/)
    assert.deepEqual(imageCalls, [])
    const generation = await page.evaluate(async () => {
      const { useProjectStore } = await import('/src/stores/index.ts')
      const { generateSubjectSheet } = await import('/src/services/canvas/runner.ts')
      try { await generateSubjectSheet(useProjectStore().current.subjects[0]) }
      catch (e) { return e.message }
    })
    assert.deepEqual(imageCalls, [model], generation)
    const config = await page.evaluate(async model => {
      const { useProjectStore, useSettingsStore } = await import('/src/stores/index.ts')
      const p = useProjectStore(), s = useSettingsStore()
      const video = { id: 'test-video', name: '测试视频', provider: 'dashscope', baseUrl: 'https://video-fixture.invalid',
        apiKey: 'fixture', workflowId: 'wan2.6-t2v', promptStyle: 'scene-narrative', stillMode: 'keyframe' }
      s.update({ videos: [...s.config.videos, video] })
      p.setProps([{ id: 'key', name: '钥匙', description: '铜', designSheetAssetId: 'old-prop' }])
      p.setScenes([{ id: 'hall', name: '门厅', description: '晨光', plateAssetId: 'old-scene' }])
      p.setShots([{ id: 'opening', index: 0, title: '开场', duration: 5, compiledVideoPrompt: '晨光移过墙面',
        sceneId: 'hall', audioMode: 'none', videoAssetId: 'old-shot' }])
      p.syncCanvasFromProject()
      p.addCanvasNode({ id: 'free-video', type: 'videoGen', position: { x: 500, y: 500 }, status: 'success',
        data: { prompt: '晨光', outputAssetId: 'old-free', duration: 5 } })
      const images = ['prop:key', 'scene:hall'], videos = ['shotVideo:opening', 'free-video']
      const nodeIds = [...images, ...videos]
      const tools = await query('getNodeTools', { nodeIds })
      const edit = (operation, args) => action({ tool: 'canvas_edit', operation, args }).then(JSON.parse)
      const nodeTool = (nodeId, args) => action({ tool: 'nodeTools', nodeId, operation: 'update_node', args })
      await edit('setImageModel', { nodeIds: images, imageModel: model })
      await nodeTool(images[0], { imageModel: model })
      const result = await edit('setVideoModel', { nodeIds: videos, videoProfileName: video.name, duration: 10 })
      await nodeTool(videos[1], { videoModel: 'wan-prime' })
      const builtin = (await query('getCanvasNodes', { nodeIds: [videos[1]] }))[0].video
      await nodeTool(videos[1], { videoProfileName: video.name, duration: 10 })
      let rejected = 0
      for (const args of [{ nodeIds: [videos[0], images[0]], duration: 5 }, { nodeIds: videos, duration: 7 }]) {
        try { await edit('setVideoModel', args) } catch { rejected++ }
      }
      p.syncCanvasFromProject()
      await p.save()
      await p.load(p.current.id)
      const rows = await query('getCanvasNodes', { nodeIds })
      return { tools, rows, rejected, receipts: result.receipts.length, builtin,
        videoBound: p.current.shots[0].videoProfileId, globalVideo: s.config.activeVideoId }
    }, model)
    assert.ok(config.tools.every(row => row.actions.some(a => a.tool === 'update_node' && (a.imageModel || a.videoProfileName))))
    assert.deepEqual(config.rows.map(r => r.output), ['old-prop', 'old-scene', 'old-shot', 'old-free'])
    assert.ok(config.rows.slice(0, 2).every(r => r.image.model === model))
    assert.ok(config.rows.slice(2).every(r => r.video.profileName === '测试视频' && r.duration === 10))
    assert.equal(config.videoBound, 'test-video')
    assert.notEqual(config.globalVideo, 'test-video')
    assert.equal(config.rejected, 2)
    assert.equal(config.receipts, 2)
    assert.equal(config.builtin.videoModel, 'wan-prime')
    assert.deepEqual(imageCalls, [model])
    assert.deepEqual(videoCalls, [])
    const requests = await page.evaluate(async () => {
      const { useProjectStore } = await import('/src/stores/index.ts')
      const runner = await import('/src/services/canvas/runner.ts')
      const p = useProjectStore().current
      const results = []
      for (const submit of [() => runner.generatePropSheet(p.props[0]), () => runner.generateScenePlate(p.scenes[0]),
        () => runner.generateFreeformVideo('free-video'), () => runner.generateShotVideo(p.shots[0])]) {
        try { await submit() } catch (error) { results.push(error.message) }
      }
      return results
    })
    assert.deepEqual(imageCalls, [model, model, model], JSON.stringify(requests))
    assert.deepEqual(videoCalls, [['wan2.6-t2v', 10], ['wan2.6-t2v', 10]], JSON.stringify(requests))
    assert.deepEqual(unexpected, [])
    console.log('PASS role, prop, scene, shot and free video configuration, atomic errors, persistence and captured generation requests')
  } finally { await browser.close() }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
