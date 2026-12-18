/** Adaptation engine and resumable model aggregation. In-memory, no requests. */
import {build} from 'esbuild'
import assert from 'node:assert/strict'
const result=await build({
  stdin:{contents:"export * from './src/services/knowledge/planning';export * from './src/services/knowledge/planningAi'",resolveDir:process.cwd()},
  plugins:[{name:'offline',setup(b){b.onResolve({filter:/services\/ai\/client$/},args=>({path:args.path,external:true}))}}],
  alias:{'@':process.cwd()+'/src'},bundle:true,platform:'node',target:'node22',write:false,format:'esm'
})
const {initialSettings,prepareScope,localPlan,adoptedWork,openClues,planBatches,batches,completed,runPlanner}=
  await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'))

const info={version:3,chapters:Array.from({length:1570},(_,i)=>({number:i+1,title:i<2?['卷首资料','楔子'][i]:'第'+(i-1)+'章 夜渡',paragraphs:10,chars:2800,hash:String(i)}))}
const progress={summaries:{},chapterHash:{},complete:{}}
const w={id:'a',revision:1,entities:[{id:'ferry',name:'渡口',kind:'地点',description:'河边',aliases:[],reveal:1}],
  episodes:[{id:'e1',projectId:'p',order:1,chapter:1,eventIds:[]}],events:[],analysis:{progress},bindings:{p:{shot:{note:'手工保留'}}}}
const source=(chapter,paragraph=4)=>({version:3,chapter,paragraph})
const event=(id,chapter,paragraph=4)=>({id,title:'点亮第'+id+'盏灯',description:'岸边亮起灯光',time:chapter,branch:'主线',reveal:chapter,
  entityIds:['ferry'],changes:[],source:source(chapter,paragraph)})
const base=initialSettings(info,w)
assert.deepEqual([base.from,base.to],[3,5])
const empty=prepareScope(w,info,base)
assert.equal(empty.ready,0)
assert.ok(localPlan(empty,w).cards.every(c=>c.brief===''&&c.eventIds.length===0))
await assert.rejects(runPlanner(empty,{arcs:[],upper:[]},new AbortController().signal,()=>assert.fail('未分析的章节不得调用模型'),async()=>{}),/分析/)
assert.throws(()=>prepareScope(w,info,{...base,to:2}),/起止/)
assert.throws(()=>prepareScope(w,info,{...base,shots:0}),/镜头/)
for(const c of info.chapters.slice(2)){
  progress.summaries[c.number]='事件 '+c.number
  progress.chapterHash[c.number]=c.hash
  progress.complete[c.number]=true
}
w.events=[event(1,3,2),event(2,3,8),event(3,4,5),event(4,4,5),
  {...event(5,3),inferred:true},{...event(6,3),knownBy:['secret']},{...event(7,4),source:{...source(4),version:1}},
  {...event(8,5),reveal:6},{...event(9,5),source:{...source(5),version:1,reviewedThrough:3}}]
w.events.forEach(e=>e.id=String(e.id))
const original=structuredClone(w)
const s=prepareScope(w,info,{...base,seconds:15,seasonSize:2})
assert.deepEqual([s.confirmed,s.skipped,s.count],[5,4,3])
const d=localPlan(s,w)
assert.equal(d.cards.length,4)
assert.deepEqual(d.cards.slice(0,2).map(c=>[c.fromChapter,c.plan.startParagraph,c.paragraph]),[[3,1,2],[3,3,10]])
assert.equal(d.cards[2].plan.season,'第 2 季')
assert.deepEqual(d.cards[2].eventIds,['3','4'])
assert.equal(localPlan(prepareScope(w,info,{...base,seconds:600,shots:100}),w).cards.length,1)
assert.throws(()=>adoptedWork({...w,revision:2},info,d),/更新/)
assert.throws(()=>adoptedWork(w,{...info,version:4},d),/更新/)
assert.throws(()=>adoptedWork({...w,id:'b'},info,d),/更新/)
const damaged=structuredClone(d);damaged.cards[1].eventIds.push('1')
assert.throws(()=>adoptedWork(w,info,damaged),/出处/)
d.cards[0].title='渡口'
d.cards[3].include=false
const adopted=adoptedWork(w,info,d)
assert.deepEqual(w,original)
assert.deepEqual(adopted.bindings,w.bindings)
assert.deepEqual(adopted.episodes[0],w.episodes[0])
assert.equal(adopted.episodes.length,4)
assert.deepEqual(adopted.episodes.slice(1).map(e=>e.order),[2,3,4])
assert.equal(adopted.episodes[1].title,'渡口')
assert.equal(adopted.episodes[1].paragraph,2)
assert.equal(adopted.episodes[2].plan.startParagraph,3)

