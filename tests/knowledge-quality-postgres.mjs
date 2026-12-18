import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {mkdir,mkdtemp,readFile,readdir,rename,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {build} from 'esbuild'
import {cases,source,suites} from './fixtures/knowledge-quality-data.mjs'

const [output,modelRoot]=process.argv.slice(2)
const url=process.env.MESA_KB_TEST_PG_URL
assert.ok(output&&modelRoot&&url&&process.env.MESA_KB_EMBED_URL&&process.env.MESA_KB_RERANK_URL,
  'Pass an output directory and model root, and configure a disposable PostgreSQL test database and local models')
const target=new URL(url)
assert.ok(['postgres:','postgresql:'].includes(target.protocol)&&['127.0.0.1','[::1]'].includes(target.hostname)&&
  !target.search&&!target.hash&&/test/.test(target.pathname))
process.env.MESA_KB_PG_URL=url
const hash=value=>createHash('sha256').update(value).digest('hex')
const ms=start=>+(performance.now()-start).toFixed(2)
const modelNames=[process.env.MESA_KB_EMBED_MODEL||'Qwen3-Embedding-0.6B',process.env.MESA_KB_RERANK_MODEL||'Qwen3-Reranker-0.6B']
const modelFiles={}
for(const name of modelNames){
  assert.match(name,/^[\w.-]+$/)
  const dir=path.join(modelRoot,name),files={}
  for(const file of (await readdir(dir)).filter(n=>/\.(json|safetensors)$/.test(n)).sort()){
    const sha=createHash('sha256')
    for await(const bytes of createReadStream(path.join(dir,file)))sha.update(bytes)
    files[file]=sha.digest('hex')
  }
  assert.ok(Object.keys(files).some(name=>name.endsWith('.safetensors')))
  modelFiles[name]=files
}
const temp=await mkdtemp(path.join(tmpdir(),'mesa-pg-quality-engine-'))
const baseline='第一章 另一个世界\n星港快递员岚川的飞船叫蓝羽号，从春海空港启航。海盐学校的第三任校长是郑芒。码头警犬的编号是三十一。'
const text=source.map((p,i)=>'第'+(i+1)+'章\n'+p).join('\n')
try{
  const entry=path.join(temp,'app.mjs')
  const {outputFiles}=await build({stdin:{resolveDir:process.cwd(),contents:[
    "export {knowledgeRequest} from './scripts/workspaces/knowledge'",
    "export {pgTransaction} from './scripts/workspaces/knowledgePg'",
    "export {pgSource} from './scripts/workspaces/knowledgePgSource'",
    "export {embedTexts,rerankDocuments} from './scripts/workspaces/knowledgeModels'",
    "export {evidenceLevel,evidenceSummary} from './src/services/knowledge/evidence'",
  ].join('\n')},platform:'node',bundle:true,format:'esm',target:'node22',write:false})
  await writeFile(entry,outputFiles[0].contents)
  const {knowledgeRequest,pgTransaction,pgSource,embedTexts,rerankDocuments,evidenceLevel,evidenceSummary}=
    await import(pathToFileURL(entry))
  const inputs={dataset:'雾桥邮局 v1',questionsHash:hash(JSON.stringify(cases)),sourceHash:hash(text),
    otherSourceHash:hash(baseline),engine:hash(outputFiles[0].contents),harness:hash(await readFile(fileURLToPath(import.meta.url))),
    models:modelFiles,target:hash(target.origin+target.pathname),node:process.version,
    embedRevision:process.env.MESA_KB_EMBED_REVISION||'',rerankRevision:process.env.MESA_KB_RERANK_REVISION||'',
    endpointFingerprint:hash(JSON.stringify([process.env.MESA_KB_EMBED_URL,process.env.MESA_KB_RERANK_URL])),
    runtime:process.env.MESA_QUALITY_RUNTIME||'unspecified'}
  const stamp=hash(JSON.stringify(inputs))
  const reportDir=path.resolve(output,stamp),rowsDir=path.join(reportDir,'rows')
  const workspace=path.join(reportDir,'workspace'),knowledge=path.join(workspace,'_shared','knowledge')
  await mkdir(rowsDir,{recursive:true,mode:0o700})
  await mkdir(knowledge,{recursive:true,mode:0o700})
  const read=async file=>{
    try{return JSON.parse(await readFile(file,'utf8'))}catch(e){if(e.code!=='ENOENT')throw e}
  }
  const put=async (file,value)=>{
    const stage=file+'.'+process.pid+'.tmp'
    await writeFile(stage,JSON.stringify(value,null,2)+'\n',{mode:0o600})
    await rename(stage,file)
  }
  const marker=path.join(knowledge,'postgres.json')
  const existing=await read(marker)
  const space=existing?.space||randomUUID()
  if(!existing)await put(marker,{space})
  const run=(op,args={})=>knowledgeRequest(workspace,{op,...args})
  let fixture=await read(path.join(reportDir,'sample.json'))
  if(!fixture){
    const work=await run('create',{title:'雾桥邮局'})
    const other=await run('create',{title:'雾桥邮局'})
    const book=await run('import',{workId:work.id,expectedVersion:0,name:'样本',text})
    const control=await run('import',{workId:other.id,expectedVersion:0,name:'同名干扰',text:baseline})
    fixture={work:work.id,other:other.id,book,control}
    await put(path.join(reportDir,'sample.json'),fixture)
  }
  const {work,other,book,control}=fixture
  assert.equal(book.hash,inputs.sourceHash)
  assert.equal(book.total,60)
  assert.equal(control.hash,inputs.otherSourceHash)
  const warmup={}
  let start=performance.now()
  await embedTexts(['嵌入预热'])
  warmup.embeddingMs=ms(start)
  start=performance.now()
  await rerankDocuments('重排',['第一条','第二条'])
  warmup.rerankMs=ms(start)
  const numberOf=(workId,version)=>run('info',{workId,version})
  start=performance.now()
  for(const [workId,expected] of [[work,book],[other,control]]){
    let before=(await numberOf(workId,expected.version)).indexed
    while(before<expected.total){
      const progress=await run('index',{workId,version:expected.version})
      assert.ok(progress.indexed>before,'PG index batch made no progress')
      before=progress.indexed
    }
  }
  const indexMs=ms(start)
  const tx=fn=>pgTransaction({url,space},fn)
  const indexFingerprint=await tx(async db=>{
    const sha=createHash('sha256')
    const {rows}=await db.query("SELECT work,hash,model,vector FROM mesa_passage_vector WHERE space=$1 ORDER BY work,hash,model",[space])
    for(const row of rows)sha.update(JSON.stringify([row.work,row.hash,row.model,row.vector.length])).update(row.vector)
    return sha.digest('hex')
  })
  const refs=new Map()
  for(let chapter=1;chapter<=source.length;chapter++){
    const chunks=await run('chapter',{workId:work,chapter,version:book.version})
    assert.equal(chunks.length,1)
    assert.equal(chunks[0].text,source[chapter-1])
    refs.set(chapter,chunks[0].chunkId)
  }
  const report={inputs,stamp,indexFingerprint,warmup,indexMs,scopeViolations:0,result:{}}
  function tally(rows){
    const values=rows.map(row=>row.elapsedMs).sort((a,b)=>a-b),answerable=rows.filter(row=>row.required.length)
    const ok=answerable.filter(row=>row.complete&&row.status==='success')
    return {questions:rows.length,answerable:answerable.length,completeAt5:ok.length,
      p50Ms:values[Math.ceil(values.length*.50)-1],p95Ms:values[Math.ceil(values.length*.95)-1],
      statusCounts:Object.fromEntries(['success','timeout','failure','degraded'].map(s=>[s,rows.filter(r=>r.status===s).length])),
      unsupportedCaution:rows.filter(row=>!row.required.length&&row.caution).length,
      misses:answerable.filter(row=>!ok.includes(row)).map(row=>row.id)}
  }
  const canonical=new Map()
  for(const mode of ['text','hybrid','rerank']){
    const complete=[]
    for(const item of cases){
      const file=path.join(rowsDir,mode+'-'+item.id+'.json')
      let row=await read(file)
      if(row){
        assert.equal(row.stamp,stamp);assert.equal(row.indexFingerprint,indexFingerprint)
        assert.equal(row.id,item.id);assert.equal(row.mode,mode)
      }else{
        const scope={mode,version:book.version,fromChapter:1,chapter:item.through,limit:5}
        const trace={}
        const t=performance.now()
        const hits=await tx(db=>pgSource(db,space,work,{op:'search',query:item.question,options:scope},trace))
        const elapsedMs=ms(t)
        assert.ok(hits.length<=5&&new Set(hits.map(h=>h.chunkId)).size===hits.length)
        for(const hit of hits)assert.ok(hit.version===book.version&&hit.chapter<=item.through&&
          hit.chunkId===refs.get(hit.chapter)&&hit.text===source[hit.chapter-1],'PG evidence scope leak: '+item.id)
        const allowed=new Set([...refs].filter(([chapter])=>chapter<=item.through).map(([,id])=>id))
        assert.ok(trace.candidateOrder.every(id=>allowed.has(id)),'PG candidate outside evidence scope')
        const stages=[...(mode==='text'?[]:[trace.embedding]),...(mode==='rerank'?[trace.rerank]:[])]
        const status=stages.includes('timeout')?'timeout':stages.includes('failure')?'failure':
          stages.every(value=>value==='success')?'success':'degraded'
        const caution=/没有找到候选|尚无明确依据/.test(evidenceSummary(hits,item.question))
        if(!item.required.length)assert.ok(caution)
        row={stamp,indexFingerprint,mode,status,trace,elapsedMs,id:item.id,category:item.category,
          required:item.required,caution,complete:item.required.length>0&&item.required.every(ch=>hits.some(h=>h.chapter===ch)),
          hits:hits.map(h=>({chapter:h.chapter,reason:h.reason,level:evidenceLevel(h,item.question)}))}
        await put(file,row)
      }
      if(mode==='hybrid')canonical.set(item.id,row.trace.candidateOrder)
      if(mode==='rerank')row.sameCandidates=JSON.stringify(canonical.get(item.id))===JSON.stringify(row.trace.candidateOrder)
      complete.push(row)
      if(complete.length%20===0)console.error('PG',mode,complete.length,'/',cases.length)
    }
    const result=tally(complete)
    report.result[mode]={...result,categories:Object.fromEntries(Object.keys(suites).map(category=>[
      category,tally(complete.filter(row=>row.category===category))
    ])),rows:complete}
    console.error('PG',mode,JSON.stringify(result))
  }
  const item=cases[0]
  const rpc=performance.now()
  const hits=await run('search',{workId:work,query:item.question,options:{mode:'rerank',chapter:item.through,
    version:book.version,fromChapter:1,limit:5}})
  assert.ok(hits.length>0&&hits.every(h=>h.chapter<=item.through&&h.chunkId===refs.get(h.chapter)))
  report.endToEnd={elapsedMs:ms(rpc),reranked:hits.every(row=>row.reason.includes('模型重排'))}
  report.resource={runnerMaxRSSKiB:process.resourceUsage().maxRSS,externalGenerationCalls:0,paidCalls:0}
  await put(path.join(reportDir,'report.json'),report)
  console.log(JSON.stringify(report,null,2))
}finally{await rm(temp,{recursive:true,force:true})}
