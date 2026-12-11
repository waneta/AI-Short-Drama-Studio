import { shallowRef,watch } from 'vue'
import { useProjectStore,useSettingsStore,useAssetsStore } from '@/stores'
import { executorEnabled,TERMINAL,type TaskRecord } from './protocol'
import { encodeValue,decodeValue } from './codec'
import { browserClientId } from '@/services/assistant/transport'
import { setRemoteNodeJobs } from '@/services/canvas/jobs'
export const backgroundTasks=shallowRef<TaskRecord[]>([])
export const taskConnectionError=shallowRef('')
const callbacks=new Map<string,Map<string,Function>>(),sequences=new Map<string,number>(),handling=new Set<string>()
const refreshedTasks=new Map<string,number>()
let installed=false,polling=false
const headers={'X-Juliu-Tasks':'1','Content-Type':'application/json'}
export async function taskRequest(route:string,input?:any){const response=await fetch('/__juliu-tasks/'+route,{method:input===undefined?'GET':'POST',headers,...(input===undefined?{}:{body:JSON.stringify(input)})});const data=await response.json();if(!response.ok)throw Error(data.error||'后台任务服务不可用');return data}
async function upload(blob:Blob){const response=await fetch('/__juliu-tasks/blob',{method:'PUT',headers:{'X-Juliu-Tasks':'1'},body:blob});const data=await response.json();if(!response.ok)throw Error(data.error);return data.id}
async function download(id:string){const response=await fetch('/__juliu-tasks/blob?id='+encodeURIComponent(id),{headers:{'X-Juliu-Tasks':'1'}});if(!response.ok)throw Error('后台结果文件缺失');return response.blob()}
export async function cancelBackgroundTask(id:string){await taskRequest('cancel',{id});await pollBackgroundTasks()}
export async function resumeBackgroundTask(id:string){await taskRequest('resume',{id});await pollBackgroundTasks()}
export async function answerBackgroundTask(id:string,answer:any){await taskRequest('answer',{id,answer});await pollBackgroundTasks()}
export function shouldDelegate(){return executorEnabled()}
type Submission={promise:Promise<any>;taskId?:string}
const starts=new Map<string,Submission>()
export async function remoteWorkflow<T>(operation:string,args:any[]):Promise<T>{
 const store=useProjectStore(),p=store.current || (operation==='library.generatePlay'?{id:'executor-script-library',name:'剧本库',subjects:[],props:[],scenes:[],shots:[],timeline:[],settings:{}} as any:undefined);if(!p)throw Error('请先打开项目')
 // Guard duplicate clicks while the durable submission is being prepared.
 const target=operation==='assistant.runAssistantTurn'?p.agentState?.activeConversationId||'legacy':typeof args[0]==='object'?args[0]?.id:args[0]||''
 const identity=p.id+'/'+operation+'/'+String(target)
 const pending=starts.get(identity)
 if(pending){
  const task=pending.taskId ? await taskRequest('task?id='+encodeURIComponent(pending.taskId)+'&after='+Number.MAX_SAFE_INTEGER).catch(()=>undefined) : undefined
  if(!task||!TERMINAL.includes(task.status))return pending.promise
  // A finished task may still be pulling its final disk update. Complete that save
  // before honoring a new click instead of silently reusing the completed request.
  await pending.promise.catch(()=>{})
  if(starts.get(identity)===pending)starts.delete(identity)
  return remoteWorkflow<T>(operation,args)
 }
 const submission:Submission={promise:undefined as unknown as Promise<any>}
 const run=(async()=>{
  const origin=p.id,functions=new Map<string,Function>();if(store.current)await store.flushForUpdate()
  if(operation==='runner.runScriptNode'&&args[0]==='extract'&&!args[5])args[5]=(await import('@/services/canvas/pipeline')).nextExtractStage(p)
  if(operation==='runner.runExtractStoryboard'&&!args[3])args[3]=(await import('@/services/canvas/pipeline')).nextExtractStage(p)
  const encoded=await encodeValue(args,upload,functions),settings=JSON.parse(JSON.stringify(useSettingsStore().config))
  const journalKey='juliu-pending-submit:'+identity
  let requestKey=localStorage.getItem(journalKey);if(!requestKey){requestKey=crypto.randomUUID();localStorage.setItem(journalKey,requestKey)}
  const prior=await taskRequest('by-request?key='+encodeURIComponent(requestKey))
  const payload={requestKey,projectId:origin,operation,args:encoded,settings,project:JSON.parse(JSON.stringify(p)),clientId:browserClientId,label:taskLabel(operation,args,p)}
  let task:TaskRecord
  try{task=prior||await taskRequest('submit',payload)}catch(first){await delay(1000);try{task=await taskRequest('submit',payload)}catch{throw first}}
  submission.taskId=task.id
  localStorage.removeItem(journalKey)
  callbacks.set(task.id,functions);backgroundTasks.value=[task,...backgroundTasks.value.filter(t=>t.id!==task.id)]
  const signals:AbortSignal[]=[];const collect=(v:any)=>{if(v instanceof AbortSignal)signals.push(v);else if(Array.isArray(v))v.forEach(collect);else if(v&&typeof v==='object'&&!(v instanceof Blob))Object.values(v).forEach(collect)};args.forEach(collect)
  const cancel=()=>{void cancelBackgroundTask(task.id)};for(const s of signals){s.addEventListener('abort',cancel,{once:true});if(s.aborted)cancel()}
  try{
   while(true){
    let record:TaskRecord
    try{record=await taskRequest('task?id='+encodeURIComponent(task.id)+'&after='+(sequences.get(task.id)||0));taskConnectionError.value=''}catch{taskConnectionError.value='暂时无法连接任务服务，后台任务不会因此取消；正在重新连接…';await delay(1000);continue}
    await consume(record)
    if(TERMINAL.includes(record.status) && (record.events?.length||0)>=150)continue
    if(TERMINAL.includes(record.status)){
     await refreshTaskProject(origin)
     if(record.status!=='succeeded')throw Object.assign(new Error(record.error||'后台任务未完成'),{name:record.status==='cancelled'?'AbortError':'Error',backgroundTaskId:record.id})
     return await decodeValue(record.result,download) as T
    }
    await delay(500)
   }
  }finally{for(const s of signals)s.removeEventListener('abort',cancel);callbacks.delete(task.id)}
 })()
 submission.promise=run;starts.set(identity,submission);try{return await run}finally{if(starts.get(identity)===submission)starts.delete(identity)}
}
const delay=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms))
async function consume(task:TaskRecord){
 for(const event of task.events||[]){
  if(event.sequence<=(sequences.get(task.id)||0))continue
  sequences.set(task.id,event.sequence)
  if(event.kind==='callback'){const fn=callbacks.get(task.id)?.get(event.data.path);if(fn)try{await fn(...event.data.args)}catch{}}
 }
 if(task.question&&!handling.has(task.question.id)){
  const fn=callbacks.get(task.id)?.get(task.question.path)
  if(fn){handling.add(task.question.id);void Promise.resolve(fn(...task.question.args)).then(answer=>answerBackgroundTask(task.question!.id,answer)).catch(()=>{}).finally(()=>handling.delete(task.question!.id))}
 }
 backgroundTasks.value=[task,...backgroundTasks.value.filter(t=>t.id!==task.id)].sort((a,b)=>b.createdAt-a.createdAt)
}
/** Pull disk updates into the open project while preserving edits made since the last read. */
export async function refreshTaskProject(projectId:string){
 const store=useProjectStore();if(store.current?.id!==projectId)return
 const {syncProjectFromDisk}=await import('@/services/storage/web');await syncProjectFromDisk(store.current)
 await useAssetsStore().refresh()
}
export async function pollBackgroundTasks(){
 if(!shouldDelegate()||polling)return;polling=true
 try{
  const projectId=useProjectStore().current?.id,result=await taskRequest('list');taskConnectionError.value=''
  backgroundTasks.value=result.tasks
  const jobs:Record<string,{taskId:string;startedAt:number;progress?:string}>={}
  let refresh=false
  for(const task of backgroundTasks.value){if(task.projectId===projectId&&!TERMINAL.includes(task.status))for(const nodeId of task.nodes||[])jobs[nodeId]={taskId:task.id,startedAt:task.startedAt||task.createdAt,progress:task.progress};if(task.projectId===projectId&&refreshedTasks.get(task.id)!==task.updatedAt)refresh=true}
  if(refresh&&projectId){
   await refreshTaskProject(projectId)
   for(const task of result.tasks)if(task.projectId===projectId)refreshedTasks.set(task.id,task.updatedAt)
  }
  setRemoteNodeJobs(jobs,cancelBackgroundTask)
 }catch(error:any){taskConnectionError.value=error.message}finally{polling=false}
}
export function installTaskObserver(){if(installed||!shouldDelegate())return;installed=true;watch(()=>useProjectStore().current?.id,()=>{backgroundTasks.value=[];refreshedTasks.clear();void pollBackgroundTasks()});void pollBackgroundTasks();setInterval(()=>void pollBackgroundTasks(),1000)}

