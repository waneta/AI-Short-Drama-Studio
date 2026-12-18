import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID,createHash} from 'node:crypto'
import {promisify} from 'node:util'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'
import {migrate} from '../scripts/knowledge-engine/migration/semantic.mjs'

const url=process.env.MESA_KB_MIGRATION_PG_URL
assert.ok(url,'Configure an isolated PostgreSQL database for migration')
const space='migration-fixture-'+randomUUID().slice(0,19)
const temp=await mkdtemp(path.join(tmpdir(),'mesa-migration-fixture-'))
const runFile=promisify(execFile)
let clean
try{
  const entry=path.join(temp,'engine.mjs')
  await build({stdin:{resolveDir:process.cwd(),contents:[
    "export {knowledgeRequest} from './scripts/workspaces/knowledge'",
    "export {pgTransaction} from './scripts/workspaces/knowledgePg'",
    "export {TaskDatabase} from './scripts/executor/database'",
  ].join('\n')},platform:'node',bundle:true,format:'esm',target:'node22',outfile:entry})
  const {knowledgeRequest,pgTransaction,TaskDatabase}=await import(pathToFileURL(entry))
  const tx=fn=>pgTransaction({url,space},fn)
  clean=()=>tx(async db=>{
    for(const table of ['mesa_migration_map','mesa_migration_batch','mesa_migration_run','mesa_outbox','mesa_owner','mesa_record',
      'mesa_passage','mesa_source','mesa_trash','mesa_work']){
      if((await db.query('SELECT to_regclass($1) AS name',[table])).rows[0].name)
        await db.query('DELETE FROM '+table+' WHERE space=$1',[space])
    }
  })
  const folder=path.join(temp,'source'),executor=path.join(temp,'execution'),archive=path.join(temp,'archive')
  await mkdir(path.join(folder,'_meta'),{recursive:true})
  await writeFile(path.join(folder,'_meta','storage.json'),JSON.stringify({id:randomUUID(),version:1}))
  const source=(op,args={})=>knowledgeRequest(folder,{op,...args})
  let work=await source('create',{title:'豆包警长'})
  const other=await source('create',{title:'豆包警长'})
  const open=await source('create',{title:'牧神记三章隔离夹具'})
  const novel1='第一章\n巡夜时佩戴旧徽章。\n第二章\n港口有一盏灯。'
  const novel2=novel1.replace('旧徽章','蓝徽章')
  const novel3=novel2+'\n第三章\n灯塔传来回应。'
  const sourceBook=(text,name='原创样本.txt')=>source('import',{workId:work.id,name,text})
  assert.equal((await sourceBook(novel1)).version,1)
  const second=await sourceBook(novel2)
  assert.equal(second.version,2)
  await source('import',{workId:open.id, name:'合成三章.txt',text:'第一章\n起点。\n第二章\n遇险。\n第三章\n回村。'})
  const project='pilot-scene'
  const dog={id:'dog',name:'豆包',kind:'角色',aliases:[],description:'',time:1,reveal:1}
  const event={id:'patrol',title:'巡夜',description:'',time:1,reveal:1,branch:'主线',entityIds:['dog'],changes:[]}
  const episode={id:'episode',projectId:project,title:'巡夜',time:1,reveal:1,chapter:1,fromChapter:1,
    branch:'主线',order:1,brief:'',handoff:'',eventIds:['patrol']}
  work=await source('save',{work:{...work,legacyMarker:{untouched:true},entities:[dog],events:[event],episodes:[episode]},expectedVersion:2})
  work=await source('save',{work:{...work,events:[{...event,title:'离开港口'}]},expectedVersion:2})
  const observedHead=work.revision
  const before=await source('history',{scope:'author',workId:work.id,kind:'event',factId:event.id,
    revision:work.revision,expectedVersion:2})
  const bin=await source('recycle',{workId:work.id,kind:'source',revision:work.revision,expectedVersion:2,confirmation:work.title})
  work=await source('get',{id:work.id})
  const media=path.join(folder,'project-a','assets','videos')
  await mkdir(media,{recursive:true})
  await writeFile(path.join(folder,'project-a','project.json'),JSON.stringify({id:project,name:'隔离项目'}))
  await writeFile(path.join(folder,'project-a','assets','manifest.json'),JSON.stringify([{id:'clip',fileRelPath:'assets/videos/clip.mp4'}]))
  const clip=Buffer.from([3,1,4,1,5,9])
  await writeFile(path.join(media,'clip.mp4'),clip)
  const tasks=new TaskDatabase(executor)
  try{
    const release=path.join(executor,'releases','fixture-release')
    await mkdir(release,{recursive:true})
    await writeFile(path.join(release,'manifest.json'),JSON.stringify({id:'fixture-release',protocol:1}))
    tasks.db.prepare('INSERT INTO releases VALUES(?,?,?)').run('fixture-release',release,1)
    tasks.db.prepare('INSERT INTO tasks VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run('fixture-task','fixture-key',project,
      'canvas.fixture','fixture-release','uncertain',1,2,tasks.seal({projectId:project}),tasks.seal({status:'uncertain'}),null,null,0)
    tasks.saveStep('fixture-task','receipt','uncertain',{status:'unknown'})
    tasks.event('fixture-task','state',{status:'uncertain'})
  }finally{tasks.close()}
  await runFile('python3',['-B','scripts/knowledge-engine/migration/archive.py','snapshot',folder,'--executor',executor,'--out',archive])
  const planned=await migrate({command:'plan',archive})
  assert.equal(planned.sourceCounts['workspace/workTrash'],1)
  assert.equal(planned.sourceCounts['executor/tasks'],1)
  const interrupted=await migrate({command:'import',archive,space,limit:1})
  assert.equal(interrupted.complete,false)
  assert.equal(interrupted.completed,1)
  assert.equal((await tx(db=>db.query('SELECT 1 FROM mesa_work WHERE space=$1',[space]))).rowCount,0)

  await tx(db=>db.query(`CREATE OR REPLACE FUNCTION mesa_migration_fixture_fault() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.space = '${space}' THEN RAISE EXCEPTION 'Fixture publish failure'; END IF;
      RETURN NEW;
    END; $$;
    CREATE TRIGGER mesa_migration_fixture_fault BEFORE INSERT ON mesa_outbox
    FOR EACH ROW EXECUTE FUNCTION mesa_migration_fixture_fault()`))
  try{
    await assert.rejects(migrate({command:'import',archive,space}),/事务失败/)
    assert.equal((await tx(db=>db.query('SELECT 1 FROM mesa_work WHERE space=$1',[space]))).rowCount,0)
  }finally{
    await tx(db=>db.query('DROP TRIGGER mesa_migration_fixture_fault ON mesa_outbox; DROP FUNCTION mesa_migration_fixture_fault()'))
  }
  const imported=await migrate({command:'import',archive,space})
  const repeated=await migrate({command:'import',archive,space})
  const verified=await migrate({command:'verify',archive,space})
  assert.equal(repeated.completed,0)
  assert.equal(verified.rows,imported.rows)
  assert.deepEqual(verified.differences,imported.differences)
  assert.equal(verified.differences.recycle,1)
  const rows=await tx(db=>db.query("SELECT source_payload FROM mesa_migration_map WHERE space=$1 AND domain='executor' AND kind='tasks'",[space]))
  assert.equal(rows.rowCount,1)
  assert.match(rows.rows[0].source_payload,/uncertain/)
  assert.ok(!rows.rows[0].source_payload.includes('credentials.key'))
  const digest=createHash('sha256').update(clip).digest('hex')
  assert.equal((await tx(db=>db.query("SELECT 1 FROM mesa_migration_map WHERE space=$1 AND kind='archive-object' AND position($2 IN source_payload)>0",[space,digest]))).rowCount,1)

  const target=path.join(temp,'target')
  const marker=path.join(target,'_shared','knowledge')
  await mkdir(marker,{recursive:true})
  await writeFile(path.join(marker,'postgres.json'),JSON.stringify({space}))
  process.env.MESA_KB_PG_URL=url
  const call=(op,args={})=>knowledgeRequest(target,{op,...args})
  assert.equal((await call('list')).filter(row=>row.title==='豆包警长').length,2)
  assert.deepEqual(await call('get',{id:other.id}),await source('get',{id:other.id}))
  assert.deepEqual(await call('get',{id:work.id}),await source('get',{id:work.id}))
  assert.equal(await call('info',{workId:work.id}),null)
  const historical=await call('history',{scope:'author',workId:work.id,revision:work.revision,
    expectedVersion:0,asOf:observedHead,kind:'event',factId:'patrol'})
  assert.deepEqual(historical.rows,before.rows)
  const recovery=await call('restore',{trashId:bin.id})
  assert.equal(await call('original',{workId:work.id,version:1}),novel1)
  assert.equal(await call('original',{workId:work.id,version:2}),novel2)
  assert.equal((await call('import',{workId:work.id,revision:recovery.revision,expectedVersion:2,name:'第三版',text:novel3})).version,3)
  console.log(JSON.stringify({status:'success',difference:verified.differences,checkpointResumed:true,atomicPublication:true,
    secondRunWrites:repeated.completed,retainedUnknownReceipt:rows.rowCount,originalsRestored:2,editionAfterRestore:3,
    generatedRequests:0,filesReRead:verified.verifiedObjects}))
}finally{
  if(clean)await clean()
  await rm(temp,{recursive:true,force:true})
}
