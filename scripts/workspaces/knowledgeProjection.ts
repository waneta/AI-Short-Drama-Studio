import {labMemoryAvailable} from '../../src/services/knowledge/lab'
import {createHash} from 'node:crypto'
import {readCurrent} from './knowledgePg'
import {pgSourceInfo} from './knowledgePgSource'
import {needsReview} from '../../src/services/knowledge/revisions'
import {graphKey} from '../../src/services/knowledge/graphTypes'
import {causalIndex} from '../../src/services/knowledge/traceImpact'
import {latestMemories} from '../../src/services/knowledge/workMemories'
import type {Work,SourceInfo,SourceRef} from '../../src/services/knowledge/types'

export type PgClient={query(sql:string,values?:unknown[]):Promise<{rows:any[]}>}
export type ProjectionOptions={
  graphUrl:string;graphAuth:string;vectorUrl:string;vectorKey?:string
  embed:(texts:string[])=>Promise<number[][]>;model:string
}
type Stamp={scope:string;seq:number;revision:number;edition:number}
type Node={id:string;text:string;version?:number}
type Edge={from:string;to:string;label:string}
type Projection={nodes:Node[];edges:Edge[]}
const hash=(...input:unknown[])=>createHash('sha256').update(JSON.stringify(input)).digest('hex')
const collection=(model:string)=>'mesa_author_v1_'+hash(model).slice(0,24)
const owned=/^mesa_author_v1_[a-f0-9]{24}$/
function pointId(stamp:Stamp,id:string){
  const bytes=Buffer.from(hash(stamp.scope,stamp.seq,id),'hex').subarray(0,16)
  bytes[6]=(bytes[6]&15)|0x50
  bytes[8]=(bytes[8]&63)|0x80
  return bytes.toString('hex')
}

// This allowlist is for local AUTHOR candidate search only. Never index
// role beliefs, private event contents, descriptions, source text or notes.
function project(w:Work|undefined,info:SourceInfo|null):Projection{
  const nodes:Node[]=[],edges:Edge[]=[]
  if(!w)return {nodes,edges}
  const experiments=new Set([...(w.memoryBranches||[]).map(b=>b.name),
    ...(w.eventBranches||[]).map(b=>b.name)])
  const valid=(r:{source?:SourceRef;inferred?:boolean;rejected?:boolean})=>
    !r.inferred&&!r.rejected&&(!r.source||info&&info.chapters[r.source.chapter-1]&&!needsReview(r.source,info))
  const safe=(s:string)=>typeof s==='string'&&!!s.trim()&&s.length<=600&&
    !/(?:https?:\/\/|bearer\s|basic\s+[A-Za-z0-9+/]{8}|(?:password|api[-_ ]?key|secret|token|凭据|密钥|密码)\s*[:=：]|sk-[A-Za-z0-9_-]{12})/i.test(s)
  const entity=(id:string)=>graphKey('entity',id),event=(id:string)=>graphKey('event',id)
  const names=new Map<string,string>()
  for(const e of w.entities){
    if(!valid(e)||!safe(e.name)||!safe(e.id))continue
    names.set(e.id,e.name)
    nodes.push({id:entity(e.id),text:e.name})
  }
  const events=w.events.filter(e=>valid(e)&&safe(e.id)&&safe(e.title)&&!experiments.has(e.branch)&&!e.knownBy?.length&&
    !e.changes.some(c=>c.knownBy?.length)&&e.entityIds.every(id=>names.has(id)))
  for(const e of events){
    const id=event(e.id)
    nodes.push({id,text:e.title})
    for(const key of new Set(e.entityIds))edges.push({from:entity(key),to:id,label:'参与'})
  }
  for(const [cause,effects] of causalIndex(events).after)
    for(const effect of effects)edges.push({from:event(cause),to:event(effect.id),label:'导致'})
  for(const r of w.relations){
    if(!valid(r)||!safe(r.id)||!safe(r.label)||experiments.has(r.branch)||!names.has(r.from)||!names.has(r.to))continue
    const id=graphKey('relation',r.id)
    nodes.push({id,text:names.get(r.from)+' · '+r.label+' · '+names.get(r.to)})
    edges.push({from:entity(r.from),to:id,label:'起点'},{from:id,to:entity(r.to),label:'终点'})
  }
  for(const m of latestMemories(w)){
    if(!labMemoryAvailable(w,m.id)||m.status!=='confirmed'||m.kind==='idea'||experiments.has(m.branch)||!safe(m.id)||!safe(m.text)||
      m.entityId&&!names.has(m.entityId))continue
    const id=graphKey('memory',m.id)
    nodes.push({id,text:m.text,version:m.version})
    if(m.entityId)edges.push({from:id,to:entity(m.entityId),label:'适用对象'})
  }
  return {nodes,edges}
}

