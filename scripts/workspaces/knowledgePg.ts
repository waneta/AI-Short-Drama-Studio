import type {EventBranch} from '../../src/services/knowledge/eventBranches'
import {branchPreview,eventBranchUpdate} from './knowledgeBranches'
import {fingerprint} from './knowledgeSource'
import {persistedStoryReport} from './knowledgeSummaries'
import {queryLedger} from '../../src/services/knowledge/factLedger'
import path from 'node:path'
import {createRequire} from 'node:module'
import {randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {lstat,readFile} from 'node:fs/promises'
import type {SourceInfo,Work,TrashEntry} from '../../src/services/knowledge/types'
import {digest,validId} from './files'
import {conflict,emptyWork,prepareSave} from './knowledgeDomain'
import {withoutKnowledge} from './knowledgeRecycle'
import {authorDiscovery} from './knowledgeProjection'
import {embeddingKey,embedTexts,modelInfo} from './knowledgeModels'
import {graphSchema,queryGraph,expandAuthor} from './knowledgeGraph'
import {pgSourceSchema,pgSource,pgSourceInfo,hasPassageVectors} from './knowledgePgSource'
import {shareList,verifyNewCut} from './knowledgeAccess'
import {offlineDraft,offlineDecision} from './knowledgeOffline'
import {personalLabId} from '../../src/services/knowledge/lab'
import {counterpartId} from '../../src/services/knowledge/grants'

export type PgClient={query(sql:string,values?:unknown[]):Promise<{rows:any[]}>}
type Client=PgClient&{connect():Promise<void>;end():Promise<void>}
export type DbConfig={space:string;url:string;team?:boolean}

// Opt-in per workspace. A missing credential or a connection failure must
// never create an empty SQLite workspace beside the original database.
export async function pgMarker(folder:string):Promise<{space:string;team:boolean}|undefined>{
  const marker=path.join(folder,'postgres.json')
  const stat=await lstat(marker).catch(e=>{if(e.code!=='ENOENT')throw e})
  if(!stat)return
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>2048)throw Error('知识库工作区标识无效。')
  const {space,team}=JSON.parse(await readFile(marker,'utf8'))
  if(team!==undefined&&typeof team!=='boolean')throw Error('知识库访问模式无效。')
  validId(space)
  return {space,team:team===true}
}

export async function pgConfig(folder:string):Promise<DbConfig|undefined>{
  const config=await pgMarker(folder)
  if(!config)return
  if(await lstat(path.join(folder,'series.sqlite')).catch(e=>{if(e.code!=='ENOENT')throw e}))
    throw Error('同一目录检测到两种知识库，请先完成迁移核对。')
  const url=process.env.MESA_KB_PG_URL
  if(!url)throw Error('工作区需要 PostgreSQL，请检查服务器连接配置。')
  try{
    const endpoint=new URL(url)
    if(!['postgres:','postgresql:'].includes(endpoint.protocol)||endpoint.search||endpoint.hash||
      !['127.0.0.1','localhost','[::1]'].includes(endpoint.hostname)||!/^\/[a-zA-Z0-9_.-]+$/.test(endpoint.pathname))
      throw Error()
    if(endpoint.hostname==='localhost')endpoint.hostname='127.0.0.1'
    return {...config,url:endpoint.href}
  }catch{throw Error('试点数据库需要本机 PostgreSQL 地址和数据库名。')}
}

const offlineReceiptSchema=`CREATE TABLE IF NOT EXISTS mesa_offline_settings_receipt(
  space text,work text,draft text,digest text NOT NULL,revision int NOT NULL,
  PRIMARY KEY(space,work,draft)
);
`

