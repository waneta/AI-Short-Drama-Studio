// Run against a local Vite dev server with Playwright and a fresh browser context.
const assert = require('node:assert/strict')
const { chromium } = require('playwright')

async function main() {
  const origin = process.env.JULIU_TEST_URL || 'http://127.0.0.1:5176'
  const browser = await chromium.launch({executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome'})
  const page = await browser.newPage({ serviceWorkers: 'block' })
  const failures = []
  let replies = [], requests = []
  const query = {tool:'canvas_query', operation:'findCanvasNodes', args:{selectedOnly:true}}
  const edit = label => ({tool:'canvas_edit', operation:'renameNodes', args:{renames:[{nodeId:'A',label}]}})
  async function check(name, fn) {
    try { await fn(); console.log('PASS', name) }
    catch (error) { failures.push(name); console.error('FAIL', name, error.message) }
  }
  async function turn(text, plans) {
    requests = []
    replies = plans.slice()
    return page.evaluate(async text => {
      const {runAssistantTurn} = await import('/src/services/assistant/codexEngine.ts')
      return runAssistantTurn([], text, () => {}, {selectedNodeIds:['A','B','C'], autonomy:'gated'})
    }, text)
  }
  try {
    await page.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin === origin) return route.continue()
      if (url.origin !== 'https://fixture-api.invalid') return route.abort()
      if (route.request().postDataJSON().tools) return route.fulfill({status:400,json:{error:{message:'tools are not supported on this fixture'}}})
      requests.push(route.request().postDataJSON().messages)
      const answer = replies.shift()
      if (!answer) return route.fulfill({status:400,json:{error:{message:'unexpected test request'}}})
      if (answer.http) return route.fulfill({status:answer.http,json:{error:{message:'fixture failure'}}})
      return route.fulfill({json:{choices:[{message:{content:JSON.stringify(answer)}}]}})
    })
    await page.goto(origin+'/#/')
    await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__)
    await page.evaluate(async()=>{
      const {useProjectStore,useSettingsStore} = await import('/src/stores/index.ts')
      const project = useProjectStore()
      localStorage.setItem('aicut:guide:canvas','done')
      project.create('API 助手回归测试')
      useSettingsStore().update({assistantEngine:'api',llm:{baseUrl:'https://fixture-api.invalid/v1',apiKey:'fixture',model:'fixture'}})
      for (const [i,id] of ['A','B','C'].entries()) project.addCanvasNode({id,type:'imageGen',position:{x:i*500,y:100},data:{label:'分镜 '+id},status:'idle'})
      await project.save()
      await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/studio')
    })
    await page.locator('.vue-flow').waitFor()
    await page.evaluate(async()=> (await import('/src/services/canvas/canvasBridge.ts')).activeCanvasControls().select(['A','B','C']))
    if(await page.locator('.agent-toggle').isVisible()) await page.locator('.agent-toggle').click()
    await check('multi-selection card shows all three source labels', async()=>{
      const card = page.locator('.agent .target')
      await card.waitFor({timeout:1500})
      const text = await card.innerText()
      for (const id of ['A','B','C']) assert.ok(text.includes('分镜 '+id),text)
    })
    await check('object-valued actions get corrected before completion', async()=>{
      const result = await turn('把选中的节点 A 改名为一号',[
        {say:'已经改名',actions:edit('一号')},{actions:[edit('一号')]},{done:true,actions:[],say:'已改名'}
      ])
      assert.equal(result.results.filter(r=>r.ok && r.tool==='canvas_edit').length,1)
      assert.equal(requests.length,3)
    })
    await check('pending edits alongside done=true are corrected after a query', async()=>{
      const result = await turn('把选中的节点 A 改名为二号',[
        {actions:[query]}, {say:'已完成',done:true,actions:[edit('二号')]},
        {done:false,actions:[edit('二号')]},{done:true,actions:[],say:'已改名'}
      ])
      assert.equal(result.results.filter(r=>r.ok && r.tool==='canvas_edit').length,1)
      assert.equal(requests.length,4)
    })
    await check('completed edit receipts survive loss of follow-up model access',async()=>{
      const result = await turn('把选中的节点 A 改名为三号',[{actions:[edit('三号')]},{http:401}])
      assert.ok(result.results.some(r=>r.ok && r.tool==='canvas_edit' && JSON.parse(r.detail).receipts[0].nodeId==='A'))
      assert.match(result.reply,/401|密钥|认证/)
      assert.ok(result.results.some(r=>!r.ok))
    })
    await check('explicit 不生成 blocks a node run and preserves completed edits',async()=>{
      const result = await turn('把选中的节点 A 改名为四号，不生成',[{actions:[edit('四号'),{tool:'run_node',nodeId:'unused-test-id'}]}])
      assert.match(result.reply,/阻止生成/)
      assert.ok(result.results.some(r=>r.ok && r.tool==='canvas_edit'))
      assert.equal(requests.length,1)
      const examples = await page.evaluate(async()=>{
        const {forbidsMedia}=await import('/src/services/canvas/canvasOperations.ts')
        return ['仅连线，不生成','先别生成','暂时不出图','不改时长，生成视频'].map(forbidsMedia)
      })
      assert.deepEqual(examples,[true,true,true,false])
    })
    assert.deepEqual(failures,[])
  } finally { await browser.close() }
}
main().catch(error=>{console.error(error.message);process.exitCode=1})