function endpoint(raw:string){
  let u:URL
  try{u=new URL(raw)}catch{throw Error('请配置本机索引服务地址。')}
  if(!['http:','https:'].includes(u.protocol)||!['localhost','127.0.0.1','[::1]'].includes(u.hostname)||
    u.username||u.password||u.pathname!=='/'||u.search||u.hash)throw Error('索引只允许本机 HTTP(S) 根地址。')
  // Avoid name resolution or accidentally following a redirect off host.
  if(u.hostname==='localhost')u.hostname='127.0.0.1'
  return u.origin
}
function clients(o:ProjectionOptions){
  const graph=endpoint(o.graphUrl),vector=endpoint(o.vectorUrl)
  if(!o.model.trim()||/[\r\n]/.test(o.graphAuth+(o.vectorKey||'')))throw Error('索引服务配置无效。')
  const auth=o.graphAuth.startsWith('Basic ')?o.graphAuth:'Basic '+Buffer.from(o.graphAuth).toString('base64')
  async function request(url:string,method:string,headers:Record<string,string>,body?:unknown,allowConflict=false){
    let res:Response
    try{
      res=await fetch(url,{method,headers:{'content-type':'application/json',...headers},
        redirect:'error',signal:AbortSignal.timeout(60000),body:body===undefined?undefined:JSON.stringify(body)})
    }catch{throw Error('本机索引连接失败，请检查地址与进程。')}
    if(allowConflict&&res.status===409)return
    if(!res.ok)throw Error('本机索引写入或查询失败，HTTP '+res.status)
    try{return await res.json() as any}catch{throw Error('本机索引响应格式无效。')}
  }
  async function neo(statements:{statement:string;parameters?:unknown}[]){
    const r=await request(graph+'/db/neo4j/tx/commit','POST',o.graphAuth?{authorization:auth}:{},{statements})
    if(!Array.isArray(r?.errors)||r.errors.length||r.results?.length!==statements.length)
      throw Error('Neo4j 事务失败，请检查本机索引。')
    return r.results
  }
  async function q(path:string,method='GET',body?:unknown,allowConflict=false){
    const r=await request(vector+'/collections'+path,method,o.vectorKey?{'api-key':o.vectorKey}:{},body,allowConflict)
    if(allowConflict&&r===undefined)return
    if(r?.status!=='ok'||r.result==null||r.result===false||path.includes('wait=true')&&r.result.status!=='completed')
      throw Error('Qdrant 未确认索引操作。')
    return r.result
  }
  return {neo,q}
}
type Services=ReturnType<typeof clients>

async function writeGraph({neo}:Services,stamp:Stamp,p:Projection){
  // DDL uses a separate transaction. Keep a no-content watermark after
  // deletion so a timed-out earlier request cannot republish removed data.
  await neo([{statement:'CREATE INDEX mesa_author_scope IF NOT EXISTS FOR (n:MesaAuthorV1) ON (n.scope,n.id)'}])
  const guard='MATCH (g:MesaAuthorHeadV1 {scope:$scope,seq:$seq}) '
  await neo([
    {statement:'MERGE (g:MesaAuthorHeadV1 {scope:$scope}) SET g.seq=CASE WHEN g.seq IS NULL OR g.seq<$seq THEN $seq ELSE g.seq END',parameters:stamp},
    {statement:guard+'MATCH (n:MesaAuthorV1 {scope:$scope}) DETACH DELETE n',parameters:stamp},
    {statement:guard+'UNWIND $nodes AS item CREATE (n:MesaAuthorV1) SET n=item, n.scope=$scope, n.seq=$seq, n.revision=$revision, n.edition=$edition',
      parameters:{...stamp,nodes:p.nodes}},
    {statement:guard+'UNWIND $edges AS edge MATCH (a:MesaAuthorV1 {scope:$scope,id:edge.from}), (b:MesaAuthorV1 {scope:$scope,id:edge.to}) '+
      'CREATE (a)-[:MESA_LINK {label:edge.label}]->(b)',parameters:{...stamp,edges:p.edges}}
  ])
}