function taskLabel(operation:string,args:any[],project:any){
 const name=operation.split('.')[1],node=typeof args[0]==='string'?project.canvas?.nodes.find((n:any)=>n.id===args[0]):undefined
 const labels:Record<string,string>={runAssistantTurn:'AI 对话',runScriptNode:args[0]==='extract'?args[5]==='subjects'?'提炼角色':args[5]==='scenes'?'提炼场景':'提取分镜':'剧本创作',runGenerateGroup:node?.data.label?`${node.data.label} · 一键生成`:'批量生成',runExtractGroup:node?.data.label?`重新提取${node.data.label}`:'提炼分组',runExtractStoryboard:'提炼剧本节点',generateSubjectSheet:'生成角色图',generatePropSheet:'生成道具图',generateScenePlate:'生成场景图',generateShotImage:'生成分镜图片',generateShotVideo:'生成分镜视频',generateShotAudio:'生成配音',generateFinalCut:'合成成片',buildSpeechWorkflow:'生成口播工程',generateAllImages:'批量生成图片',generateAllVoices:'批量生成配音',generateCast:'生成角色与场景图',generatePlay:'剧本库创作',generateStoryboard:'提取分镜',runCanvasNode:node?.data?.label||'执行画布节点'}
 return labels[name]||(/optimize|rewrite/i.test(name)?'优化提示词':/Video|Videos/.test(name)?'生成视频':/Audio/.test(name)?'生成配音':/Image|Sheet|Plate|Board/.test(name)?'生成图片':'项目后台任务')
}
