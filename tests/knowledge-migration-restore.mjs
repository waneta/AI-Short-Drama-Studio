import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {appendFile,copyFile,cp,mkdir,mkdtemp,readFile,rm,stat,writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {promisify} from 'node:util'
import {build} from 'esbuild'

const serverBin=process.env.MESA_TEST_PG_SERVER_BIN,clientBin=process.env.MESA_TEST_PG_CLIENT_BIN
const serverShare=process.env.MESA_TEST_PG_SHARE,driver=process.env.MESA_KB_PG_DRIVER_DIR
assert.ok(serverBin&&clientBin&&serverShare&&driver,'Provide disposable PostgreSQL 16 server, client and driver paths')
const {Client}=createRequire(path.join(path.resolve(driver),'package.json'))('pg')
const tmp=await mkdtemp(path.join(tmpdir(),'mesa-restore-rehearsal-'))
const exec=promisify(execFile),handle=new Set()
const password=randomBytes(32).toString('hex'),dbName='mesa_restore_test',actor='mesa_fixture'
const privateWrite=(file,value)=>writeFile(file,value,{mode:0o600})
const ms=start=>Math.round(performance.now()-start)
const sha=value=>createHash('sha256').update(value).digest('hex')
const connection=(port,name=dbName)=>`postgresql://${actor}:${password}@127.0.0.1:${port}/${name}`
const wait=(ms)=>new Promise(resolve=>setTimeout(resolve,ms))
const freePort=async ()=>{
  const server=createServer()
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
  const port=server.address().port
  await new Promise(resolve=>server.close(resolve))
  return port
}
const command=(folder,name,args,env=process.env)=>exec(path.join(folder,name),args,{env,maxBuffer:2*1024*1024})
async function sql(port,text,args=[],database=dbName){
  const client=new Client({connectionString:connection(port,database),connectionTimeoutMillis:2000})
  await client.connect()
  try{return await client.query(text,args)}finally{await client.end()}
}
async function init(root){
  await mkdir(root,{recursive:true,mode:0o700})
  await mkdir(path.join(root,'socket'),{mode:0o700})
  const pwd=path.join(root,'db-password')
  await privateWrite(pwd,password+'\n')
  await command(serverBin,'initdb',['-D',path.join(root,'data'),'-L',serverShare,'--encoding=UTF8','--locale=C',
    '-U',actor,'--auth-local=trust','--auth-host=scram-sha-256','--pwfile='+pwd])
}
async function start(root){
  const port=await freePort()
  await command(serverBin,'pg_ctl',['-D',path.join(root,'data'),'-l',path.join(root,'server.log'),
    '-o',`-h 127.0.0.1 -p ${port} -k ${path.join(root,'socket')}`,'-w','start'])
  handle.add(root)
  return port
}
async function stop(root){
  await command(serverBin,'pg_ctl',['-D',path.join(root,'data'),'-m','fast','-w','stop'])
  handle.delete(root)
}
const clientEnv=port=>({...process.env,PGHOST:'127.0.0.1',PGPORT:String(port),PGUSER:actor,PGPASSWORD:password,PGDATABASE:dbName})
async function marker(root,space){
  const folder=path.join(root,'_shared','knowledge')
  await mkdir(folder,{recursive:true})
  await privateWrite(path.join(folder,'postgres.json'),JSON.stringify({space}))
}

try{
  const entry=path.join(tmp,'engine.mjs')
  await build({stdin:{resolveDir:process.cwd(),contents:[
    "export {knowledgeRequest} from './scripts/workspaces/knowledge'",
    "export {TaskDatabase} from './scripts/executor/database'",
  ].join('\n')},platform:'node',bundle:true,target:'node22',format:'esm',outfile:entry})
  const {knowledgeRequest,TaskDatabase}=await import(pathToFileURL(entry))
  const src=path.join(tmp,'source'),base=path.join(tmp,'cold-base'),wal=path.join(tmp,'wal')
  const logical=path.join(tmp,'logical-new'),physical=path.join(tmp,'physical-new')
  await init(src)
  await mkdir(wal,{mode:0o700})
  // All paths in this fixture come from a private mkdtemp directory.
  assert.match(wal,/^[\w./-]+$/)
  await appendFile(path.join(src,'data','postgresql.auto.conf'),
    `wal_level = replica\narchive_mode = on\narchive_command = 'test ! -f ${wal}/%f && cp %p ${wal}/%f || cmp -s %p ${wal}/%f'\n`)
  let port=await start(src)
  await sql(port,'CREATE DATABASE '+dbName,[],'postgres')
  const space='restore-'+randomUUID()
  const workspace=path.join(tmp,'workspace')
  await marker(workspace,space)
  let work
  const book='第一章\n已经核实的灯塔。'
  const run=(op,args={})=>knowledgeRequest(workspace,{op,...args})
  process.env.MESA_KB_PG_URL=connection(port)
  work=await run('create',{title:'合成容灾样本'})
  await run('import',{workId:work.id,expectedVersion:0,name:'fixture.txt',text:book})
  const media=Buffer.from('fixture release object bytes')
  const digest=sha(media)
  await sql(port,`CREATE TABLE restore_receipts(key text PRIMARY KEY, state text NOT NULL, object_sha text);
      CREATE TABLE restore_checks(key text PRIMARY KEY, value text NOT NULL)`)
  await sql(port,"INSERT INTO restore_receipts VALUES('old-release','verified',$1)",[digest])
  const objects=path.join(tmp,'objects')
  await mkdir(objects,{mode:0o700})
  await privateWrite(path.join(objects,digest),media)
  const keyVault=path.join(tmp,'sealed-key'),taskReplica=path.join(tmp,'executor-replica'),taskOriginal=path.join(tmp,'executor-source')
  const tasks=new TaskDatabase(taskOriginal)
  let ciphertext
  try{ciphertext=tasks.seal({request:'fixture-unknown',status:'uncertain'})}finally{tasks.close()}
  await copyFile(path.join(taskOriginal,'credentials.key'),keyVault)
  await mkdir(taskReplica,{mode:0o700})
  await copyFile(path.join(taskOriginal,'tasks.sqlite'),path.join(taskReplica,'tasks.sqlite'))

  const baseTime=performance.now()
  await stop(src)
  await cp(path.join(src,'data'),base,{recursive:true})
  const baseBackupMs=ms(baseTime)
  port=await start(src)
  process.env.MESA_KB_PG_URL=connection(port)
  work=await run('get',{id:work.id})
  const applied=await run('save',{work:{...work,style:'目标恢复点已保存'},expectedVersion:1})
  await sql(port,"INSERT INTO restore_checks VALUES('before-pitr','committed')")
  const point=(await sql(port,"SELECT pg_walfile_name(pg_create_restore_point('mesa_test_target')) AS segment")).rows[0].segment
  const dump=path.join(tmp,'logical.dump')
  const dumpStart=performance.now()
  await command(clientBin,'pg_dump',['--format=custom','--no-owner','--no-acl','--file',dump],clientEnv(port))
  const dumpMs=ms(dumpStart),dumpBytes=(await stat(dump)).size
  await sql(port,"INSERT INTO restore_checks VALUES('after-pitr','excluded')")
  await sql(port,'SELECT pg_switch_wal()')
  for(let attempt=0;attempt<90;attempt++){
    if(await stat(path.join(wal,point)).then(()=>true,()=>false))break
    await wait(200)
  }
  assert.ok((await stat(path.join(wal,point))).size>0,'Expected WAL segment did not archive')
  await stop(src)

  async function verify(p){
    process.env.MESA_KB_PG_URL=connection(p)
    const restored=await run('get',{id:work.id})
    assert.equal(restored.revision,applied.revision)
    assert.equal(restored.style,applied.style)
    assert.equal(await run('original',{workId:work.id,version:1}),book)
    assert.deepEqual((await sql(p,'SELECT key FROM restore_checks ORDER BY key')).rows,[{key:'before-pitr'}])
    const receipt=(await sql(p,"SELECT * FROM restore_receipts WHERE key='old-release'")).rows[0]
    assert.equal(receipt.state,'verified')
    assert.equal(sha(await readFile(path.join(objects,receipt.object_sha))),digest)
    const replay=await sql(p,"INSERT INTO restore_receipts VALUES('old-release','duplicate',NULL) ON CONFLICT DO NOTHING")
    assert.equal(replay.rowCount,0)
    return {revision:restored.revision,bookHash:sha(book),confirmedWritesLost:0,
      intentionallyExcludedAfterTarget:1,replayedDuplicateWrites:replay.rowCount}
  }

  const logicalStart=performance.now()
  await init(logical)
  const logicalPort=await start(logical)
  await sql(logicalPort,'CREATE DATABASE '+dbName,[],'postgres')
  await command(clientBin,'pg_restore',['--exit-on-error','--no-owner','--no-acl','--dbname',dbName,dump],clientEnv(logicalPort))
  const logicalResult=await verify(logicalPort)
  const logicalRTO=ms(logicalStart)
  await stop(logical)

  const physicalStart=performance.now()
  await mkdir(path.join(physical,'socket'),{recursive:true,mode:0o700})
  await cp(base,path.join(physical,'data'),{recursive:true})
  const pgdata=path.join(physical,'data')
  await appendFile(path.join(pgdata,'postgresql.auto.conf'),`archive_mode = off\n
restore_command = 'cp ${wal}/%f %p'\nrecovery_target_name = 'mesa_test_target'\nrecovery_target_action = 'promote'\n`)
  await privateWrite(path.join(pgdata,'recovery.signal'),'')
  const physicalPort=await start(physical)
  for(let attempt=0;attempt<90;attempt++){
    const recovering=await sql(physicalPort,'SELECT pg_is_in_recovery() AS active').then(r=>r.rows[0].active,()=>true)
    if(!recovering)break
    await wait(200)
  }
  assert.equal((await sql(physicalPort,'SELECT pg_is_in_recovery() AS active')).rows[0].active,false)
  const physicalResult=await verify(physicalPort)
  const physicalRTO=ms(physicalStart)
  await stop(physical)

  // Check key custody before constructing the reader, since TaskDatabase
  // initializes a missing key on a fresh executor directory.
  const stagedKey=path.join(taskReplica,'credentials.key')
  await assert.rejects(stat(stagedKey),{code:'ENOENT'})
  const key=await readFile(keyVault)
  assert.equal(key.length,32)
  await privateWrite(stagedKey,key)
  const recoveredTasks=new TaskDatabase(taskReplica)
  try{assert.deepEqual(recoveredTasks.open(ciphertext),{request:'fixture-unknown',status:'uncertain'})}
  finally{recoveredTasks.close()}
  // A third rehearsal exercises synchronous streaming replication. The
  // failed primary directory stays fenced; rejoin uses a fresh base backup.
  const primary=path.join(tmp,'replica-primary'),standby=path.join(tmp,'replica-standby'),
    reseeded=path.join(tmp,'replica-reseeded-old')
  await init(primary)
  const primaryPort=await start(primary)
  await sql(primaryPort,'CREATE DATABASE '+dbName,[],'postgres')
  await command(clientBin,'pg_restore',['--exit-on-error','--no-owner','--no-acl','--dbname',dbName,dump],clientEnv(primaryPort))
  const passfile=path.join(tmp,'replication.pgpass')
  await privateWrite(passfile,`127.0.0.1:*:*:${actor}:${password}\n`)
  async function replica(root,leader,name){
    await mkdir(path.join(root,'socket'),{recursive:true,mode:0o700})
    const conn=`host=127.0.0.1 port=${leader} user=${actor} passfile=${passfile} application_name=${name}`
    await command(clientBin,'pg_basebackup',['-d',conn,'-D',path.join(root,'data'),'-X','stream','-R','-c','fast','-w'])
    return start(root)
  }
  async function waitFor(query,predicate){
    for(let i=0;i<80;i++){
      const value=await query()
      if(predicate(value))return value
      await wait(100)
    }
    throw Error('Streaming standby did not reach the expected state')
  }
  const standbyPort=await replica(standby,primaryPort,'mesa_standby')
  await waitFor(()=>sql(primaryPort,"SELECT sync_state FROM pg_stat_replication WHERE application_name='mesa_standby'"),
    result=>result.rows.length===1)
  await sql(primaryPort,`ALTER SYSTEM SET synchronous_standby_names TO 'FIRST 1 (mesa_standby)'`,[],'postgres')
  await sql(primaryPort,'SELECT pg_reload_conf()',[],'postgres')
  await waitFor(()=>sql(primaryPort,"SELECT sync_state FROM pg_stat_replication WHERE application_name='mesa_standby'"),
    result=>result.rows[0]?.sync_state==='sync')
  await sql(primaryPort,`ALTER DATABASE ${dbName} SET synchronous_commit TO 'remote_apply'`,[],'postgres')
  process.env.MESA_KB_PG_URL=connection(primaryPort)
  const head=await run('get',{id:work.id})
  const confirmed=await run('save',{work:{...head,style:'已同步确认的切换前修订'},expectedVersion:1})
  process.env.MESA_KB_PG_URL=connection(standbyPort)
  assert.equal((await run('get',{id:work.id})).revision,confirmed.revision)
  await assert.rejects(run('save',{work:{...confirmed,style:'备用节点写入'},expectedVersion:1}),/25006/)

  const failoverStarted=performance.now()
  await command(serverBin,'pg_ctl',['-D',path.join(primary,'data'),'-m','immediate','-w','stop'])
  handle.delete(primary)
  await assert.rejects(sql(primaryPort,'SELECT 1'))
  await command(serverBin,'pg_ctl',['-D',path.join(standby,'data'),'-w','promote'])
  assert.equal((await sql(standbyPort,'SELECT pg_is_in_recovery() AS active')).rows[0].active,false)
  assert.equal((await run('get',{id:work.id})).revision,confirmed.revision)
  assert.equal(await run('original',{workId:work.id,version:1}),book)
  const failoverMs=ms(failoverStarted)
  const afterFailover=await run('save',{work:{...confirmed,style:'切换后新增创作'},expectedVersion:1})
  assert.equal(afterFailover.revision,confirmed.revision+1)
  const retryReceipt=await sql(standbyPort,`INSERT INTO restore_receipts VALUES('old-release','duplicate',NULL)
    ON CONFLICT DO NOTHING`)
  assert.equal(retryReceipt.rowCount,0)

  const rejoinStarted=performance.now()
  const oldAsStandby=await replica(reseeded,standbyPort,'mesa_reseeded_old')
  await waitFor(()=>sql(oldAsStandby,'SELECT revision FROM mesa_work WHERE space=$1 AND work=$2',[space,work.id]),
    result=>result.rows[0]?.revision===afterFailover.revision)
  assert.equal((await sql(oldAsStandby,'SELECT pg_is_in_recovery() AS active')).rows[0].active,true)
  process.env.MESA_KB_PG_URL=connection(oldAsStandby)
  await assert.rejects(run('save',{work:{...afterFailover,style:'已退役节点写入'},expectedVersion:1}),/25006/)
  assert.equal((await run('get',{id:work.id})).revision,afterFailover.revision)
  const streaming={replication:'remote_apply',confirmedRevision:confirmed.revision,postPromotionRevision:afterFailover.revision,
    confirmedWritesLost:0,failoverMs,reseedAndVerifyMs:ms(rejoinStarted),retiredPrimaryFenced:true,standbyWritesRejected:2,
    duplicateReceipts:retryReceipt.rowCount}
  await stop(reseeded)
  await stop(standby)
  console.log(JSON.stringify({postgres:'16',logical:{...logicalResult,rtoMs:logicalRTO,dumpMs,dumpBytes},
    physical:{...physicalResult,rtoMs:physicalRTO,baseBackupMs,walArchived:true},
    streaming,objectReRead:true,separateKeyRestored:true,unknownReceiptRetained:true,generatedRequests:0},null,2))
}finally{
  for(const root of handle)await stop(root).catch(()=>{})
  await rm(tmp,{recursive:true,force:true})
}
