import assert from 'node:assert/strict'
import {build} from 'esbuild'

// Exercise the production report, matching and handoff logic without media or network IO.
const mocks={
  '@/services/ai/dashscopeMedia':'export const isWan3VideoProfile=()=>false,isDashScopeEndpoint=()=>false',
  '@/services/storage':'export const loadAsset=()=>{},loadLibraryAssetBlob=()=>{},loadAssetBlob=()=>{},saveLibraryAsset=()=>{}',
  '@/services/ai/runtime':'export const getVideoConfig=()=>({})',
  '@/services/ai/client':'export const callLLM=()=>{throw Error("Unexpected generation")}',
  '@/services/ffmpeg/probe':'export const ensurePlayableBlob=()=>{},probeMedia=()=>{}',
  '@/services/canvas/characterLooks':'export const createCharacterLook=()=>{}'
}
const bundle=await build({
  stdin:{resolveDir:process.cwd(),contents:[
    "export * from './src/services/knowledge/overview'",
    "export {describeCut,confirmHandoff} from './src/services/knowledge/delivery'"
  ].join('\n')},
  platform:'node',target:'node22',alias:{'@':process.cwd()+'/src'},
  plugins:[{name:'offline',setup(b){
    b.onResolve({filter:/.*/},a=>Object.hasOwn(mocks,a.path)?{path:a.path,namespace:'mock'}:null)
    b.onLoad({filter:/.*/,namespace:'mock'},a=>({contents:mocks[a.path],resolveDir:process.cwd()}))
  }}],bundle:true,format:'esm',write:false})
const {overview,rollup,ratio,describeCut,confirmHandoff}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'))

const empty={id:'story',revision:1,entities:[],relations:[],events:[],episodes:[],assets:[],bindings:{}}
const initial=overview(empty,null,[],[])
for(const key of ['analysis','review','planning','assigned','materials','finals','handoffs']){
  assert.equal(initial[key].label,'待开始')
  assert.equal(initial[key].full,false)
}
assert.equal(ratio(1,1800).label,'0.1%')
assert.equal(ratio(1,3000).label,'<0.1%')
assert.equal(ratio(9999,10000).percent,99.9)
assert.equal(ratio(10000,10000).label,'100%')
const chapters=['卷首资料','第一章','第二章','第三章','第四章'].map((title,i)=>({
  title,number:i+1,chars:i===4?0:120,hash:'h'+(i+1),unchangedSince:1
}))
const info={chapters,version:1}
const progress={summaries:{1:'简介',2:'初遇',3:'待续',4:'旧稿'},chapterHash:{1:'h1',2:'h2',3:'h3',4:'older'},
  complete:{1:true,2:true,3:false,4:true},batches:{}}
const story={...empty,analysis:{progress},revision:2}
for(const n of [2,3]){
  const source={chapter:n,paragraph:1,version:1,hashAtSource:'h'+n}
  const base={time:n,reveal:n,branch:'主线'}
  story.entities.push({...base,source,id:'e'+n,kind:'角色',aliases:[],name:n===2?'阿澜':'舟子'})
  story.events.push({...base,source,id:'v'+n,title:'过江',entityIds:['e'+n],changes:[]})
  story.episodes.unshift({...base,id:'ep'+n,title:'过江',projectId:'p'+n,chapter:n,fromChapter:n,order:n-1,
    eventIds:['v'+n],brief:'试渡',handoff:'',plan:{season:n===2?'上':'下',sourceVersion:1}})
}
const event=story.events[0]
story.events.push({...event,id:'secret',knownBy:['e2']},{...event,id:'private',changes:[{entityId:'e2',key:'身份',value:'船主',knownBy:['e2']}]},
  {...event,id:'skip',rejected:true},{...event,id:'proposal',inferred:true})
story.assets.push({id:'release',name:'阿澜',entityId:'e2',version:1,libraryId:'img',parts:[{kind:'image',role:'main',libraryId:'img'}]})
const project={id:'p2',name:'过江',updatedAt:1,script:{content:'登船'},playApproved:true,finalVideoAssetId:'film',
  shots:[{id:'s1',title:'登船',index:0,videoAssetId:'shot'}]}
const film={id:'film',kind:'video',projectId:'p2',duration:6}
const assets=[film,{...film,id:'shot'}]
const confirmed=confirmHandoff(story,story.episodes[1],describeCut(project,film),info,'已登船','')
const before=structuredClone(confirmed)
const report=(source=info,media=assets,p=project)=>overview(confirmed,source,[p],media)
const result=report()
assert.deepEqual(result.analysis,ratio(1,3))
assert.deepEqual(result.review,ratio(6,7))
assert.deepEqual(result.planning,ratio(2,2))
assert.deepEqual(result.rows.map(r=>r.ep.order),[1,2])
assert.equal(result.rows[0].videos,1)
assert.equal(result.rows[0].next,undefined)
assert.equal(result.rows[1].next.text,'检查画布关联')
for(const key of ['assigned','materials','finals','handoffs']){
  assert.deepEqual(result[key],ratio(1,2))
  assert.deepEqual(rollup(result.rows.filter(r=>r.ep.plan.season==='上'))[key],ratio(1,1))
  assert.deepEqual(rollup(result.rows.filter(r=>r.ep.plan.season==='下'))[key],ratio(0,1))
}
for(const media of [[],assets.map(a=>({...a,projectId:'p3'})),assets.map(a=>({...a,kind:'image'}))]){
  const broken=report(info,media)
  assert.equal(broken.rows[0].videos,0)
  assert.equal(broken.finals.done,0)
  assert.equal(broken.handoffs.done,0)
}
assert.equal(report(info,assets,{...project,updatedAt:2}).handoffs.done,0)
const revised=n=>({...info,version:2,changedChapters:[n],chapters:chapters.map(c=>c.number===n?{...c,hash:'edited',unchangedSince:2}:c)})
const changed=report(revised(2))
assert.equal(changed.analysis.done,0)
assert.equal(changed.review.done,2)
assert.equal(changed.rows[0].invalid,true)
assert.equal(changed.handoffs.done,0)
assert.equal(changed.rows[1].invalid,false)
const unaffected=report(revised(3))
assert.equal(unaffected.rows[0].invalid,false)
assert.equal(unaffected.handoffs.done,1,'A later chapter revision should not invalidate an unrelated confirmed episode')
assert.deepEqual(confirmed,before)
console.log('overview: empty and partial progress, public events, seasonal rollups, media ownership and scoped handoffs passed')

// Large draft plan without released art.
const sample={...empty,id:'large',events:[],episodes:[],assets:[],relations:[],entities:[{id:'e',name:'舟子',reveal:1,time:1,aliases:[],kind:'角色'}]}
for(let i=1;i<=20000;i++)sample.events.push({id:'v'+i,entityIds:['e'],time:i,branch:'主线',reveal:i,changes:[]})
for(let i=1;i<=1000;i++)sample.episodes.push({id:'ep'+i,order:i,projectId:'',fromChapter:i,chapter:i,branch:'主线',time:i*20,reveal:i*20,eventIds:sample.events.slice((i-1)*20,i*20).map(e=>e.id)})
const start=performance.now(),out=overview(sample,null,[],[])
console.log('1000 集，20000 事件，无定稿',out.planning.done, out.rows.length,Math.round(performance.now()-start))
assert.equal(out.planning.done,20000);assert.equal(out.rows.length,1000)
