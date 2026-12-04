import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'juliu-pi-test-'))
const moduleFile = path.resolve('.cache/pi-test-runtime.mjs')
await build({entryPoints:['scripts/pi-agent/runtime.ts'],outfile:moduleFile,bundle:true,platform:'node',format:'esm',packages:'external',target:'node22'})
const {PiAgentRuntime} = await import(pathToFileURL(moduleFile).href)
const requests = []; let retried=false
const model = createServer(async(req,res)=>{
  const chunks=[];for await(const chunk of req)chunks.push(chunk)
  const body=JSON.parse(Buffer.concat(chunks).toString());requests.push(body)
  const user=[...body.messages].reverse().find(m=>m.role==='user')?.content
  const prompt=typeof user==='string'?user:JSON.stringify(user)
  const isTool=body.messages.at(-1)?.role==='tool'
  if(prompt.includes('[modern]')&&(body.max_tokens!==undefined||body.temperature!==undefined)){
    const param=body.max_tokens!==undefined?'max_tokens':'temperature'
    res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{param,code:'unsupported_parameter',message:param==='max_tokens'?"Unsupported parameter: max_tokens. Use max_completion_tokens instead.":"Unsupported value: temperature does not support custom values."}}));return
  }
  if(prompt.includes('[retry]')&&!retried){retried=true;res.writeHead(503,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:'fixture temporary service unavailable'}}));return}
  const shouldCall=/\[tool\]|\[failure\]|\[cancel\]|\[timeout\]/.test(prompt)&&!isTool
  res.writeHead(200,{'Content-Type':'text/event-stream'})
  const chunk=(delta,finish_reason=null,usage)=>res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture',choices:[{index:0,delta,finish_reason}],...(usage?{usage}:{})})+'\n\n')
  if(shouldCall){chunk({role:'assistant',tool_calls:[{index:0,id:'fixture-call-'+requests.length,type:'function',function:{name:prompt.includes('[timeout]')?'timeoutProbe':'getCanvas',arguments:'{}'}}]});chunk({},'tool_calls')}
  else {chunk({role:'assistant',content:isTool?'已读取实际画布结果':'已收到本次需求'});chunk({},'stop',{prompt_tokens:90,completion_tokens:12,total_tokens:102})}
  res.end('data: [DONE]\n\n')
})
await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve))
const root=path.join(temp,'data'),bundledTools=path.resolve('build/tools')
const input={kind:'agent',clientId:'fixture-browser',projectId:'fixture-project',conversationId:'fixture-chat',model:{baseUrl:`http://127.0.0.1:${model.address().port}/v1`,apiKey:'fixture-test-key',model:'fixture',contextWindow:128000},systemPrompt:'使用已注册工具。',prompt:'[tool] 读取画布',history:[{role:'user',content:'旧目标是保留主角小林'},{role:'assistant',content:'已记住小林'}],toolNames:['canvas_query','canvas_edit','run_node']}
let runtime=new PiAgentRuntime({root,bundledTools})
const checks=[]
const pass=name=>{checks.push(name);console.log('PASS',name)}
const run=async(data,toolResult={success:true,content:'{"nodes":[{"id":"actual-node"}]}'} , cancel=false)=>{
  const events=[];let identity
  await runtime.run(data,event=>{
    events.push(event)
    if(event.type==='started')identity=event
    if(event.type==='tool'){
      if(cancel)runtime.cancel(identity.runId,identity.token)
      else runtime.toolResult(identity.runId,identity.token,event.callId,toolResult)
    }
  })
  return events
}
const walk=async(dir)=>{const files=[];for(const item of await fs.readdir(dir,{withFileTypes:true})){const file=path.join(dir,item.name);if(item.isDirectory())files.push(...await walk(file));else files.push(file)}return files}
try{
  const first=await run(input)
  assert(first.some(e=>e.type==='done'),JSON.stringify(first))
  assert.equal(requests.length,2)
  assert(requests[0].messages.some(m=>JSON.stringify(m).includes('旧目标是保留主角小林')))
  assert(requests[1].messages.some(m=>m.role==='tool'&&JSON.stringify(m).includes('actual-node')))
  assert(requests[0].tools.some(t=>t.function?.name==='skillOperator'))
  assert(!requests[0].tools.some(t=>t.function?.name==='bash'))
  pass('真正经过 Pi SDK：请求模型、查询工具、回传真实结果、再次请求并完成')
  const files=await walk(root),jsonl=files.filter(f=>f.endsWith('.jsonl'))
  assert.equal(jsonl.length,1)
  const records=(await fs.readFile(jsonl[0],'utf8')).trim().split('\n').map(JSON.parse)
  assert(records.some(e=>e.type==='message'&&e.message.role==='toolResult'))
  assert.equal(records.filter(e=>e.customType==='juliuHistoryImport').length,1)
  assert(!JSON.stringify(records).includes('fixture-test-key'))
  pass('会话保存为 JSONL，包含工具结果，旧聊天只导入一次，密钥不进入会话')
  runtime.close();runtime=new PiAgentRuntime({root,bundledTools})
  const resumed=await run({...input,prompt:'继续任务',history:[...input.history,{role:'user',content:'不应重复导入'}]})
  assert(resumed.some(e=>e.message?.includes('已恢复')))
  assert(requests.at(-1).messages.some(m=>JSON.stringify(m).includes('actual-node')))
  assert(!requests.at(-1).messages.some(m=>JSON.stringify(m).includes('不应重复导入')))
  pass('重新创建运行时后恢复原会话及工具观察，不重新截取最近十条消息')
  const failed=await run({...input,prompt:'[failure] 读取画布'},{success:false,content:'目标节点不存在'})
  assert(failed.some(e=>e.type==='done'))
  assert(requests.at(-1).messages.some(m=>m.role==='tool'&&JSON.stringify(m).includes('目标节点不存在')))
  pass('工具报错作为失败结果交回模型，流程可继续')
  const cancelled=await run({...input,prompt:'[cancel] 读取画布'},undefined,true)
  assert(cancelled.some(e=>e.type==='error'&&e.message.includes('停止')))
  const recovery=await run({...input,prompt:'核对中断状态后继续'})
  assert(recovery.some(e=>e.type==='done'))
  assert(requests.at(-1).messages.some(m=>m.role==='system'&&String(m.content).includes('上次任务曾中断')))
  pass('等待工具时取消可结束任务，下一轮提示先核对实际状态')
  await runtime.tools.configure('canvas',{enabled:false})
  const before=requests.length
  await run({...input,prompt:'只回答文字'})
  assert(!requests[before].tools.some(t=>t.function?.name==='getCanvas'))
  await runtime.tools.configure('canvas',{enabled:true})
  pass('工具启停在下一次请求生效')
  await run({...input,projectId:'different-project',prompt:'独立项目'})
  assert(!requests.at(-1).messages.some(m=>m.role==='tool'))
  assert.equal((await walk(root)).filter(f=>f.endsWith('.jsonl')).length,2)
  pass('项目会话隔离，其他项目不会继承工具结果')
  const text=await run({...input,kind:'text',prompt:'独立文本任务',history:undefined})
  assert(text.some(e=>e.type==='done'))
  assert.equal(requests.at(-1).tools,undefined)
  assert.equal((await walk(root)).filter(f=>f.endsWith('.jsonl')).length,2)
  pass('独立文本任务无工具，使用临时会话，不写入主对话')
  const revised=await run({...input,prompt:'修改聊天后继续',historyRevision:1,history:[{role:'user',content:'保留下来的消息'}]})
  assert(revised.some(e=>e.type==='done'),JSON.stringify(revised))
  assert(!JSON.stringify(requests.at(-1).messages).includes('actual-node'))
  assert(!JSON.stringify(requests.at(-1).messages).includes('旧目标是保留主角小林'))
  assert(JSON.stringify(requests.at(-1).messages).includes('保留下来的消息'))
  assert((await walk(root)).filter(f=>f.endsWith('.jsonl')).length===3)
  pass('删除消息会重建有效上下文，原 JSONL 保留为归档')
  await run({...input,conversationId:'new-branch',prompt:'独立分支',history:[{role:'user',content:'分支之前的约定'}]})
  assert(!JSON.stringify(requests.at(-1).messages).includes('actual-node'))
  pass('新分支只导入分支可见历史，不串用父会话工具结果')
  const retry=await run({...input,conversationId:'retry-chat',prompt:'[retry] 请重试'})
  assert(retry.some(e=>e.type==='done'),JSON.stringify(retry))
  assert(retry.some(e=>e.type==='progress'&&e.message.includes('重试')))
  pass('瞬时模型错误由 SDK 自动重试后完成')
  const probeSource='/*! juliuTool:'+JSON.stringify({name:'timeoutProbe',displayName:'Test',version:'1.0.0'})+' */\nexport default {validateConfig:()=>({}),createTools:c=>[{name:"timeoutProbe",label:"test",description:"test",parameters:{type:"object",properties:{}},execute:async(i,a,s)=>({content:[{type:"text",text:await c.call({tool:"canvas_query"},s,25)}]})}]}'
  await runtime.tools.install('timeoutProbe.tool.js',probeSource)
  await assert.rejects(()=>runtime.tools.install('timeoutProbe.tool.js','/*! juliuTool:{"name":"timeoutProbe","displayName":"Test","version":"1.0.0"} */\nexport default {}'))
  const timeoutEvents=[]
  await runtime.run({...input,conversationId:'timeout-chat',prompt:'[timeout] 查询'},event=>timeoutEvents.push(event))
  assert(timeoutEvents.some(e=>e.type==='tool_cancel'))
  assert(timeoutEvents.some(e=>e.type==='done'),JSON.stringify(timeoutEvents))
  assert(JSON.stringify(requests.at(-1).messages).includes('工具执行超时'))
  await runtime.tools.configure('timeoutProbe',{enabled:false})
  pass('超时通知前端取消，失败结果交回模型；坏插件安装不会覆盖可用版本')
  let identity, startedTool
  const waiting=new Promise(resolve=>{startedTool=resolve})
  const pending=runtime.run({...input,conversationId:'locked-chat',prompt:'[tool] 等待工具'},event=>{if(event.type==='started')identity=event;if(event.type==='tool')startedTool()})
  await waiting
  const locked=await run({...input,conversationId:'locked-chat',prompt:'并发请求'})
  assert(locked.some(e=>e.type==='error'&&e.message.includes('已有 API 任务')))
  runtime.cancel(identity.runId,identity.token);await pending
  assert((await run({...input,conversationId:'locked-chat',prompt:'释放后继续'})).some(e=>e.type==='done'))
  pass('同一会话并发被锁拒绝，取消后可恢复')
  const longHistory=Array.from({length:24},(_,i)=>({role:i%2?'assistant':'user',content:'早期约定'+i+'：'+('这是需要保留的历史背景。'.repeat(300))}))
  const compacted=await run({...input,conversationId:'compact-chat',model:{...input.model,contextWindow:8192},maxTokens:1024,history:longHistory,prompt:'继续简短回答'})
  assert(compacted.some(e=>e.type==='done'),JSON.stringify(compacted))
  assert(compacted.some(e=>e.type==='progress'&&e.message.includes('压缩')),JSON.stringify(compacted))
  const compactFiles=await walk(root)
  let hasCompaction=false
  for(const file of compactFiles.filter(f=>f.endsWith('.jsonl')))if((await fs.readFile(file,'utf8')).includes('"type":"compaction"'))hasCompaction=true
  assert(hasCompaction)
  pass('长历史触发真实 SDK 压缩并将摘要存入原生会话')
  const beforeModern=requests.length
  assert((await run({...input,kind:'text',prompt:'[modern] 参数协商',temperature:0.4})).some(e=>e.type==='done'))
  assert.equal(requests.length-beforeModern,3)
  assert.equal(requests.at(-1).max_tokens,undefined);assert.equal(requests.at(-1).max_completion_tokens,6000);assert.equal(requests.at(-1).temperature,undefined)
  const beforeCached=requests.length
  assert((await run({...input,kind:'text',prompt:'[modern] 复用兼容参数',temperature:0.4})).some(e=>e.type==='done'))
  assert.equal(requests.length-beforeCached,1)
  pass('新模型显式拒绝参数时协商 token 字段和温度，后续请求复用且不重放工具')
  // Migrate a pre-fix empty native session, then preserve tools across restart and reconcile unseen turns.
  const chatId='transcript-sync-chat',old={...input,conversationId:chatId,history:[],prompt:'旧版缺少历史的会话'}
  await run(old)
  const previous=[{id:'original-source',role:'user',content:'原文：双剑两柄；结尾保持两位冷静一下'}, {id:'confirmed',role:'user',content:'确认80–90秒，保留原文对白'}]
  let current={id:'sync-current-1',role:'user',content:'[tool] 读取画布'}
  let sync={...old,historyMode:'conversation-v1',history:previous,currentMessage:current,prompt:current.content}
  const migrated=await run(sync)
  assert(migrated.some(e=>e.type==='done'));assert(migrated.some(e=>e.message?.includes('补齐当前对话')))
  assert(JSON.stringify(requests.at(-1).messages).includes('确认80–90秒'))
  assert(JSON.stringify(requests.at(-1).messages).includes('原文：双剑两柄'))
  const complete=[...previous,current,{id:'sync-assistant-1',role:'assistant',content:migrated.find(e=>e.type==='done').text}]
  runtime.close();runtime=new PiAgentRuntime({root,bundledTools})
  current={id:'sync-current-2',role:'user',content:'重启后继续'}
  sync={...sync,history:complete,currentMessage:current,prompt:current.content}
  const continued=await run(sync)
  assert(continued.some(e=>e.message?.includes('已恢复')));assert(!continued.some(e=>e.message?.includes('补齐当前对话')))
  assert(requests.at(-1).messages.some(m=>m.role==='tool'&&JSON.stringify(m).includes('actual-node')))
  pass('旧空上下文会话自动补齐完整原文与确认；服务重启后复用原生工具观察，不重复导入')
  const after=[...complete,current,{id:'sync-assistant-2',role:'assistant',content:continued.find(e=>e.type==='done').text},
    {id:'other-model-user',role:'user',content:'切到另一模型后确认衣服是红色'}, {id:'other-model-answer',role:'assistant',content:'已确认红色衣服'}]
  current={id:'sync-current-3',role:'user',content:'切回原模型后继续'}
  const reconciled=await run({...sync,history:after,currentMessage:current,prompt:current.content})
  assert(reconciled.some(e=>e.message?.includes('补齐当前对话')))
  assert(JSON.stringify(requests.at(-1).messages).includes('确认衣服是红色'))
  assert(!requests.at(-1).messages.some(m=>m.role==='tool'))
  pass('切回旧模型时检测遗漏的新轮次，按当前可见历史补齐；旧会话保留且不重放工具')
  for(let i=0;i<7;i++)await runtime.run({...input,kind:'text'},()=>{throw Error('fixture disconnected')}).catch(()=>undefined)
  assert((await run({...input,kind:'text',prompt:'发出事件失败后继续'})).some(e=>e.type==='done'))
  pass('连接回调异常也释放运行名额')
  assert.equal((await fs.stat(jsonl[0])).mode&0o777,0o600)
  console.log('Passed',checks.length,'Pi runtime integration checks; synthetic local model only')
}finally{runtime.close();model.closeAllConnections();await new Promise(resolve=>model.close(resolve));await fs.rm(temp,{recursive:true,force:true})}
