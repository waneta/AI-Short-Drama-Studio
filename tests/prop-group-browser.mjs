/** Group generation eligibility must use its own assets, independently of shot extraction. */
import assert from 'node:assert/strict'
import {createServer} from 'vite'
import {createRequire} from 'node:module'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
const require=createRequire(import.meta.url),{chromium}=require(process.env.JULIU_PLAYWRIGHT_PATH||'playwright')
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'juliu-prop-group-'))
process.env.JULIU_EXECUTOR_DISABLED='1'
process.env.JULIU_WORKSPACE_DIR=path.join(temp,'workspaces')
process.env.JULIU_AGENT_DATA_DIR=path.join(temp,'agent')
let vite,browser
const errors=[]
try {
 vite=await createServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(temp,'vite-cache'),server:{host:'127.0.0.1',port:5244,strictPort:true,watch:null}})
 await vite.listen()
 browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
 const page=await browser.newPage({viewport:{width:1600,height:1100}})
 page.on('pageerror',error=>errors.push(error.message))
 await page.addInitScript(()=>{window.groupCalls=[];localStorage.setItem('aicut:guide:canvas','done')})
 // Verify the real click handler without making any generation or model request.
 await page.route('**/src/services/canvas/runner.ts*',async route=>{
  const response=await route.fetch(),source=(await response.text()).replace(/\bconst\s+runGenerateGroup\s*=/,'let runGenerateGroup =')
  assert.notEqual(source,await response.text())
  await route.fulfill({response,body:source+'\nrunGenerateGroup = async id => { window.groupCalls.push(id) };\n',contentType:'application/javascript'})
 })
 await page.goto('http://127.0.0.1:5244')
 await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__)
 await page.evaluate(async()=>{
  const {useProjectStore}=await import('/src/stores/index.ts'),{rebuildCanvasGraph}=await import('/src/services/canvas/layout.ts')
  const p=useProjectStore();p.create('道具分组按钮隔离验收')
  p.current.script={topic:'隔离测试',content:'干将握住双剑，法杖置于桥边。',style:'cinematic',playReady:true}
  p.setSubjects([{id:'hero',name:'干将',kind:'person',description:'黑发青年'}])
  p.setProps([{id:'swords',name:'双剑',description:'成对银色直剑'},{id:'staff',name:'法杖',description:'木制长杖'}])
  p.setScenes([{id:'bridge',name:'断桥',description:'石桥'}]);p.setShots([])
  p.setCanvas(rebuildCanvasGraph(p.current,true));await p.save()
  await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/studio')
 })
 const button=page.locator('.gframe.tint-prop .gframe-btn.gen')
 await button.waitFor()
 assert(await button.isEnabled(),'props with no shots must enable group generation')
 await button.dispatchEvent('click')
 await page.waitForFunction(()=>window.groupCalls.length===1)
 assert.deepEqual(await page.evaluate(()=>window.groupCalls),['group-props'])
 console.log('PASS 已有双剑和法杖、尚无分镜时，道具组一键生成可用，点击正确提交道具分组')
 await page.evaluate(async()=>{const p=(await import('/src/stores/index.ts')).useProjectStore();p.setProps([]);p.setShots([{id:'shot',index:0,title:'镜头',duration:5,status:'draft'}])})
 await page.waitForFunction(()=>document.querySelector('.gframe.tint-prop .gframe-btn.gen')?.disabled)
 assert(!(await button.isEnabled()),'shots must not enable an empty prop group')
 console.log('PASS 已有分镜但没有道具时，道具组不会被错误启用')
 await page.evaluate(async()=>{
  const p=(await import('/src/stores/index.ts')).useProjectStore();p.setProps([{id:'swords',name:'双剑',description:'银剑'}]);p.setShots([])
  const {setRemoteNodeJobs}=await import('/src/services/canvas/jobs.ts');setRemoteNodeJobs({'group-props:gen':{taskId:'fixture',startedAt:Date.now()}},async()=>{})
 })
 await page.waitForFunction(()=>document.querySelector('.gframe.tint-prop .gframe-btn.gen')?.textContent.trim()==='生成中')
 assert(!(await button.isEnabled()),'running prop group remains disabled')
 assert.deepEqual(errors,[])
 console.log('PASS 道具组正在生成时仍禁用重复点击；未发出生图或模型请求，使用临时项目')
} finally {await browser?.close();await vite?.close();await fs.rm(temp,{recursive:true,force:true})}
