import type {StoryEvent,Work} from '../../src/services/knowledge/types'
import {personalLabId} from '../../src/services/knowledge/lab'
import {digest} from './files'
import {readCurrent,type PgClient} from './knowledgePg'
import {pgSourceInfo} from './knowledgePgSource'
import type {Principal,Resource} from './workspaceAuthorization'

export const deniedTeamContent=()=>Object.assign(Error('访问范围不可用。'),{status:403})

export function visibleTeamEvent(event:StoryEvent,branch:string,edition:number){
  return event.branch===branch&&!event.inferred&&!event.rejected&&!event.knownBy?.length&&
    event.changes.every(change=>!change.knownBy?.length)&&(!event.source||event.source.version===edition)
}
export function hasTeamBranch(work:Work,branch:string){
  return branch==='主线'||work.events.some(row=>row.branch===branch)||work.episodes.some(row=>row.branch===branch)||
    work.eventBranches?.some(row=>row.name===branch)
}
export async function lockedTeamWork(db:PgClient,space:string,resource:Resource,write=false){
  const id=resource.work
  if(id===personalLabId)throw deniedTeamContent()
  await db.query(write?'SELECT pg_advisory_xact_lock(1217,hashtext($1))':
    'SELECT pg_advisory_xact_lock_shared(1217,hashtext($1))',[JSON.stringify([space,id])])
  const bound=(await db.query('SELECT ip FROM mesa_access_work WHERE space=$1 AND work=$2',[space,id])).rows[0]
  const work=await readCurrent(db,space,id),info=work&&await pgSourceInfo(db,space,id)
  if(!work||bound?.ip!==resource.ip||(info?.version||0)!==resource.edition||!hasTeamBranch(work,resource.branch))
    throw deniedTeamContent()
  return {work,info:info||null}
}
export function teamModelPacket(space:string,principal:Principal,resource:Resource,work:Work){
  const events=work.events.filter(row=>visibleTeamEvent(row,resource.branch,resource.edition))
    .map(({id,title,time})=>({id,title,time}))
  const {work:id,ip,branch,edition,purpose,action}=resource
  const token=digest([space,principal.account,principal.epoch,id,ip,branch,edition,purpose,action,events])
  return {token,epoch:principal.epoch,events}
}
