/** Project engine/model isolation, persistence and real text/director dispatch; no paid requests. */
import assert from 'node:assert/strict'
import {createServer} from 'vite'
import {createRequire} from 'node:module'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
const require=createRequire(import.meta.url),{chromium}=require(process.env.JULIU_PLAYWRIGHT_PATH || 'playwright')
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mesa-project-ai-test-'))
process.env.JULIU_EXECUTOR_DISABLED='1'
process.env.JULIU_WORKSPACE_DIR=path.join(temp,'workspaces')
process.env.JULIU_AGENT_DATA_DIR=path.join(temp,'agent')
let vite,browser
const requests=[],errors=[]
try {
 vite=await createServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(temp,'cache'),optimizeDeps:{entries:['index.html'],include:['@vue-flow/core','@vue-flow/background']},server:{port:5223,strictPort:true,watch:null}});await vite.listen()
 browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
 const page=await browser.newPage({viewport:{width:1500,height:1000}})
 page.on('pageerror',e=>errors.push(e.message))
 // Exercise normal transports while replacing only model execution.
 for(const [engine,route] of [['api','**/__juliu-agent/run'],['codex','**/__juliu-codex/run']]) await page.route(route,async route=>{
  const body=route.request().postDataJSON();requests.push({engine,...body})
  await route.fulfill({contentType:'application/x-ndjson',body:JSON.stringify({type:'started',runId:'fixture',token:'fixture'})+'\n'+JSON.stringify({type:'done',text:'已核对项目。',model:engine==='api'?body.model.model:body.model})+'\n'})
 })
 await page.route('**/__juliu-codex/status',route=>route.fulfill({json:{available:true,authenticated:true,authType:'fixture',defaultModel:'codex-B',models:[{id:'codex-B',model:'codex-B',name:'codex-B'},{id:'codex-C',model:'codex-C',name:'codex-C',supportedReasoningEfforts:['medium']}]}}))
 await page.goto('http://127.0.0.1:5223');await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__)
 const ids=await page.evaluate(async()=>{
  localStorage.setItem('aicut:guide:canvas','done')
  const {useProjectStore,useSettingsStore}=await import('/src/stores/index.ts')
  const p=useProjectStore(),s=useSettingsStore(),router=document.querySelector('#app').__vue_app__.config.globalProperties.$router
  await p.ensureLoaded();await router.push('/')
  s.update({assistantEngine:'api'});s.patchLlm({baseUrl:'http://fixture-a.invalid/v1',apiKey:'fixture-secret',model:'api-A',models:['api-A','api-A2']})
  const profileA=s.config.activeLlmId
  const a=(await p.createNamed('API 项目 A')).id
  // Simulate a genuinely old project that predates explicit AI configuration.
  p.current.aiConfiguration=undefined
  p.setAgentState({...p.current.agentState,messages:[{id:'old-api',role:'assistant',content:'旧项目记录',engine:'api',model:'api-A',createdAt:10}]})
  await p.save()
  const legacy=(await p.createNamed('旧版空项目')).id;p.current.aiConfiguration=undefined;await p.save()
  await router.push('/settings/llm')
  return {a,legacy,profileA}
 })
 await page.getByRole('button',{name:'Codex 助手',exact:true}).click()
 await page.waitForFunction(async()=>{const {useSettingsStore}=await import('/src/stores/index.ts');return useSettingsStore().config.assistantEngine==='codex'})
 const b=await page.evaluate(async()=>{
  const {useProjectStore,useSettingsStore}=await import('/src/stores/index.ts'),p=useProjectStore(),s=useSettingsStore()
  s.update({codexModel:'codex-B',codexEffort:'high'})
  // A different Home API selection must not change A's original selection.
  s.addLlm({name:'接口 B',baseUrl:'http://fixture-b.invalid/v1',apiKey:'fixture-b-secret',model:'api-B',models:['api-B']})
  await s.flush();const b=await p.createInWorkspaceFolder('Codex 项目 B',true);await p.load(b.id)
  await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/studio');return b.id
 })
 async function snapshot(){return page.evaluate(async()=>{const {useProjectStore,useSettingsStore}=await import('/src/stores/index.ts');const p=useProjectStore(),s=useSettingsStore();return {engine:s.config.assistantEngine,model:s.config.llm.model,profile:s.config.activeLlmId,codex:s.config.codexModel,effort:s.config.codexEffort,scope:s.projectAiActive,binding:p.current?.aiConfiguration}})}
 assert.equal((await snapshot()).engine,'codex');assert.equal((await snapshot()).effort,'high')
 async function runBoth(){await page.evaluate(async()=>{
  const {callLLM}=await import('/src/services/ai/client.ts'),{runAssistantTurn}=await import('/src/services/assistant/codexEngine.ts'),{appendAgentMessage}=await import('/src/services/canvas/taskStore.ts')
  await callLLM({messages:[{role:'user',content:'独立提炼文本任务配置验收'}]})
  const message=await appendAgentMessage('user','只核对项目，不生成。')
  await runAssistantTurn([],'只核对项目，不生成。',()=>{},{canvasChat:true,currentMessageId:message.id})
 })}
 await runBoth()
 assert.deepEqual(requests.slice(-2).map(r=>[r.engine,r.kind,r.model,r.effort]),[['codex','text','codex-B','high'],['codex','agent','codex-B','high']])
 await page.evaluate(async id=>{const {useProjectStore}=await import('/src/stores/index.ts');await useProjectStore().load(id)},ids.a)
 let restored=await snapshot();assert.equal(restored.engine,'api');assert.equal(restored.model,'api-A');assert.equal(restored.profile,ids.profileA)
 await runBoth();assert(requests.slice(-2).every(r=>r.engine==='api'&&r.model.model==='api-A'&&r.model.baseUrl==='http://fixture-a.invalid/v1'))
 // In-project model change is durable and does not change Home defaults or project B.
 await page.evaluate(async profile=>{const {useSettingsStore}=await import('/src/stores/index.ts');const s=useSettingsStore();s.selectLlmModel(profile,'api-A2');await s.flush()},ids.profileA)
 await page.reload();await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__);await page.waitForFunction(async id=>{const {useProjectStore,useSettingsStore}=await import('/src/stores/index.ts');return useProjectStore().hydrated&&useProjectStore().current?.id===id&&useSettingsStore().projectAiActive},ids.a);await page.locator('.vue-flow').waitFor()
 restored=await snapshot();assert.equal(restored.engine,'api');assert.equal(restored.model,'api-A2')
 await page.evaluate(async()=>{await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/settings/llm')})
 await page.getByRole('note').filter({hasText:'当前项目的对话引擎'}).waitFor()
 assert.equal((await snapshot()).engine,'api')
 await page.getByRole('button',{name:'关闭设置',exact:true}).click();await page.getByRole('dialog',{name:'设置',exact:true}).waitFor({state:'hidden'})
 await page.evaluate(async id=>{const {useProjectStore}=await import('/src/stores/index.ts');await useProjectStore().load(id)},b)
 restored=await snapshot();assert.equal(restored.engine,'codex');assert.equal(restored.codex,'codex-B');assert.equal(restored.effort,'high')
 await page.evaluate(async()=>{const {useSettingsStore}=await import('/src/stores/index.ts');const s=useSettingsStore();s.update({codexModel:'codex-C',codexEffort:'medium'});await s.flush();await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/');})
 restored=await snapshot();assert.equal(restored.scope,false);assert.equal(restored.engine,'codex');assert.equal(restored.model,'api-B');assert.equal(restored.codex,'codex-B');assert.equal(restored.effort,'high')
 await page.evaluate(async()=>{await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/settings/llm')})
 await page.getByRole('note').filter({hasText:'已有项目保留各自配置'}).waitFor()
 await page.getByRole('button',{name:'关闭设置',exact:true}).click();await page.getByRole('dialog',{name:'设置',exact:true}).waitFor({state:'hidden'})
 // No-evidence legacy projects stay API, even when Home defaults to Codex.
 await page.evaluate(async id=>{const {useProjectStore}=await import('/src/stores/index.ts');await useProjectStore().load(id);await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/studio')},ids.legacy)
 assert.equal((await snapshot()).engine,'api')
 await page.evaluate(async id=>{const {useProjectStore}=await import('/src/stores/index.ts');await useProjectStore().load(id)},b)
 restored=await snapshot();assert.equal(restored.codex,'codex-C');assert.equal(restored.effort,'medium')
 // Creating while another project is open still inherits Home defaults.
 const c=await page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return (await useProjectStore().createNamed('默认配置项目 C')).id})
 restored=await snapshot();assert.equal(restored.codex,'codex-B');assert.equal(restored.effort,'high')
 await page.evaluate(async()=>{const {useSettingsStore}=await import('/src/stores/index.ts');const s=useSettingsStore();s.selectLlmModel(s.config.activeLlmId,'api-B2');await s.flush()})
 await page.reload();await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__)
 await page.waitForFunction(async id=>{const {useProjectStore,useSettingsStore}=await import('/src/stores/index.ts');return useProjectStore().hydrated&&useProjectStore().current?.id===id&&useSettingsStore().projectAiActive},c)
 await page.evaluate(async()=>{const router=document.querySelector('#app').__vue_app__.config.globalProperties.$router;await router.isReady();await router.push('/studio')});await page.locator('.vue-flow').waitFor()
 restored=await snapshot();assert.equal(restored.model,'api-B2')
 await page.evaluate(async()=>{await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/')})
 assert.equal((await snapshot()).model,'api-B','Home model survives reload after a project changes the same profile')
 await page.evaluate(async()=>{await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/studio')})
 // A removed API connection never silently routes requests to the current default.
 await page.evaluate(async id=>{const {useProjectStore,useSettingsStore}=await import('/src/stores/index.ts');await useProjectStore().load(id);useSettingsStore().config={...useSettingsStore().config,llms:useSettingsStore().config.llms.filter(p=>p.id!==useProjectStore().current.aiConfiguration.llmProfileId)}},ids.a)
 const missing=await page.evaluate(async()=>{const {getLlmConfig}=await import('/src/services/ai/runtime.ts');return getLlmConfig()});assert.equal(missing.baseUrl,'');assert.equal(missing.apiKey,'')
 const stored=[]
 for(const folder of await fs.readdir(path.join(temp,'workspaces'))) {
  try { stored.push(JSON.parse(await fs.readFile(path.join(temp,'workspaces',folder,'project.json'),'utf8'))) } catch(error) { if(error.code!=='ENOENT') throw error }
 }
 for(const id of [ids.a,ids.legacy,b,c]) {
  const project=stored.find(p=>p.id===id);assert(project)
  assert(project.aiConfiguration);assert(!JSON.stringify(project.aiConfiguration).includes('secret'));assert(!JSON.stringify(project.aiConfiguration).includes('http'))
 }
 assert.deepEqual(errors,[])
 console.log('PASS Home defaults, legacy API restoration, independent API/Codex selections, settings overlays, refresh persistence, both text and director dispatch, missing profile isolation, credential-free project bindings')
 console.log(temp)
} catch(error) {console.error('Evidence:',temp,'Page errors:',errors);throw error} finally {await browser?.close();await vite?.close()}
