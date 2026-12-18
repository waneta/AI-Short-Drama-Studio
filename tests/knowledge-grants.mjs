/** Exercise both RPC stores, the recipient's script packet and the final grant recheck. */
import assert from 'node:assert/strict'
import {randomUUID,createHash} from 'node:crypto'
import {mkdtemp,rm,writeFile,mkdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'

const url=process.env.MESA_KB_TEST_PG_URL
if(url){
  const target=new URL(url)
  if(!['postgres:','postgresql:'].includes(target.protocol)||!['127.0.0.1','[::1]'].includes(target.hostname)||target.search||target.hash)
    throw Error('只允许本机临时测试库。')
  process.env.MESA_KB_PG_URL=url
}
const root=await mkdtemp(path.join(tmpdir(),'mesa-grants-'))
const spaces=[randomUUID(),randomUUID()]
let pgTransaction
try{
  const entry=path.join(root,'grants.mjs')
  await build({
    stdin:{resolveDir:process.cwd(),contents:[
      'scripts/workspaces/knowledge','scripts/workspaces/knowledgePg','src/services/knowledge/grants',
      'src/services/knowledge/grantsApi','src/services/knowledge/lab','src/services/knowledge/memoryBranches',
      'src/services/knowledge/context'
    ].map(p=>"export * from './"+p+"'").join('\n')},
    alias:{'@':path.resolve('src')},bundle:true,platform:'node',format:'esm',target:'node22',outfile:entry,
    // The client recheck uses the same RPC as the desktop and Vite adapters.
    plugins:[{name:'local-rpc',setup(build){
      build.onResolve({filter:/^\.\/api$/},args=>args.importer.endsWith('/grantsApi.ts')?{path:'rpc',namespace:'test'}:undefined)
      build.onLoad({filter:/.*/,namespace:'test'},()=>({contents:'export const knowledgeRPC=input=>globalThis.grantRPC(input)'}))
    }}]
  })
  const api=await import(pathToFileURL(entry))
  const {knowledgeRequest,sharedKey,verifySharedInputs,incoming,buildPacket,formatPacket,createMemoryBranch,personalLabId}=api

  async function exercise(adapter){
    const [space,other]=adapter==='SQLite'?[randomUUID(),randomUUID()]:spaces
    for(const id of [space,other]){
      const folder=path.join(root,id,'_shared','knowledge')
      await mkdir(folder,{recursive:true})
      if(adapter==='PostgreSQL')await writeFile(path.join(folder,'postgres.json'),JSON.stringify({space:id}))
    }
    // Match the actual JSON boundary. No database fixtures are shared between runs.
    const run=(op,options={},s=space)=>knowledgeRequest(path.join(root,s),JSON.parse(JSON.stringify({op,...options})))
    globalThis.grantRPC=({op,...args})=>run(op,args)
    const save=(work,fields={},s=space)=>run('save',{work:{...work,...fields},expectedVersion:0},s)
    const create=(title,s=space)=>run('create',{title},s)
    const stamp=()=>({id:randomUUID(),at:Date.now()})
    const append=(work,key,row)=>save(work,{[key]:[...work[key]||[],row]})
    const issue=(id='pref',overrides={})=>({...stamp(),kind:'offer',targetId:target.id,memoryId:id,version:2,...overrides})
    const decision=(g,choice,overrides={})=>({...stamp(),sourceId:source.id,offer:g.id,reason:'收方内部说明',decision:choice,...overrides})
    const give=g=>append(source,'grants',g)
    const respond=(g,choice,overrides={},to=target)=>append(to,'receipts',decision(g,choice,overrides))
    const shared=(projectId='now',nodeId='script',to=target)=>run('sharedInputs',{workId:to.id,revision:to.revision,projectId,nodeId})
    const verify=(refs,project='now',node='script')=>verifySharedInputs(target.id,project,node,refs.map(sharedKey))
    const project={id:'now',script:{content:'豆包走来。'},shots:[],subjects:[],scenes:[]}
    const packet=(refs,scope={})=>buildPacket(project,'script',target,scope,[],'',undefined,null,refs)
    const log=message=>console.log('PASS '+adapter+' '+message)

    const personal=await run('personalLab')
    assert.equal(personal.id,personalLabId)
    const note={...stamp(),type:'source',title:'私藏笔记',note:'暂时只读',origin:'个人手记',purpose:'节奏',
      version:1,rights:[],noteHash:createHash('sha256').update('暂时只读').digest('hex')}
    const updated=await append(personal,'lab',note)
    assert.deepEqual(await run('personalLab'),updated)
    assert.deepEqual(await run('list'),[])
    assert.deepEqual(await run('list',{},other),[])
    assert.equal((await run('personalLab',{},other)).lab,undefined)
    await assert.rejects(run('get',{id:personalLabId}),/个人灵感夹/)
    await assert.rejects(run('invitations',{workId:personalLabId,revision:updated.revision}),/个人灵感夹/)
    await assert.rejects(save(updated,{title:'改名'}),/个人灵感夹/)
    await assert.rejects(append(updated,'lab',{...note,version:2,rights:['make']}),/个人灵感夹/)
    await assert.rejects(append(personal,'lab',note),/刷新|修改/)
    assert.deepEqual(await run('personalLab'),updated)
    log('无作品个人夹、工作区隔离、公共列表隐藏、用途限制、并发写保护')

    let source=await create('原创'),target=await create('续集')
    const stranger=await create('同名 IP 旁支'),foreign=await create('续集',other)
    const hero={id:'dog',kind:'角色',name:'豆包',aliases:[],description:'小狗',time:1,reveal:1}
    source=await save(source,{entities:[hero]})
    source=await save(createMemoryBranch(source,null,'主线','试演'))
    const episode=(projectId,overrides={})=>({id:'ep_'+projectId,projectId,branch:'主线',time:3,reveal:4,chapter:2,paragraph:5,
      order:1,fromChapter:1,brief:'归途',title:'归途',eventIds:[],...overrides})
    const restricted={actor:{viewerId:'dog'},flash:{time:2},future:{time:5},branch:{branch:'番外'},reveal:{reveal:2},
      chapter:{chapter:1},paragraph:{paragraph:3},test:{memoryBranch:'试演'}}
    const episodes=[episode('now'),episode('early',{time:2}),episode('late',{time:6}),episode('hidden',{reveal:3}),episode('side',{branch:'番外'})]
    target=await save(target,{episodes,bindings:{now:restricted},entities:[hero]})
    const foreignTeam=await save(foreign,{episodes:[episode('now')]},other)
    assert.equal((await run('list')).length,3)
    assert.equal((await run('list',{},other)).length,1)
    await assert.rejects(run('get',{id:source.id},other),/不存在/)
    const remember=async(id,kind,text,overrides={})=>{
      const draft={id,kind,text,evidence:'来源私密笔记',status:'draft',version:1,branch:'主线',start:3,reveal:4,end:6,createdAt:1,...overrides}
      source=await append(source,'memories',draft)
      await assert.rejects(give(issue(id,{version:1,ip:'豆包'})))
      const adopted={...draft,version:2,status:'confirmed',createdAt:2}
      source=await append(source,'memories',adopted)
      return adopted
    }
    const pref=await remember('pref','preference','多用暖色')
    const rule=await remember('rule','rule','豆包不说人话')
    const idea=await remember('idea','idea','未收录灵感')
    const linked=await remember('linked','experience','指向本作角色',{entityId:'dog'})
    const branch=await remember('branch','experience','试演临时动作',{branch:'试演'})
    for(const row of [issue('rule'),issue(idea.id),issue(linked.id),issue(branch.id),issue('absent'),issue('pref',{version:1}),
      issue('pref',{targetId:source.id}),issue('pref',{targetId:personal.id}),issue('pref',{targetId:foreign.id}),
      issue('pref',{targetId:randomUUID()}),issue('pref',{expires:Date.now()-100})])await assert.rejects(give(row))
    assert.deepEqual(await incoming(target),[])
    log('草稿、创意、角色专属、试验分支、过期、错误版本、无 IP 设定及越权分享拒绝')

    const offer=issue()
    source=await give(offer)
    await assert.rejects(give(issue()))
    await assert.rejects(save(source,{grants:[]}))
    await assert.rejects(save(source,{grants:[{...offer,targetId:stranger.id}]}))
    assert.deepEqual(await incoming(stranger),[])
    assert.deepEqual(await run('invitations',{workId:foreignTeam.id,revision:foreignTeam.revision},other),[])
    assert.deepEqual(await run('sharedInputs',{workId:foreignTeam.id,projectId:'now',nodeId:'script'},other),[])
    await assert.rejects(run('invitations',{workId:target.id,revision:target.revision-1}),/刷新/)
    const invitation=await incoming(target)
    assert.equal(invitation.length,1)
    assert.equal(invitation[0].text,pref.text)
    assert.doesNotMatch(JSON.stringify(invitation),/私密笔记|临时动作|角色|不说人话/)
    assert.deepEqual(await shared(),[])
    await assert.rejects(respond(offer,'accept',{},stranger))
    await assert.rejects(respond(offer,'stop'))
    for(const overrides of [{reason:''},{sourceId:stranger.id},{offer:'fake'}])await assert.rejects(respond(offer,'accept',overrides))
    target=await respond(offer,'decline')
    assert.equal((await incoming(target))[0].receipt.decision,'decline')
    assert.deepEqual(await shared(),[])
    await assert.rejects(respond(offer,'decline'))
    await assert.rejects(respond(offer,'stop'))
    target=await respond(offer,'accept')
    await assert.rejects(respond(offer,'accept'))
    await assert.rejects(save(target,{receipts:[]}))
    const initial=await shared()
    assert.equal(initial.length,1)
    await verify(initial)
    await assert.rejects(shared('unrelated'),/关联/)
    await assert.rejects(shared('now',''),/关联/)
    for(const projectId of ['early','late','hidden','side'])assert.deepEqual(await shared(projectId),[])
    for(const [node,binding] of Object.entries(restricted)){
      assert.deepEqual(await shared('now',node),[])
      await assert.rejects(verify(initial,'now',node),/授权/)
      assert.equal(packet(initial,binding).rows.some(r=>r.id.startsWith('shared:')),false)
    }
    const reviewed=packet(initial)
    assert.doesNotMatch(formatPacket(reviewed),/多用暖色/)
    reviewed.accepted=initial.map(sharedKey)
    assert.match(formatPacket(reviewed),/多用暖色/)
    assert.doesNotMatch(formatPacket(reviewed),/私密笔记|内部说明|未收录灵感/)
    target=await respond(offer,'stop')
    assert.deepEqual(await shared(),[])
    await assert.rejects(verify(initial),/授权/)
    target=await respond(offer,'accept')
    const current=await shared()
    await verify(current)
    assert.notEqual(sharedKey(initial[0]),sharedKey(current[0]))
    await assert.rejects(verify(initial),/授权/)
    log('指定接收、拒绝、停用和再接收，时刻/揭示/角色/闪回/分支受限，逐镜确认与发送前复验')

    const ruleOffer=issue(rule.id,{ip:'豆包'})
    source=await give(ruleOffer)
    target=await respond(ruleOffer,'accept')
    const both=await shared()
    assert.equal(both.length,2)
    const script=packet(both)
    assert.match(formatPacket(script),/豆包不说人话/)
    assert.doesNotMatch(formatPacket(script),/多用暖色|私密笔记|内部说明/)
    assert.equal(script.rows.find(row=>row.id===sharedKey(both.find(g=>g.kind==='rule'))).fixed,true)
    const revoke={...stamp(),kind:'revoke',offer:offer.id}
    source=await give(revoke)
    assert.deepEqual((await shared()).map(r=>r.kind),['rule'])
    await assert.rejects(verify(both),/授权/)
    await assert.rejects(give({...revoke,...stamp()}))
    await assert.rejects(respond(offer,'accept'))
    const expiry=Date.now()+60000
    const temporary=issue(pref.id,{expires:expiry})
    source=await give(temporary)
    target=await respond(temporary,'accept')
    const timed=await shared()
    assert.equal(timed.length,2)
    const now=Date.now
    try{
      // Exercise the precise expiry boundary without sleeping or changing the system clock.
      Date.now=()=>expiry
      await assert.rejects(verify(timed),/授权/)
      assert.deepEqual((await incoming(target)).map(r=>r.kind),['rule'])
      assert.equal(packet(timed).rows.filter(r=>r.id.startsWith('shared:')).length,1)
    }finally{Date.now=now}
    source=await append(source,'memories',{...pref,status:'draft',version:3,text:'改为冷色',createdAt:3})
    await assert.rejects(verify(timed),/授权/)
    source=await append(source,'memories',{...pref,status:'confirmed',version:4,text:'改为冷色',createdAt:4})
    assert.deepEqual((await shared()).map(r=>r.kind),['rule'])
    const revised=issue(pref.id,{version:4})
    source=await give(revised)
    assert.deepEqual((await shared()).map(r=>r.kind),['rule'])
    target=await respond(revised,'accept')
    assert.deepEqual((await shared()).map(r=>r.text).sort(),[rule.text,'改为冷色'].sort())
    source=await append(source,'memories',{...rule,status:'archived',version:3,createdAt:5})
    assert.deepEqual((await shared()).map(r=>r.text),['改为冷色'])
    const active=await shared()
    const removed=await run('recycle',{kind:'work',workId:source.id,revision:source.revision,expectedVersion:0,confirmation:source.title})
    assert.deepEqual(await shared(),[])
    await assert.rejects(verify(active),/授权/)
    source=await run('restore',{trashId:removed.id})
    assert.deepEqual((await shared()).map(r=>r.text),['改为冷色'])
    log('IP 规则强制、源端撤权、到期边界、新版重新确认、停用及移出回收站前后核对')

    // These fixtures represent generation records, never calls to providers.
    const sourceNote={...note,...stamp(),rights:['make','model']}
    source=await append(source,'lab',sourceNote)
    const trial={...stamp(),type:'trial',name:'停顿对照',revision:source.revision,seed:37,common:'豆包看向门口',
      variants:['马上回头','等半拍再回头'],refs:[{id:sourceNote.id,version:1}]}
    source=await append(source,'lab',trial)
    const results=[]
    for(const slot of [0,1]){
      const row={...stamp(),type:'result',mode:'generated',model:'fixture',trial:trial.id,slot,
        parameters:JSON.stringify({configHash:'6'.repeat(64),params:{seed:trial.seed,referenceCount:0}}),
        prompt:api.labPrompt(trial,slot,[sourceNote]),run:randomUUID(),simulated:false,note:'本地测试样本',
        media:{kind:'image',key:'lab_'+randomUUID(),hash:String(slot).repeat(64),width:100,height:100,file:'fixture.png'}}
      source=await append(source,'lab',row)
      results.push(row.id)
    }
    const review={type:'review',trial:trial.id,results,reasons:['太快','更自然'],prices:[null,null],scope:'动作转折'}
    for(const winner of [1,0]){
      source=await append(source,'lab',{...review,...stamp(),winner})
      assert.deepEqual((await shared()).map(r=>r.text),['改为冷色'])
      const draft=api.trialMemory(source,trial,'表演经验 '+winner)
      source=await append(source,'memories',draft)
      source=await append(source,'memories',{...draft,status:'confirmed',version:2,createdAt:Date.now()})
      const consent=issue(draft.id)
      source=await give(consent)
      target=await respond(consent,'accept')
      const available=await shared()
      await verify(available)
      assert.deepEqual(available.map(r=>r.text).sort(),[draft.text,'改为冷色'].sort())
      assert.doesNotMatch(JSON.stringify(available),/暂时只读|豆包看向门口|本地测试样本|fixture|太快/)
    }
    const local=()=>verifySharedInputs(source.id,'src','script',['memory:'+source.memories.at(-1).id+':v2'])
    await local()
    const beforeWithdrawal=await shared()
    source=await append(source,'lab',{...sourceNote,version:2,rights:[],at:Date.now()})
    await assert.rejects(verify(beforeWithdrawal),/授权/)
    await assert.rejects(local(),/素材授权/)
    assert.deepEqual((await incoming(target)).map(r=>r.text),['改为冷色'])
    assert.deepEqual((await shared()).map(r=>r.text),['改为冷色'])
    await assert.rejects(give(issue(source.memories.at(-1).id)))
    log('试拍经验重评与撤回素材权限联动，原始素材和评语不跨作品传送')
  }
  await exercise('SQLite')
  if(url){
    pgTransaction=api.pgTransaction
    await exercise('PostgreSQL')
  }else console.log('SKIP PostgreSQL 需要本机临时空库 MESA_KB_TEST_PG_URL')
}finally{
  delete globalThis.grantRPC
  try{
    if(pgTransaction)await pgTransaction({space:spaces[0],url},async db=>{
      // Only these two randomly assigned, temporary workspace IDs belong to this test.
      for(const table of ['mesa_record','mesa_outbox','mesa_owner','mesa_trash','mesa_work'])
        await db.query('DELETE FROM '+table+' WHERE space=ANY($1::text[])',[spaces])
    })
  }finally{await rm(root,{recursive:true,force:true})}
}
