import {createHash, randomBytes, scrypt, timingSafeEqual} from 'node:crypto'
import {promisify} from 'node:util'
import type {PgClient} from './knowledgePg'

export const workspaceAuthorizationSchema = `
  CREATE TABLE IF NOT EXISTS mesa_access_workspace(
    space text PRIMARY KEY, organization text NOT NULL, epoch bigint NOT NULL DEFAULT 1
  );
  CREATE TABLE IF NOT EXISTS mesa_access_member(
    space text NOT NULL REFERENCES mesa_access_workspace(space), account text NOT NULL,
    role text NOT NULL CHECK (role IN ('admin','writer','director','viewer','external')),
    salt bytea NOT NULL, verifier bytea NOT NULL, active boolean NOT NULL DEFAULT true,
    PRIMARY KEY(space,account)
  );
  CREATE TABLE IF NOT EXISTS mesa_access_session(
    space text NOT NULL, token_hash bytea NOT NULL, account text NOT NULL, expires_at bigint NOT NULL,
    PRIMARY KEY(space,token_hash), FOREIGN KEY(space,account) REFERENCES mesa_access_member(space,account)
  );
  CREATE TABLE IF NOT EXISTS mesa_access_scope(
    space text NOT NULL, account text NOT NULL, ip text NOT NULL, work text NOT NULL,
    branch text NOT NULL, edition integer NOT NULL CHECK (edition >= 0),
    purpose text NOT NULL, action text NOT NULL, expires_at bigint NOT NULL,
    PRIMARY KEY(space,account,ip,work,branch,edition,purpose,action),
    FOREIGN KEY(space,account) REFERENCES mesa_access_member(space,account)
  );
`

export type WorkspaceRole = 'admin'|'writer'|'director'|'viewer'|'external'
export type ContentAction = 'read'|'edit'|'download'|'model'|'publish'
export type Purpose = 'research'|'script'|'scene'|'release'
export type Resource = {ip:string;work:string;branch:string;edition:number;purpose:Purpose;action:ContentAction;privateOwner?:string}
export type Principal = {account:string;organization:string;role:WorkspaceRole;epoch:string}
export const roleActions:Record<WorkspaceRole,readonly ContentAction[]> = {
  admin:['read','edit','download','model','publish'],
  writer:['read','edit','download','model'],
  director:['read','edit','download','model','publish'],
  viewer:['read'],
  external:['read'],
}
const derive=promisify(scrypt)
const invalid=()=>Object.assign(Error('访问范围不可用。'),{status:403})
const hash=(token:string)=>createHash('sha256').update(token).digest()
const identifier=(v:unknown):v is string=>typeof v==='string'&&/^[\w-]{1,128}$/.test(v)
const credential=(v:unknown):v is string=>typeof v==='string'&&v.length>=12&&v.length<=512
const uses:readonly Purpose[]=['research','script','scene','release']
const actions:readonly ContentAction[]=['read','edit','download','model','publish']

export function validateResource(resource:Resource){
  if(!resource||!identifier(resource.ip)||!identifier(resource.work)||typeof resource.branch!=='string'||!resource.branch.trim()||
    resource.branch.length>80||resource.branch.includes('\0')||
    !Number.isSafeInteger(resource.edition)||resource.edition<0||resource.edition>2147483647||
    !uses.includes(resource.purpose)||!actions.includes(resource.action)||
    resource.privateOwner!==undefined&&!identifier(resource.privateOwner))throw invalid()
}

export async function provisionMember(db:PgClient,space:string,account:string,password:string,role:WorkspaceRole){
  if(!identifier(space)||!identifier(account)||!credential(password)||!Object.hasOwn(roleActions,role))throw invalid()
  const salt=randomBytes(16)
  const verifier=await derive(password,salt,64) as Buffer
  await db.query('INSERT INTO mesa_access_member(space,account,role,salt,verifier) VALUES($1,$2,$3,$4,$5)',
    [space,account,role,salt,verifier])
}

export async function loginWorkspace(db:PgClient,space:string,account:string,password:string,now=Date.now()){
  if(!identifier(space)||!identifier(account)||!credential(password))throw invalid()
  const result=await db.query('SELECT salt,verifier,active FROM mesa_access_member WHERE space=$1 AND account=$2',[space,account])
  const member=result.rows[0]
  const verifier=await derive(password,member?.salt??Buffer.alloc(16),64) as Buffer
  const matches=timingSafeEqual(verifier,member?.verifier??Buffer.alloc(64))
  if(!member?.active||!matches)throw invalid()
  await db.query('DELETE FROM mesa_access_session WHERE space=$1 AND account=$2 AND expires_at<=$3',[space,account,now])
  const token=randomBytes(32).toString('base64url')
  const expiresAt=now+8*60*60*1000
  await db.query('INSERT INTO mesa_access_session(space,token_hash,account,expires_at) VALUES($1,$2,$3,$4)',
    [space,hash(token),account,expiresAt])
  return {token,expiresAt}
}

export function workspaceSessionHash(token:string){
  if(typeof token!=='string'||!/^[\w-]{43}$/.test(token))throw invalid()
  return hash(token)
}

async function workspacePrincipalByHash(db:PgClient,space:string,sessionHash:Buffer,now:number):Promise<Principal>{
  if(!identifier(space)||!Buffer.isBuffer(sessionHash)||sessionHash.length!==32)throw invalid()
  const result=await db.query(`SELECT m.account,m.role,w.organization,w.epoch::text
    FROM mesa_access_session s JOIN mesa_access_member m ON m.space=s.space AND m.account=s.account
    JOIN mesa_access_workspace w ON w.space=s.space
    WHERE s.space=$1 AND s.token_hash=$2 AND s.expires_at>$3 AND m.active`,[space,sessionHash,now])
  if(!result.rows[0])throw invalid()
  return result.rows[0]
}

