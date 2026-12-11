/** Private local supervisor control. Never print the service capability or model settings. */
import fs from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
const app=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')
const root=path.resolve(process.env.JULIU_EXECUTOR_DIR||path.join(app,'data/juliu-executor'))
const action=process.argv[2]||'status'
if(!['status','drain','resume','stop'].includes(action)){console.error('用法：node scripts/executor-control.mjs status|drain|resume|stop [--force]');process.exit(1)}
try{
 const service=JSON.parse(await fs.readFile(path.join(root,'service.json'),'utf8'))
 const response=await fetch(service.origin+'/__juliu-tasks/'+(action==='status'?'status':'control'),{method:action==='status'?'GET':'POST',headers:{Authorization:'Bearer '+service.secret,'Content-Type':'application/json'},...(action==='status'?{}:{body:JSON.stringify({action,force:process.argv.includes('--force')})}),signal:AbortSignal.timeout(15000)})
 const body=await response.json();if(!response.ok)throw Error(body.error)
 console.log(action==='status'?JSON.stringify({pid:body.pid,active:body.active,workers:body.workers,draining:body.draining,release:body.release},null,2):action==='drain'?'已暂停领取新任务，正在执行的任务继续；队列已保留。':action==='resume'?'已恢复领取队列任务。':'已请求停止独立执行器；下次启动 Web 会重新连接或启动。')
}catch(error){console.error(error.code==='ENOENT'?'独立任务服务尚未启动。请先启动 Web。':error.message);process.exitCode=1}
