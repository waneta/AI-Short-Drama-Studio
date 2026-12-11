/** Render the task centre with synthetic records; never start, cancel or resume a real task. */
import assert from 'node:assert/strict'
import {createServer} from 'vite'
import {createRequire} from 'node:module'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
const require=createRequire(import.meta.url),{chromium}=require(process.env.JULIU_PLAYWRIGHT_PATH||'playwright')
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'juliu-task-panel-'))
process.env.JULIU_EXECUTOR_DISABLED='1'
process.env.JULIU_WORKSPACE_DIR=path.join(temp,'workspaces')
process.env.JULIU_AGENT_DATA_DIR=path.join(temp,'agent')
const evidence=process.env.JULIU_TASK_PANEL_EVIDENCE||path.join(temp,'evidence');await fs.mkdir(evidence,{recursive:true})
let vite,browser
const errors=[]
try{
 vite=await createServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(temp,'vite-cache'),server:{host:'127.0.0.1',port:5245,strictPort:true,watch:null}});await vite.listen()
 browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
 const page=await browser.newPage({viewport:{width:1440,height:1000},timezoneId:'Asia/Shanghai'})
 page.on('pageerror',e=>errors.push(e.message))
 await page.addInitScript(()=>{localStorage.setItem('aicut:guide:canvas','done');window.taskActions=[]})
 await page.route('**/src/services/executor/client.ts*',async route=>{
  const response=await route.fetch()
  await route.fulfill({response,body:await response.text()+`\ncancelBackgroundTask=async id=>{window.taskActions.push({action:'cancel',id})};resumeBackgroundTask=async id=>{window.taskActions.push({action:'resume',id})};answerBackgroundTask=async(id,answer)=>{window.taskActions.push({action:'answer',id,answer})};\n`,contentType:'application/javascript'})
 })
 await page.goto('http://127.0.0.1:5245');await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__)
 await page.evaluate(async()=>{
  const p=(await import('/src/stores/index.ts')).useProjectStore();p.create('干将莫邪 · 断桥试剑');await p.save()
  const base=Date.now(),common={projectId:p.current.id,operation:'runner.runScriptNode',release:'66687258f589127cb9f1cbde',updatedAt:base}
  const diagnostic='模拟错误：提炼分镜未通过全片校验，已保留此前完成的节点。\n'+Array.from({length:5},(_,i)=>`第${i+1}项：检查对白原文、动作时间轴、空间站位和道具交接，完整说明应可展开阅读。`).join('\n')+'\n请求标识：'+('fixture-only-'.repeat(14))+'\n完整详情末尾：请核对全部诊断后再继续。'
  const tasks=[
   {...common,id:'complete',label:'断桥·黄昏',status:'succeeded',createdAt:base-151000,startedAt:base-150000,finishedAt:base-30000,progress:'场景锚点「断桥·黄昏」已完成'},
   {...common,id:'running',label:'提取分镜',status:'running',createdAt:base-192000,startedAt:base-185000,progress:'全片规划未通过剧情覆盖 / 时长 / 连续性校验，正在修复一次…'},
   {...common,id:'queued',label:'道具 · 一键生成',status:'queued',createdAt:base-22000},
   {...common,id:'failed',label:'莫邪 · 四视图',status:'failed',createdAt:base-300000,startedAt:base-290000,finishedAt:base-250000,error:diagnostic,progress:diagnostic.slice(0,180)},
   {...common,id:'old-complete',label:'AI 对话',status:'succeeded',createdAt:base-400000,startedAt:base-390000,updatedAt:base-350000,progress:'正在执行后台任务'},
   {...common,id:'cancelled',label:'提炼场景',status:'cancelled',createdAt:base-10000,finishedAt:base-2000}
  ]
  sessionStorage.setItem('task-panel-fixtures',JSON.stringify(tasks));(await import('/src/services/executor/client.ts')).backgroundTasks.value=tasks
 })
 const panel=page.locator('.background-tasks .panel'),card=id=>panel.locator(`[data-task-id="${id}"]`)
 const elapsedText=async id=>(await card(id).locator('.elapsed').textContent()).replace(/\s+/g,' ').trim()
 await page.locator('.background-tasks .toggle').click();await panel.waitFor()
 assert.equal(await elapsedText('complete'),'执行用时 2分00秒')
 assert.equal(await elapsedText('cancelled'),'排队用时 8秒')
 assert((await card('old-complete').locator('.task-progress').innerText()).includes('结果已保存'))
 assert.equal(await elapsedText('old-complete'),'执行用时 40秒','old completed records use their fixed updatedAt')
 assert.equal(await panel.locator('.task-card').first().getAttribute('data-task-id'),'queued','live tasks are listed before completed history')
 const running=await elapsedText('running'),queued=await elapsedText('queued')
 await page.waitForFunction(({running,queued})=>document.querySelector('[data-task-id="running"] .elapsed').textContent.replace(/\s+/g,' ').trim()!==running&&document.querySelector('[data-task-id="queued"] .elapsed').textContent.replace(/\s+/g,' ').trim()!==queued,{running,queued})
 assert.equal(await elapsedText('complete'),'执行用时 2分00秒','completed timer must not keep ticking')
 assert(!(await card('complete').locator('.detail-content').isVisible()))
 await panel.screenshot({path:path.join(evidence,'panel-desktop.png'),animations:'disabled'})
 console.log('PASS 排队与执行时长实时更新；完成、未启动取消及旧历史时长固定；执行中任务置顶')
 await panel.getByRole('button',{name:/^已结束/}).click();assert.equal(await panel.locator('.task-card').count(),4)
 const failedCard=card('failed'),errorText=failedCard.locator('.task-error')
 assert.equal(await failedCard.locator('.task-progress').count(),0,'duplicated progress prefixes must not repeat the error')
 const collapsedHeight=await errorText.evaluate(el=>el.getBoundingClientRect().height)
 assert.equal(await failedCard.getByRole('button',{name:'展开详情',exact:true}).getAttribute('aria-expanded'),'false')
 await failedCard.getByRole('button',{name:'展开详情',exact:true}).click()
 assert.equal(await failedCard.getByRole('button',{name:'收起详情',exact:true}).getAttribute('aria-expanded'),'true')
 assert(await errorText.evaluate((el,height)=>el.getBoundingClientRect().height>height*2,collapsedHeight),'expanded diagnostic must grow beyond its two-line preview')
 assert(await errorText.evaluate(el=>{const range=document.createRange();range.setStart(el.firstChild,el.textContent.length-22);range.setEnd(el.firstChild,el.textContent.length);return range.getBoundingClientRect().bottom<=el.getBoundingClientRect().bottom+1}),'the final diagnostic line must fit in the expanded text block')
 await failedCard.scrollIntoViewIfNeeded();await panel.screenshot({path:path.join(evidence,'panel-error-expanded.png'),animations:'disabled'})
 await failedCard.getByRole('button',{name:'收起详情',exact:true}).click()
 assert.equal(await errorText.evaluate(el=>el.getBoundingClientRect().height),collapsedHeight)
 console.log('PASS 错误摘要可直接展开/收起完整详情，长诊断末尾可读，同一错误不在进度和元数据中重复显示')
 await card('failed').getByRole('button',{name:'继续原任务',exact:true}).click()
 await card('complete').locator('summary').click();assert(await card('complete').locator('.detail-content').isVisible())
 assert((await card('complete').locator('.detail-content').innerText()).includes('66687258f589127cb9f1cbde'))
 await panel.getByRole('button',{name:/^进行中/}).click();assert.equal(await panel.locator('.task-card').count(),2)
 await card('queued').getByRole('button',{name:'取消任务',exact:true}).click()
 assert.deepEqual(await page.evaluate(()=>window.taskActions),[{action:'resume',id:'failed'},{action:'cancel',id:'queued'}])
 console.log('PASS 状态筛选、详情展开、取消及继续操作保持可用，未操作真实任务')
 // Refresh uses the original absolute timestamps rather than restarting a local stopwatch.
 const beforeReload=await elapsedText('running')
 await page.reload();await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__)
 await page.evaluate(async()=>{(await import('/src/services/executor/client.ts')).backgroundTasks.value=JSON.parse(sessionStorage.getItem('task-panel-fixtures'))})
 await page.locator('.background-tasks .toggle').click();await panel.waitFor()
 assert((await elapsedText('running')).includes('3分'))
 assert.equal(await elapsedText('complete'),'执行用时 2分00秒')
 console.log('PASS 刷新后依原始时间恢复执行耗时，历史总用时保持不变')
 // Existing durable questions must remain actionable after the redesign.
 await page.evaluate(async()=>{
  const c=await import('/src/services/executor/client.ts'),base=c.backgroundTasks.value[0]
  c.backgroundTasks.value=[{...base,id:'waiting',label:'AI 对话',status:'waiting',createdAt:Date.now()-72000,startedAt:Date.now()-70000,finishedAt:undefined,question:{id:'fixture-question',path:'hooks.askUser',args:[{title:'镜头风格',question:'请选择画面风格',options:['写实','插画']}]}} ,...c.backgroundTasks.value]
 })
 const question=card('waiting').locator('.assistant-question');await question.getByLabel('写实',{exact:true}).check();await question.getByRole('button',{name:'提交回答',exact:true}).click()
 const answer=await page.evaluate(()=>window.taskActions.at(-1));assert.equal(answer.action,'answer');assert.equal(answer.id,'fixture-question');assert.equal(answer.answer.choice,'写实')
 await page.keyboard.press('Escape');assert.equal(await panel.count(),0);assert(await page.locator('.background-tasks .toggle').evaluate(el=>el===document.activeElement))
 console.log('PASS 待回答问题仍可提交，Escape 关闭面板并恢复焦点')
 await page.setViewportSize({width:390,height:844})
 await page.evaluate(async()=>{(await import('/src/services/executor/client.ts')).backgroundTasks.value=JSON.parse(sessionStorage.getItem('task-panel-fixtures'))})
 await page.locator('.background-tasks .toggle').click();await panel.waitFor()
 const bounds=await panel.boundingBox();assert(bounds.x>=0&&bounds.x+bounds.width<=390);assert(bounds.y+bounds.height<=844)
 assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
 await panel.screenshot({path:path.join(evidence,'panel-mobile.png'),animations:'disabled'})
 await panel.getByRole('button',{name:/^已结束/}).click();await card('failed').locator('summary').click()
 assert(await card('failed').locator('.detail-content').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'long diagnostics must wrap on mobile')
 await card('failed').getByRole('button',{name:'展开详情',exact:true}).click()
 assert(await card('failed').locator('.task-error').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'expanded errors and long identifiers must wrap on mobile')
 assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
 await card('failed').getByRole('button',{name:'收起详情',exact:true}).scrollIntoViewIfNeeded()
 await panel.screenshot({path:path.join(evidence,'panel-mobile-error-expanded.png'),animations:'disabled'})
 await card('failed').getByRole('button',{name:'收起详情',exact:true}).focus();await page.keyboard.press('Enter')
 assert.equal(await card('failed').getByRole('button',{name:'展开详情',exact:true}).getAttribute('aria-expanded'),'false')
 await page.locator('.background-tasks .toggle').click();await page.locator('.background-tasks .toggle').click();await page.locator('.app-body').click({position:{x:5,y:790},force:true});assert.equal(await panel.count(),0)
 assert.deepEqual(errors,[])
 console.log('PASS 390px 窄屏面板和长错误详情无横向溢出，点击外部可关闭，无浏览器异常')
 console.log('Evidence:',evidence)
}finally{await browser?.close();await vite?.close()}
