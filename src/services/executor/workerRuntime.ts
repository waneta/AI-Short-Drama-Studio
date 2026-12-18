import { executorWorker } from './protocol'
import { encodeValue,decodeValue } from './codec'
let token='',taskId='',signal:AbortSignal|undefined
export function executorTaskId() { return executorWorker() ? taskId : undefined }
const pending=new Set<Promise<any>>()
export function configureWorker(value:{token:string;taskId:string;signal:AbortSignal}) {token=value.token;taskId=value.taskId;signal=value.signal}
export async function workerRequest(route:string,value?:any) {
 const response=await fetch('/__juliu-tasks/'+route,{method:value===undefined?'GET':'POST',headers:{'Content-Type':'application/json','X-Juliu-Worker':token},...(value===undefined?{}:{body:JSON.stringify(value)})})
 const body=await response.json();if(!response.ok){const error=Object.assign(Error(body.error||'后台任务存储失败'),{uncertain:body.uncertain});throw error}return body
}
export async function uploadWorkerBlob(blob:Blob){const response=await fetch('/__juliu-tasks/blob',{method:'PUT',headers:{'X-Juliu-Worker':token},body:blob});const data=await response.json();if(!response.ok)throw Error(data.error);return data.id}
export async function downloadWorkerBlob(id:string){const response=await fetch('/__juliu-tasks/blob?id='+encodeURIComponent(id),{headers:{'X-Juliu-Worker':token}});if(!response.ok)throw Error('阶段素材缺失');return response.blob()}
export function workerEvent(kind:string,data:any){const p=workerRequest('event',{kind,data}).catch(()=>{});pending.add(p);void p.finally(()=>pending.delete(p))}
export async function flushWorkerEvents(){await Promise.all([...pending])}
export async function fingerprint(value:any):Promise<string>{
 const normalize=async(v:any):Promise<any>=>{if(v instanceof Blob){const digest=await crypto.subtle.digest('SHA-256',await v.arrayBuffer());return {blob:[...new Uint8Array(digest)].map(b=>b.toString(16).padStart(2,'0')).join(''),type:v.type}}if(typeof v==='function'||v instanceof AbortSignal)return undefined;if(Array.isArray(v))return Promise.all(v.map(normalize));if(v&&typeof v==='object'){const out:any={};for(const key of Object.keys(v).sort())if(!['signal','onProgress','onTaskSubmitted','resumeTaskId','createdAt','elapsedMs'].includes(key))out[key]=await normalize(v[key]);return out}return v}
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(await normalize(value))));return [...new Uint8Array(digest)].map(b=>b.toString(16).padStart(2,'0')).join('')
}
/** Paid media is never resubmitted after a lost acceptance response. Completed steps are reused. */
export async function workerStep<T>(kind:string,input:any,run:(resumeId?:string,submitted?:(id:string)=>Promise<void>,signal?:AbortSignal)=>Promise<T>,options:{paid?:boolean;journal?:boolean;resumable?:boolean;signal?:AbortSignal}={}):Promise<T>{
 if(!executorWorker())return run(undefined,undefined,options.signal)
 const key=kind+':'+await fingerprint(input),state=await workerRequest('step',{key,action:'begin',paid:!!options.paid,journal:!!options.journal})
 if(state.state==='done')return decodeValue(state.result,downloadWorkerBlob) as Promise<T>
 if(state.remoteId&&!options.resumable&&!options.journal)throw Object.assign(Error('原请求已提交，但此接入尚不支持继续查询；请核对原任务，不会重复生成'),{uncertain:true})
 try{
  const child=new AbortController(),parent=options.signal||signal,abort=()=>child.abort(parent?.reason)
  parent?.addEventListener('abort',abort,{once:true});if(parent?.aborted)abort()
  if(options.journal)networkScopes.set(child.signal,{key,counters:new Map()})
  let result:T
  try{result=await run(state.remoteId,async remoteId=>{await workerRequest('step',{key,action:'submitted',remoteId})},child.signal)}finally{parent?.removeEventListener('abort',abort)}
  await workerRequest('step',{key,action:'done',result:await encodeValue(result,uploadWorkerBlob)});return result
 }catch(error:any){const uncertain=!!error.uncertain || (!!options.paid&&!options.journal&&!/\b(?:400|401|403|404|422|429)\b|未配置|请选择|缺少|参数|不支持|不能为空/.test(error.message||''));await workerRequest('step',{key,action:'failed',uncertain,error:error.message}).catch(()=>{});throw Object.assign(error instanceof Error?error:Error(String(error)),{uncertain})}
}

// A media operation owns its HTTP submission journal. Timeout/cancellation signals
// inherit this scope, including adapter and proxy transports. Cached POST responses
// contain the original provider task ID and let existing polling code resume it.
const networkScopes=new WeakMap<AbortSignal,{key:string;counters:Map<string,number>}>()
export function inheritExecutorScope(parent:AbortSignal|undefined,child:AbortSignal){const scope=parent&&networkScopes.get(parent);if(scope)networkScopes.set(child,scope)}
export async function journalWorkerFetch(input:RequestInfo|URL,init:RequestInit|undefined,native:typeof fetch):Promise<Response>{
 const scope=init?.signal&&networkScopes.get(init.signal),method=String(init?.method||(input instanceof Request?input.method:'GET')).toUpperCase()
 if(!scope || !['POST','PUT','PATCH','DELETE'].includes(method))return native(input,init)
 const url=new URL(input instanceof Request?input.url:String(input),location.href)
 if(url.pathname.startsWith('/__juliu-'))return native(input,init)
 const endpoint=method+':'+(url.origin===location.origin?'local':url.origin)+url.pathname,ordinal=scope.counters.get(endpoint)||0;scope.counters.set(endpoint,ordinal+1)
 const key='http:'+await fingerprint({step:scope.key,endpoint,ordinal})
 const old=await workerRequest('step',{key,action:'begin',paid:true,broker:true})
 const restore=async(value:any)=>{const blob=await downloadWorkerBlob(value.blob);return new Response([204,205,304].includes(value.status)?null:blob,{status:value.status,statusText:value.statusText,headers:value.headers})}
 if(old.state==='done')return restore(old.result)
 try{
  const headers=new Headers(init?.headers||(input instanceof Request?input.headers:undefined))
  const raw=init?.body ?? (input instanceof Request?await input.clone().blob():undefined)
  const prepared=raw==null?undefined:new Response(raw)
  if(prepared?.headers.has('content-type')&&!headers.has('content-type'))headers.set('content-type',prepared.headers.get('content-type')!)
  const body=prepared?await uploadWorkerBlob(await prepared.blob()):undefined
  const result=await workerRequest('media-fetch',{key,url:url.href,method,headers:[...headers.entries()],body})
  return restore(result)
 }catch(error:any){await workerRequest('step',{key,action:'failed',uncertain:true,error:error.message}).catch(()=>{});throw Object.assign(Error('生成请求的受理状态不明，未重新发送；请核对上游记录：'+error.message),{uncertain:true})}
}