async function vectors(o:ProjectionOptions,texts:string[],size?:number){
  const values=await o.embed(texts)
  if(!Array.isArray(values)||values.length!==texts.length||values.some(v=>!Array.isArray(v)||!v.length||
    v.length>16384||v.length!==(size??values[0].length)||!v.every(Number.isFinite)||!v.some(n=>n!==0)))
    throw Error('本机嵌入模型返回的向量数量或维度无效。')
  return values
}
const match=(key:string,value:string|number)=>({key,match:{value}})
async function writeVectors({q}:Services,o:ProjectionOptions,stamp:Stamp,p:Projection){
  const listed=await q('')
  if(!Array.isArray(listed.collections))throw Error('无法读取本机向量集合。')
  const names=new Set<string>(listed.collections.map((x:{name:string})=>x.name).filter((n:string)=>owned.test(n)))
  const name=collection(o.model)
  let size:number|undefined
  for(let start=0;start<p.nodes.length;start+=32){
    const batch=p.nodes.slice(start,start+32)
    const values=await vectors(o,batch.map(n=>n.text),size)
    size=values[0].length
    if(!names.has(name)){
      // Concurrent workers for other works may initialize the same model.
      await q('/'+name,'PUT',{vectors:{size,distance:'Cosine'}},true)
      names.add(name)
    }
    const points=batch.map(({id},i)=>({id:pointId(stamp,id),vector:values[i],payload:{...stamp,id}}))
    await q('/'+name+'/points?wait=true','PUT',{points})
  }
  for(const n of names){
    // Never delete a later generation, even after network timeout/retry.
    const range=n===name&&p.nodes.length?{lt:stamp.seq}:{lte:stamp.seq}
    await q('/'+n+'/points/delete?wait=true','POST',{filter:{must:[match('scope',stamp.scope),{key:'seq',range}]}})
  }
}

async function latest(db:PgClient,space:string,work:string){
  return (await db.query('SELECT seq, revision, edition, processed_at FROM mesa_outbox WHERE space=$1 AND work=$2 ORDER BY seq DESC LIMIT 1',
    [space,work])).rows[0]
}

// Schedule fresh generations for this workspace after index loss or a model
// change. Leave already queued heads in place, including deletion notices.
export async function enqueueProjectionRebuild(db:PgClient,space:string):Promise<number>{
  await db.query('SELECT pg_advisory_xact_lock(1216,hashtext($1))',[space])
  const {rows}=await db.query(`WITH latest AS (
    SELECT DISTINCT ON (work) work,revision,edition,processed_at
    FROM mesa_outbox WHERE space=$1 ORDER BY work,seq DESC
  ), desired AS (
    SELECT w.work,w.revision,COALESCE(s.edition,0) AS edition
    FROM mesa_work w LEFT JOIN LATERAL (
      SELECT edition FROM mesa_source
      WHERE space=w.space AND work=w.work ORDER BY edition DESC LIMIT 1
    ) s ON TRUE WHERE w.space=$1
    UNION ALL
    SELECT l.work,l.revision,0 FROM latest l
    WHERE NOT EXISTS (SELECT 1 FROM mesa_work w WHERE w.space=$1 AND w.work=l.work)
  ), queued AS (
    INSERT INTO mesa_outbox(space,work,revision,edition)
    SELECT $1,d.work,d.revision,d.edition FROM desired d
    LEFT JOIN latest l ON l.work=d.work
    WHERE l.work IS NULL OR l.processed_at IS NOT NULL OR (l.revision,l.edition)<>(d.revision,d.edition)
    RETURNING 1
  ) SELECT count(*)::int AS queued FROM queued`,[space])
  return rows[0].queued
}