const schema=`
CREATE TABLE IF NOT EXISTS mesa_work(
  space text, work text, revision int NOT NULL, title text NOT NULL, updated bigint NOT NULL,
  projects json NOT NULL, metadata json NOT NULL, last_edition int NOT NULL DEFAULT 0,
  PRIMARY KEY(space,work)
);
CREATE TABLE IF NOT EXISTS mesa_owner(
  space text,project text,work text NOT NULL, PRIMARY KEY(space,project)
);
CREATE INDEX IF NOT EXISTS mesa_owner_work ON mesa_owner(space,work);
CREATE TABLE IF NOT EXISTS mesa_record(
  space text, work text, kind text, object_id text, revision int, edition int NOT NULL,
  observed bigint NOT NULL, ordinal int NOT NULL, action text NOT NULL, payload json,
  PRIMARY KEY(space,work,kind,object_id,revision)
);
CREATE TABLE IF NOT EXISTS mesa_outbox(
  space text,work text NOT NULL,revision int NOT NULL,edition int NOT NULL,seq bigserial,
  processed_at timestamptz, PRIMARY KEY(space,seq)
);
CREATE INDEX IF NOT EXISTS mesa_outbox_pending ON mesa_outbox(space,seq) WHERE processed_at IS NULL;
CREATE INDEX IF NOT EXISTS mesa_outbox_latest ON mesa_outbox(space,work,seq DESC);
CREATE TABLE IF NOT EXISTS mesa_trash(
  space text,id text,work text NOT NULL,summary json NOT NULL,previous json NOT NULL,
  guard text, last_edition int NOT NULL, PRIMARY KEY(space,id)
);
`+pgSourceSchema+offlineReceiptSchema

// The optional pg driver lives outside the default renderer/desktop bundle.
export async function pgTransaction<T>(config:DbConfig,fn:(db:PgClient)=>Promise<T>):Promise<T>{
  const from=path.resolve(process.env.MESA_KB_PG_DRIVER_DIR||'scripts/knowledge-engine','package.json')
  let db:Client
  try{
    const {Client}=createRequire(from)('pg')
    db=new Client({connectionString:config.url,connectionTimeoutMillis:5000,application_name:'mesa-creation'})
    await db.connect()
  }catch{throw Error('无法连接创作数据库，请检查 pg 驱动、数据库和服务端连接配置。')}
  try{
    await db.query('BEGIN')
    await db.query("SET LOCAL lock_timeout = '5s'")
    const installed=await db.query("SELECT to_regclass('mesa_work') AS id")
    if(!installed.rows[0].id){
      await db.query("SELECT pg_advisory_xact_lock(hashtext('mesa-schema-1'))")
      await db.query(schema)
    }
    const result=await fn(db)
    await db.query('COMMIT')
    return result
  }catch(e:any){
    await db.query('ROLLBACK').catch(()=>{})
    if(e.code==='23505')conflict('该项目已经关联其他作品或版本发生冲突，请刷新。')
    if(e.code)throw Error('创作数据库事务失败，请核对数据库状态并重试。'+(/^[0-9A-Z]{5}$/.test(e.code)?' ('+e.code+')':''))
    throw e
  }finally{await db.end()}
}

const collections=['entities','relations','events','episodes','memories','memoryBranches','beliefs','assets','decisions','knowledgeLedger','eventBranches'] as const
type Kind=typeof collections[number]
export function storedWorkObjects(w:Work){
  const map=new Map<string,{kind:Kind;id:string;ordinal:number;value:any}>()
  for(const kind of collections){
    const rows:readonly ({id?:string;version?:number;name?:string}|EventBranch)[]=w[kind]||[]
    for(const [ordinal,value] of rows.entries()){
      const row=value as {id?:string;version?:number;name?:string}
      const id=kind==='eventBranches'?(value as EventBranch).fork.id:kind==='memoryBranches'?row.name:
        kind==='memories'||kind==='knowledgeLedger'?JSON.stringify([row.id,row.version]):row.id
      const key=JSON.stringify([kind,id])
      if(typeof id!=='string'||!id||map.has(key))throw Error('记录编号缺失或重复。')
      map.set(key,{kind,id,ordinal,value})
    }
  }
  return map
}

