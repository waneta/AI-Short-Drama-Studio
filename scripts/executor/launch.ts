import { spawn,execFile } from 'node:child_process'
import { access,readFile,writeFile,open } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import path from 'node:path'

/** A detached PID still belongs to its parent's systemd cgroup. Use a separate
 * user service when available, so restarting the Web service cannot kill workers. */
export async function userServiceEnvironment():Promise<NodeJS.ProcessEnv|undefined> {
 if(process.platform!=='linux'||process.getuid?.()===0)return undefined
 const runtime=process.env.XDG_RUNTIME_DIR||'/run/user/'+process.getuid!()
 try{await access(path.join(runtime,'bus'));return {...process.env,XDG_RUNTIME_DIR:runtime,DBUS_SESSION_BUS_ADDRESS:process.env.DBUS_SESSION_BUS_ADDRESS||'unix:path='+path.join(runtime,'bus')}}catch{return undefined}
}
export async function launchSupervisor(appRoot:string,root:string,bundle:string) {
 const env={...process.env,JULIU_EXECUTOR_DIR:root},serviceEnv=await userServiceEnvironment()
 if(serviceEnv){
  // Keep environment values out of process arguments, shell expansion and logs.
  const snapshot=path.join(root,'service-environment.json'),entry=path.join(root,'launch.mjs')
  await writeFile(snapshot,JSON.stringify(env),{mode:0o600})
  await writeFile(entry,"import fs from 'node:fs';import {pathToFileURL} from 'node:url';Object.assign(process.env,JSON.parse(fs.readFileSync(new URL('./service-environment.json',import.meta.url),'utf8')));await import(pathToFileURL("+JSON.stringify(bundle)+").href);\n",{mode:0o600})
  const unit='juliu-executor-'+createHash('sha256').update(path.resolve(root)).digest('hex').slice(0,16)
  await promisify(execFile)('systemd-run',['--user','--quiet','--collect','--service-type=exec','--unit='+unit,
   '--working-directory='+appRoot,'--property=KillMode=control-group','--property=TimeoutStopSec=45s',
   '--property=StandardOutput=append:'+path.join(root,'service.log'),'--property=StandardError=append:'+path.join(root,'service.log'),process.execPath,entry],{env:serviceEnv,timeout:15000})
  return
 }
 const cgroup=process.platform==='linux'?await readFile('/proc/self/cgroup','utf8').catch(()=>''):''
 if(/\.service(?:\/|$)/m.test(cgroup))throw Error('Web 由系统服务管理，但无法连接独立用户服务。请先单独启动执行器，避免 Web 重启同时终止后台任务。')
 const log=await open(path.join(root,'service.log'),'a',0o600)
 try{const child=spawn(process.execPath,[bundle],{cwd:appRoot,env,detached:true,stdio:['ignore',log.fd,log.fd]});child.unref();await new Promise<void>((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject)})}finally{await log.close()}
}
