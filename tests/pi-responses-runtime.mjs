/** Actual Pi SDK, isolated sessions and HTTP SSE; no credentials or paid model calls. */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'juliu-responses-'))
const moduleFile = path.resolve('.cache/pi-responses-test.mjs')
await build({stdin:{contents:"export {PiAgentRuntime} from './scripts/pi-agent/runtime';export {modelApi} from './scripts/pi-agent/modelFetch'",resolveDir:process.cwd(),loader:'ts'},outfile:moduleFile,bundle:true,packages:'external',platform:'node',format:'esm',target:'node22'})
const {PiAgentRuntime,modelApi} = await import(pathToFileURL(moduleFile).href)
const requests = []
let fixtureFailure
const fixture = createServer(async(req,res)=>{
  try {
    const chunks=[];for await(const chunk of req)chunks.push(chunk)
    const body=JSON.parse(Buffer.concat(chunks));requests.push({url:req.url,body})
    if(req.url.endsWith('/chat/completions')) {
      const message=body.reasoning_effort==='none'
        ? "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'low', 'medium', 'high', and 'xhigh'."
        : `Function tools with reasoning_effort are not supported for ${body.model} in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'.`
      res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({message,type:'invalid_request_error',param:'reasoning_effort',code:null}));return
    }
    assert.equal(req.url,'/v1/responses')
    assert.equal(body.stream,true);assert.equal(body.store,false)
    assert.equal(body.reasoning_effort,undefined)
    assert.equal(body.max_tokens,undefined);assert.equal(body.max_completion_tokens,undefined)
    assert.equal(body.max_output_tokens,1600)
    if(JSON.stringify(body.input).includes('[quota400]')) {
      res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:'fixture quota exhausted',code:'insufficient_quota'}}));return
    }
    if(body.model==='gpt-6.2-sol'&&body.temperature!==undefined) {
      // Exact top-level error shape returned by the user's model gateway.
      res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({code:null,message:"Unsupported parameter: 'temperature' is not supported with this model.",param:'temperature',type:'invalid_request_error'}));return
    }
    const toolOutput=body.input.findLast(item=>item.type==='function_call_output')
    if(toolOutput) {
      assert.equal(toolOutput.call_id,'call_fixture')
      assert.match(toolOutput.output,/actual-node/)
      assert(body.input.some(item=>item.type==='function_call'&&item.call_id===toolOutput.call_id&&item.id==='fc_fixture'))
      assert(body.input.some(item=>item.type==='reasoning'&&item.encrypted_content==='opaque-fixture'))
    }
    const useTool=body.tools?.length&&!toolOutput
    const id='resp_'+requests.length
    const reasoning={id:'rs_fixture',type:'reasoning',summary:[],encrypted_content:'opaque-fixture'}
    const item=useTool
      ? {id:'fc_fixture',type:'function_call',call_id:'call_fixture',name:'getCanvas',arguments:'{}',status:'completed'}
      : {id:'msg_fixture',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'Responses 已完成',annotations:[]}]}
    res.writeHead(200,{'Content-Type':'text/event-stream'})
    const send=event=>res.write('event: '+event.type+'\ndata: '+JSON.stringify(event)+'\n\n')
    send({type:'response.created',response:{id,status:'in_progress',output:[]}})
    if(useTool) {
      send({type:'response.output_item.added',output_index:0,item:reasoning})
      send({type:'response.output_item.done',output_index:0,item:reasoning})
    }
    const output_index=useTool?1:0
    send({type:'response.output_item.added',output_index,item:{...item,...(useTool?{arguments:''}:{content:[]})}})
    if(useTool)send({type:'response.function_call_arguments.delta',output_index,delta:'{}'})
    else send({type:'response.output_text.delta',output_index,content_index:0,delta:'Responses 已完成'})
    send({type:'response.output_item.done',output_index,item})
    send({type:'response.completed',response:{id,status:'completed',output:useTool?[reasoning,item]:[item],usage:{input_tokens:100,output_tokens:15,total_tokens:115}}})
    res.end()
  } catch(error) {
    fixtureFailure=error
    if(!res.headersSent)res.writeHead(500,{'Content-Type':'application/json'})
    res.end(JSON.stringify({error:{message:error.message}}))
  }
})
await new Promise(resolve=>fixture.listen(0,'127.0.0.1',resolve))
const baseUrl=`http://127.0.0.1:${fixture.address().port}/v1`
let runtime=new PiAgentRuntime({root:path.join(temp,'private'),bundledTools:path.resolve('build/tools')})
const input={kind:'agent',clientId:'fixture',projectId:'fixture',conversationId:'responses',model:{baseUrl,apiKey:'fixture-only',model:'gpt-6.2-sol',reasoningEffort:'high'},systemPrompt:'查询实际画布。',prompt:'查询一次画布后回复。',toolNames:['canvas_query'],maxTokens:1600,timeoutMs:5000}
const run=async data=>{
  const events=[];let identity
  await runtime.run(data,event=>{
    events.push(event)
    if(event.type==='started')identity=event
    if(event.type==='tool')runtime.toolResult(identity.runId,identity.token,event.callId,{success:true,content:'{"nodes":[{"id":"actual-node"}]}'})
  })
  if(fixtureFailure)throw fixtureFailure
  assert(events.some(event=>event.type==='done'&&event.text==='Responses 已完成'),JSON.stringify(events))
  return events
}
try {
  assert.equal(modelApi('https://api.openai.com/v1','gpt-4.1'),'openai-responses')
  assert.equal(modelApi(baseUrl,'deepseek-v4.1-flash'),'openai-completions')
  for(const model of ['gpt-6.1-sol','gpt-6.2-sol']) {
    const before=requests.length
    const events=await run({...input,conversationId:model,model:{...input.model,model}})
    assert.equal(requests.length-before,2)
    assert.equal(events.filter(event=>event.type==='tool').length,1)
    assert(events.some(event=>event.type==='usage'&&event.total===115))
    assert(requests.slice(before).every(r=>r.url==='/v1/responses'&&r.body.reasoning.effort==='high'&&r.body.temperature===undefined))
    console.log('PASS',model,'保留 high，通过 Responses 完成函数工具、加密推理和结果往返')
  }
  runtime.close();runtime=new PiAgentRuntime({root:path.join(temp,'private'),bundledTools:path.resolve('build/tools')})
  const resumed=await run({...input,conversationId:'gpt-6.2-sol',prompt:'继续上一轮约定'})
  assert(resumed.some(event=>event.message?.includes('已恢复')))
  assert.equal(resumed.filter(event=>event.type==='tool').length,0)
  console.log('PASS 重建运行时后恢复 Responses 历史，不重放已完成工具')
  await run({...input,kind:'text',model:{...input.model,reasoningEffort:'medium'}})
  assert.equal(requests.at(-1).body.tools,undefined)
  assert.equal(requests.at(-1).body.reasoning.effort,'medium')
  const beforeTemperature=requests.length
  await run({...input,kind:'text',temperature:0.25,model:{...input.model,reasoningEffort:undefined}})
  assert.equal(requests.length-beforeTemperature,2)
  assert.equal(requests.at(-2).body.temperature,0.25)
  assert.equal(requests.at(-1).body.temperature,undefined)
  assert.equal(requests.at(-1).body.reasoning,undefined)
  assert.equal(requests.at(-1).body.max_output_tokens,1600)
  assert.equal(requests.at(-1).body.tools,undefined)
  console.log('PASS 提炼角色类型的独立文本任务：明确拒绝 temperature 后只移除该字段并完成 SSE')
  const beforeCached=requests.length
  await run({...input,kind:'text',temperature:0.1,model:{...input.model,reasoningEffort:undefined}})
  assert.equal(requests.length-beforeCached,1)
  assert.equal(requests.at(-1).body.temperature,undefined)
  assert.equal(requests.at(-1).body.max_output_tokens,1600)
  console.log('PASS 同接口/模型后续任务复用温度兼容缓存，Responses token 字段保持正确')
  const beforeSupported=requests.length
  await run({...input,kind:'text',temperature:0.5,model:{...input.model,model:'gpt-6.1-sol',reasoningEffort:undefined}})
  assert.equal(requests.length-beforeSupported,1)
  assert.equal(requests.at(-1).body.temperature,0.5)
  console.log('PASS 支持温度的其他模型保留原设置，不串用兼容缓存')
  const beforeQuota=requests.length,quotaEvents=[]
  await runtime.run({...input,kind:'text',prompt:'[quota400]',model:{...input.model,reasoningEffort:undefined}},event=>quotaEvents.push(event))
  assert.equal(requests.length-beforeQuota,1)
  assert(quotaEvents.some(event=>event.type==='error'&&event.message.includes('quota exhausted')))
  console.log('PASS 非参数类 400 直接返回原错误，不触发兼容重试')
  if(process.env.JULIU_LIVE_TEST_URL) {
    const response=await fetch(process.env.JULIU_LIVE_TEST_URL+'/__juliu-agent/run',{method:'POST',headers:{'Content-Type':'application/json','X-Juliu-Agent':'1'},body:JSON.stringify({...input,kind:'text',conversationId:'live-service-probe',temperature:0.25,model:{...input.model,reasoningEffort:undefined}})})
    assert.equal(response.status,200)
    const events=(await response.text()).split('\n').filter(Boolean).map(JSON.parse)
    if(fixtureFailure)throw fixtureFailure
    assert(events.some(event=>event.type==='done'&&event.text==='Responses 已完成'),JSON.stringify(events))
    assert.equal(requests.at(-1).url,'/v1/responses');assert.equal(requests.at(-1).body.temperature,undefined)
    assert.equal(requests.at(-1).body.max_output_tokens,1600)
    console.log('PASS 当前运行的Mesa Web 服务完成独立文本任务的温度参数协商（合成上游，无用户项目写入）')
  }
  console.log('All Responses checks passed; synthetic local model, no external model calls')
} finally {runtime.close();fixture.closeAllConnections();await new Promise(resolve=>fixture.close(resolve));await fs.rm(temp,{recursive:true,force:true})}