// Append only changed records. Keep original JSON field order for signed
// snapshots; the metadata row contains no duplicate object collections.
export function storedWorkMetadata(w:Work){
  const meta={...w} as Partial<Work>
  for(const kind of collections)if(meta[kind]!==undefined)meta[kind]=[]
  return meta
}
export async function commit(db:PgClient,space:string,prior:Work|undefined,w:Work,edition:number,lastEdition=edition,
  mode:'save'|'clear'|'restore'='save'){
  const before:ReturnType<typeof storedWorkObjects>=prior?storedWorkObjects(prior):new Map()
  const changes=[] as {kind:string;id:string;pos:number;action:string;value?:unknown}[]
  for(const [key,row] of storedWorkObjects(w)){
    const old=before.get(key)
    before.delete(key)
    if(mode==='clear'||!old||row.ordinal!==old.ordinal||!isDeepStrictEqual(row.value,old.value))
      changes.push({kind:row.kind,id:row.id,pos:row.ordinal,action:old?'update':mode==='restore'?'restore':'create',value:row.value})
  }
  for(const old of before.values())changes.push({kind:old.kind,id:old.id,pos:old.ordinal,action:'delete'})
  const meta=storedWorkMetadata(w)
  await db.query(`INSERT INTO mesa_work(space,work,revision,title,updated,projects,metadata,last_edition)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(space,work) DO UPDATE SET
    revision=EXCLUDED.revision,title=EXCLUDED.title,updated=EXCLUDED.updated,projects=EXCLUDED.projects,
    metadata=EXCLUDED.metadata,last_edition=EXCLUDED.last_edition`,
    [space,w.id,w.revision,w.title,w.updatedAt,JSON.stringify(w.projectIds),JSON.stringify(meta),lastEdition])
  if(changes.length)await db.query(`INSERT INTO mesa_record
    SELECT $1,$2,c.kind,c.id,$3,$4,$5,c.pos,c.action,c.value
    FROM json_to_recordset($6::json) AS c(kind text,id text,pos int,action text,value json)`,
    [space,w.id,w.revision,edition,w.updatedAt,JSON.stringify(changes)])
  if(!prior||!isDeepStrictEqual(prior.projectIds,w.projectIds)){
    await db.query('DELETE FROM mesa_owner WHERE space=$1 AND work=$2',[space,w.id])
    if(w.projectIds.length)await db.query('INSERT INTO mesa_owner SELECT $1,unnest($2::text[]),$3',[space,w.projectIds,w.id])
  }
  await notify(db,space,w,edition)
}

async function notify(db:PgClient,space:string,w:Work,edition:number){
  await db.query('INSERT INTO mesa_outbox(space,work,revision,edition) VALUES($1,$2,$3,$4)',[space,w.id,w.revision,edition])
}
export async function readCurrent(db:PgClient,space:string,work:string):Promise<Work|undefined>{
  const args=[space,work]
  const head=(await db.query('SELECT metadata FROM mesa_work WHERE space=$1 AND work=$2',args)).rows[0]
  if(!head)return
  const w:Work=head.metadata
  const rows=await db.query(`SELECT kind,payload FROM (
    SELECT DISTINCT ON(kind,object_id) kind,object_id,ordinal,payload FROM mesa_record
    WHERE space=$1 AND work=$2 AND revision<=$3 ORDER BY kind,object_id,revision DESC
  ) current_rows WHERE payload IS NOT NULL ORDER BY kind,ordinal`,[...args,w.revision])
  for(const row of rows.rows){
    const items=w[row.kind as Kind] as unknown[]
    if(!items)throw Error('作品记录与修订不一致。')
    items.push(row.payload)
  }
  return w
}

async function history(db:PgClient,space:string,w:Work,input:any){
  const map={entity:'entities',relation:'relations',event:'events'} as const
  const {kind,factId,before,asOf=w.revision}=input
  if(input.scope!=='author'||input.episodeId!==undefined||input.viewerId!==undefined||
    !Object.hasOwn(map,kind)||typeof factId!=='string'||!factId||
    !Number.isSafeInteger(asOf)||asOf<1||asOf>w.revision||
    (before!==undefined&&(!Number.isSafeInteger(before)||before<1||before>asOf)))throw Error('记录范围或修订号无效。')
  const {rows}=await db.query(`SELECT revision,observed::float8 AS "observedAt",edition,action,payload FROM mesa_record
    WHERE space=$1 AND work=$2 AND kind=$3 AND object_id=$4 AND revision<=$5 AND action<>'snapshot' ORDER BY revision DESC LIMIT 7`,
    [space,w.id,map[kind as keyof typeof map],factId,before===undefined?asOf:before-1])
  return {asOf,rows:rows.slice(0,6),next:rows.length>6?rows[5].revision:undefined}
}

