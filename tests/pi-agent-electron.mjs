/** Actual Electron IPC registration + renderer transport, with WebContents represented by EventEmitter. */
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {createServer} from 'node:http'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'juliu-electron-test-'))
await build({stdin:{contents:"export {PiAgentRuntime} from './scripts/pi-agent/runtime';export {registerPiAgentIpc} from './scripts/pi-agent/electron';export {runPiAgent} from './src/services/assistant/piTransport'",resolveDir:process.cwd(),loader:'ts'},outfile:path.resolve('.cache/pi-test-electron.mjs'),bundle:true,packages:'external',platform:'node',format:'esm',target:'node22'})
const {PiAgentRuntime,registerPiAgentIpc,runPiAgent}=await import(pathToFileURL(path.resolve('.cache/pi-test-electron.mjs')).href)
let requests=0
const model=createServer(async(req,res)=>{
 requests++
 const chunks=[];for await(const chunk of req)chunks.push(chunk)
 const body=JSON.parse(Buffer.concat(chunks))
 const last=body.messages.at(-1)
 const prompt=JSON.stringify(last)
 if(prompt.includes('[overload]')){res.writeHead(503,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:'service overload'}}));return}
 res.writeHead(200,{'Content-Type':'text/event-stream'})
 const chunk=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture',choices:[{index:0,delta,finish_reason}]})+'\n\n')
 if(prompt.includes('[length]')){chunk({role:'assistant',content:'未完成剧本'});chunk({},'length')}
 else if(last.role!=='tool'){chunk({role:'assistant',tool_calls:[{index:0,id:'canvas-query',type:'function',function:{name:'getCanvas',arguments:'{}'}}]});chunk({},'tool_calls')}
 else {chunk({role:'assistant',content:'桌面验收完成'});chunk({},'stop')}
 res.end('data: [DONE]\n\n')
})
let runtime
try{
 await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve))
 runtime=new PiAgentRuntime({root:temp,bundledTools:path.resolve('build/tools')})
 const handlers=new Map(),ipc={handle:(name,fn)=>handlers.set(name,fn)}
 registerPiAgentIpc(ipc,runtime)
 class Owner extends EventEmitter{
  id=1;destroyed=false;isDestroyed(){return this.destroyed}
  send(channel,value){this.emit(channel,value)}
  destroy(){this.destroyed=true;this.emit('destroyed')}
 }
 const owner=new Owner(),outsider=new Owner();outsider.id=2
 const call=(sender,name,...args)=>Promise.resolve().then(()=>handlers.get('pi-agent:'+name)({sender},...args))
 globalThis.window={desktop:{isDesktop:true,
  piAgentRun:(id,input)=>call(owner,'run',id,input),
  piAgentCancel:input=>call(owner,'cancel',input),
  piAgentToolResult:input=>call(owner,'tool-result',input),
  onPiAgentEvent:cb=>{owner.on('pi-agent:event',cb);return()=>owner.off('pi-agent:event',cb)},
 }}
 const input={kind:'agent',clientId:'desktop-test',projectId:'project',conversationId:'chat',model:{baseUrl:`http://127.0.0.1:${model.address().port}/v1`,apiKey:'fixture-test',model:'fixture'},systemPrompt:'使用工具',prompt:'查询画布',toolNames:['canvas_query']}
 let tools=0
 const result=await runPiAgent(input,{onTool:async()=>{tools++;return '{"nodes":[{"id":"desktop-node"}]}'}})
 assert.equal(result.content,'桌面验收完成');assert.equal(tools,1)
 console.log('PASS Electron 真实 IPC 注册和渲染层传输经过 SDK 完成工具闭环')
 for(const [prompt,code] of [['[length]','length'],['[overload]','overloaded']]){
  const before=requests
  await assert.rejects(()=>runPiAgent({...input,kind:'text',prompt},{}),e=>e.code===code)
  assert.equal(requests-before,1)
 }
 console.log('PASS Electron 文本超限和服务过载保留错误类型，均不自动重发')
 let identity,requested
 const waiting=new Promise(resolve=>requested=resolve)
 const listener=value=>{if(value.event.type==='started')identity=value.event;if(value.event.type==='tool')requested()}
 owner.on('pi-agent:event',listener)
 await call(owner,'run','ownership',{...input,conversationId:'owned'})
 await waiting
 await assert.rejects(()=>call(outsider,'tool-result',{...identity,callId:'bad',result:{success:true,content:'wrong'}}),/不属于/)
 await assert.rejects(()=>call(outsider,'cancel',identity),/不属于/)
 owner.destroy();owner.off('pi-agent:event',listener)
 // Await cleanup by checking that a new owner can acquire the same native conversation.
 const second=new Owner();second.id=3
 let recovered=false
 for(let attempt=0;attempt<30&&!recovered;attempt++){
  const events=[]
  await runtime.run({...input,conversationId:'owned',prompt:'关闭后继续'},event=>{events.push(event);if(event.type==='started')identity=event;if(event.type==='tool')runtime.toolResult(identity.runId,identity.token,event.callId,{success:true,content:'actual'})})
  recovered=events.some(e=>e.type==='done')
  if(!recovered)await new Promise(resolve=>setTimeout(resolve,20))
 }
 assert(recovered)
 console.log('PASS 其他窗口无法回传或取消任务，窗口关闭会取消，原会话可恢复')
 // Startup can be cancelled before the started event reaches the renderer.
 const original=window.desktop.piAgentRun
 const live=new Owner();live.id=4
 window.desktop.onPiAgentEvent=cb=>{live.on('pi-agent:event',cb);return()=>live.off('pi-agent:event',cb)}
 window.desktop.piAgentCancel=input=>call(live,'cancel',input)
 window.desktop.piAgentToolResult=input=>call(live,'tool-result',input)
 const stop=new AbortController()
 window.desktop.piAgentRun=async(id,data)=>{const response=await call(live,'run',id,data);stop.abort(new DOMException('stop','AbortError'));return response}
 await assert.rejects(()=>runPiAgent({...input,conversationId:'early-cancel'},{signal:stop.signal,onTool:async()=>new Promise(()=>{})}))
 await new Promise(resolve=>setTimeout(resolve,100))
 let finalIdentity
 const resumed=[]
 await runtime.run({...input,conversationId:'early-cancel'},event=>{resumed.push(event);if(event.type==='started')finalIdentity=event;if(event.type==='tool')runtime.toolResult(finalIdentity.runId,finalIdentity.token,event.callId,{success:true,content:'actual'})})
 assert(resumed.some(e=>e.type==='done'),JSON.stringify(resumed))
 console.log('PASS 启动瞬间取消不会遗留后台任务或锁')
}finally{runtime?.close();model.closeAllConnections();await new Promise(resolve=>model.close(resolve));await fs.rm(temp,{recursive:true,force:true});delete globalThis.window}
