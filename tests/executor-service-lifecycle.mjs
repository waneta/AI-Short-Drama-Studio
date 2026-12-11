/** Verify actual service-manager restart boundaries; synthetic task, isolated disk only. */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'
const run=promisify(execFile),app=process.cwd(),module=path.resolve('.cache/executor-service-lifecycle.mjs')
await build({stdin:{contents:"export {ensureTaskService} from './scripts/executor/bridge';export {userServiceEnvironment} from './scripts/executor/launch'",loader:'ts',resolveDir:app},bundle:true,packages:'external',platform:'node',format:'esm',target:'node22',outfile:module})
const {userServiceEnvironment}=await import(pathToFileURL(module).href),env=await userServiceEnvironment()
if(!env){console.log('SKIP 独立 systemd 服务回归：此机器无用户 systemd');process.exit(0)}
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'juliu-service-lifecycle-')),root=path.join(temp,'executor'),unit='juliu-test-web-'+path.basename(temp).toLowerCase()
await fs.mkdir(root,{recursive:true})
await fs.writeFile(path.join(temp,'environment.json'),JSON.stringify({...process.env,JULIU_EXECUTOR_DIR:root,JULIU_WORKSPACE_DIR:path.join(temp,'workspaces'),JULIU_AGENT_DATA_DIR:path.join(temp,'agent')}),{mode:0o600})
await fs.writeFile(path.join(temp,'web.mjs'),`import fs from 'node:fs/promises';Object.assign(process.env,JSON.parse(await fs.readFile(${JSON.stringify(path.join(temp,'environment.json'))},'utf8')));const {ensureTaskService}=await import(${JSON.stringify(pathToFileURL(module).href)});const service=await ensureTaskService(${JSON.stringify(app)},${JSON.stringify(root)});await fs.writeFile(${JSON.stringify(path.join(temp,'connected.json'))},JSON.stringify({pid:service.pid,at:Date.now()}));setInterval(()=>{},1000);`)
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function until(fn,label){for(let i=0;i<450;i++){const value=await fn();if(value)return value;await sleep(100)}throw Error('Timeout '+label)}
async function startWeb(){await fs.unlink(path.join(temp,'connected.json')).catch(()=>{});await run('systemd-run',['--user','--quiet','--collect','--service-type=exec','--unit='+unit,'--working-directory='+app,process.execPath,path.join(temp,'web.mjs')],{env});return until(()=>fs.readFile(path.join(temp,'connected.json'),'utf8').then(JSON.parse).catch(()=>null),'Web service connects')}
let service
const api=async(route,value)=>{const response=await fetch(service.origin+'/__juliu-tasks/'+route,{method:value===undefined?'GET':'POST',headers:{Authorization:'Bearer '+service.secret,'Content-Type':'application/json'},...(value===undefined?{}:{body:JSON.stringify(value)})});const body=await response.json();if(!response.ok)throw Error(body.error);return body}
try{
 const first=await startWeb();service=JSON.parse(await fs.readFile(path.join(root,'service.json'),'utf8'))
 const version='c'.repeat(24),folder=path.join(root,'releases',version);await fs.mkdir(folder,{recursive:true})
 await fs.writeFile(path.join(folder,'manifest.json'),JSON.stringify({id:version,protocol:1}))
 const worker=`const token=location.hash.slice(1);const r=async(route,data)=>{const res=await fetch('/__juliu-tasks/'+route,{method:data===undefined?'GET':'POST',headers:{'X-Juliu-Worker':token,'Content-Type':'application/json'},...(data===undefined?{}:{body:JSON.stringify(data)})});return res.json()};await r('bootstrap');const timer=setInterval(()=>r('heartbeat',{}),250);const q=await r('question',{path:'.0.approve',args:['继续后台验收？']});while(!(await r('question-result?question='+q.id)).ready)await new Promise(r=>setTimeout(r,100));await r('complete',{ok:true,result:'survived-systemd-restart'});clearInterval(timer);`
 const html='<script type="module">'+worker+'</script>'
 await fs.writeFile(path.join(folder,'backend.mjs'),`import {createServer,request} from 'node:http';export async function createReleaseBackend(o){const s=createServer((req,res)=>{if(req.url.startsWith('/__juliu-tasks/')){const task=o.authorize(String(req.headers['x-juliu-worker']||''));if(!task){res.writeHead(403);res.end('{}');return}const u=request(o.central+req.url,{method:req.method,headers:{'Content-Type':'application/json',authorization:'Bearer '+o.secret,'x-juliu-executor-task':task}},r=>{res.writeHead(r.statusCode,r.headers);r.pipe(res)});u.on('error',()=>res.destroy());req.pipe(u)}else{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(${JSON.stringify(html)})}});await new Promise(r=>s.listen(0,'127.0.0.1',r));return {origin:'http://127.0.0.1:'+s.address().port,close:()=>{s.closeAllConnections();return new Promise(r=>s.close(r))}}}`)
 await api('releases',{id:version,folder})
 const project={id:'service-fixture',name:'服务隔离验收',subjects:[],props:[],scenes:[],shots:[],timeline:[],canvas:{nodes:[],edges:[]},settings:{},createdAt:1,updatedAt:1}
 const saved=await fetch(service.origin+'/__juliu-workspace/project',{method:'POST',headers:{Authorization:'Bearer '+service.secret,'Content-Type':'application/json'},body:JSON.stringify(project)});if(!saved.ok)throw Error(await saved.text())
 const task=await api('submit',{requestKey:'service-restart',projectId:project.id,project,operation:'runner.generateMissingSheets',args:[],settings:{},clientId:'test'})
 const waiting=await until(async()=>{const t=await api('task?id='+task.id);if(t.status==='failed')throw Error(t.error);return t.status==='waiting'&&t},'worker awaits answer')
 await run('systemctl',['--user','stop',unit+'.service'],{env})
 assert.equal((await api('status')).pid,first.pid);assert.equal((await api('task?id='+task.id)).status,'waiting')
 const webGroup=await fs.readFile('/proc/'+first.pid+'/cgroup','utf8');assert(!webGroup.includes(unit))
 const second=await startWeb();assert.equal(second.pid,first.pid)
 await api('answer',{id:waiting.question.id,answer:true})
 const completed=await until(async()=>{const t=await api('task?id='+task.id);return t.status==='succeeded'&&t},'task completes after service restart')
 assert.equal(completed.result,'survived-systemd-restart')
 console.log('PASS 真正停止并重启 Web 所属 systemd 服务，执行器 PID 和等待任务均保留，重连后回答并完成')
}finally{
 await run('systemctl',['--user','stop',unit+'.service'],{env}).catch(()=>{})
 if(service)await api('control',{action:'stop',force:true}).catch(()=>{})
 await until(()=>fs.access(path.join(root,'service.json')).then(()=>false,()=>true),'isolated executor cleanup').catch(()=>{})
 console.log('Fixture directory:',temp)
}
