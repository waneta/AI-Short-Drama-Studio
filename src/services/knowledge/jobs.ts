import { shallowReactive } from 'vue'
import { beginOperation } from '@/services/taskActivity'
import { useSettingsStore } from '@/stores/settings'
import { getLlmConfig, chatEndpoint } from '@/services/ai/runtime'
import { indexBatch, sourceInfo, getWork } from './api'
import { progressOf } from './analysis'
import { runAnalysis } from './analysisRun'
import { validateAnalysis, type AnalysisRequest, type AnalysisBudget } from './analysisBudget'
import { analysisProject, executorEnabled, TERMINAL, type TaskRecord } from '@/services/executor/protocol'
import type { Work, SourceInfo } from './types'

// One renderer can keep working while the user browses other pages. Durable
// results live in SQLite; the browser hint only restores the unfinished range.
type Job = {
  workId:string; version:number; label:string; status:string; error:string
  controller?:AbortController; saved?:Work; indexed?:number
}
export const seriesJob=shallowReactive<Job>({workId:'',version:0,label:'',status:'',error:''})
const key=(id:string,version:number)=>'mesa-series-range:'+id+':'+version
export function forgetSeriesJob(id: string) {
  if (seriesJob.workId === id && !seriesJob.controller) {
    Object.assign(seriesJob, {workId:'', saved:undefined, indexed:undefined, status:'', error:''})
  }
  try {
    const prefix = 'mesa-series-range:' + id + ':'
    for (const name of Object.keys(localStorage)) if (name.startsWith(prefix)) localStorage.removeItem(name)
  } catch { /* Local storage can be unavailable in private browsing. */ }
}

export function unfinished(id:string,v:SourceInfo,w?:Work) {
  try{
    const row=JSON.parse(localStorage.getItem(key(id,v.version))||'null')
    if(row && Number.isInteger(row.chapter)&&Number.isInteger(row.stop)&&row.chapter>0&&row.chapter<=row.stop&&row.stop<=v.chapters.length){
      let chapter=Number(row.chapter)
      if(w){
        const p=progressOf(w)
        while(chapter<=row.stop&&(!v.chapters[chapter-1].chars||
          p.complete?.[chapter]&&p.chapterHash?.[chapter]===v.chapters[chapter-1].hash))chapter++
      }
      if(chapter<=row.stop)return {chapter,stop:row.stop as number,attempt:Number(row.attempt)||1,budget:row.budget as AnalysisBudget|undefined}
    }
  }catch{ /* Private browsing may disable local storage. */ }
}
// Never copy the credential into the range checkpoint or an error message.
function connectionGuard(){
  const selected=endpoint()
  const key=useSettingsStore().config.assistantEngine==='api'?getLlmConfig().apiKey:undefined
  return ()=>{
    if(endpoint()!==selected||key!==undefined&&getLlmConfig().apiKey!==key)
      throw Error('文字模型或凭据已切换，后续批次未发送。请核对接入与预算再继续。')
  }
}
function endpoint(){
  const s=useSettingsStore().config
  return JSON.stringify(s.assistantEngine==='codex'?['codex',s.codexModel,s.codexEffort]:['api',s.activeLlmId,chatEndpoint()])
}
const projectTasks=async(id:string):Promise<TaskRecord[]>=>{
  const {taskRequest}=await import('@/services/executor/client')
  return (await taskRequest('list?projectId='+encodeURIComponent(analysisProject(id)))).tasks
}
export async function backgroundAvailable() {
  if(!executorEnabled())return false
  try {
    const {taskRequest}=await import('@/services/executor/client')
    const status=await taskRequest('status')
    return !!status.knowledgeAnalysis&&!status.draining
  }catch{return false}
}
const delay=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms))
function checkpointOwner(id:string,version:number):string|undefined{
  try{return JSON.parse(localStorage.getItem(key(id,version))||'null')?.owner}catch{return}
}
function clearOwnCheckpoint(id:string,version:number,owner?:string){
  try{if(owner&&checkpointOwner(id,version)===owner)localStorage.removeItem(key(id,version))}catch{}
}
async function follow(task:TaskRecord,work:Work,src:SourceInfo,signal:AbortSignal,owner?:string){
  const {taskRequest}=await import('@/services/executor/client')
  const j=seriesJob
  let cancelled=false
  const cancel=()=>{
    if(cancelled)return
    cancelled=true
    j.status='正在暂停后台分析…'
    void taskRequest('cancel',{id:task.id}).catch(()=>{cancelled=false;j.status='暂停尚未确认，将重试。可在任务中心核对。'})
  }
  signal.addEventListener('abort',cancel,{once:true})
  try{
    while(true){
      if(signal.aborted)cancel()
      try{
        task=await taskRequest('task?id='+encodeURIComponent(task.id)+'&after='+Number.MAX_SAFE_INTEGER)
      }catch(e){
        if(e instanceof Error&&/任务不存在|未知任务接口/.test(e.message)){
          j.status='无法确认后台状态'
          j.error='找不到原任务，请核对任务中心和服务商记录后再继续。'
          return
        }
        j.status=signal.aborted?'暂停尚未确认，正在重新连接任务服务。':'正在重新连接后台分析，请勿重复提交。'
        await delay(1800);continue
      }
      if(TERMINAL.includes(task.status)){
        j.saved=await getWork(work.id)
        if(task.status==='succeeded'){
          clearOwnCheckpoint(work.id,src.version,owner)
          j.status=String(task.result||'后台分析已完成')
        }else if(task.status==='cancelled')j.status='已暂停，已完成的批次可复用'
        else {
          j.status='后台分析已暂停'
          j.error=task.error||'请核对本机任务中心，确认后再继续。'
        }
        return
      }
      if(!signal.aborted)j.status='后台 · '+(task.progress||'等待执行器启动')+' · 可关闭页面'
      await delay(1000)
    }
  }finally{signal.removeEventListener('abort',cancel)}
}

