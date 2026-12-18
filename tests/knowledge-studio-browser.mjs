import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {createRequire} from 'node:module'
import {createServer} from 'vite'

const {chromium}=createRequire(import.meta.url)(process.env.JULIU_PLAYWRIGHT_PATH || 'playwright')
const dir=await mkdtemp(path.join(os.tmpdir(),'mesa-kb-studio-ui-'))
Object.assign(process.env,{JULIU_EXECUTOR_DISABLED:'1',JULIU_WORKSPACE_DIR:path.join(dir,'workspaces'),JULIU_AGENT_DATA_DIR:path.join(dir,'agent')})
let vite,browser,page
try {
  vite=await createServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(dir,'cache'),
    optimizeDeps:{noDiscovery:true,include:['vue','vue-router','pinia','naive-ui','@vue-flow/core','@vue-flow/background','@vue-flow/controls','@vue-flow/minimap','three']},
    server:{host:'127.0.0.1',port:5478,strictPort:false,watch:{ignored:['**/*']}}})
  await vite.listen()
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',args:['--no-sandbox','--disable-dev-shm-usage']})
  page=await browser.newPage({viewport:{width:1350,height:1040}})
  page.setDefaultTimeout(11000)
  const errors=[],generation=[]
  await page.route('**/*',route=>{
    const req=route.request()
    if(!req.url().startsWith(vite.resolvedUrls.local[0]))return route.abort()
    if(/\/__juliu-(codex|pi-agent|tasks)\//.test(req.url())&&req.method()==='POST'){generation.push(req.method());return route.abort()}
    return route.continue()
  })

  await page.route('**/src/services/ai/client.ts*',async route=>{
    const res=await route.fetch()
    const body=(await res.text()).replace(/\bconst\s+callLLM\s*=/,'let callLLM =')
    assert.match(body,/let callLLM =/)
    await route.fulfill({response:res,body:body+'\ncallLLM = req => window.fakeLLM(req);',contentType:'application/javascript'})
  })
  await page.goto(vite.resolvedUrls.local[0],{waitUntil:'networkidle'})
  await vite.waitForRequestsIdle()
  page.on('pageerror',e=>{console.log(e.stack);errors.push(e.message)})
  await page.reload({waitUntil:'networkidle'})
  await page.waitForFunction(()=>document.querySelector('#app')?.__vue_app__)
  const btn=name=>page.getByRole('button',{name,exact:true}).first()
  const input=name=>page.getByLabel(name,{exact:true})
  page.on('dialog',d=>d.accept())
  const snap=async(el,name)=>{
    if(!process.env.MESA_KB_SHOTS)return
    const size=page.viewportSize()
    await page.setViewportSize({...size,height:Math.ceil((await el.boundingBox()).height+520)})
    await el.screenshot({style:'.safe-update,.notice-banner{display:none!important}',path:path.join(process.env.MESA_KB_SHOTS,name+'.png')})
    await page.setViewportSize(size)
  }
  const phone=async (el,name)=>{
    const size=page.viewportSize()
    await page.setViewportSize({width:375,height:812})
    assert(await el.evaluate(node=>node.scrollWidth<=node.clientWidth+1))
    await snap(el,name+'-phone')
    await page.setViewportSize(size)
  }
  // Only seed the project, two characters and episode positions. All memory,
  // experiment and correction records below are created through the real UI.
  const wid=await page.evaluate(async()=>{
    const kb=await import('/src/services/knowledge/api.ts')
    const store=(await import('/src/stores/index.ts')).useProjectStore()
    const p=store.create('豆包警长 · 夜巡')
    p.script={id:'script',topic:'夜巡',content:'豆包神色平静。邮差已经平安到家。',playReady:true}
    p.playApproved=true
    await store.save()
    const w=await kb.createWork('豆包警长')
    w.entities=['豆包','邮差'].map((name,i)=>({id:i?'mail':'dog',kind:'角色',name,description:i?'已悄悄返回镇上':'小狗警长',aliases:[],reveal:1}))
    w.events=[{id:'return',title:'秘密归来',description:'在塔楼留下暗号',entityIds:['mail'],branch:'主线',time:1,reveal:1,changes:[]}]
    w.episodes=[1,2].map(order=>({id:'ep'+order,order,projectId:order===2?p.id:'',title:order===1?'来信':'夜巡',
      branch:'主线',time:order,reveal:order,chapter:0,fromChapter:0,brief:'守好大门',handoff:'',eventIds:['return']}))
    await kb.saveWork(w,0)
    localStorage.setItem('aicut:guide:canvas','done')
    window.ps=store
    window.calls=[]
    window.fakeLLM=async req=>{
      if(!req.skipProjectContext)throw Error('unexpected project')
      window.calls.push(req.messages)
      return {content:window.response}
    }
    await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push({path:'/knowledge',query:{work:w.id,tab:'memories'}})
    return w.id
  })
  const read=()=>page.evaluate(async id=>(await import('/src/services/knowledge/api.ts')).getWork(id),wid)
  const blue='巡逻时佩戴蓝色徽章。',red='巡逻时佩戴红色徽章。',trial='夜巡 B 版'
  await btn('新建记忆').click()
  await input('记忆内容').fill(blue)
  await input('来源笔记').fill('仅作者核对的试拍设计稿')
  await btn('保存为草稿').click()
  await btn('确认采用').click()
  await btn('查看图谱').waitFor()
  const source=(await read()).memories.at(-1)
  assert.equal(source.status,'confirmed')
  await btn('试验分支').click()
  await btn('新建试验').click()
  await input('试验名称').fill(trial)
  await btn('创建试验分支').click()
  const panel=page.locator('.memory-branches')
  await panel.getByText('继承中',{exact:true}).waitFor()
  assert.match(await panel.innerText(),/蓝色徽章/)
  await panel.locator('.actions summary').click()
  await btn('仅在本线屏蔽').click()
  await panel.getByText('本线已屏蔽',{exact:true}).waitFor()
  assert.match(await panel.innerText(),/可用的 0 条设定/)
  await panel.locator('.actions summary').click()
  await btn('恢复继承').click()
  await panel.getByText('继承中',{exact:true}).waitFor()
  await btn('改写本条').click()
  await input('替代设定').fill(red)
  await btn('保存替代草稿').click()
  await btn('确认替代').waitFor()
  assert.equal((await read()).memories.at(-1).status,'draft')
  await btn('确认替代').click()
  await panel.getByText('已替代',{exact:true}).waitFor()
  const branch=await read(),target=branch.memories.at(-1)
  assert.deepEqual(branch.memoryBranches[0].baseline,[{id:source.id,version:source.version}])
  assert.equal(target.status,'confirmed')
  assert.notEqual(target.id,source.id)
  await panel.locator('.effective summary').click()
  assert.doesNotMatch(await panel.locator('.effective').innerText(),/蓝色徽章/)
  await snap(panel,'branches')
  await phone(panel,'branches')
  console.log('PASS 作品记忆 → 试验分支 → 保存替代草稿 → 确认替代，父线版本保持不变')

  const mistake='仍在海上漂流',truth='已经安全回家'
  await btn('角色认知').click()
  await btn('新增认知').click()
  await input('认知角色').selectOption('dog')
  await input('认知对象').selectOption('mail')
  await input('认知事项').fill('去向')
  await input('认知判断').selectOption('mistake')
  await input('认知内容').fill(mistake)
  await input('认知依据').fill('作者依据甲，误读一封信')
  await input('从分集填写认知时刻').selectOption('ep1')
  await btn('保存角色认知').click()
  await btn('记录变化').click()
  await input('认知内容').fill(truth)
  await input('认知依据').fill('作者依据乙，听见报平安的声音')
  await input('从分集填写认知时刻').selectOption('ep2')
  await btn('保存认知变化').click()
  const beliefs=page.locator('.beliefs')
  await beliefs.locator('.timeline li').nth(1).waitFor()
  assert.equal(await beliefs.locator('textarea').count(),0)
  const preview=input('预览角色认知'),saved=beliefs.locator('.preview p')
  await preview.selectOption('ep1')
  assert.match(await saved.innerText(),new RegExp(mistake))
  await preview.selectOption('ep2')
  assert.match(await saved.innerText(),new RegExp(truth))
  const records=(await read()).beliefs
  assert.equal(records[0].kind,'mistake')
  assert.equal(records[1].previousId,records[0].id)
  await snap(beliefs,'beliefs')
  await phone(beliefs,'beliefs')
  console.log('PASS 误信 → 纠正，分集预览回看旧认知及新认知')

  await btn('返回画布 ↗').click()
  const header=page.locator('.kb-header')
  await page.waitForFunction(()=>document.querySelector('.kb-header')?.textContent.includes('本次引用'))
  const dialog=page.locator('.kb-dialog'),items=dialog.locator('.item')
  const evidence=async()=>{await dialog.locator('.capacity').first().waitFor();return (await items.allInnerTexts()).join(' ')}
  const dbtn=name=>dialog.getByRole('button',{name,exact:true})
  const lookup=async()=>{await dbtn('重新检索').click();await dialog.locator('fieldset:not([disabled])').waitFor()}
  const draftRequest=async(instruction,response)=>{
    await page.evaluate(s=>window.response=s,response)
    await dialog.getByLabel('本次改稿要求').fill(instruction)
    await lookup()
    await dbtn('生成改稿预览').click()
    await dbtn('采用此稿').waitFor()
    return page.evaluate(()=>JSON.stringify(window.calls.at(-1)))
  }
  await header.click()
  assert.match(await evidence(),/蓝色徽章/)
  assert.doesNotMatch(await evidence(),/红色徽章|仍在海上漂流/)
  await dialog.getByLabel('叙事视角').selectOption('dog')
  await lookup()
  assert.match(await evidence(),new RegExp(truth))
  assert.doesNotMatch(await evidence(),/误信|作者依据|蓝色徽章|红色徽章|秘密归来|仍在海上漂流/)
  await dialog.getByLabel('单独设置此节点').check()
  await dialog.getByLabel('揭示位置').fill('1')
  await lookup()
  assert.doesNotMatch(await evidence(),/已经安全回家|仍在海上漂流|作者依据|误信/)
  await dialog.getByLabel('故事时刻').fill('1')
  await lookup()
  assert.match(await evidence(),new RegExp(mistake))
  assert.doesNotMatch(await evidence(),/已经安全回家|作者依据|误信/)
  await dialog.getByLabel('原稿',{exact:true}).evaluate(el=>{el.setSelectionRange(4,6);el.dispatchEvent(new Event('select'))})
  await dialog.getByText('仅改选中的 2 字').waitFor()
  const restricted=await draftRequest('结合此刻认知修改表情','焦急')
  assert.match(restricted,new RegExp(mistake))
  assert.doesNotMatch(restricted,/已经安全回家|作者依据|误信|蓝色徽章|红色徽章|秘密归来|塔楼|平安到家|followingContext|precedingContext/)
  await snap(dialog,'belief-edit')
  await dbtn('放弃改稿').click()
  await dbtn('关闭引用').click()
  console.log('PASS 画布受限视角、闪回、选区改稿，模型输入排除真实状态、纠正、相邻正文、来源和试验规则')

  await page.evaluate(()=>window.ps.addCanvasNode({id:'experiment',type:'imageGen',data:{prompt:'豆包抬头',label:'夜巡近景'},
    position:{x:440,y:360},status:'idle'}))
  await page.locator('.vue-flow__node[data-id="experiment"]').click({position:{x:62,y:64}})
  await header.click()
  assert.match(await evidence(),/蓝色徽章/)
  const choice=input('本镜试验分支')
  await choice.selectOption(trial)
  await lookup()
  assert.match(await evidence(),/红色徽章/)
  assert.doesNotMatch(await evidence(),/蓝色徽章|作者依据/)
  await dbtn('保存节点引用').click()
  await dialog.locator('fieldset:not([disabled])').waitFor()
  await dbtn('关闭引用').click()
  await header.click()
  assert.match(await evidence(),/红色徽章/)
  assert.equal(await choice.inputValue(),trial)
  const redBox=items.filter({hasText:red}).locator('input')
  await redBox.uncheck()
  assert.doesNotMatch(await draftRequest('让豆包抬起头','豆包望天'),/蓝色徽章|红色徽章/)
  await dbtn('放弃改稿').click()
  await redBox.check()
  const experiment=await draftRequest('按巡逻设定补充佩戴细节','豆包抬头，佩戴红色徽章')
  assert.match(experiment,/红色徽章/)
  assert.doesNotMatch(experiment,/蓝色徽章|试拍设计稿|试验替代/)
  await snap(dialog,'branch-edit')
  await dbtn('采用此稿').click()
  await dialog.waitFor({state:'detached'})
  const result=await page.evaluate(async()=>{
    const p=window.ps.current
    const {retrievePacket,formatPacket}=await import('/src/services/knowledge/context.ts')
    return {script:formatPacket(await retrievePacket(p,'script')),edit:p.knowledgeEdits.at(-1),
      version:p.promptHistories.experiment.versions.at(-1),calls:window.calls.length}
  })
  assert.match(result.script,/蓝色徽章/)
  assert.doesNotMatch(result.script,/红色徽章/)
  assert.match(result.edit.evidence,/红色徽章/)
  assert.doesNotMatch(result.edit.evidence,/蓝色徽章/)
  const trace=result.version.knowledgeInput
  assert.equal(trace.memoryBranch,trial)
  assert.equal(trace.promptVersionId,result.version.id)
  assert.ok(trace.used.includes('memory:'+target.id+':v'+target.version))
  assert.ok(!trace.used.includes('memory:'+source.id+':v'+source.version))
  assert.equal(result.calls,3)
  assert.deepEqual(errors,[])
  assert.deepEqual(generation,[])
  console.log('PASS 本镜试验分支保存、重开、单次排除、改稿预览和采用，蓝色主线未被修改，红色版本与图像提示词可追溯')
}catch(e){
  if(page)console.error((await page.locator('body').innerText()).slice(-2000))
  throw e
}finally{
  await browser?.close()
  await vite?.close()
  await rm(dir,{recursive:true,force:true})
}