// Migrate a legacy summary, append a separate arc, then replan the same
// chapters. Preserve the batch as seen when it was adopted, even after payoff.
const prior=structuredClone(adopted)
const firstClue={text:'水面信号',planted:3}
const secondClue={text:'旧灯',planted:4}
prior.planning.story='渡口往事'
prior.planning.clues=[firstClue,secondClue]
delete prior.planning.batchClues
delete prior.planning.history
delete prior.planning.episodeIds
const later=localPlan(prepareScope(prior,info,{...base,from:6,to:8}),prior)
later.story='往日重现'
assert.deepEqual(openClues(prior.planning,later),[firstClue,secondClue])
later.clues=[{text:'桥洞',planted:7},{...firstClue,paidOff:8}]
const continuation=adoptedWork(prior,info,later)
assert.equal(continuation.planning.story,'往日重现')
assert.equal(continuation.planning.clues.length,3)
assert.equal(continuation.planning.clues[0].paidOff,8)
assert.equal(continuation.planning.clues[1].text,'旧灯')
assert.equal(continuation.planning.history[0].story,'渡口往事')
assert.equal(continuation.planning.history[0].clues[0].paidOff,undefined)
assert.deepEqual(continuation.planning.history[0],prior.planning)
assert.equal(continuation.planning.episodeIds[0],continuation.episodes[prior.episodes.length].id)
assert.equal(openClues(continuation.planning,later).length,1)
for(const invalid of [{...firstClue,paidOff:9},{...firstClue,paidOff:5},{text:'无来源',planted:3,paidOff:7}]){
  assert.throws(()=>adoptedWork(prior,info,{...later,clues:[invalid]}),/伏笔/)
}
const retry=adoptedWork(continuation,info,{...d,clues:[{...firstClue,text:' 水面信号 '}]})
assert.equal(retry.planning.clues.length,3)
assert.equal(retry.planning.clues[0].paidOff,8)
assert.deepEqual(planBatches(retry.planning).map(b=>b.clues.length),[2,2,1])
assert.ok(retry.planning.history.every(b=>!b.history&&!b.batchClues))
const fresh=adoptedWork(retry,{...info,version:4},{...later,sourceVersion:4,clues:[],
  cards:later.cards.map(c=>({...c,plan:{...c.plan,sourceVersion:4}}))})
assert.equal(fresh.planning.history.length,3)
assert.deepEqual(fresh.planning.clues,[])
assert.deepEqual(openClues(prior.planning,{...later,sourceVersion:4}),[])
assert.deepEqual(openClues(prior.planning,{...later,settings:{...later.settings,branch:'另一线'}}),[])
console.log('PASS 规划历史、同版跨篇回收、重排去重、旧版伏笔隔离和故事线边界')

const whole=prepareScope(w,info,{...base,to:1570})
const {groups,total}=batches(whole)
assert.ok(groups.length>150)
const job={arcs:[],upper:[]}
const examples=[]
async function fake({purpose,input}){
  examples.push(purpose)
  assert.ok(input.length<15500)
  const {fragments}=JSON.parse(input)
  const summary={title:'河岸篇',story:'阿澜初学',world:'渡口',clues:[]}
  if(purpose==='summary')return summary
  assert.ok(fragments.length<=10)
  if(fragments[0].chapter===3)summary.clues.push({text:'水面信号',planted:3,paidOff:null})
  return {...summary,cards:[{title:'点亮',end:fragments.length,brief:'夕阳落山',goal:'救人',seconds:110,shots:16}]}
}
const pause=new AbortController()
await assert.rejects(runPlanner(whole,job,pause.signal,fake,async()=>{if(completed(job)===3)pause.abort()}))
assert.equal(examples.length,3)
const ai=await runPlanner(whole,structuredClone(job),new AbortController().signal,fake,async()=>{})
assert.equal(examples.length,total)
assert.equal(ai.arcs.length,groups.length)
assert.equal(ai.cards.length,groups.length)
assert.deepEqual(ai.cards.flatMap(c=>c.eventIds),['1','2','3','4','9'])
assert.equal(ai.cards.at(-1).chapter,1570)
assert.equal(ai.clues[0].text,'水面信号')
const invalid={arcs:[],upper:[]}
await assert.rejects(runPlanner(s,invalid,new AbortController().signal,async()=>({title:'甲',story:'乙',cards:[]}),async()=>{}),/漏掉/)
assert.equal(completed(invalid),0)
console.log('PASS 范围与拆章、跨章合并、事件可见性、保留已有分集、1570 项目录分批规划、暂停续做、无效回包与换版保护')
