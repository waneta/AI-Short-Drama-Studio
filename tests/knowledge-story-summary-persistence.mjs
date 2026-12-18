import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtemp,rm,writeFile,readdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'

const temp=await mkdtemp(path.join(tmpdir(),'mesa-summary-persistence-'))
const exec=promisify(execFile)
try{
  const entry=path.join(temp,'engine.mjs')
  const {outputFiles}=await build({stdin:{resolveDir:process.cwd(),contents:
    "export {knowledgeRequest} from './scripts/workspaces/knowledge'"},
    bundle:true,platform:'node',format:'esm',target:'node22',write:false,preserveSymlinks:true})
  await writeFile(entry,outputFiles[0].contents)
  const root=path.join(temp,'work')
  const {knowledgeRequest}=await import(pathToFileURL(entry))
  const run=(op,args={})=>knowledgeRequest(root,{op,...args})
  let work=await run('create',{title:'摘要测试'})
  const actor={id:'person',name:'阿霜',kind:'角色',aliases:[],description:'',reveal:1,time:1}
  const event=(id,title,time,extra={})=>({id,title,description:'',branch:'主线',time,reveal:time,entityIds:['person'],
    changes:[],...extra})
  const visible=event('known','到达灯塔',1)
  const future=event('secret','尚未揭示的信封',3,{knownBy:['person']})
  const ep={id:'episode',projectId:'project',order:1,branch:'主线',time:1,reveal:1,chapter:0,fromChapter:0,
    title:'公开镜头',eventIds:['known']}
  work=await run('save',{expectedVersion:0,work:{...work,entities:[actor],events:[visible,future],episodes:[ep]}})
  const query=(author,expectedVersion=0)=>({op:'storySummaries',workId:work.id,revision:work.revision,expectedVersion,
    scope:author?{kind:'author',selection:{workId:work.id,revision:work.revision,version:expectedVersion,mode:'all'}}:
      {kind:'audience',episodeId:ep.id}})
  const cold=async input=>{
    const reader=path.join(temp,'reader.mjs')
    await writeFile(reader,`import {knowledgeRequest} from './engine.mjs'; console.log(JSON.stringify(
      await knowledgeRequest(process.argv[2], JSON.parse(process.argv[3]))));\n`)
    const received=await exec(process.execPath,[reader,root,JSON.stringify(input)],{maxBuffer:64*1024*1024})
    assert.ok(received.stdout.trim(), received.stderr||'Reader subprocess returned no report')
    return JSON.parse(received.stdout)
  }
  const created=await cold(query(true))
  assert.ok(created.persistent&&created.recomputed.length>=3)
  assert.match(JSON.stringify(created),/尚未揭示的信封/)
  for(const _ of [1,2]){
    const warm=await cold(query(true))
    assert.deepEqual(warm.summaries,created.summaries)
    assert.deepEqual(warm.recomputed,[])
    assert.equal(warm.reused,created.summaries.length)
  }
  const audience=await cold(query(false))
  assert.equal(audience.author,false)
  assert.doesNotMatch(JSON.stringify(audience),/尚未揭示的信封|"secret"/)
  assert.deepEqual((await cold(query(false))).recomputed,[])
  assert.equal((await readdir(path.join(root,'_shared','knowledge','derived-story'))).length,2)

  work=await run('save',{expectedVersion:0,work:{...work,events:[{...visible,title:'点亮灯塔'},future]}})
  const changed=await cold(query(true))
  assert.ok(changed.recomputed.includes('all')&&changed.recomputed.includes('t:1'))
  assert.ok(!changed.recomputed.includes('t:3'))
  assert.match(JSON.stringify(changed),/点亮灯塔/)
  const revisedAudience=await cold(query(false))
  assert.match(JSON.stringify(revisedAudience),/点亮灯塔/)
  assert.doesNotMatch(JSON.stringify(revisedAudience),/尚未揭示的信封|"secret"/)
  work=await run('save',{expectedVersion:0,work:{...work,events:[work.events[0],{...future,rejected:true}]}})
  const withdrawn=await cold(query(true))
  assert.ok(withdrawn.recomputed.includes('all'))
  assert.doesNotMatch(JSON.stringify(withdrawn),/尚未揭示的信封|"secret"/)
  const book=await run('import',{workId:work.id,expectedVersion:0,name:'新原著.txt',text:'第一章\n尚无分析。'})
  await assert.rejects(run('storySummaries',query(true)),/原著已更新/)
  const updated=await cold(query(true,book.version))
  assert.equal(updated.sourceVersion,1)
  assert.ok(updated.coverage.includes('0'))
  console.log(JSON.stringify({status:'success',coldRestarts:2,authorReused:created.summaries.length,
    editedRecomputed:changed.recomputed,editedReused:changed.reused,scope:'isolated SQLite',
    scopeLeaks:0,modelCalls:0}))
  if(process.argv.includes('--scale')){
    const main=await run('create',{title:'二万事件隔离长篇'})
    let long=await run('save',{expectedVersion:0,work:{...main,entities:[actor],
      events:Array.from({length:20000},(_,i)=>event('long-'+i,'第'+i+'次巡夜',i+1,
        {changes:i%9===0?[{entityId:'person',key:'目标',value:'核对第'+i+'处灯位'}]:[]}))}})
    const request=()=>({op:'storySummaries',workId:long.id,revision:long.revision,expectedVersion:0,
      scope:{kind:'author',selection:{workId:long.id,revision:long.revision,version:0,mode:'all'}}})
    const elapsed=[]
    let result
    for(let repeat=0;repeat<3;repeat++){
      const start=performance.now()
      result=await cold(request())
      elapsed.push(+(performance.now()-start).toFixed(1))
      assert.equal(result.summaries[0].events.length,20000)
      assert.ok(result.persistent)
      assert.equal(result.reused,repeat?20001:0)
    }
    long=await run('save',{expectedVersion:0,work:{...long,events:long.events.map((row,i)=>
      i===124?{...row,title:'灯塔转向'}:row)}})
    const changed=await cold(request())
    assert.deepEqual(changed.recomputed,['all','t:125'])
    assert.equal(changed.reused,19999)
    console.log(JSON.stringify({events:20000,coldProcessMs:elapsed,unchangedReused:result.reused,
      editedRecomputed:changed.recomputed,editedReused:changed.reused,modelCalls:0}))
  }
}finally{
  await rm(temp,{recursive:true,force:true})
}
