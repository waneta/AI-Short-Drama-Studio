import {digest} from './files'
import {conflict} from './knowledgeDomain'
import {lockedTeamWork,teamModelPacket,deniedTeamContent as denied} from './teamContent'
import {pgTransaction,type DbConfig,type PgClient} from './knowledgePg'
import {allowWorkspaceResourceBySessionHash,workspaceSessionHash,type Principal,type Resource} from './workspaceAuthorization'

type Packet=ReturnType<typeof teamModelPacket>
type TaskState='queued'|'ready'|'blocked'
const schema=`
  CREATE TABLE IF NOT EXISTS mesa_team_model_task(
    space text NOT NULL REFERENCES mesa_access_workspace(space), id text NOT NULL, account text NOT NULL,
    session_hash bytea NOT NULL, epoch text NOT NULL, scope jsonb NOT NULL,
    preview_token text NOT NULL, state text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz, result jsonb, PRIMARY KEY(space,id)
  );
  CREATE INDEX IF NOT EXISTS mesa_team_model_task_pending ON mesa_team_model_task(space,created_at,id)
    WHERE state='queued';
`
async function ensureQueue(db:PgClient){
  const {rows}=await db.query("SELECT to_regclass('mesa_team_model_task') AS id")
  if(rows[0].id)return
  await db.query("SELECT pg_advisory_xact_lock(hashtext('mesa-team-model-queue'))")
  await db.query(schema)
}
const taskIdPattern=/^[a-f0-9]{64}$/
const requestPattern=/^[a-zA-Z0-9_-]{16,100}$/

export async function queueTeamModel(db:PgClient,space:string,principal:Principal,scope:Resource,session:string,
  requestId:unknown,token:unknown,packet:Packet){
  if(typeof requestId!=='string'||!requestPattern.test(requestId)||token!==packet.token)throw denied()
  await ensureQueue(db)
  const id=digest([space,principal.account,requestId]),hash=workspaceSessionHash(session)
  await db.query(`INSERT INTO mesa_team_model_task(space,id,account,session_hash,epoch,scope,preview_token,state)
    VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,'queued') ON CONFLICT DO NOTHING`,
    [space,id,principal.account,hash,principal.epoch,JSON.stringify(scope),packet.token])
  const row=(await db.query(`SELECT state,session_hash,preview_token
    FROM mesa_team_model_task WHERE space=$1 AND id=$2`,[space,id])).rows[0]
  if(!row||row.preview_token!==packet.token||!row.session_hash.equals(hash))conflict('该请求编号已使用，请重新预览。')
  return {id,state:row.state as TaskState}
}

export async function teamModelTask(db:PgClient,space:string,principal:Principal,id:unknown,packet:Packet){
  if(typeof id!=='string'||!taskIdPattern.test(id))throw denied()
  await ensureQueue(db)
  const {rows}=await db.query(`SELECT state,preview_token,result FROM mesa_team_model_task
    WHERE space=$1 AND id=$2 AND account=$3`,[space,id,principal.account])
  const task=rows[0]
  if(!task||task.preview_token!==packet.token)throw denied()
  return {id,state:task.state as TaskState,...(task.state==='ready'?{result:task.result}:{})}
}

/** Prepare the permitted input inside the authorization transaction. The only
 * worker operation here is local packing of an explicitly previewed event set. */
export async function runNextTeamModelTask(config:DbConfig){
  if(!config.team)throw denied()
  const {space}=config
  return pgTransaction(config,async db=>{
    await db.query('SELECT space FROM mesa_access_workspace WHERE space=$1 FOR SHARE',[space])
    await ensureQueue(db)
    const {rows}=await db.query(`SELECT id,account,session_hash,epoch,scope,preview_token
      FROM mesa_team_model_task WHERE space=$1 AND state='queued'
      ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`,[space])
    const row=rows[0]
    if(!row)return null
    const scope=row.scope as Resource
    let state:TaskState='ready',result
    try{
      if(scope.action!=='model')throw denied()
      const options={expectedEpoch:row.epoch as string}
      const actor=await allowWorkspaceResourceBySessionHash(db,space,row.session_hash,{...scope,action:'read'},options)
      await allowWorkspaceResourceBySessionHash(db,space,row.session_hash,scope,options)
      if(actor.account!==row.account)throw denied()
      const {work}=await lockedTeamWork(db,space,scope)
      const packet=teamModelPacket(space,actor,scope,work)
      if(packet.token!==row.preview_token)throw denied()
      result={events:packet.events,edition:scope.edition,branch:scope.branch,purpose:scope.purpose}
    }catch(error){
      if((error as {status?:number}).status!==403)throw error
      state='blocked'
    }
    await db.query(`UPDATE mesa_team_model_task SET state=$3,result=$4::jsonb,finished_at=now()
      WHERE space=$1 AND id=$2`,[space,row.id,state,result?JSON.stringify(result):null])
    await db.query('INSERT INTO mesa_access_audit(space,actor,resource,operation) VALUES($1,$2,$3,$4)',
      [space,digest([space,row.account]),digest([space,scope.work]),'modelQueue:'+state])
    return {state}
  })
}
