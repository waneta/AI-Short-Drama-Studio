import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {lstat,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {parseArgs,isDeepStrictEqual} from 'node:util'
import {DatabaseSync} from 'node:sqlite'
import {build} from 'esbuild'

const rule='mesa-sqlite-pg-personal-1'
const domains=['workspace','executor']
const knowledge={works:['id'],projects:['projectId'],books:['work','version'],docs:['doc'],
  refs:['work','version','seq'],factHistory:['work','kind','fact','revision'],
  workTrash:['id'],removedSources:['work']}
const executor={meta:['key'],releases:['id'],tasks:['id'],events:['sequence'],steps:['task_id','key'],
  requests:['key'],questions:['id'],sqlite_sequence:['name']}
const caches=new Set(['words','vectors','recordVectors','graphVersions','graphNodes','graphLinks'])
const facts={entity:'entities',relation:'relations',event:'events'}
const namespace=id=>'trash:'+id
const hash=v=>createHash('sha256').update(v).digest('hex')
const json=value=>JSON.stringify(value)
const own=(value,key)=>Object.hasOwn(value,key)
const fingerprint=value=>hash(json(value))
const quote=key=>'"'+key.replaceAll('"','""')+'"'
const digestPattern=/^[a-f0-9]{64}$/
const idPattern=/^[A-Za-z0-9][\w.\-@]{0,199}$/

const migrationSchema=`
  CREATE TABLE IF NOT EXISTS mesa_migration_run(
    space text PRIMARY KEY, run text NOT NULL, source_workspace text NOT NULL,
    rule text NOT NULL, complete boolean NOT NULL DEFAULT false
  );
  CREATE TABLE IF NOT EXISTS mesa_migration_batch(
    space text NOT NULL REFERENCES mesa_migration_run(space), ordinal integer NOT NULL,
    sha256 text NOT NULL, records integer NOT NULL, PRIMARY KEY(space,ordinal)
  );
  CREATE TABLE IF NOT EXISTS mesa_migration_map(
    space text NOT NULL, domain text NOT NULL, kind text NOT NULL, source_key text NOT NULL,
    target_key text NOT NULL, source_sha text NOT NULL, target_sha text NOT NULL,
    source_payload text NOT NULL, batch integer NOT NULL, ordinal integer NOT NULL,
    PRIMARY KEY(space,domain,kind,source_key),
    FOREIGN KEY(space,batch) REFERENCES mesa_migration_batch(space,ordinal)
  );
  CREATE INDEX IF NOT EXISTS mesa_migration_map_order ON mesa_migration_map(space,batch,ordinal);
`

async function fileDigest(file){
  const before=await lstat(file)
  assert.ok(before.isFile()&&!before.isSymbolicLink(),'Archive object must be a regular file')
  const sha=createHash('sha256')
  for await(const bytes of createReadStream(file))sha.update(bytes)
  const after=await lstat(file)
  assert.ok(before.ino===after.ino&&before.size===after.size&&before.mtimeMs===after.mtimeMs&&before.ctimeMs===after.ctimeMs,
    'Archive object changed during reading')
  return {sha256:sha.digest('hex'),bytes:before.size}
}

function objectPath(archive,descriptor){
  assert.match(descriptor?.sha256||'',digestPattern,'Invalid archive object digest')
  assert.ok(Number.isSafeInteger(descriptor.bytes)&&descriptor.bytes>=0,'Invalid object size')
  return path.join(archive,'objects',descriptor.sha256)
}

async function archiveInput(directory){
  const archive=await realpath(directory)
  const info=await lstat(archive)
  assert.ok(info.isDirectory()&&(info.mode&0o077)===0,'Archive must use a private directory')
  assert.ok((await lstat(path.join(archive,'objects'))).isDirectory(),'Archive object directory is missing')
  const manifestFile=path.join(archive,'manifest.json')
  assert.ok((await lstat(manifestFile)).isFile(),'Archive manifest is missing')
  const bytes=await readFile(manifestFile)
  const manifest=JSON.parse(bytes)
  assert.equal(manifest.format,1)
  assert.equal(manifest.executionPolicy,'archive-only')
  assert.deepEqual(Object.keys(manifest.databases).sort(),[...domains].sort())
  assert.deepEqual(Object.keys(manifest.files).sort(),[...domains].sort())
  const identity=manifest.files.workspace['_meta/storage.json']
  const metadata=objectPath(archive,identity)
  assert.deepEqual(await fileDigest(metadata),{sha256:identity.sha256,bytes:identity.bytes})
  const workspace=JSON.parse(await readFile(metadata,'utf8'))
  assert.match(workspace?.id||'',idPattern,'Workspace identity is missing or invalid')
  const db={}
  try{
    for(const domain of domains){
      const descriptor=manifest.databases[domain]
      const file=objectPath(archive,descriptor)
      assert.deepEqual(await fileDigest(file),{sha256:descriptor.sha256,bytes:descriptor.bytes})
      db[domain]=new DatabaseSync(file,{readOnly:true})
      db[domain].exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF')
    }
    return {archive,manifest,workspace:workspace.id,manifestSha256:hash(bytes),db,run:fingerprint([rule,hash(bytes)])}
  }catch(error){
    for(const connection of Object.values(db))connection.close()
    throw error
  }
}

async function verifyObjects(source){
  const wanted=new Map()
  for(const domain of domains)for(const value of Object.values(source.manifest.files[domain])){
    if(value.kind!=='file')continue
    const file=objectPath(source.archive,value)
    const old=wanted.get(file)
    if(old!==undefined)assert.equal(old.bytes,value.bytes,'Archive object size has conflicting manifest claims')
    else wanted.set(file,{sha256:value.sha256,bytes:value.bytes})
  }
  let group=[]
  for(const [file,expected] of wanted){
    group.push(fileDigest(file).then(observed=>assert.deepEqual(observed,expected,'Archived file digest differs')))
    if(group.length===8){await Promise.all(group);group=[]}
  }
  await Promise.all(group)
  return wanted.size
}

function sqlRows(database,sql){
  return Array.from(database.prepare(sql).iterate())
}
function encodeCell(value){
  if(typeof value==='bigint')return ['integer',String(value)]
  if(value instanceof Uint8Array)return ['blob',Buffer.from(value).toString('base64')]
  return [typeof value==='number'?'real':value===null?'null':'text',value]
}
function tables(database){
  return sqlRows(database,'PRAGMA table_list').filter(row=>row.schema==='main'&&row.type==='table'&&
    !['sqlite_schema','sqlite_temp_schema'].includes(row.name)).map(row=>row.name).sort()
}
function tableDefinitions(input,domain){
  const database=input.db[domain],schema=domain==='workspace'?knowledge:executor
  return tables(database).flatMap(kind=>{
    if(domain==='workspace'&&caches.has(kind))return []
    const columns=sqlRows(database,'PRAGMA table_info('+quote(kind)+')')
    const primary=schema[kind]||columns.filter(row=>row.pk).sort((a,b)=>a.pk-b.pk).map(row=>row.name)
    assert.ok(primary.length||!own(schema,kind),'Expected a stable source key')
    for(const name of primary)assert.ok(columns.some(column=>column.name===name),'An expected source key column is missing')
    return [{kind,columns:columns.map(column=>column.name),primary,known:own(schema,kind)}]
  })
}

function* records(input){
  for(const domain of domains){
    const database=input.db[domain]
    for(const {kind,columns,primary} of tableDefinitions(input,domain)){
      const order=primary.length?primary.map(quote).join(','):'rowid'
      const withRowid=kind==='workTrash'||!primary.length
      const statement=database.prepare('SELECT '+(withRowid?'rowid AS __archive_order,':'')+'* FROM '+quote(kind)+' ORDER BY '+order)
      statement.setReadBigInts(true)
      for(const row of statement.iterate()){
        const key=json(primary.length?primary.map(field=>encodeCell(row[field])):[encodeCell(row.__archive_order)])
        const payload=json([...columns,...(withRowid?['__archive_order']:[])].map(column=>[column,encodeCell(row[column])]))
        yield {domain,kind,key,target:json([input.workspace,domain,kind,key]),payload,sha:hash(payload)}
      }
    }
    for(const [name,item] of Object.entries(input.manifest.files[domain]).sort(([a],[b])=>a<b?-1:a>b?1:0)){
      assert.ok(name&&!path.isAbsolute(name)&&!name.split('/').includes('..'),'Invalid archived file location')
      const payload=json(item),key=json([name])
      yield {domain,kind:'archive-object',key,target:json([input.workspace,domain,'archive-object',key]),payload,sha:hash(payload)}
    }
  }
}

function* batches(input){
  let buffer=[],bytes=0
  for(const row of records(input)){
    const size=Buffer.byteLength(row.payload)
    if(buffer.length&&(buffer.length>=300||bytes+size>8*1024*1024)){
      yield buffer
      buffer=[];bytes=0
    }
    buffer.push(row);bytes+=size
  }
  if(buffer.length)yield buffer
}

function inspect(input){
  const db=input.db.workspace
  const required=['works','projects','books','docs','refs']
  const known=new Set(tables(db))
  assert.ok(required.every(name=>known.has(name)),'An expected knowledge source table is missing')
  assert.ok(tables(input.db.executor).includes('tasks'),'The retained tasks table is missing')
  const missing=db.prepare(`SELECT count(*) AS n FROM refs r
    LEFT JOIN docs d ON d.doc=r.doc AND d.work=r.work
    LEFT JOIN books b ON b.work=r.work AND b.version=r.version
    WHERE d.doc IS NULL OR b.work IS NULL`).get().n
  assert.equal(missing,0,'Source refs have missing books or chunks; resolve the source exception before importing')
  const totals={},issues=[]
  const scopeKey=(domain,kind)=>domain+'/'+kind
  for(const domain of domains){
    for(const table of tableDefinitions(input,domain)){
      if(!table.known)issues.push({domain,code:'unknown_table_retained_raw',locator:hash(table.kind).slice(0,16)})
      totals[scopeKey(domain,table.known?table.kind:'unknown-'+hash(table.kind).slice(0,16))]=
        input.db[domain].prepare('SELECT count(*) AS n FROM '+quote(table.kind)).get().n
    }
    totals[scopeKey(domain,'archive-object')]=Object.keys(input.manifest.files[domain]).length
  }
  const works=sqlRows(db,'SELECT * FROM works ORDER BY id')
  const trash=known.has('workTrash')?sqlRows(db,'SELECT * FROM workTrash ORDER BY rowid'):[]
  const projects=sqlRows(db,'SELECT * FROM projects ORDER BY projectId')
  const books=sqlRows(db,'SELECT * FROM books ORDER BY work,version')
  const heads=new Map(works.map(row=>[row.id,{...JSON.parse(row.data),updatedAt:row.updatedAt}]))
  const bins=new Map(trash.map(row=>[namespace(row.id),JSON.parse(row.summary)]))
  const maximumEdition=new Map()
  for(const row of books){
    assert.ok(heads.has(row.work)||bins.has(row.work),'An original edition has no retained owner')
    const info=JSON.parse(row.info)
    assert.equal(info.version,row.version,'Original edition metadata disagrees with its key')
    if(info.hash)assert.equal(info.hash,hash(row.original),'Original source digest disagrees with metadata')
    maximumEdition.set(row.work,row.version)
  }
  if(known.has('removedSources'))for(const row of sqlRows(db,'SELECT * FROM removedSources ORDER BY work'))
    maximumEdition.set(row.work,Math.max(maximumEdition.get(row.work)||0,row.version))
  for(const [scope,bin] of bins)maximumEdition.set(bin.workId,Math.max(maximumEdition.get(scope)||0,maximumEdition.get(bin.workId)||0))
  const projectOwner=new Map(projects.map(row=>[row.projectId,row.work]))
  for(const row of works){
    const work=heads.get(row.id)
    assert.equal(work.id,row.id,'Work identifier differs from its legacy key')
    assert.equal(work.revision,row.revision,'Work snapshot differs from its saved revision')
    assert.equal(work.title,row.title,'Work snapshot differs from its saved title')
    assert.ok(isDeepStrictEqual(work.projectIds,JSON.parse(row.projectIds))&&
      work.projectIds.every(id=>projectOwner.get(id)===row.id),'Legacy project ownership differs from work bindings')
  }
  for(const row of projects)assert.ok(heads.get(row.work)?.projectIds.includes(row.projectId),'Legacy owner references a missing project binding')
  const history=known.has('factHistory')?sqlRows(db,'SELECT * FROM factHistory ORDER BY work,kind,fact,revision'):[]
  for(const row of history)assert.ok((heads.has(row.work)||bins.has(row.work))&&own(facts,row.kind),'A legacy fact revision has no retained owner or kind')
  const bookKeys=new Map(books.map(row=>[json([row.work,row.version]),JSON.parse(row.info).total]))
  for(const row of sqlRows(db,'SELECT work,version,count(*) AS n FROM refs GROUP BY work,version')){
    assert.equal(row.n,bookKeys.get(json([row.work,row.version])),'Edition passage count differs from its metadata')
    bookKeys.delete(json([row.work,row.version]))
  }
  assert.ok([...bookKeys.values()].every(count=>count===0),'An original edition is missing its retained refs')
  const packages=sqlRows(input.db.executor,"SELECT status,count(*) AS n FROM tasks GROUP BY status")
  for(const row of packages)if(row.status==='uncertain')issues.push({domain:'executor',code:'unknown_receipt',count:row.n})
  const revisions=new Set(history.map(row=>row.work))
  const observedUnknown=works.filter(row=>!revisions.has(row.id)&&
    ['entities','relations','events'].some(kind=>heads.get(row.id)[kind]?.length)).length
  if(observedUnknown)issues.push({domain:'workspace',code:'legacy_work_without_fact_history',count:observedUnknown})
  return {works,trash,projects,books,history,heads,bins,maximumEdition,totals,issues}
}

const targetTables=['mesa_work','mesa_owner','mesa_record','mesa_source','mesa_passage','mesa_trash','mesa_outbox']
function connection(space){
  assert.match(space||'',/^migration-[a-z0-9-]{10,85}$/,'Use a new migration-* target space')
  const url=new URL(process.env.MESA_KB_MIGRATION_PG_URL||'')
  assert.ok(['postgresql:','postgres:'].includes(url.protocol)&&['127.0.0.1','[::1]'].includes(url.hostname)&&
    !url.search&&!url.hash&&/^\/mesa_migration_test(?:_[a-z0-9]+)*$/.test(url.pathname),
    'Use an isolated local database named mesa_migration_test')
  return {space,url:url.href}
}

async function engine(){
  const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..')
  const temp=await mkdtemp(path.join(tmpdir(),'mesa-migration-engine-'))
  const entry=path.join(temp,'engine.mjs')
  try{
    await build({stdin:{resolveDir:root,contents:[
      "export {pgTransaction,storedWorkMetadata,storedWorkObjects,readCurrent} from './scripts/workspaces/knowledgePg'",
      "export {sourceTokens} from './scripts/workspaces/knowledgePgSource'",
    ].join('\n')},bundle:true,platform:'node',format:'esm',target:'node22',outfile:entry})
    return await import(pathToFileURL(entry))
  }finally{await rm(temp,{recursive:true,force:true})}
}

const lock=(db,space)=>db.query('SELECT pg_advisory_xact_lock(1216,hashtext($1))',[space])
async function openRun(db,space,source,create){
  await lock(db,space)
  const installed=await db.query("SELECT to_regclass('mesa_migration_map') AS id")
  if(!installed.rows[0].id){
    await db.query("SELECT pg_advisory_xact_lock(hashtext('mesa-migration-structure'))")
    await db.query(migrationSchema)
  }
  const record=(await db.query('SELECT * FROM mesa_migration_run WHERE space=$1',[space])).rows[0]
  if(record){
    assert.equal(record.run,source.run,'Target is associated with another archive or conversion rule')
    return record
  }
  assert.ok(create,'Target migration run is missing')
  for(const table of targetTables)assert.equal((await db.query('SELECT 1 FROM '+table+' WHERE space=$1 LIMIT 1',[space])).rows.length,0,
    'Target space already has business data')
  await db.query('INSERT INTO mesa_migration_run(space,run,source_workspace,rule) VALUES($1,$2,$3,$4)',
    [space,source.run,source.workspace,rule])
  return {complete:false}
}

async function mapBatch(db,space,ordinal,rows,verifyOnly){
  const sha=fingerprint(rows.map(r=>[r.domain,r.kind,r.key,r.target,r.sha]))
  const checkpoint=(await db.query('SELECT sha256,records FROM mesa_migration_batch WHERE space=$1 AND ordinal=$2',[space,ordinal])).rows[0]
  if(checkpoint){
    assert.equal(checkpoint.sha256,sha,'Checkpoint differs from the frozen source')
    assert.equal(checkpoint.records,rows.length,'Checkpoint count differs from the frozen source')
    const mapped=await db.query('SELECT domain,kind,source_key,target_key,source_sha,target_sha,source_payload FROM mesa_migration_map WHERE space=$1 AND batch=$2 ORDER BY ordinal',
      [space,ordinal])
    assert.deepEqual(mapped.rows.map(row=>[row.domain,row.kind,row.source_key,row.target_key,row.source_sha,row.target_sha,hash(row.source_payload)]),
      rows.map(row=>[row.domain,row.kind,row.key,row.target,row.sha,row.sha,row.sha]),'Mapping differs from the archived payload')
    return false
  }
  assert.ok(!verifyOnly,'Expected checkpoint is absent')
  await db.query('INSERT INTO mesa_migration_batch VALUES($1,$2,$3,$4)',[space,ordinal,sha,rows.length])
  const values=rows.map((row,i)=>({...row,ordinal:i}))
  await db.query(`INSERT INTO mesa_migration_map
    SELECT $1,domain,kind,key,target,sha,sha,payload,$2,ordinal
    FROM json_to_recordset($3::json) AS r(domain text,kind text,key text,target text,sha text,payload text,ordinal int)`,
  [space,ordinal,json(values)])
  return true
}

function projected(source,plan,api){
  const refs=source.db.workspace.prepare(`SELECT r.*,d.hash,d.text FROM refs r
    JOIN docs d ON d.doc=r.doc AND d.work=r.work WHERE r.work=? AND r.version=? ORDER BY r.seq`)
  const canonical=new Set()
  const passages=[]
  for(const book of plan.books)for(const row of refs.iterate(book.work,book.version)){
    assert.equal(row.hash,hash(row.text),'Source chunk digest differs from its payload')
    const key=json([row.work,row.hash])
    const owner=!canonical.has(key)
    if(owner)canonical.add(key)
    passages.push({work:row.work,edition:row.version,seq:row.seq,chunk:row.chunkId,chapter:row.chapter,
      paragraph:row.paragraph,end:row.endParagraph,hash:row.hash,body:owner?row.text:null,
      tokens:owner?api.sourceTokens(row.text):null})
  }
  const records=new Map()
  function put(entry){
    records.set(json([entry.work,entry.kind,entry.id,entry.revision]),entry)
  }
  for(const row of plan.history)put({work:row.work,kind:facts[row.kind],id:row.fact,
    revision:row.revision,edition:row.edition,observed:row.observedAt,ordinal:0,action:row.action,payload:row.payload})
  for(const row of plan.works){
    const work=plan.heads.get(row.id)
    const current=api.storedWorkObjects(work)
    for(const record of records.values()){
      if(record.work!==row.id||record.revision!==row.revision)continue
      const expected=current.get(json([record.kind,record.id]))
      assert.ok(expected?isDeepStrictEqual(JSON.parse(record.payload),expected.value):record.payload===null,
        'Legacy current revision and audit payload disagree')
    }
    for(const item of current.values()){
      const existing=records.get(json([row.id,item.kind,item.id,row.revision]))
      if(existing){existing.ordinal=item.ordinal;continue}
      put({work:row.id,kind:item.kind,id:item.id,revision:row.revision,
        edition:plan.books.filter(b=>b.work===row.id).at(-1)?.version||0,observed:row.updatedAt,
        ordinal:item.ordinal,action:'snapshot',payload:json(item.value)})
    }
    // Some cleared or restored legacy heads can have removed facts whose
    // last retained history is older than the current head.
    const live=new Map()
    for(const value of records.values())if(value.work===row.id&&value.action!=='snapshot'&&value.revision<=row.revision){
      const key=json([value.kind,value.id]),prior=live.get(key)
      if(!prior||prior.revision<value.revision)live.set(key,value)
    }
    for(const [key,old] of live)if(old.payload!==null&&!current.has(key)){
      put({...old,revision:row.revision,observed:row.updatedAt,action:'snapshot',payload:null})
    }
  }
  return {passages,records:[...records.values()]}
}

async function publish(db,space,plan,data,api){
  for(const row of plan.works){
    await db.query('INSERT INTO mesa_work(space,work,revision,title,updated,projects,metadata,last_edition) VALUES($1,$2,$3,$4,$5,$6::json,$7::json,$8)',
      [space,row.id,row.revision,row.title,row.updatedAt,row.projectIds,json(api.storedWorkMetadata(plan.heads.get(row.id))),
        plan.maximumEdition.get(row.id)||0])
  }
  for(const row of plan.projects)await db.query('INSERT INTO mesa_owner VALUES($1,$2,$3)',[space,row.projectId,row.work])
  for(const row of plan.books)await db.query('INSERT INTO mesa_source VALUES($1,$2,$3,$4::jsonb,$5)',
    [space,row.work,row.version,row.info,row.original])
  for(const row of plan.trash){
    const bin=plan.bins.get(namespace(row.id))
    await db.query('INSERT INTO mesa_trash VALUES($1,$2,$3,$4::json,$5::json,$6,$7)',
      [space,row.id,bin.workId,row.summary,row.data,row.guard,plan.maximumEdition.get(bin.workId)||0])
  }
  for(let start=0;start<data.passages.length;start+=160){
    await db.query(`INSERT INTO mesa_passage
      SELECT $1,work,edition,seq,chunk,chapter,paragraph,"end",hash,body,tokens
      FROM json_to_recordset($2::json) AS r(work text,edition int,seq int,chunk text,chapter int,
        paragraph int,"end" int,hash text,body text,tokens text[])`,[space,json(data.passages.slice(start,start+160))])
  }
  for(let start=0;start<data.records.length;start+=300){
    await db.query(`INSERT INTO mesa_record
      SELECT $1,work,kind,id,revision,edition,observed,ordinal,action,payload::json
      FROM json_to_recordset($2::json) AS r(work text,kind text,id text,revision int,edition int,
        observed bigint,ordinal int,action text,payload text)`,[space,json(data.records.slice(start,start+300))])
  }
  for(const row of plan.works)await db.query('INSERT INTO mesa_outbox(space,work,revision,edition) VALUES($1,$2,$3,$4)',
    [space,row.id,row.revision,plan.books.filter(b=>b.work===row.id).at(-1)?.version||0])
}

async function semanticDiff(db,space,plan,data,api){
  const owners=(await db.query('SELECT project AS "projectId",work FROM mesa_owner WHERE space=$1 ORDER BY project COLLATE "C"',[space])).rows
  assert.deepEqual(owners.map(row=>[row.projectId,row.work]),plan.projects.map(row=>[row.projectId,row.work]))
  const heads=(await db.query('SELECT work,revision,title,updated::float8,last_edition FROM mesa_work WHERE space=$1 ORDER BY work COLLATE "C"',[space])).rows
  assert.deepEqual(heads.map(row=>[row.work,row.revision,row.title,row.updated,row.last_edition]),
    plan.works.map(row=>[row.id,row.revision,row.title,row.updatedAt,plan.maximumEdition.get(row.id)||0]))
  for(const work of plan.works)assert.deepEqual(await api.readCurrent(db,space,work.id),plan.heads.get(work.id),'Current work differs')
  const books=(await db.query('SELECT work,edition,info,original FROM mesa_source WHERE space=$1 ORDER BY work COLLATE "C",edition',[space])).rows
  assert.deepEqual(books.map(row=>[row.work,row.edition,row.info,hash(row.original)]),
    plan.books.map(row=>[row.work,row.version,JSON.parse(row.info),hash(row.original)]),'Retained original editions differ')
  const order=(a,b)=>{
    const lhs=json(a.slice(0,4)),rhs=json(b.slice(0,4))
    return lhs<rhs?-1:lhs>rhs?1:0
  }
  const pass=(await db.query(`SELECT p.work,p.edition,p.seq,p.chunk_id,p.chapter,p.paragraph,p.end_paragraph,p.hash,owner.body
    FROM mesa_passage p JOIN mesa_passage owner
    ON owner.space=p.space AND owner.work=p.work AND owner.hash=p.hash AND owner.body IS NOT NULL WHERE p.space=$1`,[space])).rows
  assert.deepEqual(pass.map(row=>[row.work,row.edition,row.seq,row.chunk_id,row.chapter,row.paragraph,row.end_paragraph,row.hash,hash(row.body)]).sort(order),
    data.passages.map(r=>[r.work,r.edition,r.seq,r.chunk,r.chapter,r.paragraph,r.end,r.hash,r.hash]).sort(order),'Original passage coordinates differ')
  const record=(await db.query('SELECT work,kind,object_id,revision,edition,observed::float8,ordinal,action,payload::text FROM mesa_record WHERE space=$1',[space])).rows
  assert.deepEqual(record.map(r=>[r.work,r.kind,r.object_id,r.revision,r.edition,r.observed,r.ordinal,r.action,r.payload]).sort(order),
    data.records.map(r=>[r.work,r.kind,r.id,r.revision,r.edition,r.observed,r.ordinal,r.action,r.payload]).sort(order),'Fact revisions differ')
  const deleted=(await db.query('SELECT id,work,summary::text,previous::text,guard,last_edition FROM mesa_trash WHERE space=$1 ORDER BY id COLLATE "C"',[space])).rows
  assert.deepEqual(deleted.map(r=>[r.id,r.work,r.summary,r.previous,r.guard,r.last_edition]),
    plan.trash.map(r=>{const bin=plan.bins.get(namespace(r.id));return [r.id,bin.workId,r.summary,r.data,r.guard,plan.maximumEdition.get(bin.workId)||0]}).sort(order),
    'Recycle protection or saved payload differs')
  return {missing:0,extra:0,changed:0,works:heads.length,links:owners.length,editions:books.length,
    passages:pass.length,recordRevisions:record.length,recycle:deleted.length}
}

export async function migrate(options){
  const started=performance.now(),source=await archiveInput(options.archive)
  try{
    const plan=inspect(source)
    const report={rule,manifestSha256:source.manifestSha256,run:source.run,sourceCounts:plan.totals,sourceExceptions:plan.issues,
      crossStoreAtomic:source.manifest.crossStoreAtomic,taskPolicy:'retained as encrypted archival rows; no scheduler migration'}
    if(options.command==='plan')return report
    const config=connection(options.space)
    const api=await engine()
    const transact=fn=>api.pgTransaction(config,fn)
    const verifyOnly=options.command==='verify'
    let initial=await transact(db=>openRun(db,config.space,source,!verifyOnly))
    let completed=0,reused=0,ordinal=0,rows=0
    for(const batch of batches(source)){
      ordinal++
      rows+=batch.length
      const wrote=await transact(async db=>{
        await lock(db,config.space)
        const state=(await db.query('SELECT complete FROM mesa_migration_run WHERE space=$1',[config.space])).rows[0]
        return mapBatch(db,config.space,ordinal,batch,verifyOnly||state.complete)
      })
      if(wrote)completed++
      else reused++
      if(options.limit&&completed>=options.limit)return {...report,complete:false,completed,reused,rows}
    }
    const verifiedObjects=verifyOnly||!initial.complete?await verifyObjects(source):undefined
    const data=projected(source,plan,api)
    const differences=await transact(async db=>{
      initial=await openRun(db,config.space,source,false)
      const counts=(await db.query(`SELECT
        (SELECT count(*)::int FROM mesa_migration_batch WHERE space=$1) AS batches,
        (SELECT count(*)::int FROM mesa_migration_map WHERE space=$1) AS rows`,[config.space])).rows[0]
      assert.deepEqual(counts,{batches:ordinal,rows},'Target mapping contains unmatched rows or checkpoints')
      if(!initial.complete){
        assert.ok(!verifyOnly,'The raw migration has not been published')
        for(const table of targetTables)assert.equal((await db.query('SELECT 1 FROM '+table+' WHERE space=$1 LIMIT 1',[config.space])).rows.length,0,
          'Target business records appeared before publishing')
        await publish(db,config.space,plan,data,api)
      }
      const diff=await semanticDiff(db,config.space,plan,data,api)
      if(!initial.complete)await db.query('UPDATE mesa_migration_run SET complete=true WHERE space=$1',[config.space])
      return diff
    })
    return {...report,complete:true,completed,reused,rows,verifiedObjects,differences,elapsedMs:Math.round(performance.now()-started)}
  }finally{for(const database of Object.values(source.db))database.close()}
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const {values:{archive,space,limit},positionals}=parseArgs({allowPositionals:true,options:{
    archive:{type:'string'},space:{type:'string'},limit:{type:'string'},
  }})
  const [command]=positionals
  try{
    assert.ok(['plan','import','verify'].includes(command)&&archive&&positionals.length===1,'Use plan, import or verify with --archive')
    if(limit!==undefined)assert.ok(command==='import'&&/^\d+$/.test(limit)&&Number(limit)>0,'Invalid batch limit')
    console.log(JSON.stringify(await migrate({archive,space,command,limit:Number(limit)}),null,2))
  }catch(error){
    console.error(error instanceof assert.AssertionError?error.message.split('\n')[0]:error.message)
    process.exitCode=1
  }
}
