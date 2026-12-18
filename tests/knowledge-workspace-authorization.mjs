import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'

const url=process.env.MESA_KB_TEST_PG_URL
if(!url){
  console.log('SKIP: set MESA_KB_TEST_PG_URL to an isolated test database')
  process.exit(0)
}
const endpoint=new URL(url)
assert.ok(['postgres:','postgresql:'].includes(endpoint.protocol)&&
  ['127.0.0.1','[::1]'].includes(endpoint.hostname)&&!endpoint.search&&!endpoint.hash&&/test/i.test(endpoint.pathname))
const temp=await mkdtemp(path.join(tmpdir(),'mesa-authorization-fixture-'))
const space=randomUUID(), outside=randomUUID()
try{
  const {outputFiles}=await build({stdin:{resolveDir:process.cwd(),contents:[
    "export {pgTransaction} from './scripts/workspaces/knowledgePg'",
    "export * from './scripts/workspaces/workspaceAuthorization'",
  ].join('\n')},bundle:true,platform:'node',format:'esm',target:'node22',write:false})
  const entry=path.join(temp,'policy.mjs')
  await writeFile(entry,outputFiles[0].contents)
  const {pgTransaction,workspaceAuthorizationSchema,provisionMember,loginWorkspace,logoutWorkspace,
    allowWorkspaceResource,setWorkspaceGrant,endWorkspaceMembership}=await import(pathToFileURL(entry))
  const transaction=(action)=>pgTransaction({space,url},action)
  try{
    const accounts=['admin','writer','director','viewer','external']
    const passwordFor=account=>'fixture-pass-'+account+'-'+space
    await transaction(async db=>{
      await db.query(workspaceAuthorizationSchema)
      await db.query("INSERT INTO mesa_access_workspace VALUES($1,'fixture-org',1),($2,'other-org',1)",[space,outside])
      for(const account of accounts)await provisionMember(db,space,account,passwordFor(account),account)
    })
    const login=account=>transaction(db=>loginWorkspace(db,space,account,passwordFor(account),10))
    const tokens=Object.fromEntries(await Promise.all(accounts.map(async role=>[role,(await login(role)).token])))
    const resource={ip:'fixture-ip',work:'work-a',branch:'main',edition:1,purpose:'script',action:'read'}
    const check=(role,params={},options={})=>transaction(db=>allowWorkspaceResource(db,space,tokens[role],
      {...resource,...params},{now:100,...options}))
    const deny=(...args)=>assert.rejects(check(...args),{status:403})
    await deny('admin')
    await deny('external')
    await assert.rejects(transaction(db=>loginWorkspace(db,space,'writer','wrong-password-value',10)),{status:403})
    let epoch='1'
    const permit=async (role,params={},expiresAt=500)=>{
      epoch=await transaction(db=>setWorkspaceGrant(db,space,tokens.admin,epoch,role,{...resource,...params},expiresAt,15))
    }
    await permit('writer')
    await permit('writer',{action:'model'})
    await permit('director',{action:'publish',purpose:'release'})
    await permit('viewer')
    const allowed=[]
    for(const [actor,params] of [['writer',{}],['writer',{action:'model'}],
      ['director',{action:'publish',purpose:'release'}],['viewer',{}]]){
      await check(actor,params)
      allowed.push({actor,action:params.action||'read'})
    }
    const denied=[
      ['writer',{work:'work-b'}],['writer',{ip:'other-ip'}],['writer',{edition:2}],
      ['writer',{branch:'other'}],['writer',{purpose:'release'}],['viewer',{action:'edit'}],
      ['external',{}],['admin',{privateOwner:'writer'}],['viewer',{privateOwner:'writer'}],
    ]
    for(const [actor,params] of denied)await deny(actor,params)
    await deny('writer',{}, {now:500})
    await assert.rejects(transaction(db=>allowWorkspaceResource(db,outside,tokens.writer,resource,{now:100})),{status:403})
    const preview=await check('writer',{action:'model'})
    await permit('writer',{action:'model'},null)
    await deny('writer',{action:'model'},{expectedEpoch:preview.epoch})
    await deny('writer',{action:'model'})
    const race=await Promise.allSettled([0,1].map(()=>transaction(db=>
      setWorkspaceGrant(db,space,tokens.admin,epoch,'director',resource,500,100))))
    assert.equal(race.filter(r=>r.status==='fulfilled').length,1)
    assert.equal(race.find(r=>r.status==='rejected').reason.status,403)
    epoch=race.find(r=>r.status==='fulfilled').value
    await transaction(db=>logoutWorkspace(db,space,tokens.viewer))
    await deny('viewer')
    epoch=await transaction(db=>endWorkspaceMembership(db,space,tokens.admin,epoch,'writer',100))
    await deny('writer')
    await assert.rejects(login('writer'),{status:403})
    assert.ok(epoch)
    console.log(JSON.stringify({status:'success',independentLogins:accounts.length,allowed,
      deniedScopes:denied.length,extraChecks:['wrong password','expiry','cross workspace','preview revoked',
        'queued epoch stale','concurrent admin write','logout','membership termination'],fixedScopeLeaks:0}))
  }finally{
    await transaction(async db=>{
      for(const table of ['mesa_access_scope','mesa_access_session','mesa_access_member','mesa_access_workspace']){
        await db.query('DELETE FROM '+table+' WHERE space IN ($1,$2)',[space,outside])
      }
    })
  }
}finally{
  await rm(temp,{recursive:true,force:true})
}
