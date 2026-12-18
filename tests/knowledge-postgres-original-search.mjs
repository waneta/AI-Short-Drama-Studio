import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'

const url=process.env.MESA_KB_TEST_PG_URL
assert.ok(url)
const target=new URL(url)
assert.ok(['postgres:','postgresql:'].includes(target.protocol)&&!target.search&&!target.hash&&
  ['127.0.0.1','[::1]'].includes(target.hostname)&&/test/i.test(target.pathname))
process.env.MESA_KB_PG_URL=url
process.env.MESA_KB_EMBED_URL='http://127.0.0.1:38652/v1/embeddings'
process.env.MESA_KB_RERANK_URL='http://127.0.0.1:38652/rerank'
process.env.MESA_KB_EMBED_REVISION='fixture-model-A'
const temp=await mkdtemp(path.join(tmpdir(),'mesa-pg-source-search-'))
const space=randomUUID()
let cleanup
const actual=globalThis.fetch
const calls=[]
let failure=''
try{
  const entry=path.join(temp,'engine.mjs')
  await build({stdin:{resolveDir:process.cwd(),contents:[
    "export {knowledgeRequest} from './scripts/workspaces/knowledge'",
    "export {pgTransaction} from './scripts/workspaces/knowledgePg'",
    "export {enqueueProjectionRebuild} from './scripts/workspaces/knowledgeProjection'",
  ].join('\n')},platform:'node',bundle:true,format:'esm',target:'node22',outfile:entry})
  const {knowledgeRequest,pgTransaction,enqueueProjectionRebuild}=await import(pathToFileURL(entry))
  cleanup=()=>pgTransaction({url,space},async db=>{
    for(const table of ['mesa_outbox','mesa_owner','mesa_record','mesa_passage_vector','mesa_passage','mesa_source','mesa_trash','mesa_work'])
      await db.query('DELETE FROM '+table+' WHERE space=$1',[space])
  })
  globalThis.fetch=async (raw,opts)=>{
    const addr=new URL(raw)
    assert.equal(addr.hostname,'127.0.0.1')
    const body=JSON.parse(opts.body)
    calls.push({path:addr.pathname,...body})
    if(failure===addr.pathname)throw Error('The fixture model is offline')
    if(addr.pathname==='/rerank')return Response.json({results:body.documents.map((_,i)=>({index:i,relevance_score:i}))})
    return Response.json({data:body.input.map((text,index)=>({index,embedding:text.includes('灯塔')?[1,0,0]:[.4,1,0]}))})
  }
  const folder=path.join(temp,'_shared','knowledge')
  await mkdir(folder,{recursive:true})
  await writeFile(path.join(folder,'postgres.json'),JSON.stringify({space}))
  const run=(op,args={})=>knowledgeRequest(temp,{op,...args})
  let work=await run('create',{title:'同名样本'})
  const neighbor=await run('create',{title:'同名样本'})
  const call=(op,args={})=>run(op,{workId:work.id,...args})
  const original='第一章\n越界起点私密灯塔。\n允许查看的灯塔。\n第二章\n公开灯塔。\n越界终点隐藏灯塔。\n第三章\n未来灯塔。'
  let book=await call('import',{expectedVersion:0,text:original,name:'sample.txt'})
  await run('import',{workId:neighbor.id,expectedVersion:0,text:'第一章\n其他作品专属灯塔。',name:'other.txt'})
  assert.equal((await call('info')).indexed,0)
  assert.equal((await call('index',{version:1})).indexed,book.total)
  assert.equal((await call('info',{version:1})).indexed,book.total)
  assert.equal((await run('index',{workId:neighbor.id,version:1})).indexed,1)
  const search=(mode,scope={})=>call('search',{query:'灯塔',options:{version:1,mode,fromChapter:1,fromParagraph:2,chapter:2,paragraph:1,limit:5,...scope}})
  calls.length=0
  const text=await search('text')
  assert.deepEqual(text.map(row=>row.chapter),[1,2])
  assert.deepEqual(calls,[])
  const rerank=await search('rerank')
  assert.deepEqual(rerank.map(row=>row.chapter),[2,1])
  assert.ok(rerank.every(row=>row.reason.includes('模型重排')))
  const candidates=calls.find(c=>c.path==='/rerank').documents
  assert.deepEqual(candidates,['允许查看的灯塔。','公开灯塔。'])
  assert.ok(candidates.every(text=>!/越界|其他作品|未来/.test(text)))
  calls.length=0
  const hybrid=await search('hybrid',{fromParagraph:1,chapter:3,paragraph:3})
  assert.ok(hybrid.some(row=>row.reason.includes('语义相似')))
  assert.ok(!hybrid.some(row=>row.text.includes('其他作品')))
  assert.ok(calls.some(c=>c.path==='/v1/embeddings'&&c.input.length===1))
  failure='/rerank'
  assert.ok((await search('rerank')).every(row=>row.reason.includes('重排不可用')))
  failure='/v1/embeddings'
  assert.ok((await search('hybrid',{fromParagraph:1,chapter:3,paragraph:3})).every(row=>row.reason.includes('向量不可用')))
  failure=''
  const v2=await call('import',{expectedVersion:1,text:original.replace('未来灯塔','回港灯塔'),name:'sample.txt'})
  assert.equal(v2.version,2)
  assert.equal((await run('get',{id:work.id})).revision,work.revision)
  assert.equal((await call('info',{version:2})).indexed,v2.total-1)
  const notified=await pgTransaction({url,space},async db=>(await db.query(
    'SELECT edition FROM mesa_outbox WHERE space=$1 AND work=$2 ORDER BY seq DESC LIMIT 1',[space,work.id])).rows[0])
  assert.equal(notified.edition,2)
  process.env.MESA_KB_EMBED_REVISION='fixture-model-B'
  assert.equal((await call('info',{version:2})).indexed,0)
  assert.equal((await call('index',{version:2})).indexed,v2.total)
  work=await run('get',{id:work.id})
  const recycled=await call('recycle',{revision:work.revision,expectedVersion:2,kind:'source',confirmation:work.title})
  assert.equal(await call('info'),null)
  assert.deepEqual(await search('hybrid'),[])
  await run('restore',{trashId:recycled.id})
  assert.equal((await call('info',{version:2})).indexed,v2.total)
  assert.equal(await call('original',{version:1}),original)
  const removed=await run('create',{title:'待删除的投影'})
  await run('recycle',{workId:removed.id,revision:removed.revision,expectedVersion:0,kind:'work',confirmation:removed.title})
  const tx=fn=>pgTransaction({url,space},fn)
  await tx(db=>db.query('UPDATE mesa_outbox SET processed_at=now() WHERE space=$1',[space]))
  const rebuilt=await Promise.all([tx(db=>enqueueProjectionRebuild(db,space)),tx(db=>enqueueProjectionRebuild(db,space))])
  assert.deepEqual(rebuilt.sort(),[0,3])
  const pending=await tx(async db=>(await db.query('SELECT work,revision,edition FROM mesa_outbox WHERE space=$1 AND processed_at IS NULL',[space])).rows)
  assert.ok(pending.some(row=>row.work===work.id&&row.edition===2))
  assert.ok(pending.some(row=>row.work===removed.id&&row.edition===0))
  assert.equal(await tx(db=>enqueueProjectionRebuild(db,space)),0)
  console.log(JSON.stringify({status:'success',exactAndRerankPositionChecks:2,outboundScopeLeaked:0,
    sameTitleIsolated:true,indexedEditions:[1,2],providerFailureFallback:true,modelRotation:true,recycleRestore:true,rebuildQueued:3,repeatRebuildQueued:0,retainedTombstone:true}))
}finally{
  globalThis.fetch=actual
  if(cleanup)await cleanup()
  await rm(temp,{recursive:true,force:true})
}
