/** Opt-in integration only. Use separate loopback services and a disposable PostgreSQL database. */
import assert from 'node:assert/strict'
import {randomUUID,createHash} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'

const {MESA_KB_TEST_PG_URL:url,MESA_KB_TEST_GRAPH_URL:graphUrl,MESA_KB_TEST_VECTOR_URL:vectorUrl}=process.env
if(!url||!graphUrl||!vectorUrl||!process.env.MESA_KB_EMBED_URL){
  console.log('SKIP 需要隔离的本机 PG、Neo4j、Qdrant 和嵌入服务')
  process.exit(0)
}
for(const raw of [url,graphUrl,vectorUrl]){
  const u=new URL(raw)
  assert(['127.0.0.1','[::1]'].includes(u.hostname)&&!u.search&&!u.hash)
  if(raw!==url)assert(u.pathname==='/'&&!u.username&&!u.password&&u.protocol==='http:')
  else assert(u.protocol==='postgresql:'||u.protocol==='postgres:')
}
const tmp=await mkdtemp(path.join(tmpdir(),'mesa-linked-services-'))
try{
  const entry=path.join(tmp,'integration.mjs')
  await build({stdin:{contents:['knowledgePg','knowledgeProjection','knowledgeModels'].map(n=>"export * from './scripts/workspaces/"+n+"'").join('\n'),
    resolveDir:process.cwd()},bundle:true,platform:'node',format:'esm',target:'node22',outfile:entry})
  const {pgRequest,pgTransaction,authorCandidates,projectRevision,embedTexts,embeddingKey,modelInfo}=await import(pathToFileURL(entry))
  const space=randomUUID(),cfg={space,url}
  process.env.MESA_KB_NEO4J_URL=graphUrl
  process.env.MESA_KB_QDRANT_URL=vectorUrl
  process.env.MESA_KB_NEO4J_AUTH=''
  process.env.MESA_KB_QDRANT_KEY=''
  const options={graphUrl,graphAuth:'',vectorUrl,model:embeddingKey(),embed:async texts=>(await embedTexts(texts)).map(v=>Array.from(v))}
  const project=(o={})=>pgTransaction(cfg,db=>projectRevision(db,space,{...options,...o}))
  const call=(op,args={})=>pgRequest(cfg,{op,expectedVersion:0,...args})
  let w=await call('create',{title:'独立索引测试'})
  const scope=createHash('sha256').update(JSON.stringify([space,w.id])).digest('hex')
  const save=async fields=>{w=await call('save',{work:{...w,...fields}})}
  const candidates=()=>pgTransaction(cfg,db=>authorCandidates(db,space,w.id,'小渡船',options))
  async function graph(){
    const r=await fetch(graphUrl+'/db/neo4j/tx/commit',{method:'POST',redirect:'error',headers:{'content-type':'application/json'},
      body:JSON.stringify({statements:[{statement:'MATCH (n:MesaAuthorV1 {scope:$scope}) OPTIONAL MATCH (n)-[r:MESA_LINK]->() RETURN count(distinct n),count(r),collect(distinct n.text)',parameters:{scope}}]})})
    const body=await r.json()
    assert.deepEqual(body.errors,[])
    return body.results[0].data[0].row
  }
  const person={id:'ship',name:'小渡船',aliases:[],description:'不会索引的私人草稿',kind:'道具',time:1,reveal:1}
  const event={id:'e',title:'渡河',description:'',entityIds:['ship'],branch:'主线',changes:[],time:1,reveal:1}
  await save({entities:[person],events:[event,{...event,id:'private',knownBy:['captain'],title:'隐匿计划'}]})
  await assert.rejects(project({graphUrl:'http://127.0.0.1:1'}),/连接失败/)
  await assert.rejects(project({vectorUrl:'http://127.0.0.1:1'}),/连接失败/)
  assert.deepEqual(await candidates(),[])
  assert(await project())
  assert.equal(await project(),false)
  const [nodes,edges,values]=await graph()
  assert.deepEqual([nodes,edges],[2,1])
  assert.deepEqual(values.sort(),['小渡船','渡河'].sort())
  assert.deepEqual((await candidates()).sort(),['entity:ship','event:e'])
  const discover=()=>call('graph',{workId:w.id,revision:w.revision,query:{query:'小渡船',related:true}})
  const expanded=await discover()
  assert.match(expanded.indexHint,/已核对/)
  assert(!JSON.stringify(expanded.related).includes('私人草稿'))
  const near=await call('graph',{workId:w.id,revision:w.revision,query:{query:'河边小舟',related:true}})
  assert(near.related.some(r=>r.node.id==='ship'))
  assert(!near.related.some(r=>r.node.id==='private'))
  process.env.MESA_KB_NEO4J_URL='http://127.0.0.1:1'
  assert.match((await discover()).indexHint,/暂不可用/)
  process.env.MESA_KB_NEO4J_URL=graphUrl
  console.log('PASS Neo4j 实际节点与边、两跳与断连回退、Qdrant 召回、真实嵌入、图与向量断连重放、私有事件过滤',modelInfo().embedding)
  await save({events:[],entities:[{...person,id:'boat2',name:'返航'}]})
  assert.deepEqual(await candidates(),[])
  assert.match((await discover()).indexHint,/尚未就绪/)
  await assert.rejects(project({vectorUrl:'http://127.0.0.1:1'}),/连接失败/)
  assert.deepEqual(await candidates(),[])
  assert(await project())
  assert.deepEqual(await candidates(),['entity:boat2'])
  assert.deepEqual(await graph(),[1,0,['返航']])
  const bin=await call('recycle',{workId:w.id,revision:w.revision,kind:'work',confirmation:w.title})
  assert.deepEqual(await candidates(),[])
  assert(await project())
  assert.deepEqual(await graph(),[0,0,[]])
  w=await call('restore',{trashId:bin.id})
  assert(await project())
  assert.deepEqual(await candidates(),['entity:boat2'])
  const removed=await call('recycle',{workId:w.id,revision:w.revision,kind:'work',confirmation:w.title})
  await call('purge',{trashId:removed.id,confirmation:w.title})
  assert(await project())
  assert.deepEqual(await graph(),[0,0,[]])
  assert.deepEqual(await candidates(),[])
  console.log('PASS 未同步与旧候选失效、失败重试、删除与恢复、再次清理')
}finally{await rm(tmp,{recursive:true,force:true})}
