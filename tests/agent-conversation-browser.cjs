const {chromium}=require('playwright')
const assert=require('node:assert/strict')
const origin=process.env.JULIU_TEST_URL || 'http://127.0.0.1:5176'
const content='已调整选中镜头的时长。\n| 镜头 | 台词与节拍 | 建议时长 | 依据 |\n|---|---|---|---|\n| 分镜一 | 门外响起铃声 | 5 秒 | 给起身动作留出时间 |\n\n要按这个时长生成吗？'
;(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_BIN || '/usr/bin/google-chrome',args:['--no-sandbox']})
 try {
  const page=await browser.newPage({viewport:{width:1450,height:960},permissions:['clipboard-read','clipboard-write'],serviceWorkers:'block'})
  const errors=[]
  page.on('pageerror',err=>errors.push(err.message))
  let release, started
  const holding = new Promise(resolve => started = resolve)
  const resume = new Promise(resolve => release = resolve)
  const calls=[]
  await page.addInitScript(() => {
    window.SpeechRecognition = class {
      start() { this.onresult({results:[[{transcript:'语音草稿'}]]}); this.onend() }
      abort() {}
      stop() {}
    }
  })
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url())
    if(url.origin===origin) return route.continue()
    if(url.origin!=='https://ui-fixture.invalid') return route.abort()
    const body=route.request().postDataJSON()
    const last=body.messages.at(-1)
    if (last.role === 'user' && last.content.includes('测试挂起')) {
      started()
      await resume
      // This obsolete action must never run once the user has steered.
      return route.fulfill({json:{choices:[{message:{role:'assistant',content:null,tool_calls:[{id:'obsolete',type:'function',function:{name:'canvas_edit',arguments:JSON.stringify({operation:'renameNodes',args:{renames:[{nodeId:'shot1',label:'过时操作'}]}})}}]}}]}})
    }
    for (const [input,reply] of [['新的引导','已按引导调整'],['普通排队','普通排队已处理']]) {
      if (last.role==='user' && last.content.includes(input)) return route.fulfill({json:{choices:[{message:{role:'assistant',content:reply}}]}})
    }
    if (last.role === 'user' && last.content.includes('测试截断用量')) {
      return route.fulfill({json:{choices:[{message:{role:'assistant',content:'…'},finish_reason:'length'}],usage:{prompt_tokens:930000,completion_tokens:20000,total_tokens:950000}}})
    }
    assert.equal(body.reasoning_effort,'medium')
    calls.push(last.role)
    let message={role:'assistant',content}
    if(last.role==='user') message={role:'assistant',content:'先查这个节点的时长。',tool_calls:[{id:'read',type:'function',function:{name:'getCanvasNodes',arguments:'{"nodeIds":["shot1"]}'}}]}
    else if(last.tool_call_id==='read'){
      assert.equal(JSON.parse(last.content)[0].duration,8)
      message={role:'assistant',content:null,tool_calls:[{id:'write',type:'function',function:{name:'project_action',arguments:JSON.stringify({tool:'update_node',parameters:{nodeId:'shot1',duration:5,videoProfileName:'验收视频接入'}})}}]}
    } else {
      const updated=JSON.parse(last.content).node.data
      assert.equal(updated.duration,5)
      assert.ok(updated.videoProfileId)
    }
    return route.fulfill({json:{choices:[{message,finish_reason:message.tool_calls?'tool_calls':'stop'}],usage:{prompt_tokens:260000,completion_tokens:2144}}})
  })
  await page.goto(origin+'/#/')
  await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__)
  await page.evaluate(async()=>{
    const {useSettingsStore,useProjectStore}=await import('/src/stores/index.ts')
    localStorage.setItem('aicut:guide:canvas','done')
    const p=useProjectStore(),s=useSettingsStore()
    p.create('Mesa会话布局验收')
    s.update({assistantEngine:'api'})
    s.patchLlm({baseUrl:'https://ui-fixture.invalid/v1',apiKey:'fixture',model:'deepseek-v4.1-flash'})
    s.addVideo({name:'验收视频接入',provider:'apimart',baseUrl:'https://media-fixture.invalid',apiKey:'fixture',workflowId:'fixture'})
    p.addCanvasNode({id:'shot1',type:'videoGen',position:{x:600,y:100},data:{duration:8,label:'视频 · 分镜一'},status:'idle'})
    await p.save();await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/studio')
  })
  await page.locator('.vue-flow').waitFor()
  if(await page.locator('.agent-toggle').isVisible())await page.locator('.agent-toggle').click()
  await page.locator('.assistant-engine summary').click()
  await page.getByLabel('思考强度').selectOption('medium')
  await page.getByRole('button',{name:'关闭助手设置'}).click()
  const composer=page.locator('.composer textarea')
  await page.getByRole('button',{name:'语音输入'}).click()
  assert.equal(await composer.inputValue(),'语音草稿')
  await composer.fill('请把分镜一切换到验收视频接入，并改为 5 秒，先别生成。');await composer.press('Enter')
  await page.getByRole('cell',{name:'5 秒'}).waitFor({timeout:12000})
  assert.deepEqual(calls,['user','tool','tool'])
  const assertTimeline=async()=>{
    await page.locator('.steps summary').filter({hasText:'getCanvasNodes'}).waitFor({timeout:6000})
    assert.equal(await page.locator('.steps .entry').count(),5)
    assert.equal(await page.locator('.steps .node').innerText(),'视频 · 分镜一')
    await page.locator('.steps summary').filter({hasText:'getCanvasNodes'}).click()
    await page.locator('.steps pre').filter({hasText:'"duration": 8'}).waitFor()
    await page.locator('.steps summary').filter({hasText:'getCanvasNodes'}).click()
  }
  await assertTimeline()
  await page.getByRole('button',{name:'放大表格'}).click()
  await page.getByRole('dialog',{name:'表格预览'}).waitFor()
  await page.getByRole('button',{name:'关闭表格预览'}).click()
  await page.getByRole('button',{name:'复制表格'}).click()
  assert.match(await page.evaluate(()=>navigator.clipboard.readText()),/分镜一\t门外/)
  const download=page.waitForEvent('download')
  await page.getByRole('button',{name:'下载表格'}).click()
  assert.equal((await download).suggestedFilename(),'表格.csv')
  await page.getByRole('button',{name:'上下文用量'}).click()
  await page.getByText('输入 260000 tokens · 输出 2144 tokens').waitFor()
  const meter = page.getByRole('progressbar',{name:'上下文窗口占用'})
  assert.equal(await meter.getAttribute('aria-valuenow'),'25')
  await page.getByText('262,144 / 1,048,576 tokens').waitFor()
  assert.equal(await meter.locator('.arc').getAttribute('stroke-dasharray'),'25 100')
  await page.getByRole('button',{name:'上下文用量'}).click()
  await page.reload()
  await page.locator('.vue-flow').waitFor()
  if(await page.locator('.agent-toggle').isVisible())await page.locator('.agent-toggle').click()
  await assertTimeline()
  assert.equal(await meter.getAttribute('aria-valuenow'),'25')
  assert.match(await page.locator('.assistant-engine summary').innerText(),/· 中/)
  await page.locator('.steps .node').click()
  if (process.env.JULIU_CHAT_PREVIEW) await page.locator('.agent').screenshot({path:process.env.JULIU_CHAT_PREVIEW})
  await page.getByRole('button',{name:'从此消息创建分支'}).last().click()
  await page.getByRole('button',{name:'切换对话'}).filter({hasText:'分支'}).waitFor()
  await page.locator('.assistant').getByRole('button',{name:'删除消息'}).last().click()
  await page.waitForFunction(()=>document.querySelectorAll('.steps .entry').length===0)
  await page.getByRole('button',{name:'会话历史',exact:true}).click()
  await page.getByRole('menuitemradio').filter({hasNotText:'分支'}).first().click()
  await assertTimeline()
  await page.getByRole('button',{name:'编辑消息'}).first().click()
  await page.waitForFunction(()=>document.querySelector('.composer textarea')?.value.includes('5 秒'))
  await composer.fill('测试挂起后续操作');await composer.press('Enter')
  await holding
  await page.getByRole('button',{name:'上下文用量',exact:true}).hover()
  await page.locator('.usage-panel').getByText('估算',{exact:true}).waitFor()
  assert.ok(Number(await meter.getAttribute('aria-valuenow'))>0)
  await page.locator('.agent .head').hover()
  await page.locator('.usage-panel').waitFor({state:'hidden'})
  await composer.fill('普通排队');await composer.press('Enter')
  await page.getByLabel('排队消息',{exact:true}).getByText('普通排队',{exact:true}).waitFor()
  await composer.fill('新的引导');await composer.press('Control+Enter')
  await page.getByText('引导中',{exact:true}).waitFor()
  release()
  await page.getByText('普通排队已处理',{exact:true}).waitFor()
  const state=await page.evaluate(async()=>{
    const {useProjectStore}=await import('/src/stores/index.ts')
    const p=useProjectStore().current
    return {label:p.canvas.nodes.find(n=>n.id==='shot1').data.label,replies:p.agentState.messages.filter(m=>m.role==='assistant').map(m=>m.content)}
  })
  assert.equal(state.label,'视频 · 分镜一')
  assert.deepEqual(state.replies.slice(-2),['已按引导调整','普通排队已处理'])
  const ids=()=>page.evaluate(async()=>{
    const {useProjectStore}=await import('/src/stores/index.ts')
    const p=useProjectStore().current
    return [p.id,p.agentState.activeConversationId || 'legacy']
  })
  const beforeSwitch=await ids(), codexCalls=[], receipts=[]
  await page.route('**/__juliu-codex/**',async route=>{
    const path=new URL(route.request().url()).pathname
    if(path.endsWith('/status')) return route.fulfill({json:{available:true,authenticated:true,authType:'chatgpt',models:[]}})
    const payload=route.request().postDataJSON()
    if(path.endsWith('/tool-result')) {
      receipts.push(payload)
      return route.fulfill({json:{accepted:true}})
    }
    assert.ok(path.endsWith('/run'))
    assert.doesNotMatch(payload.prompt,/普通排队已处理|测试挂起后续操作/)
    codexCalls.push([payload.projectId,payload.conversationId])
    const events=[
      {type:'started',runId:'test',token:'fixture'},
      {type:'tool',callId:'history1',tool:'juliu_read_history',arguments:{}},
      {type:'tool',callId:'rename1',tool:'juliu_action',arguments:{action:{tool:'canvas_edit',operation:'renameNodes',args:{renames:[{nodeId:'shot1',label:'Codex 分镜'}]}}}},
      {type:'done',text:'Codex 已重命名画布节点。',model:'fixture'}
    ]
    return route.fulfill({contentType:'application/x-ndjson',body:events.map(e=>JSON.stringify(e)).join('\n')+'\n'})
  })
  const switchEngine=async value=>{
    await page.locator('.composer .assistant-engine summary').click()
    await page.getByLabel('文本智能引擎').selectOption(value)
  }
  await composer.fill('将当前镜头改名为 Codex 分镜')
  await switchEngine('codex')
  assert.equal(await composer.inputValue(),'将当前镜头改名为 Codex 分镜')
  await page.locator('.api-layout .composer .codex-run-select').waitFor()
  await composer.press('Enter')
  await page.getByText('Codex 已重命名画布节点。',{exact:true}).waitFor()
  assert.deepEqual(codexCalls,[[beforeSwitch[0],'canvas-codex-' + beforeSwitch[1]]])
  assert.equal(receipts.length,2)
  assert.ok(receipts.every(r=>r.success))
  assert.doesNotMatch(JSON.stringify(receipts[0]),/普通排队已处理|测试挂起后续操作/)
  const renamed=await page.evaluate(async()=>(await import('/src/stores/index.ts')).useProjectStore().current.canvas.nodes.find(n=>n.id==='shot1').data.label)
  assert.equal(renamed,'Codex 分镜')
  await page.reload()
  await page.locator('.vue-flow').waitFor()
  if(await page.locator('.agent-toggle').isVisible())await page.locator('.agent-toggle').click()
  await page.locator('.api-layout .composer .codex-run-select').waitFor()
  await page.locator('.steps summary').filter({hasText:'renameNodes'}).waitFor()
  await switchEngine('api')
  await composer.fill('普通排队，继续讨论');await composer.press('Enter')
  await page.getByText('普通排队已处理',{exact:true}).last().waitFor()
  await page.waitForFunction(async()=>(await import('/src/stores/index.ts')).useProjectStore().current.agentState.messages.at(-1).engine==='api' && !document.querySelector('.composer .stop'))
  assert.deepEqual(await ids(),beforeSwitch)
  console.log('PASS same conversation and draft, Codex canvas edit and receipt, engine reload and API switch-back')
  await page.setViewportSize({width:420,height:820})
  assert.ok(await page.locator('.composer .bar').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await page.getByRole('button',{name:'新对话',exact:true}).first().click()
  await page.waitForFunction(()=>!document.querySelector('.usage-pop [role="progressbar"]'))
  await composer.fill('测试截断用量')
  await composer.press('Enter')
  await page.getByText(/失败：.*输出上限/).waitFor()
  await page.getByRole('button',{name:'上下文用量',exact:true}).hover()
  await page.getByText('950,000 / 1,048,576 tokens').waitFor()
  assert.equal(await meter.getAttribute('aria-valuetext'),'90.6%')
  if (process.env.JULIU_METER_PREVIEW) await page.locator('.agent').screenshot({path:process.env.JULIU_METER_PREVIEW})
  await page.evaluate(async()=>{
    const {useSettingsStore}=await import('/src/stores/index.ts')
    useSettingsStore().patchLlm({model:'other-fixture-model'})
  })
  await page.waitForFunction(()=>!document.querySelector('.usage-pop [role="progressbar"]'))
  await page.getByRole('button',{name:'上下文用量',exact:true}).click()
  await page.getByText('设置此接入的上下文窗口',{exact:true}).click()
  await page.getByRole('spinbutton',{name:'窗口大小（tokens）'}).fill('1000000')
  await page.locator('.usage-panel').getByRole('button',{name:'保存'}).click()
  await page.getByText('上下文窗口 · 1,000,000',{exact:true}).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.usage-panel').waitFor({state:'hidden'})
  assert.deepEqual(errors,[])
  console.log('PASS real composer and tool timeline, duration, clickable node, persisted steps, actual tokens and reasoning setting, copy/download/expand table, history/branch/delete/edit, voice transcript, steering and queue, narrow composer')
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
