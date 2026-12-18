import assert from 'node:assert/strict'
import {build} from 'esbuild'

// No database, model service or network access. Exercise the worker across
// its real SQL/HTTP boundaries and replace only the two PG snapshot readers.
const {outputFiles}=await build({entryPoints:['scripts/workspaces/knowledgeProjection.ts'],bundle:true,
  format:'esm',write:false,platform:'node',target:'node22',plugins:[{name:'pg-snapshot',setup(b){
    b.onResolve({filter:/^\.\/knowledgePg(Source)?$/},a=>({path:a.path,namespace:'stub'}))
    b.onLoad({filter:/.*/,namespace:'stub'},()=>({contents:
      'export const readCurrent=(db,s,w)=>db.read(s,w),pgSourceInfo=(db,s,w)=>db.info(s,w)'}))
  }}]})
const {projectRevision,authorCandidates}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'))
const info={version:3,chapters:[{number:1,hash:'new',unchangedSince:3}]}
const master={space:'private-space',work:'w',seq:'104',revision:7,edition:3,processed_at:null}
const event={id:'e',title:'深夜巡逻',description:'绝不输出原文',time:1,branch:'主线',entityIds:['dog'],changes:[]}
const memory={id:'m',kind:'rule',version:2,branch:'主线',text:'戴蓝色徽章',entityId:'dog',status:'confirmed',evidence:'绝不输出作者证据'}
const work={
  id:'w',revision:7,title:'绝不输出作品标题',style:'绝不输出偏好设置',analysis:{secret:'绝不输出章摘要'},
  entities:[{id:'dog',kind:'角色',name:'豆包',aliases:['绝不输出隐藏别名'],description:'绝不输出其身世'},
    {id:'h',name:'小屋'},{id:'old',name:'绝不输出旧版',source:{version:2,chapter:1}},
    {id:'draft',name:'绝不输出草稿',inferred:true},{id:'r',name:'绝不输出驳回',rejected:true}],
  events:[event,{...event,id:'cause',title:'送信',time:2,causeIds:['e','private']},
    {...event,id:'private',title:'绝不输出限知',knownBy:['dog']},
    {...event,id:'forked',title:'绝不输出未合并事件',branch:'F'},
    {...event,id:'privateChange',title:'绝不输出私人变化',changes:[{knownBy:['dog']}]},
    {...event,id:'bad',title:'绝不输出关联失效',entityIds:['old']}],
  relations:[{id:'r',from:'dog',to:'h',label:'住在'},{id:'q',from:'dog',to:'old',label:'绝不输出失效关系'}],
  memories:[memory,{...memory,id:'y',text:'绝不输出停用'},{...memory,id:'y',version:3,status:'archived'},
    {...memory,id:'z',text:'绝不输出试验',branch:'B'},{...memory,id:'pitch',text:'绝不输出创意',kind:'idea'},
    {...memory,id:'key',text:'API_KEY=绝不输出密钥'}],
  memoryBranches:[{name:'B'}],eventBranches:[{name:'F'}],beliefs:[{value:'绝不输出角色认知',evidence:'绝不输出线索'}]
}
let current=work,head={...master},claimed={...master},lock=true,ack=0,error='',raced=false
const db={
  read(s,w){assert.deepEqual([s,w],[master.space,master.work]);return current},
  info(){return info},
  async query(sql,params){
    if(sql.includes('SKIP LOCKED')){
      assert.match(sql,/processed_at IS NULL/)
      assert.match(sql,/NOT EXISTS/)
      assert.deepEqual(params,[master.space])
      return {rows:claimed?[claimed]:[]}
    }
    if(sql.includes('pg_try_advisory_xact_lock'))return {rows:[{acquired:lock}]}
    if(sql.startsWith('SELECT seq,')){
      assert.deepEqual(params,[master.space,master.work])
      return {rows:[head]}
    }
    assert.match(sql,/UPDATE mesa_outbox .*seq<=\$3/)
    assert.deepEqual(params,[master.space,master.work,Number(claimed.seq)])
    ack++
    return {rows:[]}
  }
}
const batches=[],calls=[]
const other='mesa_author_v1_'+'0'.repeat(24)
const collections=new Set(['other_application',other])
const options={graphUrl:'http://localhost:7474',graphAuth:'test:fakepass',vectorUrl:'http://127.0.0.1:6333',
  vectorKey:'fakeVectorKey',model:'local-a',embed:async texts=>{batches.push(texts);return texts.map(()=>[1,0])}}
