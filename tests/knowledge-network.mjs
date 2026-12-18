/** Read-only omniscient view is isolated from all canvas caches. */
import {build} from 'esbuild'
import assert from 'node:assert/strict'
const result=await build({
  stdin:{contents:"export * from './src/services/knowledge/network';export {resolveState} from './src/services/knowledge/state'",resolveDir:process.cwd()},
  alias:{'@':process.cwd()+'/src'},bundle:true,platform:'node',target:'node22',write:false,format:'esm'
})
const {networkIndex,components,trace,authorProjection,timeline,resolveState}=
  await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'))
const work={id:'w',revision:1,updatedAt:1,entities:[],events:[],relations:[]}
const n=2500
for(let i=1;i<=n;i++){
  work.entities.push({id:String(i),name:'人物'+i,reveal:i,time:i})
  if(i>1)work.relations.push({from:String(i-1),to:String(i),branch:'主线',time:i,reveal:i,label:'邻居'})
}
work.entities.push({id:'unknown',reveal:1,inferred:true})
work.relations.push({from:'unknown',to:'1',time:1,reveal:1,branch:'主线'})
const event={id:'e',time:1,reveal:1,branch:'主线',entityIds:['1'],changes:[],title:'出航',description:'夜渡'}
work.events=[
  {...event,source:{chapter:4,paragraph:4}},
  {...event,id:'secret',source:{chapter:3,paragraph:2},knownBy:['2'],title:'密谈',changes:[{entityId:'1',key:'信物',value:'藏书',end:2}]},
  {...event,id:'far',time:3,reveal:5,title:'后来',entityIds:['1','3']},
  {...event,id:'new',time:2,reveal:6,title:'过去'},
  {...event,id:'incomplete',inferred:true},{...event,id:'broken',entityIds:['unknown']}
]
const cursor={time:1,reveal:1,chapter:4,branch:'主线'}
const before=structuredClone(work)
assert.deepEqual(resolveState(work,cursor).events.map(e=>e.title),['出航'])
const full=authorProjection(work,cursor)
assert.equal(full.entities.length,n)
assert.equal(full.values['1'].信物,'藏书')
assert.equal(authorProjection(work,{...cursor,time:2}).values['1'],undefined)
assert.equal(resolveState(work,cursor).values['1'],undefined)
assert.deepEqual(resolveState(work,cursor).events.map(e=>e.title),['出航'])
assert.deepEqual(timeline(full.events,'source','','','').map(e=>e.title),['密谈','出航','过去','后来'])
assert.deepEqual(timeline(full.events,'reveal','','','').map(e=>e.title),['出航','密谈','后来','过去'])
assert.deepEqual(timeline(full.events,'time','藏书','1','主线').map(e=>e.id),['secret'])
assert.deepEqual(timeline(full.events,'time','','3','主线').map(e=>e.id),['far'])
const links=networkIndex(full.entities,full.relations)
assert.equal(components(links).length,n)
assert.equal(trace(links,'1',String(n)).length,n-1)
assert.equal(trace(links,'2','1')[0].from,'1')
assert.deepEqual(trace(links,'1','unknown'),[])
assert.deepEqual(work,before)
console.log('PASS 2500 档案关系追踪、全知视角隔离、剧情时间轴排序、按人物和状态筛选')