// Move all editions as one unit. The trash namespace is outside validId().
async function move(db:PgClient,space:string,from:string,to:string|null,source:boolean,records:boolean){
  const vector=source&&await hasPassageVectors(db)
  const tables=[...(source?['mesa_source','mesa_passage']:[]),...(vector?['mesa_passage_vector']:[]),...(records?['mesa_record']:[])]
  for(const table of tables){
    if(to===null)await db.query('DELETE FROM '+table+' WHERE space=$1 AND work=$2',[space,from])
    else await db.query('UPDATE '+table+' SET work=$3 WHERE space=$1 AND work=$2',[space,from,to])
  }
}
const guard=(w:Work)=>digest({...w,updatedAt:0,revision:0})
async function recycle(db:PgClient,space:string,w:Work,info:SourceInfo|null,last:number,input:any){
  const {kind}=input
  if(!['source','work','clear'].includes(kind)||kind==='source'&&!info)throw Error('请核对移除范围。')
  if(input.confirmation!==w.title)throw Error('请完整输入作品名称，注意空格和标点。')
  const protectedIds=new Set(w.assets.map(a=>a.entityId).filter(Boolean))
  const entry:TrashEntry={id:randomUUID(),workId:w.id,title:w.title,kind,deletedAt:Date.now(),
    revision:w.revision,version:info?.version??0,chapters:info?.chapters.length??0,chunks:info?.total??0,
    episodes:w.episodes.length,projects:w.projectIds.length,assets:w.assets.length,
    facts:w.events.length+w.relations.length+w.entities.filter(e=>kind!=='clear'||!protectedIds.has(e.id)).length}
  await move(db,space,w.id,'trash:'+entry.id,kind!=='clear',kind!=='source')
  let check=null
  if(kind==='work'){
    await db.query('DELETE FROM mesa_owner WHERE space=$1 AND work=$2',[space,w.id])
    await db.query('DELETE FROM mesa_work WHERE space=$1 AND work=$2',[space,w.id])
    await notify(db,space,w,0)
  }else{
    const next=kind==='clear'?withoutKnowledge(w,protectedIds):{...w,analysis:undefined}
    const updated={...next,revision:w.revision+1,updatedAt:Date.now()}
    // On clear, retained records need a new baseline and removed objects a
    // tombstone, even though their previous versions now live in trash.
    await commit(db,space,w,updated,kind==='clear'?entry.version:0,last,kind==='clear'?'clear':'save')
    check=guard(updated)
  }
  await db.query('INSERT INTO mesa_trash VALUES($1,$2,$3,$4,$5,$6,$7)',
    [space,entry.id,w.id,JSON.stringify(entry),JSON.stringify(w),check,last])
  return entry
}

async function recover(db:PgClient,space:string,input:any){
  validId(input.trashId)
  const args=[space,input.trashId]
  const record=(await db.query('SELECT * FROM mesa_trash WHERE space=$1 AND id=$2 FOR UPDATE',args)).rows[0]
  if(!record)conflict('回收记录已失效。')
  const w:Work=record.previous,{kind,version}=record.summary as TrashEntry
  const key='trash:'+input.trashId
  let result:true|Work=true
  if(input.op==='purge'){
    if(w.title!==input.confirmation)throw Error('请完整输入作品名称。')
    await move(db,space,key,null,kind!=='clear',kind!=='source')
  }else{
    const current=await readCurrent(db,space,w.id)
    const edition=(await pgSourceInfo(db,space,w.id))?.version||0
    if(kind==='work'?!!current:!current||guard(current)!==record.guard||edition!==(kind==='clear'?version:0))
      conflict('作品或原著已有变动，不能覆盖。')
    if(current){
      const head=await db.query('SELECT last_edition FROM mesa_work WHERE space=$1 AND work=$2',[space,w.id])
      if(head.rows[0].last_edition!==record.last_edition)conflict('原著已有新版本，不能恢复旧记录。')
    }
    await move(db,space,key,w.id,kind!=='clear',kind!=='source')
    result={...w,revision:(current?.revision??w.revision)+1,updatedAt:Date.now()}
    // Reattach the saved record history without duplicating unchanged objects.
    if(kind==='work'){
      await db.query('INSERT INTO mesa_owner SELECT $1,unnest($2::text[]),$3',[space,w.projectIds,w.id])
    }
    await commit(db,space,current??w,result,version,record.last_edition,'restore')
  }
  await db.query('DELETE FROM mesa_trash WHERE space=$1 AND id=$2',args)
  return result
}

