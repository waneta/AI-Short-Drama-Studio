/**
 * Synthetic, fixed Chinese retrieval regression set. Questions, expected
 * answers and required passages are specified separately from the source.
 * They were prepared by a coding assistant, not validated by human editors.
 *
 * node tests/knowledge-quality.mjs                      # text, no network
 * node tests/knowledge-quality.mjs --qwen               # + loopback embedding
 * node tests/knowledge-quality.mjs --qwen --rerank      # + slower local reranker
 * Redirect stdout for the full JSON and stderr for progress.
 *
 * Measures the SQLite search implementation for each question and mode, and
 * probes the shipping RPC separately. No question rewriting, answer-conditioned
 * routing, generated answers or model-as-judge. The two supporting passages
 * for a multi-hop answer must BOTH appear in the top five. Candidate presence
 * on an unanswerable question is measured but is not a fabricated answer.
 */
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {mkdir,mkdtemp,readFile,readdir,realpath,rename,rm,writeFile} from 'node:fs/promises'
import {createReadStream} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {createHash} from 'node:crypto'

import {source,suites,cases} from './fixtures/knowledge-quality-data.mjs'

const args=process.argv.slice(2)
const flags=new Set()
const values=new Map()
for(let i=0;i<args.length;i++){
  const flag=args[i]
  if(['--qwen','--rerank','--retry-failed'].includes(flag)){
    flags.add(flag)
  }else if(['--checkpoint','--model-root','--limit'].includes(flag)){
    assert.ok(args[i+1]&&!args[i+1].startsWith('--'),flag+' requires a value')
    values.set(flag,args[++i])
  }else throw Error('Unknown argument: '+flag)
}
const count=Number(values.get('--limit')??cases.length)
assert.ok(Number.isInteger(count)&&count>=1&&count<=cases.length)
const modes=['text']
const embedding=flags.has('--qwen')||flags.has('--rerank')
const reranking=flags.has('--rerank')
const defaultModels={EMBED:'Qwen3-Embedding-0.6B',RERANK:'Qwen3-Reranker-0.6B'}
const settings={}
for(const [kind,enabled] of [['EMBED',embedding],['RERANK',reranking]]){
  const prefix='MESA_KB_'+kind+'_'
  if(!enabled){
    delete process.env[prefix+'URL']
    continue
  }
  const fallback=kind==='EMBED'?'/v1/embeddings':'/rerank'
  const endpoint=new URL(process.env[prefix+'URL']||'http://127.0.0.1:17863'+fallback)
  assert.ok(['http:','https:'].includes(endpoint.protocol)&&['127.0.0.1','localhost','[::1]'].includes(endpoint.hostname)&&
    !endpoint.username&&!endpoint.password&&!endpoint.search&&!endpoint.hash,'Expected a direct loopback model endpoint')
  const model=process.env[prefix+'MODEL']||defaultModels[kind]
  const revision=process.env[prefix+'REVISION']||''
  process.env[prefix+'URL']=endpoint.href
  process.env[prefix+'MODEL']=model
  settings[kind]={model,revision,endpoint:sha(endpoint.href),files:{}}
  const modelRoot=values.get('--model-root')
  assert.ok(!values.has('--checkpoint')||modelRoot||revision,'Model resume requires --model-root or an explicit model revision')
  if(modelRoot){
    assert.match(model,/^[\w.-]+$/,'Use the local model directory name')
    const dir=path.join(modelRoot,model)
    const names=(await readdir(dir)).filter(name=>/\.(json|safetensors|txt|model)$/.test(name)).sort()
    assert.ok(names.some(name=>name.endsWith('.safetensors')),'Local model weights are missing')
    for(const name of names){
      const hash=createHash('sha256')
      for await(const chunk of createReadStream(path.join(dir,name)))hash.update(chunk)
      settings[kind].files[name]=hash.digest('hex')
    }
  }
  modes.push(kind==='EMBED'?'hybrid':'rerank')
}

