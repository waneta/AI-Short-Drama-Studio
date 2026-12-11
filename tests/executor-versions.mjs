/** Scheduler/release fault tests against tiny isolated execution packages; no providers. */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'juliu-executor-versions-'))
const bundle=path.resolve('.cache/executor-versions.mjs');await build({stdin:{contents:"export {startTaskServer} from './scripts/executor/server'",loader:'ts',resolveDir:process.cwd()},bundle:true,packages:'external',platform:'node',format:'esm',target:'node22',outfile:bundle})
const {startTaskServer}=await import(pathToFileURL(bundle).href)
const root=path.join(temp,'executor'),workspace=path.join(temp,'workspaces');process.env.JULIU_AGENT_DATA_DIR=path.join(temp,'private')
let service=await startTaskServer({root,workspace}),checks=0
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function until(fn,label){const end=Date.now()+30000;while(Date.now()<end){const out=await fn();if(out)return out;await sleep(100)}throw Error('Timeout '+label)}
const api=async(route,data)=>{const res=await fetch(service.origin+'/__juliu-tasks/'+route,{method:data?'POST':'GET',headers:{Authorization:'Bearer '+service.secret,'Content-Type':'application/json'},...(data?{body:JSON.stringify(data)}:{})});const b=await res.json();if(!res.ok)throw Error(b.error);return b}
async function release(version){
 const id=version.repeat(24),folder=path.join(root,'releases',id);await fs.mkdir(folder,{recursive:true});await fs.writeFile(path.join(folder,'manifest.json'),JSON.stringify({id,protocol:1}))
 const worker=`const version=${JSON.stringify(version)},token=location.hash.slice(1);const r=async(route,data)=>{const res=await fetch(route.startsWith('/')?route:'/__juliu-tasks/'+route,{method:data===undefined?'GET':'POST',headers:{'X-Juliu-Worker':token,'Content-Type':'application/json'},...(data===undefined?{}:{body:JSON.stringify(data)})});const body=await res.json();if(!res.ok)throw Error(body.error);return body};let timer;try{const task=await r('bootstrap');let cancel=false;timer=setInterval(()=>r('heartbeat',{}).then(s=>cancel=s.cancelled).catch(()=>{}),150);if(task.args[0]==='wait'){const q=await r('question',{path:'.0.askUser',args:[{title:'验收',question:'继续吗？',options:['继续']}]});while(true){const state=await r('question-result?question='+q.id);if(state.cancelled||cancel)throw Error('已取消');if(state.ready)break;await new Promise(r=>setTimeout(r,100))}}if(task.args[0]==='wait'){const base=structuredClone(task.project);task.project.subjects.push({id:'generated',name:'前序任务角色'});await r('/__juliu-workspace/project',{project:task.project,base})}await r('complete',{ok:true,result:{version,name:task.project.name,subjects:task.project.subjects}})}catch(e){await r('complete',{ok:false,error:e.message}).catch(()=>{})}finally{clearInterval(timer)}`
 const backend=`import {createServer,request} from 'node:http';export async function createReleaseBackend(o){const s=createServer((req,res)=>{if(req.url.startsWith('/__juliu-')){const task=o.authorize(String(req.headers['x-juliu-worker']||''));if(!task){res.writeHead(403);res.end('{}');return}const u=request(o.central+req.url,{method:req.method,headers:{'Content-Type':'application/json',authorization:'Bearer '+o.secret,'x-juliu-executor-task':task}},r=>{res.writeHead(r.statusCode,r.headers);r.pipe(res)});u.on('error',()=>res.destroy());req.pipe(u)}else{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(${JSON.stringify('<script type="module">'+worker+'</script>')})}});await new Promise(r=>s.listen(0,'127.0.0.1',r));return {origin:'http://127.0.0.1:'+s.address().port,close:()=>{s.closeAllConnections();return new Promise(r=>s.close(r))}}}`
 await fs.writeFile(path.join(folder,'backend.mjs'),backend);await api('releases',{id,folder});return id
}
const p=id=>({id,name:id,subjects:[],props:[],scenes:[],shots:[],timeline:[],settings:{},canvas:{nodes:[],edges:[]},createdAt:1,updatedAt:1})
async function submit(id,key,mode){let project=await service.store.project(id);if(!project)project=await service.store.saveProject(p(id));return api('submit',{requestKey:key,projectId:id,project,operation:'runner.generateMissingSheets',args:[mode],settings:{},clientId:'isolated-test'})}
async function done(id){return until(async()=>{const t=await api('task?id='+id);if(t.status==='failed')throw Error(t.error);return t.status==='succeeded'&&t},'task completed')}
try{
 const oldRelease=await release('a'),old=await submit('same-project','old','wait')
 const waiting=await until(async()=>{const t=await api('task?id='+old.id);return t.status==='waiting'&&t},'old worker awaiting answer')
 const human=await service.store.project('same-project');human.name='用户排队前编辑';await service.store.saveProject(human)
 const newerRelease=await release('b'),queued=await submit('same-project','new','done'),other=await submit('other-project','parallel','done')
 assert.equal((await submit('same-project','duplicate-new-click','done')).id,queued.id)
 assert.equal((await api('task?id='+queued.id)).status,'queued');assert.equal((await done(other.id)).result.version,'b')
 await api('answer',{id:waiting.question.id,answer:{choice:'继续'}})
 assert.equal((await done(old.id)).result.version,'a');assert.equal((await done(queued.id)).result.version,'b');assert.equal(old.release,oldRelease);assert.equal(queued.release,newerRelease)
 const inherited=await done(queued.id);assert.equal(inherited.result.name,'用户排队前编辑');assert(inherited.result.subjects.some(s=>s.id==='generated'))
 console.log('PASS 刷新后的重复提交复用原任务，队列任务继承前序结果且保留用户编辑')
 console.log('PASS 新旧版本并行：旧任务仍用旧代码，新任务固定新版本，同项目串行而不同项目可并行')
 const cancelling=await submit('cancellation','cancel-running','wait');await until(async()=>(await api('task?id='+cancelling.id)).status==='waiting','cancel wait')
 await assert.rejects(()=>api('control',{action:'stop'}),/仍有任务/);await api('cancel',{id:cancelling.id});await until(async()=>(await api('task?id='+cancelling.id)).status==='cancelled','running cancellation')
 console.log('PASS 运行中取消完成收尾，执行器正常停止拒绝打断运行中的任务')
 await api('control',{action:'drain'});const pending=await submit('queued-restart','survives-restart','done');assert.equal(pending.status,'queued');await service.close();service=await startTaskServer({root,workspace});assert.equal((await done(pending.id)).release,newerRelease)
 console.log('PASS 队列跨执行器重启持久化，仍使用提交时固定的执行版本')
 const unauthorized=await fetch(service.origin+'/__juliu-tasks/list');assert.equal(unauthorized.status,403)
 await assert.rejects(()=>api('submit',{requestKey:'bad',projectId:'other-project',project:p('other-project'),operation:'unrestricted.execute',args:[],settings:{},clientId:'test'}),/输入无效/)
 console.log('PASS 任务服务凭据与工作流白名单验证')
}finally{await service.close();console.log('Fixture directory:',temp)}