// Called inside the worker's PG transaction. A failed side effect leaves the
// outbox unacknowledged; replay replaces the same graph and UUIDs. Per-work
// locking covers two workers that claimed different rows during an edit.
export async function projectRevision(db:PgClient,space:string,options:ProjectionOptions):Promise<boolean>{
  const {rows}=await db.query(`SELECT o.work,o.seq,o.revision,o.edition FROM mesa_outbox o
    WHERE o.space=$1 AND o.processed_at IS NULL AND NOT EXISTS (
      SELECT 1 FROM mesa_outbox newer WHERE newer.space=o.space AND newer.work=o.work AND newer.seq>o.seq AND newer.processed_at IS NULL)
    ORDER BY o.seq LIMIT 1 FOR UPDATE OF o SKIP LOCKED`,[space])
  if(!rows.length)return false
  const {work,revision,edition}=rows[0],seq=Number(rows[0].seq)
  if(!Number.isSafeInteger(seq)||seq<=0)throw Error('待处理的索引序号无效。')
  const scope=hash(space,work)
  const lock=await db.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired',['mesa-projection:'+scope])
  if(!lock.rows[0]?.acquired)return false
  const current=await readCurrent(db,space,work)
  const info=current?await pgSourceInfo(db,space,work):null
  const last=await latest(db,space,work)
  if(Number(last?.seq)===seq&&(!current||current.id===work&&current.revision===revision&&(info?.version||0)===edition)){
    const svc=clients(options),p=project(current,info),stamp={scope,seq,revision,edition}
    await writeGraph(svc,stamp,p)
    await writeVectors(svc,options,stamp,p)
  }
  await db.query('UPDATE mesa_outbox SET processed_at=now() WHERE space=$1 AND work=$2 AND seq<=$3 AND processed_at IS NULL',
    [space,work,seq])
  return true
}

// Author search only. Neither external text nor a stale result can become a
// fact. The caller must still resolve IDs against the authoritative view.
export async function authorCandidates(db:PgClient,space:string,work:string,text:string,options:ProjectionOptions,limit=12):Promise<string[]>{
  if(!text.trim()||text.length>600||!Number.isSafeInteger(limit)||limit<1||limit>50)return []
  const head=await latest(db,space,work)
  if(!head?.processed_at)return []
  const current=await readCurrent(db,space,work)
  if(!current||current.id!==work||current.revision!==head.revision)return []
  const info=await pgSourceInfo(db,space,work)
  if((info?.version||0)!==head.edition)return []
  const allowed=new Set(project(current,info).nodes.map(n=>n.id))
  if(!allowed.size)return []
  const {q}=clients(options)
  const stamp={scope:hash(space,work),seq:Number(head.seq),revision:head.revision,edition:head.edition}
  const [vector]=await vectors(options,[text])
  const result=await q('/'+collection(options.model)+'/points/search','POST',{
    vector,limit,with_payload:true,filter:{must:Object.entries(stamp).map(([k,v])=>match(k,v))}
  })
  const end=await latest(db,space,work)
  if(!end?.processed_at||Number(end.seq)!==stamp.seq||!Array.isArray(result))return []
  const ids=new Set<string>()
  for(const hit of result.slice(0,limit)){
    const p=hit?.payload
    if(p&&allowed.has(p.id)&&Object.entries(stamp).every(([k,v])=>p[k]===v))ids.add(p.id)
  }
  return [...ids]
}

// The author explicitly requests expansion. Every graph hop and Qdrant hit is
// fenced by the PG outbox generation. Never use graph-supplied captions.
export async function authorDiscovery(db:PgClient,space:string,w:Work,info:SourceInfo|null,seeds:string[],query:string,o:ProjectionOptions){
  const head=await latest(db,space,w.id)
  if(!head?.processed_at||head.revision!==w.revision||head.edition!==(info?.version||0))return
  const allowed=new Set(project(w,info).nodes.map(n=>n.id))
  if(!allowed.size)return
  const vector=await authorCandidates(db,space,w.id,query,o)
  const ids=[...new Set([...seeds,...vector].filter(id=>allowed.has(id)))].slice(0,6)
  const related:string[]=[]
  if(ids.length){
    const {neo}=clients(o)
    const statement=`UNWIND $ids AS seed
      MATCH (a:MesaAuthorV1 {scope:$scope,seq:$seq,id:seed})
      CALL (a) {
        MATCH p=(a)-[:MESA_LINK*1..2]-(b:MesaAuthorV1)
        WHERE ALL(x IN nodes(p) WHERE x:MesaAuthorV1 AND x.scope=$scope AND x.seq=$seq)
        RETURN b.id AS id,length(p) AS hops LIMIT 64
      }
      RETURN id,min(hops) AS distance ORDER BY distance,id LIMIT 24`
    const [result]=await neo([{statement,parameters:{scope:hash(space,w.id),seq:Number(head.seq),ids}}])
    for(const item of result.data||[]){
      const id=item.row?.[0]
      if(allowed.has(id))related.push(id)
    }
  }
  const after=await latest(db,space,w.id)
  if(!after?.processed_at||String(after.seq)!==String(head.seq))return
  return {vector,related}
}