const run=patch=>projectRevision(db,master.space,{...options,...patch})
const search=()=>authorCandidates(db,master.space,master.work,'徽章',options)
let response=[]
const real=globalThis.fetch
globalThis.fetch=async(url,init)=>{
  const u=new URL(url)
  const payload=init.body&&JSON.parse(init.body)
  calls.push({path:u.pathname,method:init.method,body:payload})
  assert.equal(u.hostname,'127.0.0.1')
  assert.equal(init.redirect,'error')
  assert.ok(init.signal)
  if(u.port==='7474'){
    assert.equal(u.pathname,'/db/neo4j/tx/commit')
    assert.equal(init.headers.authorization,'Basic '+Buffer.from('test:fakepass').toString('base64'))
    assert.equal(init.headers['api-key'],undefined)
    if(error==='graph')return Response.json({errors:[{message:'private SQL detail'}],results:[]})
    return Response.json({errors:[],results:payload.statements.map(()=>({}))})
  }
  assert.equal(u.port,'6333')
  assert.equal(init.headers.authorization,undefined)
  assert.equal(init.headers['api-key'],'fakeVectorKey')
  const ok=result=>Response.json({status:'ok',result})
  if(u.pathname==='/collections')return ok({collections:[...collections].map(name=>({name}))})
  assert.match(u.pathname,/^\/collections\/mesa_author_v1_[a-f0-9]{24}/)
  if(u.pathname.endsWith('/points/search')){
    if(raced)head={...head,seq:'105'}
    return ok(response)
  }
  if(!u.pathname.includes('/points')){
    assert.equal(init.method,'PUT')
    assert.deepEqual(payload.vectors,{size:2,distance:'Cosine'})
    collections.add(u.pathname.split('/')[2])
    return ok(true)
  }
  assert.equal(u.search,'?wait=true')
  if(error==='vector')return ok({status:'acknowledged'})
  return ok({status:'completed'})
}
try{
  claimed=null
  assert.equal(await run(),false)
  claimed={...master};lock=false
  assert.equal(await run(),false)
  lock=true
  assert.equal(ack,0)
  for(const graphUrl of ['https://example.com','http://127.0.0.1.example.com','http://fixture@localhost','http://localhost/?x=1','http://localhost/path'])
    await assert.rejects(()=>run({graphUrl}),/本机/)
  await assert.rejects(()=>run({vectorUrl:'http://10.1.1.1:6333'}),/本机/)
  assert.equal(calls.length,0)
  head={...master,seq:'105'}
  assert.equal(await run(),true)
  head={...master};current={...work,revision:8}
  await run()
  current=work
  assert.equal(ack,2)
  assert.equal(calls.length,0)
  error='graph'
  await assert.rejects(run,/Neo4j/)
  error='vector'
  await assert.rejects(run,/Qdrant/)
  error=''
  await assert.rejects(()=>run({embed:async()=>[]}),/向量/)
  assert.equal(ack,2)
  assert.equal(await run(),true)
  assert.equal(ack,3)
  assert.doesNotMatch(JSON.stringify([calls,batches]),/绝不输出|private-space|fakepass|fakeVectorKey|other_application/)
  const writes=()=>calls.filter(c=>c.path.endsWith('/points')&&c.method==='PUT')
  const first=writes().at(-1).body.points
  assert.deepEqual(first.map(p=>p.payload.id),['entity:dog','entity:h','event:e','event:cause','relation:r','memory:m'])
  assert.ok(first.every(p=>/^[a-f0-9]{32}$/.test(p.id)&&!p.payload.text))
  const graph=calls.find(c=>c.body?.statements?.length===4).body.statements
  assert.match(graph[1].statement,/DETACH DELETE/)
  assert.ok(graph[3].parameters.edges.some(e=>e.from==='event:e'&&e.to==='event:cause'&&e.label==='导致'))
  assert.ok(graph[3].parameters.edges.some(e=>e.from==='memory:m'&&e.to==='entity:dog'))
  assert.equal(graph[2].parameters.nodes.at(-1).version,2)
  const deletes=()=>calls.filter(c=>c.path.endsWith('/points/delete'))
  assert.ok(deletes().some(c=>c.body.filter.must[1].range.lt===104))
  assert.ok(deletes().some(c=>c.path.includes(other)&&c.body.filter.must[1].range.lte===104))
  assert.ok(deletes().every(c=>c.body.filter.must[0].match.value===first[0].payload.scope))
  await run()
  assert.deepEqual(writes().at(-1).body.points,first)
  assert.deepEqual(await search(),[])
  head={...head,processed_at:'now'}
  const hit=first[0].payload
  response=[hit,hit,{...hit,id:'event:private'},{...hit,id:'entity:h',scope:'forged'},
    {...hit,id:'event:e',edition:2},{...hit,id:'memory:m',revision:6}].map(payload=>({payload}))
  assert.deepEqual(await search(),['entity:dog'])
  raced=true
  assert.deepEqual(await search(),[])
  current=undefined
  claimed=head={...master,seq:'106',revision:8,edition:0}
  const before=writes().length
  await run()
  assert.equal(writes().length,before)
  assert.deepEqual(calls.findLast(c=>c.body?.statements?.length===4).body.statements[2].parameters.nodes,[])
  assert.ok(deletes().slice(-2).every(c=>c.body.filter.must[1].range.lte===106))
  assert.equal(ack,5)
  console.log('PASS PG 并发领取和过期跳过、Neo4j 原子替换、Qdrant 重试幂等、跨模型清理、删除撤销、作者检索版本隔离与本机限制')
}finally{globalThis.fetch=real}
