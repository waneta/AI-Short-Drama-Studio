/** Centered canvas deletion confirmation, cancellation, focus, guards and undo. */
import assert from 'node:assert/strict'
import {createServer} from 'vite'
import {createRequire} from 'node:module'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
const require=createRequire(import.meta.url),{chromium}=require(process.env.JULIU_PLAYWRIGHT_PATH||'playwright')
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'juliu-deletion-confirm-'))
process.env.JULIU_WORKSPACE_DIR=path.join(temp,'workspaces')
process.env.JULIU_AGENT_DATA_DIR=path.join(temp,'agent')
let vite,browser
try {
 vite=await createServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(temp,'vite-cache'),server:{port:5212,strictPort:true}});await vite.listen()
 browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
 const page=await browser.newPage({viewport:{width:1600,height:1100}}),errors=[],native=[]
 page.on('pageerror',e=>errors.push(e.message));page.on('dialog',async d=>{native.push(d.message());await d.dismiss()})
 await page.route(/^https:\/\//,r=>r.fulfill({status:200,body:'layout-check',headers:{'Access-Control-Allow-Origin':'*','Cross-Origin-Resource-Policy':'cross-origin'}}))
 await page.goto('http://127.0.0.1:5212');await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__)
 await page.evaluate(async()=>{
  const {useProjectStore}=await import('/src/stores/index.ts'),{rebuildCanvasGraph}=await import('/src/services/canvas/layout.ts')
  const p=useProjectStore();await p.createNamed('居中删除弹框验收');localStorage.setItem('aicut:guide:canvas','done')
  p.current.subjects=[{id:'s0',name:'王昭君',kind:'person',description:'白衣'},{id:'s1',name:'干将',kind:'person',description:'黑衣'}]
  p.addCanvasNode({id:'script',type:'script',position:{x:0,y:0},data:{label:'完整剧本'},status:'idle'})
  p.setCanvas(rebuildCanvasGraph(p.current,true));p.addCanvasNode({id:'free',type:'imageGen',position:{x:700,y:0},data:{label:'自由图片'},status:'idle'})
  await p.save();await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/studio')
 })
 await page.locator('.vue-flow').waitFor()
 const dialog=page.getByRole('alertdialog'),cancel=dialog.getByRole('button',{name:'取消',exact:true}),accept=dialog.getByRole('button',{name:'确认删除',exact:true})
 const select=async ids=>{await page.evaluate(async ids=>{const {activeCanvasControls}=await import('/src/services/canvas/canvasBridge.ts');await activeCanvasControls().select(ids);document.activeElement?.blur()},ids)}
 const subjects=()=>page.evaluate(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.subjects.map(s=>s.id)})
 const keyboardDelete=async(ids=['subject:s0'])=>{await select(ids);await page.keyboard.press('Delete');await dialog.waitFor()}
 const centered=async()=>{
  const r=await dialog.boundingBox(),v=page.viewportSize()
  assert(Math.abs(r.x+r.width/2-v.width/2)<=1,JSON.stringify({r,v}))
  assert(Math.abs(r.y+r.height/2-v.height/2)<=1,JSON.stringify({r,v}))
  assert(r.width<=v.width && r.height<=v.height)
 }
 // Exercise the real right-click menu shown in the reported issue.
 await page.evaluate(async()=>{await (await import('/src/services/canvas/canvasBridge.ts')).activeCanvasControls().fit(['subject:s0'])})
 await page.locator('.vue-flow__node[data-id="subject:s0"]').click({button:'right',position:{x:40,y:40}})
 await page.locator('[data-context-action="delete"]').click();await dialog.waitFor();await centered()
 assert.equal(await cancel.evaluate(e=>e===document.activeElement),true)
 assert.equal(await page.locator('.node-context-menu').count(),0)
 await page.screenshot({path:temp+'/desktop.png'})
 await page.keyboard.press('Enter');await dialog.waitFor({state:'hidden'});assert.deepEqual(await subjects(),['s0','s1'])
 console.log('PASS 右键删除显示居中弹框，关闭菜单，默认取消；直接按 Enter 不会误删')
 await keyboardDelete();await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});assert.deepEqual(await subjects(),['s0','s1'])
 await keyboardDelete();await page.keyboard.press('Delete');assert.deepEqual(await subjects(),['s0','s1'])
 for(let i=0;i<7;i++){await page.keyboard.press('Tab');assert(await dialog.evaluate(d=>d.contains(document.activeElement)))}
 await cancel.click();assert.deepEqual(await subjects(),['s0','s1'])
 console.log('PASS Escape、取消和 Tab 焦点限制有效，弹框内 Delete 不会删除背景节点')
 await keyboardDelete();await accept.click();await page.waitForFunction(async()=>!(await import('/src/stores/index.ts')).useProjectStore().current.subjects.some(s=>s.id==='s0'))
 assert.deepEqual(await subjects(),['s1'])
 await page.evaluate(()=>document.activeElement?.blur());await page.keyboard.press('Control+z')
 await page.waitForFunction(async()=>(await import('/src/stores/index.ts')).useProjectStore().current.subjects.length===2)
 await keyboardDelete(['subject:s0','subject:s1']);assert.equal(await page.locator('.deletion-dialog[open]').count(),1);await accept.click()
 await page.waitForFunction(async()=>(await import('/src/stores/index.ts')).useProjectStore().current.subjects.length===0)
 await page.evaluate(()=>document.activeElement?.blur());await page.keyboard.press('Control+z')
 await page.waitForFunction(async()=>(await import('/src/stores/index.ts')).useProjectStore().current.subjects.length===2)
 console.log('PASS 单个和批量删除确认后移除对应数据，Ctrl+Z 恢复节点及实体')
 await keyboardDelete();await page.evaluate(async()=>{(await import('/src/services/canvas/jobs.ts')).runningNodeIds.value=['subject:s0']});await accept.click()
 assert.deepEqual(await subjects(),['s0','s1']);await page.evaluate(async()=>{(await import('/src/services/canvas/jobs.ts')).runningNodeIds.value=[]})
 console.log('PASS 等待确认期间开始生成的节点不会被删除')
 for(const width of [2505,1024,390]){
  await page.setViewportSize({width,height:width===390?844:1100});await keyboardDelete();await centered()
  if(width===390)await page.screenshot({path:temp+'/mobile.png'})
  await cancel.click()
 }
 console.log('PASS 大屏、桌面及手机窗口均居中且不超出视口')
 await keyboardDelete();await page.evaluate(async()=>{await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/settings/system')});await dialog.waitFor({state:'hidden'})
 assert.deepEqual(await subjects(),['s0','s1'])
 console.log('PASS 离开画布自动取消待确认删除')
 // Check the node-local menu uses the same dialog too.
 await page.evaluate(async()=>{await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/studio')})
 await page.setViewportSize({width:1600,height:1100});await page.locator('.vue-flow').waitFor()
 await select(['free']);await page.evaluate(async()=>{await (await import('/src/services/canvas/canvasBridge.ts')).activeCanvasControls().fit(['free'])})
 const free=page.locator('.vue-flow__node[data-id="free"]');await free.hover();await free.getByTitle('更多',{exact:true}).click();await free.getByRole('button',{name:'删除节点',exact:true}).click();await dialog.waitFor();await centered();await cancel.click()
 console.log('PASS 自由节点的更多菜单使用同一个居中确认弹框')
 assert.deepEqual(native,[]);assert.deepEqual(errors,[])
 await fs.writeFile(temp+'/validation.json',JSON.stringify({passed:true,nativeDialogs:native,errors},null,2))
 console.log('Evidence:',temp)
} finally {await browser?.close();await vite?.close()}
