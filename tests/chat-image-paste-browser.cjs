// Isolated browser context with a synthetic clipboard and intercepted provider requests.
const assert = require('node:assert/strict')
const { chromium } = require('playwright')

async function main() {
  const origin = process.env.JULIU_TEST_URL || 'http://127.0.0.1:5173'
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  try {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } })
    const sent = [], codex = []
    await page.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin === origin && url.pathname.startsWith('/__juliu-codex/')) {
        if (url.pathname.endsWith('/run')) {
          codex.push(route.request().postDataJSON())
          return route.fulfill({ contentType: 'application/x-ndjson', body: JSON.stringify({ type: 'done', text: '图片已送达 Codex 测试端' }) + '\n' })
        }
        return route.fulfill({ json: { available: true, authenticated: true, models: [] } })
      }
      if (url.origin === origin) return route.continue()
      if (url.origin !== 'https://paste-fixture.invalid') return route.abort()
      sent.push(route.request().postDataJSON())
      return route.fulfill({ json: { choices: [{ message: { content: '图片已送达 API 测试端' }, finish_reason: 'stop' }] } })
    })
    await page.goto(origin)
    await page.waitForFunction(() => !!document.querySelector('#app')?.__vue_app__)
    await page.evaluate(async () => {
      const { useProjectStore, useSettingsStore } = await import('/src/stores/index.ts')
      localStorage.setItem('aicut:guide:canvas', 'done')
      const project = useProjectStore()
      project.create('剪贴板测试')
      useSettingsStore().update({ assistantEngine: 'api', llm: { baseUrl: 'https://paste-fixture.invalid/v1', apiKey: 'fixture', model: 'fixture' } })
      await project.save()
      await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/studio')
    })
    await page.locator('.vue-flow').waitFor()
    if (await page.locator('.agent-toggle').isVisible()) await page.locator('.agent-toggle').click()
    const editor = page.getByRole('textbox', { name: '和 AI 导演对话' })
    const send = page.getByRole('button', { name: '发送消息', exact: true })
    const preview = page.locator('.attach-chip img')
    async function paste(colors) {
      const prevented = await editor.evaluate(async (el, colors) => {
        const data = new DataTransfer()
        for (const color of colors) {
          const canvas = document.createElement('canvas')
          canvas.width = canvas.height = 24
          const ctx = canvas.getContext('2d')
          ctx.fillStyle = color
          ctx.fillRect(0, 0, 24, 24)
          const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
          data.items.add(new File([png], color + '.png', { type: 'image/png' }))
        }
        return !el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
      }, colors)
      assert.ok(prevented)
    }
    assert.ok(await editor.evaluate(el => {
      const data = new DataTransfer()
      data.setData('text/plain', '保留普通粘贴')
      return el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    }))
    await editor.fill('对比这两张图片')
    await paste(['red', 'blue', 'green'])
    await preview.nth(2).waitFor()
    await page.locator('.attach-chip').filter({hasText:'blue.png'}).getByRole('button').click()
    const urls = await preview.evaluateAll(tags => tags.map(tag => tag.src))
    assert.equal(urls.length, 2)
    assert.notEqual(urls[0], urls[1])
    assert.equal(sent.length + codex.length, 0)
    assert.equal(await editor.inputValue(), '对比这两张图片')
    await send.click()
    await page.getByText('图片已送达 API 测试端', { exact: true }).first().waitFor()
    const parts = sent.at(-1).messages.at(-1).content
    assert.ok(parts[0].text.includes('对比这两张图片'))
    assert.deepEqual(parts.slice(1).map(part => [part.type, part.image_url.url]), urls.map(url => ['image_url',url]))
    assert.equal(await preview.count(), 0)
    await page.evaluate(async () => (await import('/src/stores/index.ts')).useSettingsStore().update({ assistantEngine:'codex' }))
    await editor.waitFor()
    await paste(['purple'])
    await preview.waitFor()
    const image = await preview.getAttribute('src')
    assert.equal(await editor.inputValue(), '')
    await send.click()
    await page.getByText('图片已送达 Codex 测试端', { exact: true }).first().waitFor()
    assert.deepEqual(codex.at(-1).images, [image])
    assert.ok(!codex.at(-1).prompt.includes('base64,'))
    assert.equal(sent.length, 1)
    console.log('PASS text paste, multiple previews, removal, multimodal LLM API request, Codex image-only request')
  } finally { await browser.close() }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