// Reattach to work already accepted by the supervisor. This path never submits.
export async function reconnectSeriesJob(work:Work,src:SourceInfo) {
  if(!executorEnabled()||seriesJob.controller)return
  const owner=checkpointOwner(work.id,src.version)
  const tasks=await projectTasks(work.id).catch(()=>[])
  const task=tasks.find(t=>t.operation==='knowledge.analyze'&&!TERMINAL.includes(t.status))
  if(!task||seriesJob.controller)return
  const controller=new AbortController()
  Object.assign(seriesJob,{workId:work.id,version:src.version,label:'提取',status:'连接后台分析',error:'',saved:undefined,controller})
  try{await follow(task,work,src,controller.signal,owner)}
  catch{seriesJob.error='作品已变更，请刷新后查看最新进度。'}
  finally{seriesJob.controller=undefined;seriesJob.saved=undefined}
}
async function delegate(work:Work,src:SourceInfo,input:AnalysisRequest,signal:AbortSignal,checkConnection:()=>void,owner:string){
  const {taskRequest}=await import('@/services/executor/client')
  const {browserClientId}=await import('@/services/assistant/transport')
  const {assistantEngine,codexModel,codexEffort,activeLlmId}=useSettingsStore().config
  checkConnection()
  // Only the selected text connection goes to the encrypted executor journal.
  const llm=getLlmConfig()
  const settings={assistantEngine,codexModel,codexEffort,...(assistantEngine==='api'?{
    activeLlmId,llm,llms:[{...llm,id:activeLlmId,name:'本轮分析',models:[llm.model]}]}:{})}
  const projectId=analysisProject(work.id),requestKey=crypto.randomUUID()
  const payload={projectId,requestKey,operation:'knowledge.analyze',args:[input],clientId:browserClientId,
    project:{id:projectId},settings,label:'《'+work.title+'》分析 · 目录 '+input.range.join('–')}
  seriesJob.status='正在提交独立后台任务，收到确认前请保持页面打开…'
  signal.throwIfAborted()
  let task:TaskRecord
  try{task=await taskRequest('submit',payload)}
  catch(e){
    const prior=await taskRequest('by-request?key='+encodeURIComponent(requestKey)).catch(()=>undefined)
    if(!prior)throw e
    task=prior
  }
  await follow(task,work,src,signal,owner)
}

