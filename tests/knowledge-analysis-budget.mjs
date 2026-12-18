import assert from 'node:assert/strict'
import {build} from 'esbuild'

const mock={
  api:`export const getWork=async()=>globalThis.work
    export const listWorks=async()=>[globalThis.work]
    export const sourceInfo=async()=>globalThis.src
    export const readChapter=async(_,n)=>[{version:1,chapter:n,paragraph:1,endParagraph:1,chunkId:'s'+n,text:'灯火'}]
    export const saveWork=async w=>(globalThis.work={...w,revision:w.revision+1})`,
  ai:`export const callLLM=async req=>{globalThis.calls.push(req);return {content:'{"summary":"渡口","events":[]}'}}`
}
const bundled=await build({
  stdin:{contents:"export * from './src/services/assistant/modelFailure';export * from './src/services/knowledge/analysisBudget';export * from './src/services/knowledge/analysisRun'",resolveDir:process.cwd()},
  plugins:[{name:'isolated',setup(b){
    b.onResolve({filter:/^\.\/api$/},()=>({path:'api',namespace:'mock'}))
    b.onResolve({filter:/services\/ai\/client$/},()=>({path:'ai',namespace:'mock'}))
    b.onLoad({filter:/.*/,namespace:'mock'},args=>({contents:mock[args.path]}))
  }}],
  alias:{'@':process.cwd()+'/src'},write:false,platform:'node',target:'node22',bundle:true,format:'esm'
})
const {analysisMeter,estimateAnalysis,validateBudget,executeAnalysis,publicModelError}=await import('data:text/javascript;base64,'+Buffer.from(bundled.outputFiles[0].contents).toString('base64'))
assert.equal(publicModelError('401 bad [test.$] and [test.$] or Bearer abc-fake','[test.$]'),'401 bad [已隐藏] and [已隐藏] or Bearer [已隐藏]')
assert.equal(publicModelError('Bearer abc-fake','abc-fake'),'Bearer [已隐藏]')
assert.equal(publicModelError('401 模型认证失败',''),'401 模型认证失败')
console.log('PASS 上游报错中的原始令牌、Bearer 和含特殊字符的凭据均不回显')
const prices={inputPrice:1,outputPrice:2}
const plan=estimateAnalysis([{chars:8000},{chars:2000}],prices)
assert.deepEqual([plan.batches,plan.input,plan.output,plan.seconds],[3,15600,12600,180])
assert(plan.yuan>0)
assert.equal(estimateAnalysis([],{}).batches,0)
for(const bad of [{yuan:1},{yuan:.1,inputPrice:1},{batches:0},{batches:-1},{batches:2.2},{inputPrice:NaN},{outputPrice:Infinity},{yuan:0,...prices}]){
  assert.throws(()=>validateBudget(bad))
}
const meter=analysisMeter({...prices,yuan:.01})
assert.equal(meter(['渡灯']).batches,1)
assert.throws(()=>meter(['渡灯']),/预算|上限/)
assert.throws(()=>analysisMeter({...prices,yuan:.02})(['渡灯'.repeat(3500)]),/未发送/)
console.log('PASS 分批与费用估算、无效预算、累计金额拦截、长上下文预留')
globalThis.calls=[]
globalThis.src={version:1,chapters:[1,2,3].map(n=>({number:n,chars:4,title:'测试'+n,hash:'h'+n}))}
globalThis.work={id:'sample',revision:1,entities:[],events:[],relations:[]}
const run=(budget,extra={},signal=new AbortController().signal)=>executeAnalysis({
  id:'sample',version:1,revision:work.revision,range:[1,3],budget,...extra
},signal,()=>{})
await assert.rejects(run({batches:1},{expectedCodexRevision:'sample-v1'}),/批上限/)
assert.deepEqual(work.analysis.progress.complete,{1:true})
assert.equal(calls.length,1)
assert.equal(calls[0].singleAttempt,true)
assert.equal(calls[0].expectedCodexRevision,'sample-v1')
await assert.rejects(run({}, {revision:1}),/档案已变更/)
await assert.rejects(run({}, {version:2}),/档案已变更/)
await assert.rejects(run({}, {range:[1,4]}),/范围/)
await assert.rejects(run({}, {},AbortSignal.abort()),/abort/i)
await assert.rejects(run({...prices,yuan:.0001}),/未发送/)
assert.equal(calls.length,1)
assert.match(await run({batches:2}),/已保存 2 批.*跳过 1 章/)
assert.equal(calls.length,3)
assert.deepEqual(work.analysis.progress.complete,{1:true,2:true,3:true})
assert.match(await run({batches:1}),/已保存 0 批.*跳过 3 章/)
assert.equal(calls.length,3)
console.log('PASS 后台分批保存、取消、换版及修订保护、同范围确认续做只处理剩余两章')

// Force a closed/re-opened SQLite journal with a queued and a running analysis.
// Neither may be dispatched on restart or resumed via the generic task API.
const fs=await import('node:fs/promises'),os=await import('node:os'),path=await import('node:path')
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'mesa-kb-recover-'))
let db
try{
  const bundle=await build({entryPoints:['scripts/executor/database.ts'],write:false,platform:'node',target:'node22',bundle:true,format:'esm'})
  const {TaskDatabase}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
  db=new TaskDatabase(tmp)
  const submit=key=>db.submit({projectId:'executor-kb-test',project:{id:'executor-kb-test'},operation:'knowledge.analyze',
    args:[{id:'test'}],settings:{},clientId:'fixture',requestKey:key},'test')
  const a=submit('running'),b=submit('queued')
  db.patch(a.id,{status:'running'})
  db.close()
  db=new TaskDatabase(tmp)
  db.recoverLostWorkers()
  assert.deepEqual(db.active(),[])
  for(const task of [a,b]){
    assert.equal(db.task(task.id).status,'interrupted')
    assert.throws(()=>db.resume(task.id),/核对范围/)
  }
  console.log('PASS 模拟执行器重启，排队中和已提交的分析均不自动重发，拒绝通用继续按钮绕过确认')
}finally{
  db?.close()
  await fs.rm(tmp,{recursive:true,force:true,maxRetries:3})
}
