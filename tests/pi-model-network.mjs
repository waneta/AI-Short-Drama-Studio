/** Real HTTP CONNECT proxy + Pi SDK; no real credentials or external model requests. */
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import net from 'node:net'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {createRequire} from 'node:module'
import {createServer as viteServer} from 'vite'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'juliu-model-network-'))
const moduleFile=path.resolve('.cache/pi-network-test.mjs')
await build({stdin:{contents:"export {ModelNetwork,modelProxy} from './scripts/pi-agent/modelNetwork';export {compatibleModelFetch} from './scripts/pi-agent/modelFetch';export {PiAgentRuntime} from './scripts/pi-agent/runtime'",resolveDir:process.cwd(),loader:'ts'},outfile:moduleFile,bundle:true,packages:'external',platform:'node',format:'esm',target:'node22'})
const {ModelNetwork,modelProxy,compatibleModelFetch,PiAgentRuntime}=await import(pathToFileURL(moduleFile).href)
const checks=[],pass=s=>{checks.push(s);console.log('PASS',s)}
let requests=[],connects=0,slow=false,sockets=new Set(),reply='代理链路已接通'
const origin=createServer(async(req,res)=>{
 const parts=[];for await(const chunk of req)parts.push(chunk)
 const body=JSON.parse(Buffer.concat(parts));requests.push({body,authorization:req.headers.authorization})
 if(slow){res.writeHead(200,{'Content-Type':'text/event-stream'});res.write(': waiting\n\n');return}
 if(body.max_tokens!==undefined||body.temperature!==undefined){
  const param=body.max_tokens!==undefined?'max_tokens':'temperature'
  const message=param==='max_tokens'?'max_tokens is not supported, use max_completion_tokens':'temperature is not supported'
  res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{code:'unsupported_parameter',param,message}}));return
 }
 res.writeHead(200,{'Content-Type':'text/event-stream','X-Fixture':'proxy-test'})
 const chunk=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture',choices:[{index:0,delta,finish_reason}]})+'\n\n')
 chunk({role:'assistant',content:reply});chunk({},'stop');res.end('data: [DONE]\n\n')
})
const proxy=createServer()
proxy.on('connect',(req,client,head)=>{
 connects++;const upstream=net.connect(origin.address().port,'127.0.0.1',()=>{client.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head.length)upstream.write(head);client.pipe(upstream);upstream.pipe(client)})
 for(const socket of [client,upstream]){sockets.add(socket);socket.once('close',()=>sockets.delete(socket))}
 client.on('error',()=>upstream.destroy());upstream.on('error',()=>client.destroy());client.on('close',()=>upstream.destroy());upstream.on('close',()=>client.destroy())
})
let runtime,transport,vite,browser
const previous=process.env.JULIU_MODEL_PROXY
try{
 const official=new URL('https://api.openai.com/v1/chat/completions'),thirdParty=new URL('https://provider.example/v1')
 let reads=0;const system=()=>{reads++;return {url:'http://127.0.0.1:7897',bypass:'localhost,127.0.0.1'}}
 assert.equal(modelProxy(official,{},system).port,'7897');assert.equal(reads,1)
 assert.equal(modelProxy(thirdParty,{},system),undefined);assert.equal(reads,1)
 assert.equal(modelProxy(new URL('http://127.0.0.1:5151'),{JULIU_MODEL_PROXY:'http://example.test:7897'},system),undefined)
 assert.equal(modelProxy(official,{JULIU_MODEL_PROXY:'http://proxy.test:8080'},system).hostname,'proxy.test')
 assert.equal(modelProxy(official,{JULIU_MODEL_PROXY:''},system),undefined)
 assert.equal(modelProxy(official,{HTTPS_PROXY:'http://env.test:8080'},system).hostname,'env.test')
 assert.equal(modelProxy(official,{HTTPS_PROXY:'http://env.test:8080',NO_PROXY:'.openai.com'},system),undefined)
 assert.equal(modelProxy(official,{NO_PROXY:'api.openai.com'},system),undefined)
 assert.equal(modelProxy(official,{},()=>({url:'http://sys.test:8080',bypass:'api.openai.com'})),undefined)
 pass('官方 OpenAI 使用系统代理，显式配置优先，NO_PROXY 生效，本机与其他供应商不自动改路由')
 await new Promise(resolve=>origin.listen(0,'127.0.0.1',resolve));await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve))
 const proxyUrl=`http://127.0.0.1:${proxy.address().port}`
 transport=new ModelNetwork(()=>new URL(proxyUrl))
 const cache=new Map(),fetchModel=compatibleModelFetch(cache,'fixture',transport.fetch)
 const requestBody={model:'fixture',messages:[{role:'user',content:'你好'}],max_tokens:1800,temperature:0.2,stream:true}
 const response=await fetchModel('http://model.fixture.invalid/v1/chat/completions',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer fixture-test'},body:JSON.stringify(requestBody)})
 assert.equal(response.headers.get('x-fixture'),'proxy-test');assert((await response.text()).includes('代理链路已接通'))
 assert.equal(requests.length,3);assert.equal(connects,3);assert(requests.every(r=>r.authorization==='Bearer fixture-test'))
 assert.equal(requests.at(-1).body.max_completion_tokens,1800);assert.equal(requests.at(-1).body.temperature,undefined)
 pass('真实 CONNECT 代理保留认证、JSON、SSE，并完成 token 字段与温度参数协商')
 const count=requests.length
 await (await fetchModel('http://model.fixture.invalid/v1/chat/completions',{method:'POST',body:JSON.stringify(requestBody)})).text()
 assert.equal(requests.length-count,1)
 pass('代理链路复用已协商参数，不重复失败请求')
 slow=true
 const stop=new AbortController(),timer=setTimeout(()=>stop.abort(new DOMException('模型请求超时','TimeoutError')),100)
 const began=Date.now()
 await assert.rejects(async()=>{const r=await transport.fetch('http://model.fixture.invalid/v1/chat/completions',{method:'POST',body:'{}',signal:stop.signal});await r.text()})
 clearTimeout(timer);assert(Date.now()-began<2000)
 const beforeAbort=requests.length
 await assert.rejects(()=>transport.fetch('http://model.fixture.invalid',{signal:AbortSignal.abort(new DOMException('stop','AbortError'))}))
 assert.equal(requests.length,beforeAbort)
 pass('代理 SSE 等待期间取消会断开连接，已取消请求不发送')
 slow=false;requests=[];process.env.JULIU_MODEL_PROXY=proxyUrl
 runtime=new PiAgentRuntime({root:path.join(temp,'agent'),bundledTools:path.resolve('build/tools')})
 const events=[]
 await runtime.run({kind:'text',clientId:'fixture',projectId:'text-only',conversationId:'proxy',model:{baseUrl:'http://model.fixture.invalid/v1',apiKey:'fixture-test',model:'fixture'},systemPrompt:'正常回答',prompt:'你好',timeoutMs:5000},e=>events.push(e))
 assert(events.some(e=>e.type==='done'&&e.text==='代理链路已接通'),JSON.stringify(events));assert.equal(requests.length,3)
 pass('实际 Pi SDK 通过同一代理完成文本模型请求，兼容协商不破坏返回结果')
 reply=JSON.stringify({say:'你好，OpenAI 接入助手已通过代理完成响应。',actions:[]});requests=[]
 process.env.JULIU_WORKSPACE_DIR=path.join(temp,'workspaces');process.env.JULIU_AGENT_DATA_DIR=path.join(temp,'browser-agent')
 vite=await viteServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(temp,'vite-cache'),server:{port:5203,strictPort:true}});await vite.listen()
 const require=createRequire(import.meta.url),{chromium}=require(process.env.JULIU_PLAYWRIGHT_PATH||'playwright')
 browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
 const page=await browser.newPage({viewport:{width:1440,height:1100}}),errors=[];page.on('pageerror',e=>errors.push(e.message))
 await page.goto('http://127.0.0.1:5203/settings');await page.waitForFunction(()=>Boolean(document.querySelector('#app')?.__vue_app__))
 await page.evaluate(async()=>{
  const {useSettingsStore}=await import('/src/stores/index.ts');const s=useSettingsStore()
  s.update({assistantEngine:'api'});s.patchLlm({name:'OpenAI（测试）',provider:'openai',baseUrl:'http://model.fixture.invalid/v1',apiKey:'fixture-test',model:'fixture-compatible',models:['fixture-compatible']})
  await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/settings')
 })
 await page.getByText('接入助手',{exact:true}).first().click()
 await page.locator('.agent .composer textarea').fill('你好');await page.locator('.agent .composer button[type=submit]').click()
 await page.getByText('你好，OpenAI 接入助手已通过代理完成响应。',{exact:true}).waitFor({timeout:30000})
 assert.equal(requests.length,3);assert.equal(requests.at(-1).body.model,'fixture-compatible');assert.equal(requests.at(-1).body.max_completion_tokens,1800);assert(!await page.locator('.agent .stop').count());assert.deepEqual(errors,[])
 await page.screenshot({path:path.join(temp,'setup-openai.png'),fullPage:true})
 pass('真实设置页接入助手发送你好，经 Web、Pi、CONNECT 代理完成响应并结束等待')
 await fs.writeFile(path.join(temp,'evidence.json'),JSON.stringify({checks,provider:'synthetic local proxy'},null,2));console.log('Evidence:',temp)
}finally{
 await browser?.close();await vite?.close();runtime?.close();transport?.close()
 if(previous===undefined)delete process.env.JULIU_MODEL_PROXY;else process.env.JULIU_MODEL_PROXY=previous
 for(const socket of sockets)socket.destroy()
 proxy.closeAllConnections();origin.closeAllConnections();await Promise.all([new Promise(r=>proxy.close(r)),new Promise(r=>origin.close(r))])
}
