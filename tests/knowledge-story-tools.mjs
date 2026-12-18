import assert from 'node:assert/strict'
import {build} from 'esbuild'
const bundle=await build({entryPoints:['src/services/knowledge/storyTools.ts'],platform:'node',target:'node22',alias:{'@':process.cwd()+'/src'},bundle:true,format:'esm',write:false})
const {storyAnswer,runStoryAction}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
const p={projectId:'p',episodeId:'e',workId:'w',workRevision:1,nodeId:'n',cursor:{branch:'主线',time:12,reveal:4,chapter:1},
  blocked:[],accepted:[],excluded:['event:secret'],rows:[
    {id:'state:hero',text:'仍在桥上',title:'渡桥',source:{chapter:1,version:1,paragraph:3}},
    ...['fire','escape','secret','guess'].map(id=>({id:'event:'+id,title:id,text:id,needsConfirmation:id==='guess'}))
  ]}
const w={id:'w',revision:1,projectIds:['p'],episodes:[{id:'e',projectId:'p'}],
  events:['fire','escape','secret','guess'].map(id=>({id,time:1,branch:'主线',causeIds:id==='escape'?['secret','fire','guess']:[]})),
  screenReleases:[{projectId:'p',episodeId:'e',version:1,clips:[{start:0,end:2,inputs:[{key:'event:fire',nodeId:'n',revision:1}]}]}]}
const ask=(tool,args={},scope=p)=>storyAnswer(w,scope,tool,args)
assert.equal(ask('getStoryContext').length,3)
assert.equal(ask('getCharacterState',{entityId:'hero'})[0].text,'仍在桥上')
assert.deepEqual(ask('traceStoryCause',{eventId:'escape'}).links,[{from:'event:fire',to:'event:escape'}])
assert.equal(ask('traceStoryCause',{eventId:'secret'}),null)
assert.equal(ask('getEvidence',{id:'event:guess'}),null)
assert.equal(ask('searchReferences',{query:'仍在 桥'}).length,1)
assert.equal(ask('analyzeChangeImpact',{id:'event:fire'}).clips[0].end,2)
assert.equal(ask('analyzeChangeImpact',{id:'event:fire'},{...p,restricted:true}),null)
assert(!ask('getEvidence',{id:'state:hero'},{...p,restricted:true}).source)
assert.throws(()=>ask('getStoryContext',{viewerId:'other'}))
assert.throws(()=>ask('searchReferences',{query:'x',workId:'w2'}))
assert.throws(()=>ask('getStoryContext',{}, {...p,workRevision:3}))
assert.throws(()=>ask('getEvidence',{id:'event:fire'},{...p,blocked:['刷新']}))
globalThis.window={}
const writes=[]
globalThis.fetch=async (_,opts)=>{
  const req=JSON.parse(opts.body)
  if(req.op==='save'){writes.push(req.work);return Response.json({...req.work,revision:2})}
  if(req.op==='list')return Response.json([w])
  if(req.op==='get')return Response.json(w)
  if(req.op==='info')return Response.json(null)
  throw Error('unexpected request')
}
const propose=(approve,scope=p,params={text:'临时创意'})=>runStoryAction({id:'p'},scope,'proposeKnowledge',params,approve,()=>{})
await assert.rejects(propose(undefined))
await assert.rejects(propose(async()=>true,{...p,restricted:true}))
await assert.rejects(propose(async()=>true,p,{text:'跨作品',workId:'w2'}))
assert.deepEqual(await propose(async()=>false),{saved:false})
assert.equal(writes.length,0)
assert.equal((await propose(async()=>true)).status,'draft')
assert.equal(writes.length,1)
assert.equal(writes[0].memories[0].kind,'idea')
assert.equal(writes[0].memories[0].status,'draft')
console.log('PASS 画布七项知识操作、显式因果、绑定隔离、排除与未确认过滤、提案经同意只存草稿')
