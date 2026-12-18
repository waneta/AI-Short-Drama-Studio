import { createServer,type IncomingMessage,type ServerResponse } from 'node:http'
import { readFile,writeFile,mkdir,stat,open,unlink } from 'node:fs/promises'
import { createReadStream,chmodSync } from 'node:fs'
import { randomUUID,randomBytes,timingSafeEqual } from 'node:crypto'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { TaskDatabase } from './database'
import { ExecutionBrowser } from './chromium'
import { MediaBroker } from './mediaBroker'
import { ProjectWriter } from './projectWriter'
import { WorkspaceStore } from '../workspaces/store'
import { workspaceMiddleware } from '../workspaces/web'
import { pgMarker } from '../workspaces/knowledgePg'
import { atomicJson,receive,validId } from '../workspaces/files'
import { mergeProjectChanges } from '../../src/services/executor/merge'
import { validateAnswer } from '../../src/services/assistant/decision'
import { analysisProject, TERMINAL,type TaskInput } from '../../src/services/executor/protocol'

type Worker={context:string;token:string;seen:number;release:string;booted:boolean;cancelAt?:number}
const safePublic=(value:any):any=>JSON.parse(JSON.stringify(value, (key,item)=>/^(?:apiKey|authorization|password|secret|credential)$/i.test(key)?undefined:item))
async function body(req:IncomingMessage,max=32*1024**2) {const chunks:Buffer[]=[];let bytes=0;for await(const chunk of req){bytes+=chunk.length;if(bytes>max)throw Error('请求超过大小限制');chunks.push(Buffer.from(chunk))}return JSON.parse(Buffer.concat(chunks).toString())}
export async function startTaskServer(options:{root:string;workspace:string;port?:number;secret?:string;maxWorkers?:number;onShutdown?:()=>void}) {
 if((await pgMarker(path.join(options.workspace,'_shared','knowledge')))?.team)
  throw Error('多人工作区需要启用按任务授权后再启动执行器。')
 const tasks=new TaskDatabase(options.root),secret=options.secret||randomBytes(32).toString('hex'),store=new WorkspaceStore(options.workspace),writer=new ProjectWriter(store,tasks),workspace=workspaceMiddleware(store),browser=new ExecutionBrowser(options.root)
 const workers=new Map<string,Worker>(),backends=new Map<string,any>(),starting=new Set<string>(),tokens=new Map<string,string>();let current='',closing=false,scheduling=false,draining=false;const launches=new Set<Promise<void>>()
 const media=new MediaBroker(tasks)
 tasks.recoverLostWorkers()
 const releases=tasks.db.prepare('SELECT * FROM releases').all();for(const r of releases)current=String(r.id)
 let origin=''
 const server=createServer(async(req,res)=>{
  const json=(status:number,data:any)=>{if(!res.headersSent)res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(data))}
  try{
   const auth=String(req.headers.authorization||''),expected='Bearer '+secret
   if(auth.length!==expected.length||!timingSafeEqual(Buffer.from(auth),Buffer.from(expected)))return json(403,{error:'本机任务服务需要凭据'})
   const url=new URL(req.url||'/','http://localhost'),route=url.pathname,taskId=String(req.headers['x-juliu-executor-task']||'')||undefined
   if(taskId&&!workers.has(taskId))return json(409,{error:'原工作进程已失效，未接受迟到的写入'})
   if(route==='/__juliu-tasks/status')return json(200,{protocol:1,release:current,pid:process.pid,active:tasks.active().length,workers:workers.size,draining,knowledgeAnalysis:true})
   if(route==='/__juliu-tasks/control'&&req.method==='POST'&&!taskId){
    const input=await body(req)
    if(input.action==='drain')draining=true
    else if(input.action==='resume'){draining=false;void schedule()}
    else if(input.action==='stop'){
     if((workers.size||starting.size)&&!input.force)return json(409,{error:'仍有任务执行中。Web 服务可单独重启；若要停止执行器，请先 drain，或明确使用 --force 受控中断。'})
     json(200,{ok:true});setTimeout(()=>void shutdown().finally(()=>options.onShutdown?.()),100);return
    }else throw Error('未知控制命令')
    return json(200,{ok:true,draining})
   }
   if(route==='/__juliu-tasks/by-request'){const key=url.searchParams.get('key');const row=tasks.db.prepare('SELECT id FROM tasks WHERE request_key=?').get(key);return json(200,row?tasks.task(String(row.id)):null)}
   if(route==='/__juliu-tasks/releases'&&req.method==='POST'){
    const input=await body(req);if(!/^[a-f0-9]{24}$/.test(input.id)||typeof input.folder!=='string')throw Error('执行版本无效')
    const folder=path.resolve(input.folder),root=path.resolve(options.root,'releases');if(!folder.startsWith(root+path.sep))throw Error('执行包不在受信目录')
    const manifest=JSON.parse(await readFile(path.join(folder,'manifest.json'),'utf8'));if(manifest.id!==input.id||manifest.protocol!==1)throw Error('执行包版本不兼容')
    tasks.db.prepare('INSERT OR IGNORE INTO releases VALUES(?,?,?)').run(input.id,folder,Date.now());tasks.db.prepare("INSERT INTO meta VALUES('current_release',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(input.id);current=input.id;void schedule();return json(200,{release:current})
   }
   if(route==='/__juliu-tasks/blob'){
    const id=url.searchParams.get('id')||randomUUID();validId(id);const dir=path.join(options.root,'blobs');await mkdir(dir,{recursive:true,mode:0o700});const file=path.join(dir,id)
    if(req.method==='PUT'){await receive(file,req,Number(req.headers['content-length']));return json(200,{id})}
    if(req.method==='GET'){const info=await stat(file);res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':info.size,'Cache-Control':'no-store'});createReadStream(file).pipe(res);return}
   }
   if(route.startsWith('/__juliu-workspace/')){
    if(route==='/__juliu-workspace/project'&&req.method==='POST')return json(200,await writer.save(await body(req),taskId))
    if(route==='/__juliu-workspace/project'&&req.method==='GET'&&taskId&&url.searchParams.get('id')===tasks.task(taskId).projectId)return json(200,tasks.open(tasks.row(taskId).shadow))
    if(route==='/__juliu-workspace/project/delete'&&req.method==='POST'){const input=await body(req);if(tasks.active().some(t=>t.projectId===input.id))throw Error('项目仍有后台任务，请先取消并等待收尾');await store.deleteProject(input.id);return json(200,{ok:true})}
    req.headers.host=new URL(origin).host;delete req.headers.origin
    return workspace(req,res,()=>json(404,{error:'未知工作区接口'}))
   }
   if(route==='/__juliu-tasks/submit'&&req.method==='POST'){
    if(!current)throw Error('执行包尚未准备完成，请等待首次初始化')
    const input=await body(req) as TaskInput
    if(input.operation==='knowledge.analyze'){
     const workId=input.args?.[0]?.id
     validId(workId)
     if(input.projectId!==analysisProject(workId))throw Error('作品任务标识无效')
    }else if(input.operation!=='library.generatePlay'&&!await store.project(input.projectId))throw Error('请先保存有效项目')
    const target=(value:TaskInput)=>value.operation==='assistant.runAssistantTurn'?value.project.agentState?.activeConversationId||'legacy':typeof value.args[0]==='string'?value.args[0]:value.args[0]?.id||''
    for(const prior of tasks.active())if(prior.projectId===input.projectId&&prior.operation===input.operation&&target(tasks.input(prior.id))===target(input)){
     if(input.operation==='knowledge.analyze'&&tasks.input(prior.id).requestKey!==input.requestKey)throw Error('该作品已有后台分析，请查看任务中心。')
     if(input.operation==='assistant.runAssistantTurn'&&tasks.input(prior.id).args[1]!==input.args[1])throw Error('该对话已有后台任务，请等待完成或在后台任务面板停止后继续发送')
     return json(200,prior)
    }
    const result=tasks.submit(input,current);void schedule();return json(200,result)
   }
   if(route==='/__juliu-tasks/list')return json(200,{tasks:tasks.list(url.searchParams.get('projectId')||undefined)})
   const id=url.searchParams.get('id')||taskId
   if(route==='/__juliu-tasks/task'&&id){const task=tasks.task(id),after=Number(url.searchParams.get('after'))||0;return json(200,{...task,events:tasks.events(id,after),...(TERMINAL.includes(task.status)?{result:tasks.open(tasks.row(id).result)}:{})})}
   if(route==='/__juliu-tasks/cancel'&&req.method==='POST') {const input=await body(req),task=tasks.task(input.id);if(!TERMINAL.includes(task.status)){tasks.db.prepare('UPDATE tasks SET cancel=1 WHERE id=?').run(task.id);if(task.status==='queued')tasks.finish(task.id,'cancelled',undefined,'任务在执行前已取消');else {const w=workers.get(task.id);if(w)w.cancelAt=Date.now();tasks.patch(task.id,{status:'cancelling',progress:'正在取消并保存已完成结果…'})}}return json(200,tasks.task(task.id))}
   if(route==='/__juliu-tasks/resume'&&req.method==='POST'){const input=await body(req);if(workers.has(input.id))throw Error('原执行器仍在收尾，请等待');const result=tasks.resume(input.id);void schedule();return json(200,result)}
   if(route==='/__juliu-tasks/answer'&&req.method==='POST') {const input=await body(req),q=tasks.db.prepare('SELECT * FROM questions WHERE id=?').get(input.id);if(!q)throw Error('确认项不存在');if(q.answer)return json(200,{ok:true});if(TERMINAL.includes(tasks.task(String(q.task_id)).status))throw Error('此任务已结束');const answer=String(q.path).endsWith('.askUser')?validateAnswer(tasks.open(q.args)[0],input.answer):input.answer;if(String(q.path).endsWith('.approve')&&typeof answer!=='boolean')throw Error('批准必须明确同意或拒绝');tasks.db.prepare('UPDATE questions SET answer=? WHERE id=?').run(tasks.seal(answer),input.id);tasks.patch(String(q.task_id),{status:'running',question:undefined});return json(200,{ok:true})}
   if(!taskId)throw Error('后台任务标识缺失')
   const row=tasks.row(taskId)
   if(route==='/__juliu-tasks/complete'&&TERMINAL.includes(row.status))return json(200,{ok:true})
   if(TERMINAL.includes(row.status))throw Error('任务已结束，未接受迟到的回调')
   if(route==='/__juliu-tasks/media-fetch'&&req.method==='POST'){const input=await body(req);return json(200,await media.request(taskId,input,backends.get(row.release)?.origin||''))}
   if(route==='/__juliu-tasks/bootstrap'){workers.get(taskId)!.booted=true;tasks.patch(taskId,{status:'running'});return json(200,{...tasks.input(taskId),project:tasks.open(row.shadow),taskId,release:row.release})}
   if(route==='/__juliu-tasks/heartbeat'&&req.method==='POST') {const input=await body(req);workers.get(taskId)!.seen=Date.now();tasks.patch(taskId,{nodes:Array.isArray(input.nodes)?input.nodes:[],...(input.progress?{progress:String(input.progress).slice(0,400)}:{})});return json(200,{cancelled:!!row.cancel})}
   if(route==='/__juliu-tasks/event'&&req.method==='POST'){const input=await body(req);tasks.event(taskId,input.kind,safePublic(input.data));if(input.kind==='progress')tasks.patch(taskId,{progress:String(input.data?.message||input.data?.label||'').slice(0,400)});return json(200,{ok:true})}
   if(route==='/__juliu-tasks/question'&&req.method==='POST') {const input=await body(req),qid=randomUUID();tasks.db.prepare('INSERT INTO questions(id,task_id,path,args) VALUES(?,?,?,?)').run(qid,taskId,input.path,tasks.seal(input.args));tasks.patch(taskId,{status:'waiting',question:{id:qid,path:input.path,args:input.args},progress:'等待用户回答，刷新或更新页面后仍可继续'});return json(200,{id:qid})}
   if(route==='/__juliu-tasks/question-result') {const q=tasks.db.prepare('SELECT * FROM questions WHERE id=? AND task_id=?').get(url.searchParams.get('question'),taskId);return json(200,{ready:!!q?.answer,answer:q?.answer?tasks.open(q.answer):undefined,cancelled:!!row.cancel})}
   if(route==='/__juliu-tasks/step'&&req.method==='POST') {
    const input=await body(req,128*1024**2);if(typeof input.key!=='string'||input.key.length>300)throw Error('阶段标识无效')
    const old=tasks.step(taskId,input.key),data=old?tasks.open(old.data):{}
    if(input.action==='begin'){
     if(old?.state==='done')return json(200,{state:'done',result:data.result})
     if(old?.state==='uncertain')throw Object.assign(Error('上次生成请求的受理状态不明，禁止自动重发；请先核对上游任务'),{uncertain:true})
     if(old?.state==='started'&&input.paid&&!input.journal&&!input.broker&&!data.remoteId){tasks.saveStep(taskId,input.key,'uncertain',data);throw Object.assign(Error('上次付费请求没有返回可查询任务 ID，请核对上游记录；系统未重复提交'),{uncertain:true})}
     tasks.saveStep(taskId,input.key,data.remoteId?'submitted':'started',data);return json(200,{state:data.remoteId?'submitted':'started',remoteId:data.remoteId})
    }
    if(input.action==='submitted')tasks.saveStep(taskId,input.key,'submitted',{...data,remoteId:input.remoteId})
    else if(input.action==='done')tasks.saveStep(taskId,input.key,'done',{...data,result:input.result})
    else if(input.action==='failed')tasks.saveStep(taskId,input.key,input.uncertain?'uncertain':data.remoteId?'submitted':'failed',{...data,error:input.error})
    return json(200,{ok:true})
   }
   if(route==='/__juliu-tasks/complete'&&req.method==='POST') {
    const input=await body(req,128*1024**2),bad=tasks.db.prepare("SELECT state,data FROM steps WHERE task_id=? AND state IN ('failed','uncertain') LIMIT 1").get(taskId);if(input.ok&&bad){input.ok=false;input.uncertain=bad.state==='uncertain';input.error=tasks.open(bad.data)?.error||'部分阶段未完成，已保存结果保留'}const status=row.cancel?'cancelled':input.ok?'succeeded':input.uncertain?'uncertain':'failed'
    tasks.finish(taskId,status,input.result,input.error);json(200,{ok:true});void cleanWorker(taskId);return
   }
   return json(404,{error:'未知任务接口'})
  }catch(error:any){json(error.status||400,{error:error.message||String(error),uncertain:!!error.uncertain})}
 })
 async function cleanWorker(id:string){const worker=workers.get(id);if(!worker)return;tokens.delete(worker.token);workers.delete(id);await browser.stop(worker.context);void schedule()}
 async function schedule(){
  if(scheduling||closing||draining||!current)return;scheduling=true
  try{const activeProjects=new Set([...workers.keys(),...starting].map(id=>tasks.task(id).projectId))
   for(const task of tasks.active().filter(t=>t.status==='queued').sort((a,b)=>a.createdAt-b.createdAt)){
    if(workers.size+starting.size>=(options.maxWorkers||3))break;if(activeProjects.has(task.projectId))continue
    // Incorporate results produced while this task was queued. Use the previous
    // worker's delta, so edits already captured in the queued request still win.
    if(!task.startedAt&&task.operation!=='knowledge.analyze'){
     let shadow=tasks.open(tasks.row(task.id).shadow)
     const predecessors=tasks.db.prepare("SELECT id,shadow FROM tasks WHERE project_id=? AND id<>? AND status IN ('succeeded','failed','cancelled','interrupted','uncertain') ORDER BY updated").all(task.projectId,task.id)
     for(const previous of predecessors){const record=tasks.task(String(previous.id));if((record.finishedAt||0)>task.createdAt)shadow=mergeProjectChanges(tasks.input(String(previous.id)).project,tasks.open(previous.shadow),shadow)}
     tasks.db.prepare('UPDATE tasks SET shadow=? WHERE id=?').run(tasks.seal(shadow),task.id)
    }
    activeProjects.add(task.projectId);starting.add(task.id);tasks.patch(task.id,{status:'starting',startedAt:task.startedAt||Date.now(),progress:'正在启动独立执行器…'})
    const launch=(async()=>{try{
     let backend=backends.get(task.release)
     if(!backend){const release=tasks.db.prepare('SELECT folder FROM releases WHERE id=?').get(task.release);if(!release)throw Error('原执行包缺失，不能使用新代码重放旧任务');const factory=await import(pathToFileURL(path.join(String(release.folder),'backend.mjs')).href);backend=await factory.createReleaseBackend({folder:String(release.folder),central:origin,secret,authorize:(token:string)=>tokens.get(token)});backends.set(task.release,backend)}
     const token=randomBytes(32).toString('hex');tokens.set(token,task.id)
     // The task token is in the fragment, never in static-server access logs.
     const worker={context:'',token,seen:Date.now(),release:task.release,booted:false};workers.set(task.id,worker)
     const context=await browser.start(backend.origin+'/worker.html#'+token);worker.context=context.context;if(!workers.has(task.id))await browser.stop(context.context)
    }catch(error:any){tasks.finish(task.id,'failed',undefined,error.message);void cleanWorker(task.id)}finally{starting.delete(task.id)}})();launches.add(launch);void launch.finally(()=>launches.delete(launch))
   }
  }finally{scheduling=false}
 }
 const timer=setInterval(()=>{
  for(const [id,w] of workers)if(w.cancelAt&&Date.now()-w.cancelAt>10000){tasks.finish(id,'cancelled',undefined,'已停止本机执行，已完成结果保留；上游已受理的任务可能仍在运行，可继续原任务查询，避免重新生成');void cleanWorker(id)}else if(Date.now()-w.seen>(w.booted?45_000:90_000)){tasks.finish(id,'interrupted',undefined,'后台工作进程失联，已保存阶段保留；请核对后继续原任务');void cleanWorker(id)}
  void schedule()
 },1000);timer.unref()
 await new Promise<void>(resolve=>server.listen(options.port||0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+(server.address() as any).port
 await atomicJson(path.join(options.root,'service.json'),{origin,secret,pid:process.pid,protocol:1});await store.info()
 current=String(tasks.db.prepare("SELECT value FROM meta WHERE key='current_release'").get()?.value||current)
 async function shutdown(){closing=true;clearInterval(timer);await Promise.allSettled([...launches]);for(const [id]of workers){tasks.finish(id,'interrupted',undefined,'任务执行服务已停止，已保存结果保留');await cleanWorker(id)}await browser.close();await media.close();for(const b of backends.values())await b.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));tasks.close();await unlink(path.join(options.root,'service.json')).catch(()=>{})}
 return {origin,secret,tasks,store,close:shutdown}
}
