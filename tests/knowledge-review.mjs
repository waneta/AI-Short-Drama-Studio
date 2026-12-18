import assert from 'node:assert/strict'
import {build} from 'esbuild'

const {outputFiles}=await build({stdin:{contents:[
  "export * from './src/services/knowledge/review'",
  "export * from './src/services/knowledge/traceImpact'",
  "export * from './src/services/knowledge/state'"
].join('\n'),resolveDir:process.cwd()},bundle:true,platform:'node',format:'esm',write:false,target:'node22',alias:{'@':process.cwd()+'/src'}})
const {reviewChapter,acceptReview,identities,factKey,causalIndex,validateCauses,resolveState,episodeImpact,factImpact}=
  await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'))
const info={version:1,chapters:[{number:1,paragraphs:3,title:'渡灯',hash:'v1'}]}
const source={chapter:1,version:1,hashAtSource:'v1',paragraph:1,chunkId:'a'}
const chunks=[{...source,endParagraph:3,text:'阿澜居住在青石渡。\n阿澜点灯。\n小澜也许是巡河使的化名？'}]
const proposal={source,time:1,reveal:1,inferred:true}
const hero={...proposal,id:'a',name:'阿澜',kind:'角色',aliases:[],description:'学徒'}
const ferry={...hero,id:'f',name:'青石渡',kind:'地点',description:'渡口'}
const secret={...hero,id:'s',name:'小澜',description:'巡河使的化名',source:{...source,paragraph:3}}
const guest={...hero,id:'g',name:'巡河使',source:{...source,paragraph:3}}
const event={...proposal,id:'light',title:'点灯',description:'阿澜点灯',branch:'主线',entityIds:['a'],changes:[],source:{...source,paragraph:2}}
const relation={...proposal,id:'r',from:'a',to:'f',label:'居住',branch:'主线'}
const work={id:'w',revision:1,events:[event],entities:[hero,ferry,secret,guest],relations:[relation],bindings:{},episodes:[]}
const rows=(w,c=chunks)=>reviewChapter(w,info,1,c)
const allowed=(w,c)=>rows(w,c).filter(i=>!i.issue).map(i=>factKey(i.row))
const apply=(w,keys,rev=1,ver=1)=>acceptReview(w,info,1,chunks,keys,rev,ver)
assert.deepEqual(allowed(work),['档案/a','档案/f'])
assert.deepEqual(allowed(work,[{...chunks[0],version:2}]),[])
assert.deepEqual(allowed(work,[{...chunks[0],chunkId:'old'}]),[])
assert.throws(()=>apply(work,['档案/a','档案/s']),/单独核对/)
assert.throws(()=>apply(work,['档案/a'],2),/已更新/)
assert.throws(()=>apply(work,['档案/a'],1,2),/已更新/)
assert.throws(()=>apply(work,['档案/a','档案/a']),/单独核对/)
const next=apply(work,allowed(work))
assert.equal(work.entities[0].inferred,true)
assert.deepEqual(allowed(next),['事件/light','关系/r'])
assert.equal(apply(next,allowed(next)).relations[0].edited,true)
for(const extra of [{knownBy:['a']},{changes:[{entityId:'a',key:'衣服',value:'青衫'}]},{causeIds:['first']},
  {boundary:'揭示秘密'},{source:{...event.source,hashAtSource:'v2'}},{reveal:3},{description:'可能已点灯'}]){
  assert.deepEqual(allowed({...next,events:[{...event,...extra}]}),['关系/r'])
}
assert.deepEqual(allowed({...next,events:[event,{...event,id:'duplicate'}]}),['关系/r'])
assert.deepEqual(allowed({...next,entities:[{...hero,inferred:false,rejected:true},next.entities[1]]}),[])
const aliases=[{...hero,id:'teen',name:'少年阿澜'},{...hero,id:'adult',name:'阿澜（成年）'},
  {...hero,id:'title',name:'灯使',aliases:['阿澜']},{...hero,id:'later',name:'老船夫',description:'真实身份为阿澜'}]
assert.deepEqual(identities(hero,aliases).map(i=>i.entity.id),['teen','adult','title','later'])
assert.deepEqual(allowed({...work,entities:[hero,...aliases]}),[])
assert.equal(identities(secret,[guest]).length,1)
console.log('PASS 原段核验、分组确认、关联和版本重检、冲突与私密隔离、别名与年龄阶段识别')

const ev=(id,causeIds=[],extras={})=>({...event,inferred:false,id,title:id,causeIds,...extras})
const a=ev('a'),b=ev('b',['a'],{knownBy:['a']}),c=ev('c',['b']),d=ev('d',['c'],{time:2})
const items=[a,b,c,d,ev('alternate',['a'],{branch:'支线'}),ev('pending',['a'],{inferred:true})]
const graph=causalIndex(items)
assert.deepEqual([...graph.descendants(['a'])],['b','c','d'])
for(const cause of ['a','c','d','pending','alternate','missing'])assert.throws(()=>validateCauses(items,ev('a',[cause])),/起因/)
assert.throws(()=>validateCauses(items,ev('a',[],{time:2})),/后续事件/)
validateCauses(items,c)
const rich={...next,events:items},cursor={time:2,reveal:2,chapter:2,branch:'主线'}
const limited=viewer=>causalIndex(resolveState(rich,cursor,viewer,true).events)
assert.equal(limited().descendants(['a']).size,0)
assert.equal(limited().before.has('c'),false)
assert.equal(limited('a').descendants(['a']).size,3)
assert.equal(causalIndex(Array.from({length:20000},(_,i)=>ev('e'+i,i?['e'+(i-1)]:[]))).descendants(['e0']).size,19999)
const ep=(n,eventIds=[],extra={})=>({...cursor,order:n,id:'e'+n,projectId:'p'+n,eventIds,...extra})
rich.episodes=[ep(1,['a'],{handoff:'渡口'}),ep(2),ep(3,['c']),ep(4,['alternate'],{branch:'支线'}),ep(5),ep(6)]
rich.bindings={p5:{visual:{entityIds:['a']},script:{viewerId:'a'}}}
const impact=episodeImpact(rich,{...rich.episodes[0],eventIds:[]})
assert.deepEqual(impact.map(i=>i.episode.order),[2,3,5])
assert.deepEqual(impact[0].reasons,['承接上集交接'])
assert.deepEqual(impact[1].reasons,['沿用因果链'])
assert.deepEqual(impact[2].nodes,['visual','script'])
assert.deepEqual(factImpact(rich,a).map(i=>i.episode.order),[1,3,5])
console.log('PASS 因果与循环、2 万事件追踪、隐藏中间事件、旧版分集关联、改动影响和绑定节点')
