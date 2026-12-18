import {lockedTeamWork,visibleTeamEvent,hasTeamBranch,teamModelPacket} from './teamContent'
import {queueTeamModel,teamModelTask} from './teamQueue'
import {teamCanvasActions,teamCanvasRequest,type CanvasOperation} from './teamCanvas'
import type {WorkspaceStore} from './store'
import {createHash} from 'node:crypto'
import type {StoryEvent,Work} from '../../src/services/knowledge/types'
import {commit,pgTransaction,readCurrent,type DbConfig,type PgClient} from './knowledgePg'
import {pgSource,pgSourceInfo} from './knowledgePgSource'
import {conflict,prepareSave} from './knowledgeDomain'
import {personalLabId} from '../../src/services/knowledge/lab'
import {allowWorkspaceResource,endWorkspaceMembership,loginWorkspace,logoutWorkspace,provisionMember,
  provisionWorkspaceMember,setWorkspaceGrant,validateResource,workspaceAdmin,workspaceAuthorizationSchema,
  workspacePrincipal,roleActions,type ContentAction,type Principal,type Resource} from './workspaceAuthorization'

const denied=()=>Object.assign(Error('访问范围不可用。'),{status:403})
const digest=(...values:unknown[])=>createHash('sha256').update(JSON.stringify(values)).digest('hex')
const identifier=(value:unknown):value is string=>typeof value==='string'&&/^[\w-]{1,128}$/.test(value)
const teamSchema=workspaceAuthorizationSchema+`
  CREATE TABLE IF NOT EXISTS mesa_access_work(
    space text NOT NULL REFERENCES mesa_access_workspace(space),
    work text NOT NULL, ip text NOT NULL, PRIMARY KEY(space,work)
  );
  CREATE TABLE IF NOT EXISTS mesa_access_private(
    space text NOT NULL, account text NOT NULL, revision int NOT NULL, body text NOT NULL,
    PRIMARY KEY(space,account), FOREIGN KEY(space,account) REFERENCES mesa_access_member(space,account)
  );
  CREATE TABLE IF NOT EXISTS mesa_access_audit(
    space text NOT NULL REFERENCES mesa_access_workspace(space), recorded_at timestamptz NOT NULL DEFAULT now(),
    actor text NOT NULL, resource text, operation text NOT NULL
  );
`

// Local provisioning creates the first account. Subsequent changes require a
// signed-in administrator and the current authorization epoch.
export async function bootstrapTeam(config:DbConfig,organization:string,account:string,password:string){
  if(!config.team||!identifier(organization))throw denied()
  await pgTransaction(config,async db=>{
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',['mesa-team-schema'])
    await db.query(teamSchema)
    await db.query('INSERT INTO mesa_access_workspace(space,organization) VALUES($1,$2)',[config.space,organization])
    await provisionMember(db,config.space,account,password,'admin')
  })
}

function eventView(event:StoryEvent){
  return {id:event.id,title:event.title,time:event.time,tag:digest(event)}
}
async function audit(db:PgClient,space:string,principal:Principal,op:string,work?:string){
  await db.query('INSERT INTO mesa_access_audit(space,actor,resource,operation) VALUES($1,$2,$3,$4)',
    [space,digest(space,principal.account),work?digest(space,work):null,op])
}

function scopeRequest(input:any,action:ContentAction):Resource{
  const resource={work:input.scope?.work,ip:input.scope?.ip,branch:input.scope?.branch,
    edition:input.scope?.edition,purpose:input.scope?.purpose,action}
  validateResource(resource)
  if(resource.work===personalLabId)throw denied()
  return resource
}

const actions:Record<string,ContentAction>={read:'read',history:'read',chapter:'read',search:'read',
  download:'download',editEvent:'edit',prepareModel:'model',recheckModel:'model',queueModel:'model',modelTask:'model',...teamCanvasActions}

