import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {build} from 'esbuild'

const url=process.env.MESA_KB_TEST_PG_URL
if(url){
  const target=new URL(url)
  assert.ok(['postgres:','postgresql:'].includes(target.protocol)&&!target.search&&!target.hash&&
    ['127.0.0.1','[::1]'].includes(target.hostname)&&/test/i.test(target.pathname))
}
const temp=await mkdtemp(path.join(tmpdir(),'mesa-vector-reuse-')),entry=path.join(temp,'engine.mjs')
const oldFetch=globalThis.fetch
const requests=[]
try{
  await build({stdin:{resolveDir:process.cwd(),contents:[
    "export {knowledgeRequest} from './scripts/workspaces/knowledge'",
    "export {pgTransaction} from './scripts/workspaces/knowledgePg'",
    "export {pgSource} from './scripts/workspaces/knowledgePgSource'",
    "export {searchSource} from './scripts/workspaces/knowledgeSearch'",
    "export {rerankDocuments} from './scripts/workspaces/knowledgeModels'",
  ].join('\n')},bundle:true,platform:'node',format:'esm',target:'node22',outfile:entry})
  const {knowledgeRequest,pgTransaction,pgSource,searchSource,rerankDocuments}=await import(pathToFileURL(entry))
  process.env.MESA_KB_EMBED_URL='http://127.0.0.1:5195'
  process.env.MESA_KB_RERANK_URL='http://127.0.0.1:5196'
  globalThis.fetch=async (address,request)=>{
    const {port}=new URL(address),body=JSON.parse(request.body)
    if(port==='5195')return Response.json({data:body.input.map((_value,index)=>({embedding:[1,0],index}))})
    assert.equal(port,'5196')
    requests.push(body.documents)
    return Response.json({results:body.documents.map((_value,index)=>({index,relevance_score:1/(1+index)}))})
  }
  const draft=['合成甲','合成乙','合成甲']
  process.env.MESA_KB_RERANK_MODEL='Qwen3-Reranker-0.6B'
  const trace={}
  assert.deepEqual(await rerankDocuments('测试',draft,trace),[1,.5,1])
  assert.deepEqual(requests.at(-1),draft.slice(0,2))
  assert.equal(trace.rerankInputCount,2)
  process.env.MESA_KB_RERANK_MODEL='custom-list-provider'
  assert.deepEqual(await rerankDocuments('测试',draft),[1,.5,1/3])
  assert.deepEqual(requests.at(-1),draft)
  process.env.MESA_KB_RERANK_MODEL='Qwen3-Reranker-0.6B'
  const workspace=path.join(temp,'workspace')
  const folder=path.join(workspace,'_shared','knowledge')
  const space='fixture-'+randomUUID()
  if(url){
    process.env.MESA_KB_PG_URL=url
    await mkdir(folder,{recursive:true})
    await writeFile(path.join(folder,'postgres.json'),JSON.stringify({space}))
  }
  const run=(op,args={})=>knowledgeRequest(workspace,{op,...args})
  const work=await run('create',{title:'向量候选回归'})
  const sentinel='中文正文共同段落。'
  const n=1125,repeats=45
  const text=Array.from({length:n},(_,i)=>
    '第'+(i+1)+'章\n'+(i<repeats?sentinel:'合成正文编号'+(i+1)+'。')).join('\n')
  const info=await run('import',{workId:work.id,expectedVersion:0,text,name:'fixture.txt'})
  assert.equal(info.total,n)
  for(let i=0;i<Math.ceil(n/32)+1;i++)
    if((await run('index',{workId:work.id,version:1})).indexed===n)break
  assert.equal((await run('info',{workId:work.id})).indexed,n)
  const tx=fn=>pgTransaction({space,url},fn)
  const db=url?null:new DatabaseSync(path.join(folder,'series.sqlite'),{readOnly:true})
  const search=(options={},trace={})=>{
    const range={chapter:n,mode:'hybrid',limit:50,version:1,...options}
    return url?tx(client=>pgSource(client,space,work.id,{op:'search',query:'zz_query_fixture',options:range},trace)):
      searchSource(db,work.id,1,'zz_query_fixture',range,trace)
  }
  try{
    const fullTrace={}
    const hits=await search({},fullTrace)
    assert.deepEqual(hits.map(hit=>hit.chapter),Array.from({length:50},(_,i)=>i+1))
    assert.equal(fullTrace.vectorComparisons,n-repeats+1)
    assert.equal(hits.filter(hit=>hit.text===sentinel).length,repeats)
    const restricted=await search({fromChapter:12,chapter:49,limit:12})
    assert.deepEqual(restricted.map(hit=>hit.chapter),Array.from({length:12},(_,i)=>i+12))
    const rerank={}
    await search({mode:'rerank',chapter:40,limit:5},rerank)
    assert.equal(rerank.rerankInputCount,1)
    if(url){
      const only=(await tx(db=>db.query(`SELECT hash,chapter FROM mesa_passage
        WHERE space=$1 AND work=$2 AND hash<>(SELECT hash FROM mesa_passage WHERE space=$1 AND work=$2 AND seq=0)
        ORDER BY hash DESC LIMIT 1`,[space,work.id]))).rows[0]
      await tx(db=>db.query('DELETE FROM mesa_passage_vector WHERE space=$1 AND work=$2 AND hash<>$3',[space,work.id,only.hash]))
      const sparse={}
      assert.deepEqual((await search({},sparse)).map(hit=>hit.chapter),[only.chapter])
      assert.equal(sparse.vectorComparisons,1)
    }
    console.log(JSON.stringify({status:'success',backend:url?'PostgreSQL':'SQLite',passages:n,
      vectorComparisons:fullTrace.vectorComparisons,orderedOccurrences:repeats,rerankerRepeatedInputs:1,
      customProviderKeptBatch:true,sparsePastFirstPage:!!url,leaks:0}))
  }finally{db?.close()}
}finally{
  globalThis.fetch=oldFetch
  await rm(temp,{recursive:true,force:true})
}
