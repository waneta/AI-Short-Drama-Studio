import { spawn,type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir,rm } from 'node:fs/promises'
import type { Writable } from 'node:stream'
import path from 'node:path'

/** This profile and debugging pipe belong only to the executor, never to the user's browser. */
export function chromiumExecutable() {
 const candidates=[process.env.JULIU_EXECUTOR_CHROME,'/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  process.env.PROGRAMFILES&&path.join(process.env.PROGRAMFILES,'Google/Chrome/Application/chrome.exe'),
  process.env['PROGRAMFILES(X86)']&&path.join(process.env['PROGRAMFILES(X86)'],'Microsoft/Edge/Application/msedge.exe'),
  process.env.LOCALAPPDATA&&path.join(process.env.LOCALAPPDATA,'Google/Chrome/Application/chrome.exe')]
 const file=candidates.find((v):v is string=>!!v&&existsSync(v));if(!file)throw Error('后台执行器需要 Chrome/Chromium/Edge；请安装浏览器或设置 JULIU_EXECUTOR_CHROME')
 return file
}
export class ExecutionBrowser {
 private child?:ChildProcess
 private writer?:Writable
 private sequence=0
 private pending=new Map<number,{resolve:(v:any)=>void;reject:(e:Error)=>void}>()
 private opening?:Promise<void>
 private profile=''
 constructor(private root:string){}
 private async open() {
  if(this.writer&&!this.writer.destroyed)return
  if(this.opening)return this.opening
  this.opening=(async()=>{
   this.profile=path.join(this.root,'browser-profile-'+process.pid+'-'+Date.now());await mkdir(this.profile,{recursive:true,mode:0o700})
   // Chrome exits when the parent pipe closes, including a supervisor crash.
   const child=spawn(chromiumExecutable(),['--headless=new','--disable-gpu','--disable-dev-shm-usage','--no-first-run','--no-default-browser-check',
    '--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows','--autoplay-policy=no-user-gesture-required',
    '--remote-debugging-pipe','--user-data-dir='+this.profile,...(process.getuid?.()===0?['--no-sandbox']:[]),'about:blank'],{stdio:['ignore','ignore','ignore','pipe','pipe']})
   this.child=child;this.writer=child.stdio[3] as Writable
   let buffer='';child.stdio[4]!.on('data',(chunk:Buffer)=>{
    buffer+=chunk.toString();let end:number
    while((end=buffer.indexOf('\0'))>=0){const line=buffer.slice(0,end);buffer=buffer.slice(end+1);if(!line)continue
     try{const data=JSON.parse(line),pending=this.pending.get(data.id);if(!pending)continue;this.pending.delete(data.id);if(data.error)pending.reject(Error(data.error.message));else pending.resolve(data.result)}catch{}
    }
   })
   const lost=()=>{if(this.child!==child)return;this.writer=undefined;this.child=undefined;for(const p of this.pending.values())p.reject(Error('后台工作浏览器已退出，阶段记录已保留'));this.pending.clear()}
   child.once('exit',lost);child.once('error',lost);this.writer.on('error',lost)
   await new Promise<void>((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject)})
  })().finally(()=>{this.opening=undefined})
  return this.opening
 }
 async call(method:string,params:any={}) {
  await this.open();const id=++this.sequence
  return new Promise<any>((resolve,reject)=>{
   const timer=setTimeout(()=>{this.pending.delete(id);reject(Error('后台浏览器控制超时：'+method))},20000)
   this.pending.set(id,{resolve:value=>{clearTimeout(timer);resolve(value)},reject:error=>{clearTimeout(timer);reject(error)}})
   this.writer!.write(JSON.stringify({id,method,params})+'\0')
  })
 }
 async start(url:string) {
  const context=await this.call('Target.createBrowserContext',{disposeOnDetach:true})
  try{const target=await this.call('Target.createTarget',{url,browserContextId:context.browserContextId,background:true});return {context:context.browserContextId,target:target.targetId}}
  catch(error){await this.stop(context.browserContextId);throw error}
 }
 async stop(context:string){if(context&&this.writer&&!this.writer.destroyed)await this.call('Target.disposeBrowserContext',{browserContextId:context}).catch(()=>{})}
 async close(){if(this.writer&&!this.writer.destroyed)await this.call('Browser.close').catch(()=>{});this.writer?.destroy();this.child?.kill();if(this.profile)await rm(this.profile,{recursive:true,force:true}).catch(()=>{})}
}
