import assert from 'node:assert/strict'
import {build} from 'esbuild'

const pkg=await build({entryPoints:['src/services/knowledge/beliefs.ts'],bundle:true,platform:'node',
  format:'esm',target:'node22',write:false})
const {appendBelief,validateBeliefAppend,beliefContext,latestBeliefs}=await import(
  'data:text/javascript;base64,'+Buffer.from(pkg.outputFiles[0].contents).toString('base64'))

const entity=(id,name,extra={})=>({id,name,kind:'角色',aliases:[],description:'全知旁白，乙仍活着',time:1,reveal:1,...extra})
const work={id:'w',revision:11,entities:[entity('a','甲'),entity('b','乙'),entity('c','丙'),entity('d','铜镜',{kind:'道具'})],
  events:[],relations:[],episodes:[],assets:[],bindings:{}}
const info={version:1,chapters:[{paragraphs:80,hash:'v1'}]}
const update={version:2,chapters:[{paragraphs:80,hash:'v2',unchangedSince:2}]}
const input={holderId:'a',entityId:'b',field:'生死',value:'死了',kind:'mistake',evidence:'作者秘密，乙仍活着',
  branch:'主线',start:3,reveal:4}
const at=(time,reveal=time,paragraph=80,branch='主线')=>({time,reveal,chapter:1,paragraph,branch})
const apply=(before,params,src=info)=>{
  const next=appendBelief(before,src,params)
  validateBeliefAppend(before,structuredClone(next),src)
  return {...next,revision:before.revision+1}
}
const view=(w,c,id='a',src=info,rev=w.revision)=>beliefContext(w,src,c,id,rev)
const values=(...args)=>view(...args).rows.map(row=>row.text)
const before=structuredClone(work)
const first=apply(work,input)
const corrected={...input,kind:'belief',start:35,reveal:37,value:'还活着',previousId:first.beliefs[0].id,
  evidence:'作者秘密，甲见到乙'}
const latest=apply(first,corrected)
assert.deepEqual(work,before)
assert.equal(first.beliefs.length,1)
assert.equal(first.beliefs[0].revision,12)
assert.equal(latestBeliefs(latest).length,1)
assert.deepEqual(values(latest,at(2,40)),[])
assert.deepEqual(values(latest,at(5,3)),[])
assert.deepEqual(values(latest,at(21)),['生死＝死了'])
assert.deepEqual(values(latest,at(35,36)),[])
assert.deepEqual(values(latest,at(35,37)),['生死＝还活着'])
assert.deepEqual(values(latest,at(8,38)),['生死＝死了'])
assert.deepEqual(values(latest,at(40),'a',info,12),['生死＝死了'])
assert.deepEqual(values(latest,at(40),'a',info,11),[])
assert.deepEqual(values(latest,at(40),'a',info,14),[])
assert.equal(view(latest,at(1)).guarded,true)
assert.equal(view(latest,at(35,36)).guarded,true)
assert.equal(view(latest,at(21),'c').guarded,false)
assert.equal(view(latest,at(21,21,80,'外传')).guarded,false)
assert.deepEqual(beliefContext(latest,info,at(21)).rows,[])
assert.doesNotMatch(JSON.stringify(view(latest,at(21)).rows),/秘密|真相|误信|活着|mistake|reveal|previousId/)
console.log('PASS 获知、观众揭示、作者修订、纠正后闪回、角色及故事线隔离，角色包无误信标记或作者依据')

const killed=apply(latest,{...corrected,start:38,kind:'unknown',value:'',previousId:latest.beliefs[1].id})
assert.deepEqual(values(killed,at(39)),[])
assert.equal(view(killed,at(39)).guarded,true)
assert.deepEqual(values(killed,at(37)),['生死＝还活着'])
const sameClock=apply(work,{...input,chapter:1,paragraph:51})
const after=apply(sameClock,{...corrected,start:3,chapter:1,paragraph:57,previousId:sameClock.beliefs[0].id})
assert.deepEqual(values(after,at(3,40,50)),[])
assert.deepEqual(values(after,at(3,40,51)),['生死＝死了'])
assert.deepEqual(values(after,at(3,40,56)),['生死＝死了'])
assert.deepEqual(values(after,at(3,40,57)),['生死＝还活着'])
assert.deepEqual(values(after,at(3,36,57)),[])
assert.deepEqual(values(after,at(40),'a',update),[])
assert.equal(view(after,at(40),'a',update).guarded,true)
assert.deepEqual(values(after,at(40),'a',null),[])
const reviewed=apply(after,{...corrected,previousId:after.beliefs[1].id},update)
assert.deepEqual(values(reviewed,at(40),'a',update),['生死＝还活着'])
assert.deepEqual(values(reviewed,at(30),'a',update),[])
const original=apply(work,input,null)
assert.deepEqual(values(original,at(30),'a',null),['生死＝死了'])
assert.deepEqual(values(original,at(30),'a',info),[])
for(const patch of [{rejected:true},{inferred:true},{time:44},{reveal:45},{source:{chapter:1,paragraph:70,version:1}}]){
  const hidden={...latest,entities:work.entities.map(e=>e.id==='b'?{...e,...patch}:e)}
  assert.deepEqual(values(hidden,at(40,40,60)),[])
}
console.log('PASS 不再确定、同一时刻不同段落、原著换版及移除、新版确认、原创作品、未揭示或已失效档案')

for(const patch of [{field:' '},{evidence:''},{holderId:'d'},{entityId:'missing'},{branch:''},{kind:'unknown',value:''},
  {kind:'__proto__'},{start:-1},{reveal:NaN},{paragraph:0},{chapter:1,paragraph:90},{rogue:true}]){
  assert.throws(()=>appendBelief(work,info,{...input,...patch}))
}
assert.throws(()=>appendBelief(first,info,input),/最新记录/)
assert.throws(()=>appendBelief(first,info,{...corrected,start:1}),/早于/)
assert.throws(()=>appendBelief(first,info,{...corrected,branch:'支线'}),/最新记录/)
const candidate=appendBelief(first,info,corrected)
for(const patch of [{id:'other'},{revision:1},{beliefs:[]},{beliefs:null},{entities:[]},
  {beliefs:[{...first.beliefs[0],value:'偷偷改'}]}, {beliefs:candidate.beliefs.concat(candidate.beliefs)}]){
  assert.throws(()=>validateBeliefAppend(first,{...candidate,...patch},info))
}
for(const patch of [{subjectName:'假名'},{revision:40},{edition:0},{id:first.beliefs[0].id}]){
  assert.throws(()=>validateBeliefAppend(first,{...candidate,beliefs:[first.beliefs[0],{...candidate.beliefs[1],...patch}]},info))
}
assert.throws(()=>validateBeliefAppend(first,candidate,update))
console.log('PASS 追加历史保护、同链重复、跨线纠正、无效内容与坐标、伪造编号、版本、角色及档案变更')
