import assert from 'node:assert/strict'
import {build} from 'esbuild'

const pkg=await build({entryPoints:['src/services/knowledge/lab.ts'],bundle:true,platform:'node',
  format:'esm',target:'node22',write:false})
const {labFind,labAppend,validateLabAppend,labAllowed,labMemoryAvailable,labPrompt,trialMemory,comparison,
  pinnedSources,referencedBy,latestReview,personalLabId}=await import(
  'data:text/javascript;base64,'+Buffer.from(pkg.outputFiles[0].contents).toString('base64'))

const work={id:'w',revision:1,episodes:[{projectId:'here'}]}
const note={type:'source',id:'note',note:'停半拍',title:'豆包',at:1,noteHash:'a'.repeat(64),
  version:1,purpose:'表演',origin:'手记',rights:['make','model']}
const media={key:'lab_1',kind:'video',hash:'1'.repeat(64),duration:5000,width:600,height:400,file:'豆包.webm'}
const clip={...note,id:'clip',note:'试探着举爪',media,range:[1000,3000],frame:1500,box:[.2,.2,.5,.4]}
const apply=(w,row)=>{
  const next=labAppend(w,row)
  validateLabAppend(w,structuredClone(next))
  return {...next,revision:w.revision+1}
}
const personal={...work,id:personalLabId}
assert.throws(()=>apply(personal,clip))
const personalClip=apply(personal,{...clip,rights:[]})
const copy={...clip,copied:{id:'personal',version:1,noteHash:clip.noteHash}}
assert.throws(()=>apply(work,copy))
assert.throws(()=>apply(personalClip,{...copy,rights:[],version:2}))
assert.throws(()=>apply(apply(work,{...copy,rights:[]}),{...clip,version:2}))
for(const invalid of [{at:0},{purpose:'other'},{rights:['other']},{rights:['make','make']},{version:2},
  {range:[5000,5100]},{range:[0,0]},{frame:3000},{frame:999},{frame:NaN},{box:[0,0,.5,0]},
  {media:{...media,hash:'x'}},{box:[.1,.1,1,1]},{extra:1}]){
  assert.throws(()=>apply(work,{...clip,...invalid}))
}
const w=apply(apply(work,clip),note)
assert.equal(labFind(w,'豆包 0:02.345')[0].id,'clip')
assert.equal(labFind(w,'举爪 00:00:01.020','video').length,1)
assert.equal(labFind(w,'0:04.005').length,0)
assert.equal(labFind(w,'','note')[0].id,'note')
assert.throws(()=>validateLabAppend(w,{...w,lab:[clip]}))
assert.throws(()=>validateLabAppend(work,w))
assert.throws(()=>validateLabAppend(w,{...w,lab:[{...clip,frame:1100},note]}))
assert.throws(()=>apply(w,{...clip,version:2,media:{...media,key:'lab_2'}}))
console.log('PASS 个人夹隔离、用途独立、历史追加、文件身份、框选和跨片段时间码检索')

const ref={id:'note',version:1}
const t={type:'trial',id:'trial',name:'抬爪',common:'草丛',variants:['直接抬爪','等一下再抬爪'],
  seed:12,refs:[ref,{id:'clip',version:1}],revision:w.revision,at:2}
for(const invalid of [{variants:['首版']},{variants:['首版',' 首版 ']},{revision:1},{refs:[ref,ref]},
  {refs:[{id:'no',version:1}]},{refs:[{...ref,version:2}]},{seed:-1}]){
  assert.throws(()=>apply(w,{...t,...invalid}))
}
const local=apply(work,{...note,rights:['make']})
const lt={...t,refs:[ref],revision:local.revision}
assert.equal(labAllowed(local,lt),true)
assert.equal(labAllowed(local,lt,'model'),false)
const trial=apply(w,t)
const refs=pinnedSources(trial,t)
assert.match(labPrompt(t,1,refs),/草丛.*\n.*等一下再抬爪/)
assert.match(labPrompt(t,1,refs),/停半拍/)
const a={type:'result',id:'a',trial:t.id,at:3,mode:'generated',slot:0,note:'结果',simulated:false,model:'offline',
  parameters:'{"seed":12}',prompt:labPrompt(t,0,refs),run:'first',referenceHash:'b'.repeat(64),
  media:{key:'lab_3',kind:'image',hash:'3'.repeat(64),width:120,height:110,file:'a.png'}}
assert.throws(()=>apply(apply(local,lt),a))
assert.throws(()=>apply(trial,{...a,referenceHash:undefined}))
assert.throws(()=>apply(trial,{...a,mode:'linked',assetId:'x',projectId:'other'}))
const first=apply(trial,a)
const b={...a,id:'b',slot:1,run:'second',prompt:labPrompt(t,1,refs),media:{...a.media,key:'lab_4',file:'b.png'}}
const review={type:'review',id:'review',trial:t.id,at:4,winner:1,results:['a','b'],reasons:['太快','生动'],prices:[null,1.2],scope:'喜剧'}
assert.throws(()=>apply(first,review))
for(const invalid of [{run:'first'},{simulated:true},{simulated:undefined},{model:'different'},{parameters:undefined},
  {referenceHash:'c'.repeat(64)},{media:{...b.media,width:121}},{mode:'manual'},
  {mode:'linked',assetId:'x',projectId:'here'}]){
  const other=apply(first,{...b,...invalid})
  assert.ok(comparison(other,t))
  assert.throws(()=>trialMemory(apply(other,review),t,'经验'))
}
const failed=apply(first,{...b,mode:'failure',media:undefined})
assert.throws(()=>apply(failed,review))
const done=apply(first,b)
assert.equal(comparison(done,t),'')
for(const bad of [{winner:2},{prices:[0,-1]},{scope:''},{results:['b','a']},{reasons:['快','']}]){
  assert.throws(()=>apply(done,{...review,...bad}))
}
console.log('PASS 共同输入校验、用途与版本门禁、手工与未知参数排除、失败不可选、成本和比较条件')
const reviewed=apply(done,review)
assert.equal(latestReview(reviewed,t).id,review.id)
assert.equal(referencedBy(reviewed,'clip')[0].review.winner,1)
const m=trialMemory(reviewed,t,'停半拍')
assert.equal(m.status,'draft');assert.match(m.evidence,/采用 B/)
assert.equal(labMemoryAvailable(reviewed,m.id),true)
validateLabAppend(reviewed,{...reviewed,memories:[m]})
for(const stale of [apply(reviewed,{...note,version:2,rights:[]}),apply(reviewed,{...review,id:'rejudged',winner:-1}),
  apply(reviewed,{...a,id:'new-run'})]){
  assert.equal(labMemoryAvailable(stale,m.id),false)
  assert.throws(()=>validateLabAppend(stale,{...stale,memories:[m]}))
  assert.throws(()=>trialMemory(stale,t,'经验'))
  assert.equal(labMemoryAvailable(stale,'ordinary'),true)
}
console.log('PASS 试拍反查、提炼草稿、来源撤权、重评、重试自动停用旧经验')
