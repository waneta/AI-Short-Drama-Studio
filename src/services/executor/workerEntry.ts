import { createPinia,setActivePinia } from 'pinia'
import { workerStep,journalWorkerFetch,configureWorker,workerRequest,workerEvent,flushWorkerEvents,uploadWorkerBlob,downloadWorkerBlob } from './workerRuntime'
import { decodeValue,encodeValue } from './codec'

;(window as any).__JULIU_EXECUTOR_WORKER__=true
const token=location.hash.slice(1),controller=new AbortController(),nativeFetch=window.fetch.bind(window)
// Every local backend operation carries the per-task capability. Never forward it to providers.
window.fetch=async(input:RequestInfo|URL,init?:RequestInit)=>{
 const url=new URL(input instanceof Request?input.url:String(input),location.href)
 if(url.origin!==location.origin)return journalWorkerFetch(input,init,nativeFetch)
 const headers=new Headers(init?.headers||(input instanceof Request?input.headers:undefined));headers.set('X-Juliu-Worker',token)
 const request={...init,headers}
 return journalWorkerFetch(input,request,nativeFetch)
}
let heartbeat:ReturnType<typeof setInterval>|undefined
async function main(){
 configureWorker({token,taskId:'initializing',signal:controller.signal})
 const input=await workerRequest('bootstrap');configureWorker({token,taskId:input.taskId,signal:controller.signal})
 localStorage.setItem('juliu-codex-browser-id',input.clientId)
 const [{useProjectStore,useSettingsStore,useAssetsStore,useScriptsStore},runner,{runAssistantTurn},{generateFinalCut},{buildSpeechWorkflow},{generatePlay,generateStoryboard,storyboardToShots},{appendAgentMessage,patchAgentTask},{decisionSummary},{runningNodeIds},{onCanvasActivity,setCanvasControls}]=await Promise.all([
 import('@/stores'),import('@/services/canvas/runner'),import('@/services/assistant/codexEngine'),import('@/services/canvas/exportFinal'),import('@/services/canvas/speechWorkflow'),import('@/services/ai'),import('@/services/canvas/taskStore'),import('@/services/assistant/decision'),import('@/services/canvas/jobs'),import('@/services/canvas/canvasBridge')])
 setActivePinia(createPinia())
 const settings=useSettingsStore();await settings.ensureHydrated()
 if(input.operation==='knowledge.analyze'){
  // No project creation, asset reads or project writes for a book-only task.
  settings.config={...settings.config,...input.settings}
  let progress='正在核对原著与已完成批次'
  const beat=async()=>{const state=await workerRequest('heartbeat',{nodes:[],progress});if(state.cancelled)controller.abort()}
  heartbeat=setInterval(()=>void beat().catch(()=>{}),1000)
  await beat()
  const {executeAnalysis}=await import('@/services/knowledge/analysisRun')
  const result=await executeAnalysis(input.args[0],controller.signal,message=>{
   progress=message;workerEvent('progress',{message})
  },beat)
  await flushWorkerEvents()
  await workerRequest('complete',{ok:true,result})
  return
 }
 settings.config=input.settings
 localStorage.setItem('juliu-codex-browser-id',input.clientId)
 const project=useProjectStore();project.current=input.project
 const {initializeWebWorkspace,seedProjectBase}=await import('@/services/storage/web');seedProjectBase(input.project);await initializeWebWorkspace()
 await useAssetsStore().refresh()
 setCanvasControls({select:async()=>{},fit:async()=>{},commit:(graph,shots,entities)=>{project.setCanvas(graph);if(shots)project.setShots(shots);if(entities?.subjects)project.setSubjects(entities.subjects);if(entities?.props)project.setProps(entities.props);if(entities?.scenes)project.setScenes(entities.scenes)}})
 let progress='正在执行后台任务'
 onCanvasActivity(event=>{progress=event.message||event.label;workerEvent('activity',event);workerEvent('progress',{message:progress})})
 const beat=async()=>{const state=await workerRequest('heartbeat',{nodes:runningNodeIds.value,progress});if(state.cancelled&&!controller.signal.aborted)controller.abort(new DOMException('任务已取消','AbortError'))}
 heartbeat=setInterval(()=>void beat().catch(()=>{}),2000);await beat()
 const callbacks=(path:string,question:boolean,ignore:boolean)=>(...args:any[])=>{
  if(ignore)return false
  const clean=args.filter(v=>!(v instanceof AbortSignal))
  if(!question){workerEvent('callback',{path,args:clean});if(typeof clean.at(-1)==='string'){progress=clean.at(-1);workerEvent('progress',{message:progress})}return}
  return (async()=>{
   controller.signal.throwIfAborted();await project.flushForUpdate()
   const q=await workerRequest('question',{path,args:clean})
   while(true){controller.signal.throwIfAborted();const state=await workerRequest('question-result?question='+encodeURIComponent(q.id));if(state.cancelled)throw new DOMException('任务已取消','AbortError');if(state.ready){
    if(path.endsWith('.askUser')){const question=clean[0],answer=state.answer;await appendAgentMessage('user',answer.skipped?decisionSummary(question,answer):'关于「'+(question.title||question.question)+'」\n'+decisionSummary(question,answer),undefined,undefined,undefined,{decision:{question,answer}})}
    return state.answer
   }await new Promise(r=>setTimeout(r,500))}
  })()
 }
 const args=await decodeValue(input.args,downloadWorkerBlob,callbacks,controller.signal)
 const [scope,name]=input.operation.split('.');let result:any
 if(scope==='runner'){
  const second=['rewriteShotPerformance','optimizeShotVideoPrompt','optimizeScenePlatePrompt','optimizeAssetSheetPrompt','optimizeFreeformImagePrompt','optimizeFreeformVideoPrompt','runGeneratePlay','runExtractStoryboard','runStoryboard','rerunVideoRemake','generateMissingSheets','generateMissingPropSheets','generateMissingBoards','generateMissingPlates','generateMissingImages','ensureShotFrames','generateMissingVideos','generateMissingAudio']
  if(name==='runVideoRemake')args[0]={...args[0],signal:controller.signal}
  else if(name==='regenerateShotFrame')args[3]=controller.signal
  else if(!['grabVideoLastFrameNode','archivePlayToScriptLibrary'].includes(name))args[second.includes(name)?1:2]=controller.signal
  result=await (runner as any)[name](...args)
 }
 else if(scope==='assistant'){
  result=await workerStep('assistant-turn',input.args,()=> (runAssistantTurn as any)(...args),{paid:true})
  if(result.reply){const existing=project.current?.agentState?.messages.find((m:any)=>m.role==='assistant'&&m.taskId===result.taskId&&m.content===result.reply);const message=existing || await appendAgentMessage('assistant',result.reply,(result.results||[]).flatMap((step:any)=>{if(!step.ok||step.tool!=='canvas_edit')return [];try{const receipt=JSON.parse(step.detail);return receipt.projectId===input.projectId?receipt.receipts||[]:[]}catch{return []}}),undefined,undefined,{taskId:result.taskId,tokenUsage:result.tokenUsage});result.storedAssistantMessageId=message.id;if(result.taskId)await patchAgentTask(result.taskId,{resume:undefined})}
 }else if(scope==='final')result=await (generateFinalCut as any)(...args)
 else if(scope==='speech')result=await buildSpeechWorkflow(controller.signal,(message:string)=>workerEvent('progress',{message}))
 else if(scope==='classic'&&name==='generateAllImages'){await runner.generateMissingSheets(undefined,controller.signal);await runner.generateMissingPlates(undefined,controller.signal);await runner.generateMissingImages(undefined,controller.signal)}
 else if(scope==='classic'&&name==='generateCast'){await runner.generateMissingSheets(undefined,controller.signal);await runner.generateMissingPlates(undefined,controller.signal)}
 else if(scope==='classic'&&name==='generateAllVoices'){for(const id of args[0]||[]){const shot=project.current?.shots.find((s:any)=>s.id===id);if(shot)await runner.generateShotAudio(shot,undefined,controller.signal)}}
 else if(scope==='library') {const run=await generatePlay(args[0],args[1],controller.signal);if(!run.result.playMarkdown?.trim())throw Error('模型没有返回剧本内容');result=await useScriptsStore().create({title:run.result.topic||args[0].topic||'AI 剧本',markdown:run.result.playMarkdown,source:'ai-generated'})}
 else if(scope==='legacy'){const run=await generateStoryboard(args[0],args[1],controller.signal);project.setShots(storyboardToShots(run.result));project.setSubjects(run.result.subjects||[]);project.setScenes(run.result.scenes||[]);if(project.current?.script)project.setScript({...project.current.script,...Object.fromEntries(['aesthetic','styleBrief','colorPalette','lightingNote'].flatMap(k=>(run.result as any)[k]?[[k,(run.result as any)[k]]]:[]))});result=run}
 else throw Error('不支持的后台工作流')
 await project.flushForUpdate();await flushWorkerEvents()
 await workerRequest('complete',{ok:true,result:await encodeValue(result,uploadWorkerBlob)})
}
void main().catch(async(error:any)=>{
 try{const {useProjectStore}=await import('@/stores');await useProjectStore().flushForUpdate()}catch{}
 await flushWorkerEvents();await workerRequest('complete',{ok:false,error:error.message||String(error),uncertain:!!error.uncertain}).catch(()=>{})
}).finally(()=>{if(heartbeat)clearInterval(heartbeat)})