function sha(value){
  return createHash('sha256').update(value).digest('hex')
}
function summary(rows){
  const answerable=rows.filter(r=>r.status==='success'&&r.required.length)
  const negatives=rows.filter(r=>!r.required.length)
  const hits=answerable.filter(r=>r.allFound)
  const successes=rows.filter(r=>r.status==='success')
  const totalAnswerable=rows.length-negatives.length
  const latencies=rows.map(r=>r.elapsedMs).sort((a,b)=>a-b)
  return {
    questions:rows.length,answerable:totalAnswerable,scoredAnswerable:answerable.length,
    hitAt1:answerable.filter(r=>r.completionRank===1).length,
    completeAt5:hits.length,completeRateAt5:totalAnswerable?hits.length/totalAnswerable:null,
    partialOnlyAt5:answerable.filter(r=>r.someFound&&!r.allFound).length,
    unsupported:negatives.length,
    unsupportedWithCandidates:negatives.filter(r=>r.status==='success'&&r.hits.length).length,
    unsupportedWithCaution:negatives.filter(r=>r.status==='success'&&r.caution).length,
    statusCounts:Object.fromEntries(['success','timeout','failure','degraded'].map(status=>[status,rows.filter(r=>r.status===status).length])),
    failureRate:1-successes.length/rows.length,
    missed:rows.filter(r=>r.required.length&&(r.status!=='success'||!r.allFound)).map(r=>r.id),
    p50Ms:latencies[Math.ceil(.5*rows.length)-1],p95Ms:latencies[Math.ceil(.95*rows.length)-1]
  }
}

