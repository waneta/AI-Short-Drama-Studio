import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { HttpsProxyAgent } from 'https-proxy-agent'
import { modelProxy } from '../pi-agent/modelNetwork'
import { gunzipSync,inflateSync,brotliDecompressSync } from 'node:zlib'
import { readFile,mkdir,open } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { TaskDatabase } from './database'
import { validId } from '../workspaces/files'

/** Own paid HTTP submissions on the server: browsers may transparently retry a broken POST. */
export class MediaBroker {
 private running=new Map<string,Promise<any>>()
 private aborts=new Set<()=>void>()
 private agents=new Map<string,HttpsProxyAgent<string>>()
 constructor(private tasks:TaskDatabase){}
 async request(taskId:string,input:any,backendOrigin:string){
  if(typeof input.key!=='string'||!input.key.startsWith('http:'))throw Error('提交记录标识无效')
  const identity=taskId+'/'+input.key,active=this.running.get(identity);if(active)return active
  const job=this.send(taskId,input,backendOrigin);this.running.set(identity,job)
  try{return await job}finally{this.running.delete(identity)}
 }
 private async send(taskId:string,input:any,backendOrigin:string){
  const checkpoint=this.tasks.step(taskId,input.key),data=checkpoint?this.tasks.open(checkpoint.data):{}
  if(checkpoint?.state==='done')return data.result
  if(checkpoint?.state==='uncertain'||data.networkState==='sent')throw Object.assign(Error('原请求可能已被上游受理，后台未重复提交，请先核对平台记录'),{uncertain:true})
  const url=new URL(input.url);if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error('生成接口地址无效')
  const proxy=modelProxy(url);let agent:HttpsProxyAgent<string>|false=false
  if(proxy){agent=this.agents.get(proxy.href)||new HttpsProxyAgent(proxy);this.agents.set(proxy.href,agent)}
  const method=String(input.method).toUpperCase();if(!['POST','PUT','PATCH','DELETE'].includes(method))throw Error('提交方法无效')
  const headers:Record<string,string>={}
  for(const [name,value] of input.headers||[]){if(/^(?:host|connection|content-length|origin|referer|authorization-proxy|x-juliu-executor-task)$/i.test(name))continue;if(name.toLowerCase()==='x-juliu-worker'&&url.origin!==backendOrigin)continue;headers[name]=String(value)}
  let body:Buffer|undefined
  if(input.body){validId(input.body);body=await readFile(path.join(this.tasks.root,'blobs',input.body));headers['content-length']=String(body.length)}
  // Persist BEFORE opening a socket. Crash recovery never assumes an unsafely submitted request failed.
  this.tasks.saveStep(taskId,input.key,'started',{...data,networkState:'sent',endpoint:url.origin===backendOrigin?'local'+url.pathname:url.origin+url.pathname})
  try{
   const response=await new Promise<{status:number;headers:Record<string,string>;bytes:Buffer}>((resolve,reject)=>{
    const transport=url.protocol==='https:'?httpsRequest:httpRequest
    const req=transport(url,{method,headers,agent},res=>{
     const chunks:Buffer[]=[];let size=0
     res.on('data',(chunk:Buffer)=>{size+=chunk.length;if(size>512*1024**2){res.destroy(Error('生成响应超过 512 MB'));return}chunks.push(chunk)})
     res.once('error',reject);res.once('aborted',()=>reject(Error('上游响应在完成前中断')))
     res.once('end',()=>{
      try{
       let bytes=Buffer.concat(chunks);const encoding=String(res.headers['content-encoding']||'')
       if(encoding==='gzip')bytes=gunzipSync(bytes);else if(encoding==='br')bytes=brotliDecompressSync(bytes);else if(encoding==='deflate')bytes=inflateSync(bytes)
       const resultHeaders:Record<string,string>={};for(const [name,value] of Object.entries(res.headers))if(value!==undefined&&!/^(?:content-length|content-encoding|transfer-encoding|connection|set-cookie)$/i.test(name))resultHeaders[name]=Array.isArray(value)?value.join(', '):value
       resolve({status:res.statusCode||502,headers:resultHeaders,bytes})
      }catch(error){reject(error)}
     })
    })
    const abort=()=>req.destroy(Error('任务服务停止，原请求受理状态待核对'));this.aborts.add(abort)
    req.once('close',()=>this.aborts.delete(abort));req.once('error',reject);req.setTimeout(20*60_000,()=>req.destroy(Error('上游生成请求等待超时')))
    req.end(body)
   })
   const dir=path.join(this.tasks.root,'blobs');await mkdir(dir,{recursive:true,mode:0o700});const id=randomUUID(),file=await open(path.join(dir,id),'wx',0o600)
   try{await file.writeFile(response.bytes);await file.sync()}finally{await file.close()}
   const result={blob:id,status:response.status,headers:Object.entries(response.headers)}
   this.tasks.saveStep(taskId,input.key,'done',{...data,networkState:'received',result})
   return result
  }catch(error:any){this.tasks.saveStep(taskId,input.key,'uncertain',{...data,networkState:'sent',error:error.message});throw Object.assign(Error('生成请求受理状态不明，未重新发送：'+error.message),{uncertain:true})}
 }
 async close(){for(const abort of this.aborts)abort();await Promise.allSettled([...this.running.values()]);for(const agent of this.agents.values())agent.destroy();this.agents.clear()}
}