export async function teamKnowledge(config:DbConfig,input:any,session:string,store?:WorkspaceStore,verifiedDownload=false):Promise<unknown>{
  if(!config.team||!input||typeof input.op!=='string')throw denied()
  const {space}=config,op=input.op
  return pgTransaction(config,async db=>{
    if(op==='login')return loginWorkspace(db,space,input.account,input.password)
    if(op==='logout'){await logoutWorkspace(db,space,session);return {ok:true}}
    const principal=await workspacePrincipal(db,space,session)
    if(op==='session')return principal
    if(op==='privateNote'||op==='savePrivateNote'){
      if(input.account!==undefined)throw denied()
      await db.query('SELECT space FROM mesa_access_workspace WHERE space=$1 FOR SHARE',[space])
      const active=await workspacePrincipal(db,space,session)
      const key=[space,active.account]
      if(op==='privateNote'){
        const {rows}=await db.query('SELECT revision,body FROM mesa_access_private WHERE space=$1 AND account=$2',key)
        return rows[0]??{revision:0,body:''}
      }
      if(typeof input.body!=='string'||input.body.length>20_000||input.body.includes('\0')||
        !Number.isSafeInteger(input.revision)||input.revision<0||input.revision>=2147483647)throw denied()
      const args=[...key,input.revision,input.body]
      const result=input.revision===0?
        await db.query('INSERT INTO mesa_access_private VALUES($1,$2,$3+1,$4) ON CONFLICT DO NOTHING RETURNING revision,body',args):
        await db.query('UPDATE mesa_access_private SET revision=revision+1,body=$4 WHERE space=$1 AND account=$2 AND revision=$3 RETURNING revision,body',args)
      if(!result.rows.length)conflict('个人便笺已更新，请重新打开。')
      return result.rows[0]
    }
    if(op==='members'){
      if(principal.role!=='admin')throw denied()
      return (await db.query('SELECT account,role,active FROM mesa_access_member WHERE space=$1 ORDER BY account',[space])).rows
    }
    if(op==='addMember'){
      await provisionWorkspaceMember(db,space,session,input.epoch,input.account,input.password,input.role)
      await audit(db,space,principal,op)
      return {ok:true}
    }
    if(op==='endMembership'){
      await endWorkspaceMembership(db,space,session,input.epoch,input.account)
      await audit(db,space,principal,op)
      return {ok:true}
    }
    if(op==='bindWork'){
      await workspaceAdmin(db,space,session,input.epoch)
      if(!identifier(input.work)||!identifier(input.ip)||input.work===personalLabId)throw denied()
      const {rows}=await db.query('SELECT 1 FROM mesa_work WHERE space=$1 AND work=$2',[space,input.work])
      if(!rows.length)throw denied()
      // IP identifiers are stable once grants reference them.
      await db.query('INSERT INTO mesa_access_work VALUES($1,$2,$3)',[space,input.work,input.ip])
      await db.query('UPDATE mesa_access_workspace SET epoch=epoch+1 WHERE space=$1',[space])
      await audit(db,space,principal,op,input.work)
      return {ok:true}
    }
    if(op==='grant'){
      const resource=scopeRequest(input,input.action)
      await workspaceAdmin(db,space,session,input.epoch)
      if(input.expiresAt!==null){
        const bound=(await db.query('SELECT ip FROM mesa_access_work WHERE space=$1 AND work=$2',[space,resource.work])).rows[0]
        const work=await readCurrent(db,space,resource.work)
        const info=work&&await pgSourceInfo(db,space,resource.work)
        if(!work||bound?.ip!==resource.ip||(info?.version||0)!==resource.edition||!hasTeamBranch(work,resource.branch))throw denied()
      }
      await setWorkspaceGrant(db,space,session,input.epoch,input.account,resource,input.expiresAt)
      await audit(db,space,principal,op,resource.work)
      return {ok:true}
    }
    if(op==='list'){
      await db.query('SELECT space FROM mesa_access_workspace WHERE space=$1 FOR SHARE',[space])
      const active=await workspacePrincipal(db,space,session)
      const {rows}=await db.query(`SELECT x.work,x.ip,x.branch,x.edition,x.purpose,w.title
        FROM mesa_access_scope x JOIN mesa_access_work b USING(space,work,ip)
        JOIN mesa_work w USING(space,work)
        WHERE x.space=$1 AND x.account=$2 AND x.action='read' AND x.expires_at>$3 AND x.work<>$4
        AND x.edition=COALESCE((SELECT max(edition) FROM mesa_source s WHERE s.space=x.space AND s.work=x.work),0)
        ORDER BY w.title,x.work,x.branch,x.purpose`,[space,active.account,Date.now(),personalLabId])
      const current=new Map<string,Work|undefined>()
      const visible=[]
      for(const row of rows){
        if(!current.has(row.work))current.set(row.work,await readCurrent(db,space,row.work))
        const work=current.get(row.work)
        if(work&&hasTeamBranch(work,row.branch))visible.push({...row,title:work.title})
      }
      return visible
    }
    if(!Object.hasOwn(actions,op))throw denied()
    const resource=scopeRequest(input,actions[op]),id=resource.work
    const reader=await allowWorkspaceResource(db,space,session,{...resource,action:'read'})
    if(resource.action!=='read'){
      if(typeof input.epoch!=='string')throw denied()
      await allowWorkspaceResource(db,space,session,resource,{expectedEpoch:input.epoch})
    }
    const canvasOp=Object.hasOwn(teamCanvasActions,op)
    const writes=op==='editEvent'||op==='canvasShare'||op==='canvasWithdraw'||op==='canvasEdit'
    const {work,info}=await lockedTeamWork(db,space,resource,writes)
    if(canvasOp){
      if(!store)throw denied()
      const result=await teamCanvasRequest(db,space,resource,op as CanvasOperation,work,info||null,input,store)
      if(writes||op==='canvasAsset'&&verifiedDownload)await audit(db,space,reader,op,id)
      return result
    }
    const events=work.events.filter(row=>visibleTeamEvent(row,resource.branch,resource.edition))
    if(op==='read'){
      const {rows}=await db.query(`SELECT action FROM mesa_access_scope
        WHERE (space,account,work,ip,branch,edition,purpose)=($1,$2,$3,$4,$5,$6,$7) AND expires_at>$8`,
        [space,reader.account,id,resource.ip,resource.branch,resource.edition,resource.purpose,Date.now()])
      const permissions=roleActions[reader.role].filter(action=>rows.some(row=>row.action===action))
      return {title:work.title,events:events.map(eventView),permissions,epoch:reader.epoch}
    }
    if(op==='chapter'||op==='search'||op==='download'){
      if(resource.branch!=='主线'||resource.purpose!=='research'||!info)throw denied()
      if(op==='download'){
        await audit(db,space,principal,op,id)
        return pgSource(db,space,id,{op:'original',version:resource.edition})
      }
      if(!Number.isSafeInteger(input.chapter)||input.chapter<1||input.chapter>info.chapters.length)throw denied()
      if(op==='chapter')return pgSource(db,space,id,{op,chapter:input.chapter,version:resource.edition})
      if(typeof input.query!=='string'||input.query.length>600)throw denied()
      return pgSource(db,space,id,{op,query:input.query,options:{version:resource.edition,mode:'text',
        fromChapter:input.chapter,chapter:input.chapter,limit:10}})
    }
    if(op==='prepareModel'||op==='recheckModel'||op==='queueModel'||op==='modelTask'){
      const packet=teamModelPacket(space,reader,resource,work)
      if(op==='recheckModel'&&input.token!==packet.token)throw denied()
      if(op==='modelTask')return teamModelTask(db,space,reader,input.id,packet)
      await audit(db,space,reader,op,id)
      if(op==='queueModel')return queueTeamModel(db,space,reader,resource,session,input.requestId,input.token,packet)
      return packet
    }
    const event=events.find(row=>row.id===input.eventId)
    if(!event)throw denied()
    if(op==='history'){
      const {rows}=await db.query(`SELECT revision,payload FROM mesa_record WHERE space=$1 AND work=$2 AND kind='events'
        AND object_id=$3 AND edition=$4 AND payload IS NOT NULL ORDER BY revision DESC LIMIT 200`,[space,id,event.id,resource.edition])
      return rows.filter(row=>visibleTeamEvent(row.payload,resource.branch,resource.edition)).slice(0,20).map(row=>eventView(row.payload))
    }
    if(resource.purpose!=='script'&&resource.purpose!=='scene')throw denied()
    if(eventView(event).tag!==input.tag)conflict('该事件已变更，请重新打开。')
    if(typeof input.title!=='string'||!input.title.trim()||input.title.length>300||input.title.includes('\0'))throw denied()
    const next=prepareSave(work,{...work,events:work.events.map(row=>row.id===event.id?
      {...row,title:input.title.trim()}:row)},info||null,resource.edition)
    const {rows}=await db.query('SELECT last_edition FROM mesa_work WHERE space=$1 AND work=$2',[space,id])
    await commit(db,space,work,next,resource.edition,rows[0].last_edition)
    await audit(db,space,principal,op,id)
    return eventView(next.events.find(row=>row.id===event.id)!)
  })
}


export async function auditTeamDenial(config:DbConfig,session:string,operation:unknown){
  if(typeof operation!=='string'||(!Object.hasOwn(actions,operation)&&operation!=='grant'&&operation!=='bindWork'&&operation!=='privateNote'&&operation!=='savePrivateNote'))return
  await pgTransaction(config,async db=>{
    const principal=await workspacePrincipal(db,config.space,session)
    await audit(db,config.space,principal,'denied:'+operation)
  }).catch(()=>{})
}