export async function pgRequest(config:DbConfig,input:any,root?:string){
  const {space}=config
  const op=input?.op
  if(op==='models')return modelInfo()
  return pgTransaction(config,async db=>{
    // Restores may change ownership of a project across works. Normal reads
    // and writes use a shared workspace lock followed by a per-work lock.
    const exclusive=['restore','purge','personalLab'].includes(op)||op==='save'&&(input.work?.grants?.length||input.work?.receipts?.length)
    await db.query(exclusive?'SELECT pg_advisory_xact_lock(1216,hashtext($1))':
      'SELECT pg_advisory_xact_lock_shared(1216,hashtext($1))',[space])
    if(op==='personalLab'){
      const existing=await readCurrent(db,space,personalLabId)
      if(existing)return existing
      const w={...emptyWork('个人灵感夹'),id:personalLabId}
      await commit(db,space,undefined,w,0)
      return w
    }
    if(input.workId===personalLabId||input.id===personalLabId)throw Error('请通过个人灵感夹查看资料。')
    if(op==='list')return (await db.query(`SELECT work AS id,title,revision,updated::float8 AS "updatedAt",
      projects AS "projectIds" FROM mesa_work WHERE space=$1 AND work<>$2 ORDER BY updated DESC`,[space,personalLabId])).rows
    if(op==='create'){
      const w=emptyWork(input.title)
      await commit(db,space,undefined,w,0)
      return w
    }
    if(op==='trashList')return (await db.query(`SELECT summary FROM mesa_trash WHERE space=$1
      ORDER BY (summary->>'deletedAt')::bigint DESC`,[space])).rows.map(r=>r.summary)
    if(op==='restore'||op==='purge')return recover(db,space,input)
    const id=op==='save'?input.work?.id:op==='get'?input.id:input.workId
    validId(id)
    await db.query(['save','import','index','recycle','eventBranch','offlineSettingsApply'].includes(op)?
      'SELECT pg_advisory_xact_lock(1217,hashtext($1))':'SELECT pg_advisory_xact_lock_shared(1217,hashtext($1))',
      [JSON.stringify([space,id])])
    const header=(await db.query('SELECT revision,last_edition FROM mesa_work WHERE space=$1 AND work=$2',[space,id])).rows[0]
    if(!header)throw Error('作品不存在。')
    if(['chapter','search','original','info','index'].includes(op))return pgSource(db,space,id,input)
    const w=await readCurrent(db,space,id)
    if(!w)throw Error('作品不存在。')
    if(op==='get')return w
    if(op==='invitations'||op==='sharedInputs'){
      const rows=await db.query(`SELECT work FROM mesa_work WHERE space=$1 AND work<>$2 AND
        (metadata::jsonb->'grants') @> jsonb_build_array(jsonb_build_object('targetId',$2::text)) ORDER BY work`,[space,id])
      const candidates:Work[]=[]
      for(const row of rows.rows){
        await db.query('SELECT pg_advisory_xact_lock_shared(1217,hashtext($1))',[JSON.stringify([space,row.work])])
        const current=await readCurrent(db,space,row.work)
        if(current)candidates.push(current)
      }
      return shareList(w,candidates,input)
    }
    const info=await pgSourceInfo(db,space,id),edition=info?.version||0
    if((op==='save'||op==='import')&&input.expectedVersion!==edition)conflict('原著已变更，请刷新。')
    if(op==='import'){
      const next=await pgSource(db,space,id,{...input,lastEdition:header.last_edition}) as SourceInfo
      if(next.version!==edition){
        w.updatedAt=Date.now()
        await db.query('UPDATE mesa_work SET last_edition=$3,updated=$4,metadata=$5 WHERE space=$1 AND work=$2',
          [space,id,next.version,w.updatedAt,JSON.stringify(storedWorkMetadata(w))])
        await notify(db,space,w,next.version)
      }
      return next
    }
    if(op==='offlineSettingsPreview'||op==='offlineSettingsApply'){
      const checked=offlineDraft(input,w,edition)
      const hasReceipts=(await db.query("SELECT to_regclass('mesa_offline_settings_receipt') AS id")).rows[0].id
      if(!hasReceipts){
        await db.query("SELECT pg_advisory_xact_lock(hashtext('mesa-offline-settings-schema-1'))")
        await db.query(offlineReceiptSchema)
      }
      const {rows}=await db.query('SELECT digest,revision FROM mesa_offline_settings_receipt WHERE space=$1 AND work=$2 AND draft=$3',
        [space,id,checked.draft.id])
      const {preview,update}=offlineDecision(w,edition,input,checked,rows[0])
      if(op==='offlineSettingsPreview')return preview
      if(!update)return {work:w,appliedRevision:preview.appliedRevision}
      const next=update.title===w.title&&update.style===w.style?w:prepareSave(w,{...w,...update},info,edition)
      if(next!==w)await commit(db,space,w,next,edition,header.last_edition)
      await db.query('INSERT INTO mesa_offline_settings_receipt VALUES($1,$2,$3,$4,$5)',
        [space,id,checked.draft.id,checked.digest,next.revision])
      return {work:next,appliedRevision:next.revision}
    }
    if(op==='save'){
      const other=counterpartId(w,input.work)
      const next=prepareSave(w,input.work,info,input.expectedVersion,other?await readCurrent(db,space,other):undefined)
      const evidence=next.knowledgeLedger?.at(-1)
      if(evidence?.kind==='evidence'&&!evidence.withdrawn&&evidence.recordedRevision===next.revision){
        const {source:ref}=evidence
        const rows=await db.query(`SELECT owner.body FROM mesa_passage p JOIN mesa_passage owner
          ON owner.space=p.space AND owner.work=p.work AND owner.hash=p.hash AND owner.body IS NOT NULL
          WHERE p.space=$1 AND p.work=$2 AND p.edition=$3 AND p.chapter=$4 AND p.chunk_id=$5
          AND p.paragraph<=$6 AND p.end_paragraph>=$6`,[space,id,ref.version,ref.chapter,ref.chunkId,ref.paragraph])
        if(!rows.rows[0]||fingerprint(rows.rows[0].body)!==evidence.digest)throw Error('出处片段与摘要不一致。')
      }
      await verifyNewCut(root,w,next)
      await commit(db,space,w,next,edition,header.last_edition)
      return next
    }
    if(op==='searchNotes')throw Error('此工作区的作者资料请从图谱入口检索。')
    if(w.revision!==input.revision||input.expectedVersion!==edition)conflict('作品或原著已变更，请刷新。')
    if(op==='storySummaries'){
      if(!root)throw Error('全剧报告需要工作区目录。')
      return persistedStoryReport(root,w,info,input.scope)
    }
    if(op==='ledger')return queryLedger(w,info,input.query)
    if(op==='eventBranchPreview')return branchPreview(w,info,input.branchId)
    if(op==='eventBranch'){
      const next=prepareSave(w,eventBranchUpdate(w,info,input.action),info,edition,undefined,true)
      await commit(db,space,w,next,edition,header.last_edition)
      return next
    }
    if(op==='history')return history(db,space,w,input)
    if(op==='graph'){
      // A transient graph projection uses the same audience/character rules.
      // Nothing is written to the local workspace or reused across scopes.
      const {DatabaseSync}=await import('node:sqlite')
      const projection=new DatabaseSync(':memory:')
      try{
        projection.exec(graphSchema)
        const page=queryGraph(projection,w,info,input.query??{})
        const graphUrl=process.env.MESA_KB_NEO4J_URL,vectorUrl=process.env.MESA_KB_QDRANT_URL
        if(input.query?.related===true&&graphUrl&&vectorUrl){
          try{
            const model=embeddingKey()
            if(!model)throw Error()
            const result=await authorDiscovery(db,space,w,info,page.items.map(n=>n.key),input.query.query,{
              model,graphUrl,vectorUrl,graphAuth:process.env.MESA_KB_NEO4J_AUTH||'',vectorKey:process.env.MESA_KB_QDRANT_KEY,
              embed:async texts=>(await embedTexts(texts,true)).map(v=>Array.from(v))})
            if(result){
              expandAuthor(projection,id,page,result.vector,result.related)
              page.indexHint='已核对本机图索引和语义候选'
            }else page.indexHint='索引尚未就绪，仅查当前作品关系'
          }catch{page.indexHint='本机索引暂不可用，仅查当前作品关系'}
        }
        return page
      }finally{projection.close()}
    }
    if(op==='recycle')return recycle(db,space,w,info,header.last_edition,input)
    throw Error('不支持该创作数据库操作。')
  })
}
