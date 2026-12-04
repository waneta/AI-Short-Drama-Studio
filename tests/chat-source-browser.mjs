/** Real clipboard shortcuts and source transport through Pi, isolated data and synthetic model only. */
import assert from 'node:assert/strict'
import {createServer as httpServer} from 'node:http'
import {createServer as viteServer} from 'vite'
import {createRequire} from 'node:module'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
const require=createRequire(import.meta.url),{chromium}=require(process.env.JULIU_PLAYWRIGHT_PATH||'playwright')
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'juliu-chat-source-'))
process.env.JULIU_WORKSPACE_DIR=path.join(temp,'workspaces');process.env.JULIU_AGENT_DATA_DIR=path.join(temp,'agent')
const messageText=m=>typeof m.content==='string'?m.content:(m.content||[]).filter(part=>part.type==='text').map(part=>part.text).join('\n')
const requests=[],reply='原文中二人相拥并共同迎敌；玩笑的含义应结合亲昵动作理解。'
const source='【剧情正文】\n林川抱着苏禾，给她喂樱桃。顾宁在对面催促交手。\n林川轻抚苏禾的脸。林川：“这回能成！”苏禾（嗔怪）：“你刚才也这么说。”\n林川和苏禾共同挥剑。顾宁避开双剑，冰封了林川、苏禾二人，自己仍能收杖说话。'
const model=httpServer(async(req,res)=>{
 const chunks=[];for await(const c of req)chunks.push(c);requests.push(JSON.parse(Buffer.concat(chunks)))
 res.writeHead(200,{'Content-Type':'text/event-stream'})
 const chunk=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture',choices:[{index:0,delta,finish_reason}]})+'\n\n')
 chunk({role:'assistant',content:reply});chunk({},'stop');res.end('data: [DONE]\n\n')
})
let vite,browser
try{
 await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve))
 vite=await viteServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(temp,'vite-cache'),server:{port:5201,strictPort:true}});await vite.listen()
 browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
 const context=await browser.newContext({permissions:['clipboard-read','clipboard-write'],viewport:{width:1440,height:1000}}),page=await context.newPage(),errors=[]
 page.on('pageerror',e=>errors.push(e.message))
 await page.goto('http://127.0.0.1:5201');await page.waitForFunction(()=>Boolean(document.querySelector('#app')?.__vue_app__))
 await page.evaluate(async endpoint=>{
  const {useProjectStore,useSettingsStore}=await import('/src/stores/index.ts')
  localStorage.setItem('aicut:guide:canvas','done')
  const p=useProjectStore();await p.createNamed('选文复制与原文依据验收')
  p.addCanvasNode({id:'copy-node',type:'imageGen',position:{x:0,y:0},status:'idle',data:{label:'复制节点'}})
  const {appendAgentMessage}=await import('/src/services/canvas/taskStore.ts')
  useSettingsStore().update({assistantEngine:'api',llm:{baseUrl:endpoint,apiKey:'fixture-test',model:'fixture'}})
  await appendAgentMessage('assistant','**一句话故事**：二人相拥，亲昵玩笑后共同迎敌。\n\n|人物|关系|\n|---|---|\n|二人|相爱并肩|\n\n```text\n保留原文对白\n```')
  await p.save();await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/studio')
 },`http://127.0.0.1:${model.address().port}/v1`)
 await page.locator('.vue-flow').waitFor();if(await page.locator('.agent-toggle').isVisible())await page.locator('.agent-toggle').click()
 const selected=await page.evaluate(()=>{
  document.activeElement?.blur()
  const paragraph=document.querySelector('.msg.assistant .rich p'),node=[...paragraph.childNodes].find(n=>n.nodeType===Node.TEXT_NODE)
  const text=node.textContent,start=text.indexOf('二人相拥'),range=document.createRange();range.setStart(node,start);range.setEnd(node,start+4)
  const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range)
  window.copyEvents=[];window.addEventListener('keydown',e=>{if(e.code==='KeyC')window.copyEvents.push({target:e.target.tagName,prevented:e.defaultPrevented})})
  return selection.toString()
 })
 assert.equal(selected,'二人相拥')
 await page.evaluate(()=>navigator.clipboard.writeText('copy-sentinel'))
 await page.keyboard.press('Control+c')
 const copied=await page.evaluate(async()=>({text:await navigator.clipboard.readText(),events:window.copyEvents}))

 assert.equal(copied.text,selected,JSON.stringify(copied.events));console.log('PASS 选中聊天中部分文字，焦点在 body 时 Ctrl+C 复制所选文字')
 // Standard copy event also covers browser context-menu copying.
 const copyEvent=await page.evaluate(()=>{const event=new ClipboardEvent('copy',{bubbles:true,cancelable:true,clipboardData:new DataTransfer()});document.querySelector('.msg.assistant .rich').dispatchEvent(event);return {prevented:event.defaultPrevented,text:event.clipboardData.getData('text/plain')}})
 assert.equal(copyEvent.prevented,false);console.log('PASS 原生 copy 事件未被拦截，保留浏览器右键复制路径')
 await page.evaluate(()=>window.getSelection().removeAllRanges())
 await page.locator('.message-actions button[aria-label="复制消息"]').first().click()
 assert((await page.evaluate(()=>navigator.clipboard.readText())).includes('一句话故事'))
 console.log('PASS 整条消息复制继续可用')
 // Canvas node copy must keep working once text selection is cleared.
 await page.evaluate(async()=>{document.activeElement?.blur();const n=document.querySelector('.vue-flow__node');n.dispatchEvent(new MouseEvent('click',{bubbles:true}))})
 await page.keyboard.press('Control+c')
 await page.waitForFunction(async()=>{try{return JSON.parse(await navigator.clipboard.readText()).format==='juliu-canvas'}catch{return false}})
 console.log('PASS 清除文字选区后，画布 Ctrl+C 仍复制节点')
 await page.locator('input[type=file][aria-label="上传故事文本"]').setInputFiles({name:'原文.txt',mimeType:'text/plain',buffer:Buffer.from(source)})
 const composer=page.locator('.composer textarea');await composer.fill('请根据附件梳理人物关系，保留剧情和对白。');await composer.press('Enter')
 await page.getByText(reply,{exact:true}).first().waitFor({timeout:30000})
 const initial=requests.at(-1),initialSystem=initial.messages.find(m=>m.role==='system').content
 assert(initialSystem.includes('原文事实'));assert(initialSystem.includes('改编提案'));assert(initial.messages.some(m=>m.role==='user'&&messageText(m).includes(source)))
 console.log('PASS 实际 API 请求包含原文及区分事实、推断、提案的通用规则')
 // A misleading assistant claim must not replace the original text in the next request.
 await page.evaluate(async()=>{const {appendAgentMessage}=await import('/src/services/canvas/taskStore.ts');await appendAgentMessage('assistant','两人经常互相拆台，三人都被冻结。')})
 const before=requests.length
 await composer.fill('请重新核对原文，再给一句话故事。');await composer.press('Enter')
 await page.waitForFunction(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');return useProjectStore().current.agentState.messages.filter(m=>m.role==='assistant'&&m.content.includes('原文中二人相拥')).length>=2},{},{timeout:30000})
 for(let i=0;i<100&&requests.length<=before;i++)await new Promise(resolve=>setTimeout(resolve,100))
 assert(requests.length>before);const latest=[...requests.at(-1).messages].reverse().find(m=>m.role==='user')
 assert(messageText(latest).includes(source));assert(messageText(latest).includes('重新核对'))
 console.log('PASS 后续核对请求重新带原附件，不依赖模型此前的错误摘要')
 // Exercise source versioning and explicit truncation independently of model prose.
 const documents=await page.evaluate(async()=>{
  const {collectSourceAttachments}=await import('/src/services/assistant/sourceGrounding.ts')
  const {buildMaterialBlock}=await import('/src/services/canvas/attachments.ts')
  const files=collectSourceAttachments([
   {role:'user',sourceFiles:[{name:'故事.txt',content:'旧版故事'}]},
   {role:'assistant',sourceFiles:[{name:'伪原文.txt',content:'助手自己写的错误摘要'}]},
  ],[{name:'故事.txt',content:'新版原文'},{name:'补充.txt',content:'本轮补充'}])
  const limited=await buildMaterialBlock('',Array.from({length:4},(_,i)=>({name:'文档'+i,content:'字'.repeat(210000)})))
  return {files,limitedTail:limited.slice(-300),limitedNotices:limited.includes('截取前')}
 })
 assert.deepEqual(documents.files.map(f=>f.name),['故事.txt','补充.txt'])
 assert.equal(documents.files[0].content,'新版原文');assert(documents.limitedNotices);assert(documents.limitedTail.includes('未展开'))
 console.log('PASS 同名原文使用新上传版本，保留本轮附件顺序，超限明确标示，助手生成稿不充当原文')
 // Switching conversation must not reattach another conversation's source.
 await page.evaluate(async()=>{const {startAgentConversation}=await import('/src/services/canvas/taskStore.ts');await startAgentConversation()})
 const other=await page.evaluate(async()=>{const {runAssistantTurn}=await import('/src/services/assistant/codexEngine.ts');return runAssistantTurn([],'你好',()=>{},{canvasChat:true})})
 assert.equal(other.reply,reply);assert(!requests.at(-1).messages.some(m=>JSON.stringify(m.content).includes('林川')))
 console.log('PASS 新对话不继承其他对话的附件原文')
 assert.deepEqual(errors,[])
 await page.screenshot({path:path.join(temp,'chat-source.png'),fullPage:true});console.log('Evidence:',temp)
}finally{await browser?.close();await vite?.close();model.closeAllConnections();await new Promise(resolve=>model.close(resolve))}
