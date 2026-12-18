import assert from 'node:assert/strict'
import {build} from 'esbuild'
const bundled=await build({
  stdin:{contents:"export * from './src/services/knowledge/analysis';export * from './src/services/knowledge/state'",resolveDir:process.cwd()},
  plugins:[{name:'local',setup(b){b.onResolve({filter:/services\/ai\/client$/},()=>({path:'offline',namespace:'mock'}))
    b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:"export const callLLM=async req=>({content:req.messages[1].content})"}))}}],
  alias:{'@':process.cwd()+'/src'},write:false,platform:'node',target:'node22',bundle:true,format:'esm'
})
const {applyBatch,extract,batchChapters,progressOf,resolveState,mergeEntities,copy}=await import('data:text/javascript;base64,'+Buffer.from(bundled.outputFiles[0].contents).toString('base64'))
const empty={id:'a',revision:1,updatedAt:1,entities:[],relations:[],assets:[],events:[],bindings:{}}
const src={version:1,chapters:[{hash:'a'},{hash:'b'}]}
const chunk=n=>({chapter:n,paragraph:1,endParagraph:2,chunkId:'c'+n,text:'阿澜'.repeat(1900)})
const data={summary:'学艺',looseEnd:'后续',entities:[{name:'阿澜',fragment:1,kind:'角色',aliases:['小澜']}],
  events:[{fragment:1,title:'入学',names:['小澜'],changes:[{name:'阿澜',key:'衣着',value:'短衣'}]}]}
const cursor=(time,paragraph=2)=>({time,paragraph,reveal:time,branch:'主线',chapter:time})
assert.equal(batchChapters([chunk(1),chunk(1)]).length,2)
assert.throws(()=>applyBatch(empty,src,[chunk(1)],{...data,events:[{fragment:2}]}),/出处/)
const precise=applyBatch(empty,src,[chunk(1)],{...data,events:[{...data.events[0],paragraph:1,boundary:'转场'}]})
assert.equal(precise.events[0].source.paragraph,1)
assert.equal(precise.events[0].boundary,'转场')
assert.equal(precise.entities[0].source.paragraph,2)
let w=applyBatch(empty,src,[chunk(1)],data)
assert.equal(empty.entities.length,0)
assert.equal(resolveState(w,cursor(1)).entities.length,0)
const hero=w.entities[0], id=hero.id
Object.assign(hero,{inferred:false,edited:true,description:'保留此处'})
w.events[0].inferred=false
w.revision++
for(let i=0;i<2;i++)assert.deepEqual(applyBatch(w,src,[chunk(1)],data),w)
const retry=applyBatch(w,src,[chunk(2)],data)
assert.equal(retry.entities[0].description,'保留此处')
assert.equal(retry.events.length,1)
assert.match(progressOf(retry).summaries[2],/相邻批/)
const ask=s=>extract(w,[chunk(2)],new AbortController().signal,s)
assert.equal((await ask(src)).previous,'学艺')
const changed=await ask({...src,chapters:[{hash:'changed'},src.chapters[1]]})
assert.equal(changed.previous,undefined)
assert.equal(changed.looseEnd,undefined)
assert.equal(resolveState(w,cursor(1,1)).entities.length,0)
assert.equal(resolveState(w,cursor(1)).values[id].衣着,'短衣')
const change={...copy(w.events[0]),time:2,id:'rain',changes:[{entityId:id,key:'衣着',value:'雨衣',end:3}]}
w.events.push(change,{...change,id:'other',branch:'另一线',changes:[{entityId:id,key:'衣着',value:'白袍'}]})
w.revision++
const state=t=>resolveState(w,cursor(t)).values[id].衣着
assert.deepEqual([state(2),state(1),state(3),state(2)],['雨衣','短衣','短衣','雨衣'])
assert.equal(resolveState(w,{...cursor(2),branch:'另一线'}).values[id].衣着,'白袍')
change.changes[0].value='蓑衣';w.revision++
assert.equal(state(2),'蓑衣')
w.entities.push({...hero,id:'later',name:'巡河使',time:4,reveal:4,aliases:['大人']})
w.events[1].knownBy=['later']
w.bindings={p:{s:{viewerId:'later',entityIds:[id,'later']}}}
assert.throws(()=>mergeEntities({...w,assets:[{entityId:'later'}]},'later',id),/定稿/)
mergeEntities(w,'later',id)
assert.deepEqual(w.bindings.p.s,{entityIds:[id],viewerId:id})
assert.deepEqual(w.events[1].knownBy,[id])
assert.deepEqual(hero.aliases,['小澜'])
console.log('PASS 提取批次原子性、连续重试、跨批去重、旧摘要隔离、人工校订、状态到期与回放、分支、身份合并与版本保护')