export async function beginSeriesJob(work:Work,src:SourceInfo,range?:[number,number],budget:AnalysisBudget={},background=false,expectedCodexRevision?:string) {
  const j=seriesJob
  if(j.controller)return
  const controller=new AbortController(),signal=controller.signal
  const label=range?'提取':'索引'
  const checkConnection=connectionGuard()
  Object.assign(j,{workId:work.id,version:src.version,label,status:'准备中',error:'',saved:undefined,indexed:undefined,controller})
  const execute=async()=>{
    const latest=await sourceInfo(work.id)
    if(!latest||latest.version!==src.version)throw Error('原著已更新，请刷新后再继续')
    if(!range){
      let n=latest.indexed
      j.indexed=n
      j.status='正在准备按剧情搜索 '+n+' / '+latest.total
      while(n<latest.total){
        signal.throwIfAborted()
        const out=await indexBatch(work.id,src.version)
        if(out.indexed<=n)throw Error('索引进度未更新，请核对本机模型')
        n=out.indexed;j.indexed=n
        j.status='正在准备按剧情搜索 '+n+' / '+out.total
      }
      j.status='已开启按剧情搜索 · '+n+' 个片段'
      return
    }
    const [start,stop]=range
    checkConnection()
    if(useSettingsStore().config.assistantEngine==='codex'&&!expectedCodexRevision)
      throw Error('无法核实 Codex 接入，本批未发送。请刷新工作台后重新确认分析。')
    const input={id:work.id,revision:work.revision,version:src.version,range,budget,expectedCodexRevision}
    validateAnalysis(input,src.chapters.length)
    const retry=unfinished(work.id,src,work)
    const attempt=retry?.chapter===start?retry.attempt+1:1
    const owner=crypto.randomUUID()
    const checkpoint=(chapter:number)=>{
      try{localStorage.setItem(key(work.id,src.version),JSON.stringify({chapter,stop,attempt,budget,owner}))}catch{}
    }
    if(executorEnabled()){
      if((await projectTasks(work.id)).some(t=>!TERMINAL.includes(t.status)))throw Error('已有后台分析，请在任务中心查看进度。')
    }
    checkpoint(start)
    if(background){
      if(!await backgroundAvailable())throw Error('独立执行器暂不可用，请重新确认分析方式。')
      return delegate(work,src,input,signal,checkConnection,owner)
    }
    j.status=await runAnalysis(work,src,input,signal,{
      beforeSend:checkConnection,
      checkpoint,update(message){j.status=message},saved(w){j.saved=w}
    })
    clearOwnCheckpoint(work.id,src.version,owner)
  }
  let finish:(()=>void)|undefined
  try {
    finish=beginOperation('知识库 · '+label,background)
    if(navigator.locks)await navigator.locks.request('mesa-kb:'+work.id,{ifAvailable:true},async lock=>{
      if(!lock)throw Error('另一个窗口正在处理这部作品，请在那里查看进度。')
      await execute()
    })
    else await execute()
  }catch(e){
    if(signal.aborted)j.status=background?'暂停尚未确认，请先查阅任务中心。':'已暂停，已完成的批次可复用'
    else {
      const reason=e instanceof Error?e.message:'操作失败，请重试'
      j.error=!range&&/503|timeout|timed out/i.test(reason)
        ?'本机搜索服务正忙或暂不可用。请稍后继续，已完成的部分会保留。'
        :reason
      j.status=label==='提取'?'分析已暂停':'搜索准备已暂停'
    }
  }finally{j.controller=undefined;j.saved=undefined;finish?.()}
}
