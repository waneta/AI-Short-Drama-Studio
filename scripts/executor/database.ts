import { DatabaseSync } from 'node:sqlite'
import { randomBytes,createCipheriv,createDecipheriv,randomUUID } from 'node:crypto'
import { mkdirSync,readFileSync,writeFileSync,chmodSync } from 'node:fs'
import path from 'node:path'
import type { TaskInput, TaskRecord, TaskStatus } from '../../src/services/executor/protocol'
import { TERMINAL,isTaskOperation } from '../../src/services/executor/protocol'

export class TaskDatabase {
 readonly db:DatabaseSync
 private key:Buffer
 constructor(readonly root:string) {
  mkdirSync(root,{recursive:true,mode:0o700});chmodSync(root,0o700)
  const keyFile=path.join(root,'credentials.key')
  try { this.key=readFileSync(keyFile) } catch(error:any) { if(error.code!=='ENOENT')throw error;this.key=randomBytes(32);writeFileSync(keyFile,this.key,{mode:0o600,flag:'wx'}) }
  if(this.key.length!==32)throw Error('任务加密密钥无效；请保留数据库与原密钥，勿自动重建')
  this.db=new DatabaseSync(path.join(root,'tasks.sqlite'));chmodSync(path.join(root,'tasks.sqlite'),0o600)
  this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
   CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS releases(id TEXT PRIMARY KEY,folder TEXT NOT NULL,created INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,request_key TEXT UNIQUE NOT NULL,project_id TEXT NOT NULL,operation TEXT NOT NULL,release TEXT NOT NULL,status TEXT NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL,payload TEXT NOT NULL,public TEXT NOT NULL,shadow TEXT,result TEXT,cancel INTEGER NOT NULL DEFAULT 0);
   CREATE INDEX IF NOT EXISTS task_project ON tasks(project_id,created);
   CREATE TABLE IF NOT EXISTS events(sequence INTEGER PRIMARY KEY AUTOINCREMENT,task_id TEXT NOT NULL,at INTEGER NOT NULL,kind TEXT NOT NULL,data TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS event_task ON events(task_id,sequence);
   CREATE TABLE IF NOT EXISTS steps(task_id TEXT NOT NULL,key TEXT NOT NULL,state TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(task_id,key));
   CREATE TABLE IF NOT EXISTS requests(key TEXT PRIMARY KEY,result TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS questions(id TEXT PRIMARY KEY,task_id TEXT NOT NULL,path TEXT NOT NULL,args TEXT NOT NULL,answer TEXT);
  `)
  this.db.prepare("INSERT OR IGNORE INTO meta VALUES('protocol','1')").run()
  if(this.db.prepare("SELECT value FROM meta WHERE key='protocol'").get()?.value!=='1')throw Error('任务数据库版本不兼容，旧数据库已保留')
 }
 seal(value:unknown) { const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',this.key,iv),bytes=Buffer.concat([c.update(JSON.stringify(value??null)),c.final()]);return Buffer.concat([iv,c.getAuthTag(),bytes]).toString('base64') }
 open(value:any):any { if(!value)return undefined;const bytes=Buffer.from(String(value),'base64'),d=createDecipheriv('aes-256-gcm',this.key,bytes.subarray(0,12));d.setAuthTag(bytes.subarray(12,28));return JSON.parse(Buffer.concat([d.update(bytes.subarray(28)),d.final()]).toString()) }
 transaction<T>(fn:()=>T):T {this.db.exec('BEGIN IMMEDIATE');try{const result=fn();this.db.exec('COMMIT');return result}catch(error){this.db.exec('ROLLBACK');throw error}}
 row(id:string):any {return this.db.prepare('SELECT * FROM tasks WHERE id=?').get(id)}
 input(id:string):TaskInput {const r=this.row(id);if(!r)throw Error('任务不存在');return this.open(r.payload)}
 task(id:string):TaskRecord {const r=this.row(id);if(!r)throw Error('任务不存在');return {...this.open(r.public),status:r.status,updatedAt:r.updated} }
 list(project?:string):TaskRecord[] {return (project?this.db.prepare('SELECT id FROM tasks WHERE project_id=? ORDER BY created DESC LIMIT 150').all(project):this.db.prepare('SELECT id FROM tasks ORDER BY created DESC LIMIT 500').all()).map(r=>this.task(String(r.id)))}
 submit(input:TaskInput,release:string) {
  if(!input || !isTaskOperation(input.operation) || typeof input.requestKey!=='string'||input.requestKey.length>200 || typeof input.projectId!=='string'||!input.project||input.project.id!==input.projectId||!Array.isArray(input.args))throw Error('任务输入无效')
  const existing=this.db.prepare('SELECT id,payload FROM tasks WHERE request_key=?').get(input.requestKey)
  if(existing) {const prior=this.open(existing.payload);if(prior.projectId!==input.projectId||prior.operation!==input.operation||JSON.stringify(prior.args)!==JSON.stringify(input.args))throw Error('幂等标识已被不同任务使用');return this.task(String(existing.id))}
  const id=randomUUID(),now=Date.now(),pub:TaskRecord={id,projectId:input.projectId,operation:input.operation,release,status:'queued',label:input.label||input.operation,...(input.operation==='assistant.runAssistantTurn'?{conversationId:input.project.agentState?.activeConversationId||'legacy'}:{}),createdAt:now,updatedAt:now,nodes:[]}
  this.transaction(()=>{this.db.prepare('INSERT INTO tasks(id,request_key,project_id,operation,release,status,created,updated,payload,public,shadow) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(id,input.requestKey,input.projectId,input.operation,release,'queued',now,now,this.seal(input),this.seal(pub),this.seal(input.project));this.event(id,'state',{status:'queued'})})
  return pub
 }
 patch(id:string,patch:Partial<TaskRecord>) {const pub={...this.task(id),...patch,updatedAt:Date.now()};this.db.prepare('UPDATE tasks SET public=?,status=?,updated=? WHERE id=?').run(this.seal(pub),pub.status,pub.updatedAt,id);return pub}
 event(id:string,kind:string,data:any) {const at=Date.now();const result=this.db.prepare('INSERT INTO events(task_id,at,kind,data) VALUES(?,?,?,?)').run(id,at,kind,this.seal(data));return {sequence:Number(result.lastInsertRowid),kind,data,at}}
 events(id:string,after=0) {return this.db.prepare('SELECT * FROM events WHERE task_id=? AND sequence>? ORDER BY sequence LIMIT 150').all(id,after).map(r=>({sequence:Number(r.sequence),kind:String(r.kind),data:this.open(r.data),at:Number(r.at)}))}
 finish(id:string,status:TaskStatus,result?:any,error?:string) {if(TERMINAL.includes(this.task(id).status))return;this.transaction(()=>{this.db.prepare('UPDATE tasks SET result=? WHERE id=?').run(this.seal(result),id);this.patch(id,{status,finishedAt:Date.now(),error,nodes:[],question:undefined});this.event(id,'state',{status,error})})}
 step(id:string,key:string) {return this.db.prepare('SELECT state,data FROM steps WHERE task_id=? AND key=?').get(id,key)}
 saveStep(id:string,key:string,state:string,data:any) {this.db.prepare('INSERT INTO steps VALUES(?,?,?,?) ON CONFLICT(task_id,key) DO UPDATE SET state=excluded.state,data=excluded.data').run(id,key,state,this.seal(data))}
 active() {return this.db.prepare("SELECT id FROM tasks WHERE status IN ('queued','starting','running','waiting','cancelling') ORDER BY created").all().map(r=>this.task(String(r.id)))}
 recoverLostWorkers() {
  for(const task of this.active()){
   if(task.operation==='knowledge.analyze'){
    this.finish(task.id,'interrupted',undefined,'执行器曾退出，已停止自动分析。请核对已保存批次、服务商记录和本轮预算后再继续。')
    continue
   }
   if(task.status==='queued')continue
   const unsafe=this.db.prepare("SELECT state FROM steps WHERE task_id=? AND state='uncertain' LIMIT 1").get(task.id);this.finish(task.id,unsafe?'uncertain':'interrupted',undefined,'执行器曾退出，已保存结果和阶段保留；请核对后继续原任务，不会自动重发生成请求')}}
 resume(id:string) {
  const task=this.task(id)
  if(task.operation==='knowledge.analyze')throw Error('请在全剧知识库的阅读与分析页核对范围和本轮预算再继续。')
  if(!['interrupted','failed','uncertain','cancelled'].includes(task.status))throw Error('当前任务不能恢复');this.db.prepare('UPDATE tasks SET cancel=0 WHERE id=?').run(id);return this.patch(id,{status:'queued',finishedAt:undefined,error:undefined,recovery:undefined})}
 close(){this.db.close()}
}
