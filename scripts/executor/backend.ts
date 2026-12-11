import { createServer,request as httpRequest,type IncomingMessage,type ServerResponse } from 'node:http'
import { readFile,stat,mkdir } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { piAgentBridge } from '../pi-agent/web'
import { codexBridge } from '../codex-bridge'
import { tokenPlanWebProxy } from '../token-plan-proxy'
import { autodlWebProxy } from '../autodl-web-proxy'
import { volcTtsWebProxy } from '../volc-tts-web-proxy'

export interface BackendOptions {folder:string;central:string;secret:string;authorize:(token:string)=>string|undefined}
export async function createReleaseBackend(options:BackendOptions) {
 const chain:Array<(req:IncomingMessage,res:ServerResponse,next:()=>void)=>any>=[]
 const server=createServer((req,res)=>{let index=0;const next=()=>{const fn=chain[index++];if(fn)Promise.resolve(fn(req,res,next)).catch(error=>{if(!res.headersSent){res.writeHead(500);res.end('后台执行接口异常')}else res.destroy()});else {res.writeHead(404);res.end()}};next()})
 const fake:any={middlewares:{use:(fn:any)=>chain.push(fn)},httpServer:server}
 const json=(res:ServerResponse,status:number,data:any)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(data))}
 chain.push(async(req,res,next)=>{
  res.setHeader('Cross-Origin-Opener-Policy','same-origin');res.setHeader('Cross-Origin-Embedder-Policy','require-corp')
  const url=new URL(req.url||'/','http://localhost'),token=String(req.headers['x-juliu-worker']||''),task=options.authorize(token)
  if(url.pathname.startsWith('/__')&&!task)return json(res,403,{error:'需要后台任务凭据'})
  if(url.pathname.startsWith('/__juliu-workspace/')||url.pathname.startsWith('/__juliu-tasks/')){
   const headers:Record<string,any>={...req.headers,host:new URL(options.central).host,authorization:'Bearer '+options.secret,'x-juliu-executor-task':task};delete headers.origin
   const proxy=httpRequest(options.central+req.url,{method:req.method,headers},upstream=>{res.writeHead(upstream.statusCode||502,upstream.headers);upstream.pipe(res)});proxy.on('error',()=>{if(!res.headersSent)json(res,503,{error:'任务存储服务正在重新连接，请稍后重试'});else res.destroy()});req.pipe(proxy);return
  }
  // Proxy the configured ComfyUI services without tying requests to the Web development server.
  const targets:Record<string,string|undefined>={'/comfy-local':process.env.COMFYUI_URL||'http://127.0.0.1:8188','/comfy-image':process.env.COMFYUI_IMAGE_URL,'/comfy-remote-image':process.env.COMFYUI_REMOTE_IMAGE_URL}
  for(const [prefix,target] of Object.entries(targets))if(url.pathname.startsWith(prefix+'/')&&target){if(!task)return json(res,403,{error:'需要后台任务凭据'});const headers:Record<string,any>={...req.headers,host:new URL(target).host};delete headers.origin;delete headers['x-juliu-worker'];const proxy=httpRequest(new URL(req.url!.slice(prefix.length),target),{method:req.method,headers},upstream=>{res.writeHead(upstream.statusCode||502,upstream.headers);upstream.pipe(res)});proxy.on('error',()=>res.destroy());req.pipe(proxy);return}
  if(url.pathname.startsWith('/autodl-')||url.pathname.startsWith('/volc-tts-')||url.pathname.startsWith('/openai-image-api')||url.pathname.startsWith('/ark-')||url.pathname.startsWith('/token-plan-api'))if(!task)return json(res,403,{error:'需要后台任务凭据'})
  delete req.headers['x-juliu-worker'];delete req.headers['x-juliu-executor-task'];next()
 })
 for(const plugin of [tokenPlanWebProxy(),autodlWebProxy(),volcTtsWebProxy(),codexBridge(),piAgentBridge({bundledTools:path.join(options.folder,'tools'),pinnedTools:{directory:path.join(options.folder,'tools'),settingsFile:path.join(options.folder,'tool-settings.json')},extraWorkspace:async input=>{if(input.projectId!=='executor-script-library')return;const folder=path.resolve(options.folder,'../../library-workspace');await mkdir(folder,{recursive:true,mode:0o700});return folder}})]){
  const hook=plugin.configureServer as any;if(typeof hook==='function')await hook(fake)
 }
 chain.push(async(req,res)=>{
  const url=new URL(req.url||'/','http://localhost'),relative=decodeURIComponent(url.pathname).replace(/^\/+/,''),file=path.resolve(options.folder,'browser',relative||'worker.html'),root=path.resolve(options.folder,'browser')
  if(!file.startsWith(root+path.sep)||relative.includes('..')||!['GET','HEAD'].includes(req.method||'')){res.writeHead(404);res.end();return}
  try {const info=await stat(file);if(!info.isFile())throw Error();const ext=path.extname(file),mime=({'.html':'text/html','.js':'text/javascript','.css':'text/css','.wasm':'application/wasm','.json':'application/json','.svg':'image/svg+xml'} as Record<string,string>)[ext]||'application/octet-stream';res.writeHead(200,{'Content-Type':mime,'Cache-Control':'public, max-age=31536000, immutable','Content-Length':info.size});res.end(req.method==='HEAD'?undefined:await readFile(file))}catch{res.writeHead(404);res.end()}
 })
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const port=(server.address() as any).port
 return {origin:'http://127.0.0.1:'+port,close:()=>{server.closeAllConnections();return new Promise<void>(resolve=>server.close(()=>resolve()))}}
}
