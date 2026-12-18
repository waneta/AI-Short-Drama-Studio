import type { Plugin,ViteDevServer } from 'vite'
import { request as httpRequest,type IncomingMessage,type ServerResponse } from 'node:http'
import { launchSupervisor } from './launch'
import { mkdir,readFile,open,unlink,stat } from 'node:fs/promises'
import path from 'node:path'
import { build } from 'esbuild'
import { buildRelease } from './release'

interface Service {origin:string;secret:string;pid:number;protocol:number}
async function connect(root:string):Promise<Service|undefined> {try{const s=JSON.parse(await readFile(path.join(root,'service.json'),'utf8'));const response=await fetch(s.origin+'/__juliu-tasks/status',{headers:{Authorization:'Bearer '+s.secret},signal:AbortSignal.timeout(1500)});if(response.ok&&(await response.json() as any).protocol===1)return s}catch{}return undefined}
export async function ensureTaskService(appRoot:string,root:string) {
 const [major,minor]=process.versions.node.split('.').map(Number);if(major<22||major===22&&minor<13)throw Error('独立任务执行器需要 Node.js 22.13 或更高版本')
 const existing=await connect(root);if(existing)return existing
 try {const prior=JSON.parse(await readFile(path.join(root,'service.json'),'utf8'));try{process.kill(prior.pid,0);throw Error('原任务服务仍在运行但暂时无响应，请检查服务日志；未启动第二个执行器')}catch(e:any){if(e.code!=='ESRCH')throw e}}catch(e:any){if(e.code!=='ENOENT')throw e}
 await mkdir(root,{recursive:true,mode:0o700})
 const lockFile=path.join(root,'starting.lock');let lock
 try{lock=await open(lockFile,'wx',0o600)}catch(error:any){if(error.code!=='EEXIST')throw error;for(let i=0;i<200;i++){const service=await connect(root);if(service)return service;await new Promise(r=>setTimeout(r,100))}const info=await stat(lockFile);if(Date.now()-info.mtimeMs<60_000)throw Error('任务服务仍在启动，请稍后重试');await unlink(lockFile);return ensureTaskService(appRoot,root)}
 try{
  const bundle=path.join(root,'supervisor.mjs');await build({entryPoints:[path.join(appRoot,'scripts/executor/main.ts')],bundle:true,platform:'node',format:'esm',target:'node22',packages:'external',outfile:bundle})
  // Resolve runtime packages even when a test/user selects a task directory outside this checkout.
  const {symlink}=await import('node:fs/promises');await symlink(path.join(appRoot,'node_modules'),path.join(root,'node_modules'),process.platform==='win32'?'junction':'dir').catch((e:any)=>{if(e.code!=='EEXIST')throw e})
  await launchSupervisor(appRoot,root,bundle)
  for(let i=0;i<200;i++){const service=await connect(root);if(service)return service;await new Promise(r=>setTimeout(r,100))}
  throw Error('独立任务服务启动失败，请查看 data/juliu-executor/service.log')
 }finally{await lock.close();await unlink(lockFile).catch(()=>{})}
}
export function executorBridge():Plugin {
 let service:Promise<Service>,release:Promise<any>|undefined,appRoot='',root=''
 const publish=async()=>{const s=await service;const built=await buildRelease(appRoot,root);const response=await fetch(s.origin+'/__juliu-tasks/releases',{method:'POST',headers:{Authorization:'Bearer '+s.secret,'Content-Type':'application/json'},body:JSON.stringify(built)});if(!response.ok)throw Error((await response.json() as any).error);return built}
 const setup=async(server:any)=>{
  service=ensureTaskService(appRoot,root);await service
  // Check the release at submission; unchanged snapshots are reused and old workers keep their package.
  const proxyPaths=['/__juliu-tasks/','/__juliu-workspace/']
  server.middlewares.use(async(req:IncomingMessage,res:ServerResponse,next:()=>void)=>{
   if(!proxyPaths.some(prefix=>req.url?.startsWith(prefix)))return next()
   const expected=req.url?.startsWith('/__juliu-tasks/')?'x-juliu-tasks':'x-juliu-workspace'
   let local=false
   try{const host=new URL('http://'+req.headers.host);local=['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress||'')&&['127.0.0.1','localhost','[::1]'].includes(host.hostname)&&(!req.headers.origin||new URL(req.headers.origin).origin===host.origin)}catch{}
   if(!local||req.headers[expected]!=='1'){res.writeHead(403);res.end(JSON.stringify({error:'仅允许本机Mesa页面访问任务服务'}));return}
   try{
    if(req.url?.startsWith('/__juliu-tasks/submit')&&req.method==='POST'){
     const publishing=release??=publish()
     try{await publishing}finally{if(release===publishing)release=undefined}
    }
    const s=await service,headers:Record<string,any>={...req.headers,host:new URL(s.origin).host,authorization:'Bearer '+s.secret}
    delete headers.origin;delete headers['x-juliu-executor-task'];delete headers['x-juliu-worker']
    const upstream=httpRequest(s.origin+req.url,{method:req.method,headers},response=>{res.writeHead(response.statusCode||502,response.headers);response.pipe(res)})
    upstream.on('error',()=>{if(!res.headersSent){res.writeHead(503);res.end(JSON.stringify({error:'独立任务服务暂不可用；已有记录保留，请重新连接'}))}else res.destroy()});req.pipe(upstream)
   }catch(error:any){res.writeHead(503,{'Content-Type':'application/json'});res.end(JSON.stringify({error:error.message}))}
  })
  // A fresh bridge after a Web update builds/publishes a new immutable release on the next task.
 }
 return {name:'juliu-independent-executor',configResolved(config){appRoot=config.root;root=path.resolve(process.env.JULIU_EXECUTOR_DIR||'data/juliu-executor')},configureServer:setup,configurePreviewServer:setup}
}
