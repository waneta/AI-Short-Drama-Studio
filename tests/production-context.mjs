/** Conversation isolation, concurrent workflow merging and bounded shared context. No model calls. */
import assert from 'node:assert/strict'
import {build} from 'esbuild'
const {outputFiles}=await build({stdin:{contents:`export * from './src/services/assistant/projectContext';export * from './src/services/assistant/workflowState';export * from './src/services/assistant/conversationContext';export * from './src/services/assistant/workflowScope';export * from './src/services/executor/merge'`,resolveDir:process.cwd()},bundle:true,write:false,format:'esm',platform:'node'})
const {beginWorkflowState,finishWorkflowState,productionContext,mergeProjectChanges,apiConversationMessages,workflowScope,bindWorkflowScope,inheritWorkflowScope}=await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`)
const base={autonomy:'gated',callBudget:24,tasks:[],messages:[],sharedConstraints:'写实风格，服装朴素，保留结局。'}
const run={id:'wf-A',projectId:'p',conversationId:'legacy',nodeId:'script',label:'提炼角色',engine:'codex',status:'running',context:'启动时的约束快照',startedAt:10}
const started=beginWorkflowState(base,run)
assert.equal(started.messages.length,2)
assert.equal(beginWorkflowState(started,run),started,'recovery does not duplicate messages')
const switched={...started,activeConversationId:'other',messages:[],conversations:[{id:'legacy',messages:started.messages,createdAt:10,updatedAt:10,title:'原对话'}]}
const finished=finishWorkflowState(switched,{...run,status:'success',finishedAt:20},'已保存 5 个角色。',[{nodeId:'group-subjects',label:'角色',detail:'查看角色'}])
assert.equal(finished.messages.length,0,'late results never enter the newly selected chat')
assert.equal(finished.conversations[0].messages.at(-1).content,'已保存 5 个角色。')
assert.equal(finished.workflows[0].context,run.context)
assert.equal(finished.workflows[0].status,'success')
assert.equal(finished.conversations[0].messages.at(-1).canvasResults[0].nodeId,'group-subjects')
const failed=finishWorkflowState(started,{...run,status:'failed',finishedAt:20},'提炼失败，已保存成果保留。')
assert.equal(failed.messages.length,2);assert.equal(failed.workflows[0].status,'failed')
const incoming=finishWorkflowState(started,{...run,status:'success'},'角色完成')
const current=finishWorkflowState(beginWorkflowState(base,{...run,id:'wf-B',engine:'api'}),{...run,id:'wf-B',engine:'api',status:'success'},'场景完成')
const merged=mergeProjectChanges({agentState:base},{agentState:incoming},{agentState:current}).agentState
assert.equal(merged.workflows.length,2,'first concurrent tasks both retain their metadata')
assert.equal(merged.messages.length,4);assert(merged.messages.some(m=>m.content==='角色完成'));assert(merged.messages.some(m=>m.content==='场景完成'))
const message=(id,role,content,extra={})=>({id,role,content,createdAt:1,engine:'api',...extra})
const p={id:'p',name:'测试',settings:{aspectRatio:'16:9'},subjects:[],props:[],scenes:[],shots:[],agentState:{...base,messages:[
  message('u','user','人物服装保持米白'),message('a','assistant','未确认的改编提案'),
  message('d','user','已确认时长 90 秒',{decision:{answer:{skipped:false}}}),
  message('c','user','另一引擎的私有材料',{engine:'codex'}),
  message('old','user','旧附件',{sourceFiles:[{name:'要求.txt',content:'旧文件内容'}]}),
  message('new','user','新附件',{sourceFiles:[{name:'要求.txt',content:'最新附件内容'}]}),
  ...incoming.messages],conversations:[{id:'other',messages:[message('other','user','其他对话私有材料')]}]}}
const prompt=productionContext(p,'legacy','api')
for(const text of [base.sharedConstraints,'人物服装保持米白','已确认时长 90 秒','最新附件内容','角色完成'])assert(prompt.includes(text),text)
for(const text of ['另一引擎的私有材料','其他对话私有材料','未确认的改编提案','旧文件内容'])assert(!prompt.includes(text),text)
const api=apiConversationMessages(p.agentState.messages)
assert(api.some(m=>m.workflow && m.engine==='codex'));assert(!api.some(m=>m.id==='c'))
const parent=new AbortController(),child=new AbortController();bindWorkflowScope(parent.signal,run);inheritWorkflowScope(parent.signal,child.signal)
assert.equal(workflowScope(child.signal),run)
const huge={...p,agentState:{...p.agentState,messages:Array.from({length:20},(_,i)=>message('long'+i,'user','长'.repeat(50000)))}}
assert(productionContext(huge,'legacy','api').length<33000)
console.log('PASS 任务幂等、跨对话回传、失败记录、并发首次记录合并、两引擎共享制作事件、约束与附件传递、上下文限长')
