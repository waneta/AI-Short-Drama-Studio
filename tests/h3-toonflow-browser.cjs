// Run against the local Vite web app. All provider requests are isolated fixtures.
const assert = require('node:assert/strict')
const { chromium } = require('playwright')

async function main() {
  const origin = process.env.JULIU_TEST_URL || 'http://127.0.0.1:5173'
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
    args: ['--no-sandbox', '--disable-dev-shm-usage']
  })
  const base = ['integrated_multimodal_description', 'overall_soundscape', 'non_diegetic_music']
  const ref = ['subject_definitions', 'summary', 'retention_analysis', 'detailed_description', ...base.slice(1)]
  const headers = text => [...text.matchAll(/^(\w+):$/gm)].map(match => match[1])
  const body = '[Shot 1] Mei turns the sign marked "收件".\n[Shot 2] At 00:03.000, the camera cuts to the wet envelope.'
  const llm = [], video = []
  try {
    const page = await browser.newPage()
    await page.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin === origin) return route.continue()
      if (url.hostname !== 'fixture-h3.invalid') return route.abort()
      const request = route.request().postDataJSON()
      if (url.pathname.endsWith('/chat/completions')) {
        const input = JSON.parse(request.messages.find(m => m.role === 'user').content)
        const guide = request.messages[0].content
        assert.equal(guide.includes('# Full-Reference Mode Rewrite Output Format Guide'), input.mode === 'R2VA')
        assert.equal(guide.includes('# Video Prompt Writing Guide (T2VA / I2VA / FL2VA / L2VA)'), input.mode !== 'R2VA')
        llm.push(input.mode)
        const fields = input.mode === 'R2VA' ? {
          subject_definitions: '<Subject 1> is Mei from <Picture 1>.',
          summary: '[reference generation] Mei turns a sign.',
          retention_analysis: '<Subject 1>: fully_preserved.',
          detailed_description: body
        } : { integrated_multimodal_description: body }
        fields.overall_soundscape = 'Rain on glass.'
        fields.non_diegetic_music = 'N/A'
        return route.fulfill({ json: { choices: [{ message: { content: JSON.stringify(fields) } }] } })
      }
      if (url.pathname.endsWith('/videos/generations')) {
        video.push(request.prompt)
        return route.fulfill({ json: { data: [{ url: 'data:video/mp4;base64,AAAAAA==' }] } })
      }
      return route.abort()
    })
    await page.goto(origin)
    const modes = await page.evaluate(async body => {
      const { composeH3VideoPrompt: compose, validateH3Prompt: validate, buildH3ImageSlots } = await import('/src/services/ai/h3Prompt.ts')
      const imageSlots = buildH3ImageSlots([{ kind: 'character', name: 'Mei' }])
      const input = { duration: 7, prompt: body, imageSlots }
      const modes = Object.fromEntries(['T2VA','I2VA','FL2VA','L2VA','R2VA'].map(mode => [mode, compose({ ...input, mode })]))
      const legacy = modes.I2VA.replace(body, body + '\nMei (S1) whispers: <d>[Chinese, soft voice] 等我。</d>')
        .replace('N/A', 'Solo violin.')
      const migrated = compose({ ...input, prompt: legacy, mode: 'R2VA', audioReferenceCount: 1 })
      return { ...modes, migrated, valid: validate(migrated, ['等我。'], 7).valid,
        direct: compose({ ...input, mode: 'R2VA', prompt: 'Rain.\n对白：梅：等我到 10:30！' }),
        twice: compose({ ...input, prompt: migrated, mode: 'R2VA', audioReferenceCount: 1 }),
        late: validate(migrated.replace('00:03.000', '00:07.000'), ['等我。'], 7).valid,
        silent: compose({ ...input, mode: 'R2VA', prompt: migrated, voiceMode: 'none' }),
        narrator: compose({ ...input, mode: 'R2VA', prompt: migrated, voiceMode: 'voiceover', voiceover: 'Mei：等我。' }) }
    }, body)
    for (const mode of ['T2VA','I2VA','FL2VA','L2VA']) assert.deepEqual(headers(modes[mode]), base)
    assert.ok(modes.T2VA.startsWith(base[0]))
    assert.match(modes.I2VA, /^For the target video, at 0\.00 seconds/)
    assert.match(modes.FL2VA.split('\n')[0], /Picture 2 \(from Shot 2\).*7\.00-second/)
    assert.match(modes.L2VA.split('\n')[0], /<Picture 1> \(from \[Shot 2\]\).*7\.00-second/)
    assert.deepEqual(headers(modes.R2VA), ref)
    assert.ok(modes.R2VA.startsWith(ref[0]))
    assert.match(modes.migrated, /<Audio 1>/)
    assert.match(modes.migrated, /soft voice\) <d>\[Chinese\] 等我。<\/d>/)
    assert.ok(modes.migrated.includes('"收件"') && modes.migrated.includes('Solo violin.'))
    assert.match(modes.direct, /<d>\[Chinese\] 等我到 10:30！<\/d>/)
    assert.equal(modes.direct.split('等我到').length, 2)
    assert.equal(modes.twice, modes.migrated)
    assert.equal(modes.valid, true)
    assert.equal(modes.late, false)
    assert.ok(!modes.silent.includes('<d>') && modes.silent.includes('"收件"'))
    assert.match(modes.narrator, /says in an off-screen voiceover: <d>\[Chinese\] 等我。<\/d>/)
    const saved = await page.evaluate(async () => {
      const { useProjectStore, useSettingsStore } = await import('/src/stores/index.ts')
      const { optimizeFreeformVideoPrompt, optimizeShotVideoPrompt } = await import('/src/services/canvas/runner.ts')
      const { previewShotVideoPrompt } = await import('/src/utils/nodePrompt.ts')
      const { generateVideo } = await import('/src/services/ai/video.ts')
      const projects = useProjectStore(), settings = useSettingsStore()
      projects.create('H3 fixture')
      const profile = { id: 'fixture-h3', name: 'Fixture', baseUrl: 'https://fixture-h3.invalid', workflowId: 'MiniMax-H3',
        apiKey: 'fixture', provider: 'custom', adapter: { type: 'http-custom' }, stillMode: 'identity', promptStyle: 'formatted' }
      settings.update({ assistantEngine: 'api', activeVideoId: profile.id, video: profile,
        videos: [profile, { ...profile, id: 'other', workflowId: 'other-model' }],
        llm: { baseUrl: 'https://fixture-h3.invalid/v1', apiKey: 'fixture', model: 'fixture' } })
      const prompt = '小梅翻过写着"收件"的牌子。'
      projects.addCanvasNode({ id: 'free', type: 'videoGen', position: { x: 0, y: 0 }, status: 'idle',
        data: { label: '首帧', videoModel: 'h3', videoGenerationMode: 'image', firstFrameAssetId: 'first',
          videoProfileId: profile.id, duration: 7, prompt } })
      const free = await optimizeFreeformVideoPrompt('free')
      const shot = { id: 's', index: 0, title: 'Lamp', duration: 7, visualPrompt: prompt, videoPrompt: prompt,
        compiledVideoPrompt: prompt, audioMode: 'none', videoProfileId: profile.id, referenceAssetIds: ['a'] }
      projects.setShots([shot])
      const current = projects.current.shots[0]
      const formatted = await optimizeShotVideoPrompt(current)
      const preview = previewShotVideoPrompt(projects.current.shots[0], projects.current)
      const media = { duration: 7, width: 640, height: 480, videoProfileId: profile.id,
        videoGenerationMode: 'reference', imageBlob: new Blob(['fixture'], { type: 'image/png' }) }
      await generateVideo({ ...media, prompt: formatted })
      await generateVideo({ ...media, prompt })
      await generateVideo({ ...media, prompt, videoProfileId: 'other' })
      return { free, formatted, preview, prompt, savedShot: projects.current.shots[0].compiledVideoPrompt,
        savedFree: projects.current.canvas.nodes.find(n => n.id === 'free').data.prompt }
    })
    assert.equal(saved.savedFree, saved.free)
    assert.equal(saved.savedShot, saved.formatted)
    assert.equal(saved.preview, saved.formatted)
    assert.deepEqual(headers(saved.free), base)
    assert.deepEqual(headers(saved.formatted), ref)
    assert.deepEqual(llm, ['I2VA','R2VA'])
    assert.equal(video.length, 3)
    assert.equal(video[0], saved.formatted)
    assert.deepEqual(headers(video[1]), ref)
    assert.ok(video[1].includes(saved.prompt))
    assert.equal(video[2], saved.prompt)
    console.log('PASS Toonflow H3 modes, migration, dialogue, optimization, saved drafts, preview and provider payloads')
  } finally { await browser.close() }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