const ms=t=>+(performance.now()-t).toFixed(2)
const checkpoint=values.get('--checkpoint')
const stage=await mkdtemp(path.join(tmpdir(),'mesa-quality-'))
const startRun=performance.now()
try{
  const entry=path.join(stage,'engine.mjs')
  const compiled=await build({stdin:{resolveDir:process.cwd(),contents:[
    "export {knowledgeRequest} from './scripts/workspaces/knowledge'",
    "export {searchSource} from './scripts/workspaces/knowledgeSearch'",
    "export {embedTexts,rerankDocuments} from './scripts/workspaces/knowledgeModels'",
    "export {evidenceLevel,evidenceSummary} from './src/services/knowledge/evidence'"
  ].join('\n')},platform:'node',bundle:true,target:'node22',format:'esm',write:false,outfile:entry})
  await writeFile(entry,compiled.outputFiles[0].contents)
  const {knowledgeRequest,searchSource,embedTexts,rerankDocuments,evidenceLevel,evidenceSummary}=await import(pathToFileURL(entry))
  const text=source.map((s,i)=>'第'+(i+1)+'章\n'+s).join('\n')
  const otherText='第一章 另一个世界\n星港快递员岚川的飞船叫蓝羽号，从春海空港启航。海盐学校的第三任校长是郑芒。码头警犬的编号是三十一。'
  const inputs={source:sha(text),scopeControl:sha(otherText),questions:sha(JSON.stringify(cases)),
    code:sha(compiled.outputFiles[0].contents),harness:sha(await readFile(new URL(import.meta.url))),protocol:3,models:settings,node:process.version,topK:5,
    runtime:process.env.MESA_QUALITY_RUNTIME||'unspecified'}
  const fingerprint=sha(JSON.stringify(inputs))
  let resultDir
  if(checkpoint){
    await mkdir(checkpoint,{recursive:true,mode:0o700})
    resultDir=path.join(await realpath(checkpoint),fingerprint)
  }else resultDir=path.join(stage,'checkpoint',fingerprint)
  await mkdir(resultDir,{recursive:true,mode:0o700})
  const stateDir=path.join(resultDir,'sample')
  const rowsDir=path.join(resultDir,'rows')
  await mkdir(rowsDir,{recursive:true,mode:0o700})
  const get=async file=>{
    try{return JSON.parse(await readFile(file,'utf8'))}catch(error){if(error.code!=='ENOENT')throw error}
  }
  const put=async(file,value)=>{
    const temporary=path.join(path.dirname(file),'.'+path.basename(file)+'.'+process.pid+'.tmp')
    await writeFile(temporary,JSON.stringify(value,null,2)+'\n',{mode:0o600})
    await rename(temporary,file)
  }
  const report={
    dataset:'雾桥邮局 v1 · 合成题库，未经独立人工标注',
    scope:'SQLite 原著检索 · 前五条须包含全部指定证据',
    inputs,fingerprint,passageCount:source.length,passes:{},probes:{},generatedAnswers:{tested:0},
  }
  await put(path.join(resultDir,'run.json'),{fingerprint,inputs})
  const probe=async (label,action)=>{
    const t=performance.now()
    try{await action();report.probes[label]={status:'success',elapsedMs:ms(t)}}
    catch(error){
      report.probes[label]={status:['TimeoutError','AbortError'].includes(error.name)?'timeout':'failure',elapsedMs:ms(t),error:error.name}
    }
    await put(path.join(resultDir,'probes.json'),report.probes)
  }
  if(embedding)await probe('embeddingWarmup',()=>embedTexts(['合成预热样例']))
  if(reranking)await probe('rerankWarmup',()=>rerankDocuments('预热',['合成预热样例','第二条合成样例']))
  const run=(op,args={})=>knowledgeRequest(stateDir,{op,...args})
  let fixture=await get(path.join(resultDir,'fixture.json'))
  const setup=performance.now()
  if(!fixture){
    const work=await run('create',{title:'雾桥邮局'})
    const other=await run('create',{title:'雾桥邮局'})
    const alt=await run('import',{workId:other.id,name:'外传.txt',text:otherText})
    const book=await run('import',{workId:work.id,name:'雾桥邮局.txt',text})
    fixture={work:work.id,other:other.id,book,alt}
    await put(path.join(resultDir,'fixture.json'),fixture)
  }
  const {work,other,book,alt}=fixture
  assert.equal(book.hash,sha(text))
  assert.equal(alt.hash,sha(otherText))
  assert.equal(book.total,source.length)
  const call=(op,args={})=>run(op,{workId:work,...args})
  const refs=new Map()
  for(let chapter=1;chapter<=source.length;chapter++){
    const chunks=await call('chapter',{version:book.version,chapter})
    assert.equal(chunks.length,1)
    assert.equal(chunks[0].text,source[chapter-1])
    refs.set(chapter,chunks[0].chunkId)
  }
  report.setupMs=ms(setup)
  if(embedding){
    const t=performance.now()
    for(const [workId,edition] of [[work,book],[other,alt]]){
      let indexed=(await run('info',{workId,version:edition.version})).indexed
      while(indexed<edition.total){
        const batch=await run('index',{workId,version:edition.version})
        assert.ok(batch.indexed>indexed,'向量索引没有进展')
        indexed=batch.indexed
      }
    }
    report.indexMs=ms(t)
  }
  const validation=(hits,c)=>{
    assert.ok(hits.length<=5)
    assert.equal(new Set(hits.map(h=>h.chunkId)).size,hits.length)
    for(const h of hits){
      assert.ok(h.version===book.version&&h.chapter>=1&&h.chapter<=c.through,'检索越过版本或章节 '+c.id)
      assert.equal(h.chunkId,refs.get(h.chapter),'检索串作品 '+c.id)
      assert.equal(h.text,source[h.chapter-1],'文本未回到当前作品 '+c.id)
    }
  }
  const db=new DatabaseSync(path.join(stateDir,'_shared','knowledge','series.sqlite'),{readOnly:true})
  try{
    const indexDigest=createHash('sha256')
    for(const row of db.prepare('SELECT doc,model,vector FROM vectors ORDER BY doc,model').iterate()){
      indexDigest.update(JSON.stringify([row.doc,row.model,row.vector.length])).update(row.vector)
    }
    report.indexFingerprint=indexDigest.digest('hex')
    const savedIndex=await get(path.join(resultDir,'index.json'))
    if(savedIndex)assert.equal(report.indexFingerprint,savedIndex.sha256,'Index changed, use a new checkpoint')
    else await put(path.join(resultDir,'index.json'),{sha256:report.indexFingerprint})
    for(const mode of modes){
      const rows=[]
      for(const c of cases.slice(0,count)){
        const file=path.join(rowsDir,mode+'-'+c.id+'.json')
        let row=await get(file)
        if(row){
          assert.equal(row.fingerprint,fingerprint)
          assert.equal(row.indexFingerprint,report.indexFingerprint)
          assert.equal(row.id,c.id)
          assert.equal(row.mode,mode)
        }
        if(!row||(flags.has('--retry-failed')&&row.status!=='success')){
          const trace={}
          const t=performance.now()
          const scope={mode,limit:5,version:book.version,fromChapter:1,chapter:c.through}
          let hits=[]
          let status='success'
          let searchError
          try{hits=await searchSource(db,work,book.version,c.question,scope,trace)}
          catch(error){
            status=['TimeoutError','AbortError'].includes(error.name)?'timeout':'failure'
            searchError=error.name
          }
          const elapsedMs=ms(t)
          validation(hits,c)
          assert.ok(trace.candidateOrder?.every(id=>Array.from(refs).some(([ch,key])=>ch<=c.through&&key===id))??true,
            'Candidate pool crossed the evidence boundary: '+c.id)
          if(status==='success'&&mode!=='text'){
            const active=[trace.embedding,...(mode==='rerank'?[trace.rerank]:[])]
            if(active.includes('timeout'))status='timeout'
            else if(active.includes('failure'))status='failure'
            else if(active.some(step=>step!=='success'))status='degraded'
          }
          if(status==='success'&&mode==='rerank')assert.ok(hits.every(h=>h.reason.includes('模型重排')))
          const positions=c.required.map(ch=>hits.findIndex(h=>h.chapter===ch)+1)
          const caution=/没有找到候选|尚无明确依据/.test(evidenceSummary(hits,c.question))
          if(!c.required.length)assert.ok(caution,'无答案题缺少提示 '+c.id)
          const allFound=positions.length>0&&positions.every(p=>p>0)
          const candidateFingerprint=sha(JSON.stringify([c.id,trace.candidateOrder]))
          row={id:c.id,category:c.category,required:c.required,through:c.through,
            mode,status,searchError,fingerprint,indexFingerprint:report.indexFingerprint,
            candidateFingerprint,trace,elapsedMs,caution,
            allFound,someFound:positions.some(p=>p>0),completionRank:allFound?Math.max(...positions):null,
            hits:hits.map(h=>({chapter:h.chapter,chunkId:h.chunkId,level:evidenceLevel(h,c.question),reason:h.reason}))}
          if(mode==='rerank'&&trace.candidateOrder){
            const baseline=await get(path.join(rowsDir,'hybrid-'+c.id+'.json'))
            row.sameCandidates=baseline?.status==='success'&&row.candidateFingerprint===baseline.candidateFingerprint
            row.before=trace.candidateOrder.slice(0,5)
            row.beforeCompleteAt5=c.required.length>0&&c.required.every(ch=>row.before.includes(refs.get(ch)))
          }
          const serialization=performance.now()
          JSON.stringify(row)
          row.serializationMs=ms(serialization)
          await put(file,row)
        }
        rows.push(row)
        if(rows.length%20===0)console.error(mode,rows.length,'/',count)
      }
      report.passes[mode]={scopeViolations:0,attempted:rows.length,rows}
      if(rows.length===cases.length){
        const total=summary(rows)
        report.passes[mode].total=total
        report.passes[mode].categories=Object.fromEntries(Object.keys(suites).map(k=>[k,summary(rows.filter(r=>r.category===k))]))
        report.passes[mode].meetsSyntheticTarget=total.failureRate===0&&total.completeRateAt5>=.9
        if(mode==='rerank'){
          const pairs=rows.filter(r=>r.status==='success'&&r.required.length)
          report.passes[mode].samePoolComparison={
            scored:pairs.length,matchedHybridPool:pairs.filter(r=>r.sameCandidates).length,
            gained:pairs.filter(r=>r.allFound&&!r.beforeCompleteAt5).map(r=>r.id),
            lost:pairs.filter(r=>!r.allFound&&r.beforeCompleteAt5).map(r=>r.id)
          }
        }
      }
    }
    const c=cases[0]
    const mode=modes.at(-1)
    const start=performance.now()
    const hits=await call('search',{query:c.question,options:{mode,limit:5,version:book.version,fromChapter:1,chapter:c.through}})
    validation(hits,c)
    const probeStatus=mode==='rerank'?(hits.length&&hits.every(h=>h.reason.includes('模型重排'))?'success':'degraded'):
      mode==='hybrid'?(hits.some(h=>h.reason.includes('语义相似'))?'success':'degraded'):'success'
    report.endToEnd={mode,question:c.id,elapsedMs:ms(start),status:probeStatus,hitCount:hits.length}
  }finally{db.close()}
  report.resources={runnerElapsedMs:ms(startRun),runnerMaxRssKiB:process.resourceUsage().maxRSS,paidRequests:0}
  await put(path.join(resultDir,'report.json'),report)
  console.log(JSON.stringify(report,null,2))
}finally{await rm(stage,{recursive:true,force:true})}
