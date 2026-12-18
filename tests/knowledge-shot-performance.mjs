import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir,cpus} from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'
import {DatabaseSync} from 'node:sqlite'

const distinct=process.argv.includes('--distinct')
const postgres=process.argv.includes('--postgres')
const samples=distinct?{hybrid:12,rerank:6}:{hybrid:30,rerank:30}
const url=process.env.MESA_KB_TEST_PG_URL
assert.ok(url&&process.env.MESA_KB_EMBED_URL&&process.env.MESA_KB_RERANK_URL,
  'Configure a temporary PostgreSQL test database and local embedding/reranking models')
const target=new URL(url)
assert.ok(['postgres:','postgresql:'].includes(target.protocol)&&!target.search&&!target.hash&&
  ['127.0.0.1','[::1]'].includes(target.hostname)&&/test/i.test(target.pathname))
const space=randomUUID()
const temp=await mkdtemp(path.join(tmpdir(),'mesa-shot-performance-'))
const ms=t=>+(performance.now()-t).toFixed(2)
let cleanup
try{
  const entry=path.join(temp,'app.mjs')
  const {outputFiles}=await build({stdin:{resolveDir:process.cwd(),contents:[
    "export {knowledgeRequest} from './scripts/workspaces/knowledge'",
    "export {buildPacket,formatPacket} from './src/services/knowledge/context'",
    "export {pgTransaction} from './scripts/workspaces/knowledgePg'",
    "export {embedTexts,rerankDocuments,modelInfo,embeddingKey} from './scripts/workspaces/knowledgeModels'",
    "export * from './scripts/workspaces/workspaceAuthorization'",
  ].join('\n')},platform:'node',bundle:true,format:'esm',target:'node22',write:false})
  await writeFile(entry,outputFiles[0].contents)
  const {knowledgeRequest,buildPacket,formatPacket,pgTransaction,embedTexts,rerankDocuments,modelInfo,embeddingKey,
    workspaceAuthorizationSchema,provisionMember,loginWorkspace,setWorkspaceGrant,allowWorkspaceResource}=await import(pathToFileURL(entry))
  const tx=fn=>pgTransaction({space,url},fn)
  cleanup=()=>tx(async db=>{
    const tables=['mesa_access_scope','mesa_access_session','mesa_access_member','mesa_access_workspace']
    if(postgres)tables.push('mesa_outbox','mesa_owner','mesa_record','mesa_passage_vector','mesa_passage','mesa_source','mesa_work')
    for(const table of tables){
      if((await db.query('SELECT to_regclass($1) AS id',[table])).rows[0].id)
        await db.query('DELETE FROM '+table+' WHERE space=$1',[space])
    }
  })
  const workspace=path.join(temp,'workspace')
  const knowledge=path.join(workspace,'_shared','knowledge')
  if(postgres){
    process.env.MESA_KB_PG_URL=url
    await mkdir(knowledge,{recursive:true})
    await writeFile(path.join(knowledge,'postgres.json'),JSON.stringify({space}))
  }
  let stage=performance.now()
  await embedTexts(['合成巡夜预热'])
  const embedWarmupMs=ms(stage)
  stage=performance.now()
  await rerankDocuments('巡夜',['灯塔','街角'])
  const rerankWarmupMs=ms(stage)
  const work=await knowledgeRequest(workspace,{op:'create',title:'单镜上下文隔离压力样本'})
  const call=(op,args)=>knowledgeRequest(workspace,{op,workId:work.id,...args})
  const n=20000,chapter=18500
  const position=id=>({time:id,reveal:id,branch:'主线',chapter:id})
  const phrases=['守灯','夜巡','豆包巡逻','核对徽章','街角']
  const text=Array.from({length:n},(_,i)=>'第'+(i+1)+'章 小巷\n'+
    phrases.map(phrase=>phrase+(distinct?' 样本编号'+(i+1):'')+' '+'.'.repeat(760)).join('\n')).join('\n')
  stage=performance.now()
  const info=await call('import',{text,name:'合成测试.txt',expectedVersion:0})
  assert.equal(info.total,100000)
  const importMs=ms(stage)
  stage=performance.now()
  if(distinct){
    // Measure production adapter scans with 100,000 unique texts and native
    // vector width without using text-model quality scores for this fixture.
    const [vector]=await embedTexts(['豆包巡逻'])
    const bytes=Buffer.from(vector.buffer),model=embeddingKey()
    if(postgres){
      await tx(db=>db.query(`INSERT INTO mesa_passage_vector(space,work,hash,model,vector)
        SELECT space,work,hash,$3,$4 FROM mesa_passage WHERE space=$1 AND work=$2 AND body IS NOT NULL`,
      [space,work.id,model,bytes]))
    }else{
      const db=new DatabaseSync(path.join(knowledge,'series.sqlite'))
      try{
        db.prepare('INSERT INTO vectors(doc,model,vector) SELECT doc,?,? FROM docs WHERE work=?')
          .run(model,bytes,work.id)
      }finally{db.close()}
    }
  }else{
    const indexed=await call('index',{version:1})
    assert.equal(indexed.indexed,100000)
  }
  const coverageStart=performance.now()
  assert.equal((await call('info',{version:1})).indexed,100000)
  const coverageLookupMs=ms(coverageStart)
  const indexMs=ms(stage)
  const project={id:'project-a',shots:[],subjects:[],scenes:[],script:{content:'豆包巡逻。'}}
  const book=await call('save',{expectedVersion:info.version,work:{...work,
    entities:[{id:'dog',kind:'角色',name:'豆包',aliases:[],description:'小狗',time:1,reveal:1}],
    episodes:[{id:'episode-a',projectId:project.id,brief:'巡逻',order:1,title:'街角',fromChapter:1,
      ...position(chapter),eventIds:['v'+chapter]}],
    events:Array.from({length:n},(_,k)=>({id:'v'+(k+1),...position(k+1),title:'巡逻'+(k+1),description:'小巷',entityIds:['dog'],
      source:{version:info.version,chapter:k+1,paragraph:3,hashAtSource:info.chapters[k].hash},
      changes:[{entityId:'dog',key:'位置',value:'巷口'+(k+1)}]}))}})
  const resource={ip:'fixture-ip',work:book.id,branch:'主线',edition:info.version,purpose:'scene',action:'model'}
  const token=await tx(async db=>{
    await db.query(workspaceAuthorizationSchema)
    await db.query("INSERT INTO mesa_access_workspace VALUES($1,'test-org',1)",[space])
    await provisionMember(db,space,'admin','fixture-admin-authorization','admin')
    await provisionMember(db,space,'writer','fixture-writer-authorization','writer')
    const admin=await loginWorkspace(db,space,'admin','fixture-admin-authorization')
    await setWorkspaceGrant(db,space,admin.token,'1','writer',resource,Date.now()+3600000)
    return (await loginWorkspace(db,space,'writer','fixture-writer-authorization')).token
  })
  const sample=async (mode)=>{
    const start=performance.now()
    await tx(db=>allowWorkspaceResource(db,space,token,resource))
    const authMs=ms(start)
    const scope=performance.now()
    const current=await knowledgeRequest(workspace,{op:'get',id:book.id})
    const edition=await call('info',{version:info.version})
    assert.equal(current.revision,book.revision)
    assert.equal(edition.version,info.version)
    const revisionMs=ms(scope)
    const retrieval=performance.now()
    const hits=await call('search',{query:'豆包巡逻',options:{chapter,limit:5,mode,version:info.version}})
    assert.equal(hits.length,5)
    assert.ok(hits.every(h=>h.chapter<=chapter&&!h.reason.includes('不可用')))
    assert.equal(new Set(hits.map(h=>h.chunkId)).size,5)
    if(mode==='rerank')assert.ok(hits.every(h=>h.reason.includes('模型重排')))
    const retrievalMs=ms(retrieval)
    const assembly=performance.now()
    const packet=formatPacket(buildPacket(project,'script',current,{entityIds:['dog']},hits,'巡逻',info.version,edition))
    const packetMs=ms(assembly)
    assert.match(packet,/巷口18500/)
    assert.doesNotMatch(packet,/巷口18501|巷口20000/)
    return {authMs,revisionMs,retrievalMs,packetMs,totalMs:ms(start)}
  }
  const passes={}
  for(const mode of ['hybrid','rerank']){
    const cold=await sample(mode)
    const warm=[]
    for(let i=0;i<samples[mode];i++)warm.push(await sample(mode))
    const latencies=warm.map(row=>row.totalMs).sort((a,b)=>a-b)
    const percentile=fraction=>latencies[Math.ceil(latencies.length*fraction)-1]
    passes[mode]={cold,warm,p50Ms:percentile(.5),p95Ms:percentile(.95)}
    console.error(mode,warm.length+'/'+samples[mode],JSON.stringify({p50Ms:percentile(.5),p95Ms:percentile(.95)}))
  }
  console.log(JSON.stringify({events:n,passages:info.total,uniqueBodies:distinct?info.total:phrases.length,concurrency:1,warmRepeats:samples,
    knowledgeStore:postgres?'PostgreSQL':'SQLite',authorizationStore:'PostgreSQL',
    vectorIndex:distinct?'uniform full-width fixture vectors':'local Qwen embeddings',
    models:modelInfo(),cpu:cpus()[0]?.model,node:process.version,importMs,indexMs,coverageLookupMs,embedWarmupMs,rerankWarmupMs,
    runnerMaxRssKiB:process.resourceUsage().maxRSS,paidCalls:0,scopeLeaks:0,passes},null,2))
}finally{
  if(cleanup)await cleanup()
  await rm(temp,{recursive:true,force:true})
}