export async function workspacePrincipal(db:PgClient,space:string,token:string,now=Date.now()){
  return workspacePrincipalByHash(db,space,workspaceSessionHash(token),now)
}

export async function logoutWorkspace(db:PgClient,space:string,token:string){
  if(!identifier(space)||typeof token!=='string'||!/^[\w-]{43}$/.test(token))throw invalid()
  await db.query('SELECT space FROM mesa_access_workspace WHERE space=$1 FOR UPDATE',[space])
  await db.query('DELETE FROM mesa_access_session WHERE space=$1 AND token_hash=$2',[space,hash(token)])
}

export async function allowWorkspaceResource(db:PgClient,space:string,token:string,resource:Resource,
  options:{now?:number;expectedEpoch?:string}={}){
  return allowWorkspaceResourceBySessionHash(db,space,workspaceSessionHash(token),resource,options)
}

export async function allowWorkspaceResourceBySessionHash(db:PgClient,space:string,sessionHash:Buffer,resource:Resource,
  options:{now?:number;expectedEpoch?:string}={}){
  validateResource(resource)
  const now=options.now??Date.now()
  // Hold the policy row through the authorized action. Revocation and policy
  // edits acquire the exclusive lock in the same database transaction.
  await db.query('SELECT space FROM mesa_access_workspace WHERE space=$1 FOR SHARE',[space])
  const principal=await workspacePrincipalByHash(db,space,sessionHash,now)
  if(options.expectedEpoch!==undefined&&principal.epoch!==options.expectedEpoch||
    !roleActions[principal.role].includes(resource.action)||
    resource.privateOwner!==undefined&&resource.privateOwner!==principal.account)throw invalid()
  const result=await db.query(`SELECT 1 FROM mesa_access_scope
    WHERE space=$1 AND account=$2 AND ip=$3 AND work=$4 AND branch=$5 AND edition=$6
    AND purpose=$7 AND action=$8 AND expires_at>$9`,
  [space,principal.account,resource.ip,resource.work,resource.branch,resource.edition,resource.purpose,resource.action,now])
  if(!result.rows.length)throw invalid()
  return principal
}

export async function setWorkspaceGrant(db:PgClient,space:string,adminToken:string,acceptEpoch:string,
  account:string,resource:Resource,expiresAt:number|null,now=Date.now()){
  validateResource(resource)
  if(!identifier(account)||expiresAt!==null&&(!Number.isSafeInteger(expiresAt)||expiresAt<=now)||
    resource.privateOwner!==undefined&&resource.privateOwner!==account)throw invalid()
  await workspaceAdmin(db,space,adminToken,acceptEpoch,now)
  const keys=[space,account,resource.ip,resource.work,resource.branch,resource.edition,resource.purpose,resource.action]
  if(expiresAt===null){
    await db.query(`DELETE FROM mesa_access_scope WHERE (space,account,ip,work,branch,edition,purpose,action)
      =($1,$2,$3,$4,$5,$6,$7,$8)`,keys)
  }else{
    const member=await db.query('SELECT role FROM mesa_access_member WHERE space=$1 AND account=$2 AND active',[space,account])
    if(!member.rows[0]||!roleActions[member.rows[0].role as WorkspaceRole].includes(resource.action))throw invalid()
    await db.query(`INSERT INTO mesa_access_scope(space,account,ip,work,branch,edition,purpose,action,expires_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(space,account,ip,work,branch,edition,purpose,action)
      DO UPDATE SET expires_at=excluded.expires_at`,[...keys,expiresAt])
  }
  const result=await db.query('UPDATE mesa_access_workspace SET epoch=epoch+1 WHERE space=$1 RETURNING epoch::text',[space])
  return result.rows[0].epoch as string
}

export async function endWorkspaceMembership(db:PgClient,space:string,adminToken:string,acceptEpoch:string,
  account:string,now=Date.now()){
  if(!identifier(account))throw invalid()
  await db.query('SELECT space FROM mesa_access_workspace WHERE space=$1 FOR UPDATE',[space])
  const actor=await workspacePrincipal(db,space,adminToken,now)
  if(actor.role!=='admin'||actor.epoch!==acceptEpoch||actor.account===account)throw invalid()
  const member=await db.query(`UPDATE mesa_access_member SET active=false
    WHERE space=$1 AND account=$2 AND active RETURNING account`,[space,account])
  if(!member.rows.length)throw invalid()
  await db.query('DELETE FROM mesa_access_session WHERE space=$1 AND account=$2',[space,account])
  const result=await db.query('UPDATE mesa_access_workspace SET epoch=epoch+1 WHERE space=$1 RETURNING epoch::text',[space])
  return result.rows[0].epoch as string
}

export async function workspaceAdmin(db:PgClient,space:string,token:string,epoch:string,now=Date.now()){
  await db.query('SELECT space FROM mesa_access_workspace WHERE space=$1 FOR UPDATE',[space])
  const actor=await workspacePrincipal(db,space,token,now)
  if(actor.role!=='admin'||actor.epoch!==epoch)throw invalid()
  return actor
}

export async function provisionWorkspaceMember(db:PgClient,space:string,token:string,epoch:string,
  account:string,password:string,role:WorkspaceRole){
  await workspaceAdmin(db,space,token,epoch)
  const existing=await db.query('SELECT role FROM mesa_access_member WHERE space=$1 AND account=$2',[space,account])
  if(existing.rows.length)throw Object.assign(Error('该账号已存在。'),{status:409})
  await provisionMember(db,space,account,password,role)
  await db.query('UPDATE mesa_access_workspace SET epoch=epoch+1 WHERE space=$1',[space])
}
