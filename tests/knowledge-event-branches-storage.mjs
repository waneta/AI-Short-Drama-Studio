import assert from 'node:assert/strict'
import {randomUUID,createHash} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtemp,mkdir,rm,writeFile,readFile} from 'node:fs/promises'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'

const temp=await mkdtemp(path.join(tmpdir(),'mesa-branches-storage-'))
const home=path.join(temp,'workspace'),space=randomUUID()
const url=process.env.MESA_KB_TEST_PG_URL
let clean
try{
  if(url){
    const target=new URL(url)
    assert.ok(['postgres:','postgresql:'].includes(target.protocol)&&['127.0.0.1','[::1]'].includes(target.hostname)&&
      !target.search&&!target.hash&&/test/i.test(target.pathname),'Use an isolated local PG test database')
    process.env.MESA_KB_PG_URL=url
    const directory=path.join(home,'_shared','knowledge')
    await mkdir(directory,{recursive:true})
    await writeFile(path.join(directory,'postgres.json'),JSON.stringify({space}))
  }
  const entry=path.join(temp,'engine.mjs')
  const {outputFiles}=await build({stdin:{resolveDir:process.cwd(),contents:[
    "export {knowledgeRequest} from './scripts/workspaces/knowledge'",
    "export {pgTransaction} from './scripts/workspaces/knowledgePg'",
    "export {buildPacket} from './src/services/knowledge/context'",
    "export {beliefContext,appendBelief,latestBeliefs} from './src/services/knowledge/beliefs'",
    "export {WorkspaceStore} from './scripts/workspaces/store'",
    "export {buildScreenRelease} from './src/services/knowledge/screenReleases'",
  ].join('\n')},platform:'node',bundle:true,format:'esm',target:'node22',write:false})
  await writeFile(entry,outputFiles[0].contents)
  const {knowledgeRequest,pgTransaction,buildPacket,beliefContext,appendBelief,latestBeliefs,WorkspaceStore,buildScreenRelease}=await import(pathToFileURL(entry))
  if(url)clean=()=>pgTransaction({space,url},async db=>{
    for(const table of ['mesa_outbox','mesa_owner','mesa_record','mesa_passage','mesa_source','mesa_trash','mesa_work'])
      await db.query('DELETE FROM '+table+' WHERE space=$1',[space])
  })
  const run=(op,fields={})=>knowledgeRequest(home,{op,...fields})
  let work=await run('create',{title:'分叉事务验收'})
  const save=async patch=>{work=await run('save',{work:{...work,...patch},expectedVersion:0})}
  const command=(action,revision=work.revision)=>run('eventBranch',{workId:work.id,revision,expectedVersion:0,action})
  const plan=id=>run('eventBranchPreview',{workId:work.id,revision:work.revision,expectedVersion:0,branchId:id})
  const event=(id,title,time,actor='actor',extra={})=>({id,title,time,reveal:time,entityIds:[actor],branch:'主线',
    description:'',changes:[],...extra})
  const hero=(id,name)=>({id,name,kind:'角色',aliases:[],description:'',time:0,reveal:0})
  const ep=(key,actorId,eventIds,line)=>({id:key,projectId:key,order:key==='related'?1:2,chapter:0,fromChapter:0,
    time:5,reveal:5,branch:line,title:actorId,brief:'',handoff:'',eventIds})
  await save({entities:[hero('actor','甲'),hero('other','乙')],events:[
    event('a','在灯塔见面',1),event('b','交接',2,'actor',{causeIds:['a']}),event('tail','父线后续',3,'other')
  ],episodes:[ep('main','甲',['a'],'主线')]})
  await save(appendBelief(work,null,{holderId:'actor',entityId:'other',branch:'主线',field:'下落',value:'暂时失踪',
    start:1,reveal:1,kind:'mistake',evidence:'听说船未回港'}))
  // Lock a release through the normal saved-project and asset workflow.
  const store=new WorkspaceStore(home)
  const clip={id:'fixture-cut',assetId:'fixture-input',shotId:'s1',enabled:true,duration:1,sourceIn:0,speed:1}
  const project=await store.saveProject({id:'main',name:'父线成片',updatedAt:1,
    finalVideoAssetId:'fixture-mp4',shots:[],canvas:{nodes:[],edges:[],groups:[]}})
  const fixtureFile=path.join(temp,'film.mp4')
  await promisify(execFile)('ffmpeg',['-hide_banner','-nostdin','-v','error','-f','lavfi',
    '-i','color=c=blue:s=64x48:r=10:d=1','-c:v','libx264','-threads','1','-pix_fmt','yuv420p',fixtureFile])
  const media=await readFile(fixtureFile)
  const upload=await store.beginUpload({id:'fixture-mp4',kind:'video',mimeType:'video/mp4',filename:'film.mp4',
    projectId:project.id,source:'uploaded',duration:1,createdAt:1,generation:{kind:'video',model:'ffmpeg',
      runId:'fixture-composition',promptReferences:[{assetId:'fixture-input',kind:'video',number:1}],
      composition:{format:'mp4',timeline:[clip],shots:[{id:'s1',title:'原发布镜头',index:1}],
        clipDurations:[{id:clip.id,seconds:1}]} }},media.length)
  await store.upload(upload.id,false,(async function*(){yield media})())
  const final=await store.commitUpload(upload.id)
  const frozen=JSON.parse(JSON.stringify(buildScreenRelease(work,'main',project,final,'frozen-release',2600)))
  await save({screenReleases:[frozen]})
  while(work.revision<12)await save({style:'R'+work.revision})
  work=await command({kind:'fork',name:'另一条线',parent:'主线',eventId:'b'})
  assert.equal(work.revision,13)
  const branch=work.eventBranches[0],id=branch.fork.id
  assert.equal(branch.fork.parentRevision,12)
  assert.deepEqual(branch.fork.baseline.order,['a','b'])
  const links=new Map(branch.links),a=links.get('a'),b=links.get('b')
  assert.deepEqual(work.events.filter(e=>e.branch===branch.name).map(e=>e.id),[a,b])
  assert.equal(work.events.find(e=>e.id===b).causeIds[0],a)
  const cursor={branch:branch.name,time:2,reveal:2,chapter:0}
  assert.match(beliefContext(work,null,cursor,'actor').rows[0].text,/暂时失踪/)
  assert.equal(beliefContext(work,null,cursor,'actor',12).rows.length,0)
  const thought=(line,value,start)=>appendBelief(work,null,{holderId:'actor',entityId:'other',branch:line,
    field:'下落',value,start,reveal:start,kind:'belief',evidence:'在港口查访',
    previousId:latestBeliefs(work).find(row=>row.branch===line).id})
  await save({...thought(branch.name,'在南港',4),events:work.events.filter(e=>e.id!==b).map(e=>e.id===a?{...e,title:'子线告别'}:e).concat([
    event('child-only','子线新事件',4,'other',{branch:branch.name})
  ]),episodes:[ep('related','甲',[a],branch.name),ep('unrelated','乙',['child-only'],branch.name),ep('main','甲',['a'],'主线')]})
  const stale=await plan(id)
  await save({...thought('主线','在北港',3),events:work.events.map(e=>e.id==='a'?{...e,title:'父线重逢',knownBy:['actor'],reveal:5}:
    e.id==='b'?{...e,title:'父线补记交接'}:e).concat(event('new','父线新事件',6,'other'))})
  assert.equal(work.revision,15)
  assert.equal(work.events.find(e=>e.id===a).title,'子线告别')
  await assert.rejects(command({kind:'merge',id,preview:stale.token,choices:{}}),/重新预览/)
  const head=await plan(id)
  const find=(id,field)=>head.changes.find(value=>value.key===JSON.stringify(['event',id])&&value.field===field)
  assert.ok(find('a','title').conflict)
  assert.ok(find('b',null).conflict)
  assert.ok(find('a','knownBy')&&!find('a','knownBy').conflict)
  assert.ok(find('a','reveal')&&!find('a','reveal').conflict)
  const belief=head.changes.find(change=>change.field==='timeline'&&JSON.parse(change.key)[0]==='belief')
  assert.ok(belief.conflict)
  assert.match(belief.label,/甲.*乙.*下落/)
  assert.deepEqual(belief.before.value.map(row=>row.value),['暂时失踪'])
  assert.deepEqual(belief.parent.value.map(row=>row.value),['暂时失踪','在北港'])
  assert.deepEqual(belief.child.value.map(row=>row.value),['暂时失踪','在南港'])
  assert.deepEqual(head.affected.map(row=>row.id),['related'])
  const packet=(key,binding={})=>buildPacket({id:key,shots:[],subjects:[],scenes:[],props:[]},'script',work,binding,[],'',0,null)
  assert.ok(packet('related').blocked.some(v=>v.includes('合并冲突')))
  assert.ok(!packet('unrelated').blocked.some(v=>v.includes('合并冲突')))
  assert.ok(!packet('main').blocked.some(v=>v.includes('合并冲突')))
  assert.ok(packet('unrelated',{viewerId:'actor'}).blocked.some(v=>v.includes('合并冲突')))
  assert.ok(!packet('unrelated',{viewerId:'other'}).blocked.some(v=>v.includes('合并冲突')))
  await assert.rejects(run('save',{work:{...work,eventBranches:[]},expectedVersion:0}),/分支历史/)
  const choose=(timeline)=>command({kind:'merge',id,preview:head.token,choices:{
    [belief.id]:{side:'manual',value:{exists:true,value:timeline}},
  }})
  await assert.rejects(choose([...belief.child.value].reverse()),/纠正时刻/)
  await assert.rejects(choose([{...belief.child.value[0],edition:99}]),/核对这条认知/)
  const physicalBeliefs=work.beliefs
  const selected={kind:'merge',id,preview:head.token,choices:{
    [find('a','title').id]:{side:'manual',value:{exists:true,value:'仍在灯塔告别'}},
    [find('new',null).id]:{side:'parent'},
    [belief.id]:{side:'parent'},
  }}
  const competing=await Promise.allSettled([command(selected),command(selected)])
  assert.equal(competing.filter(result=>result.status==='fulfilled').length,1)
  assert.equal(competing.find(result=>result.status==='rejected').reason.status,409)
  work=competing.find(result=>result.status==='fulfilled').value
  assert.equal(work.revision,16)
  assert.deepEqual(work.screenReleases,[frozen])
  assert.deepEqual(work.beliefs,physicalBeliefs)
  const later={...cursor,time:5,reveal:5}
  assert.match(beliefContext(work,null,later,'actor').rows[0].text,/在北港/)
  assert.match(beliefContext(work,null,later,'actor',15).rows[0].text,/在南港/)
  assert.match(beliefContext(work,null,{...later,branch:'主线'},'actor').rows[0].text,/在北港/)
  assert.equal(work.events.find(e=>e.id===a).title,'仍在灯塔告别')
  assert.equal(work.events.find(e=>e.id==='a').title,'父线重逢')
  assert.ok((await plan(id)).changes.every(item=>item.id!==find('a','title').id))
  assert.ok(!packet('related').blocked.some(v=>v.includes('合并冲突')))
  assert.ok(!packet('unrelated',{viewerId:'actor'}).blocked.some(v=>v.includes('合并冲突')))
  const read=await run('get',{id:work.id})
  assert.deepEqual(read.eventBranches,work.eventBranches)
  work=await command({kind:'undo',id})
  assert.equal(work.revision,17)
  assert.match(beliefContext(work,null,later,'actor').rows[0].text,/在南港/)
  assert.match(beliefContext(work,null,later,'actor',16).rows[0].text,/在北港/)
  assert.deepEqual(work.beliefs,physicalBeliefs)
  assert.deepEqual(work.screenReleases,[frozen])
  const file=await store.assetFile(frozen.finalAssetId)
  const oldMediaSha256=createHash('sha256').update(media).digest('hex')
  assert.equal(createHash('sha256').update(await readFile(file.file)).digest('hex'),oldMediaSha256)
  assert.equal(work.events.find(e=>e.id===a).title,'子线告别')
  assert.equal(work.events.find(e=>e.id==='a').title,'父线重逢')
  assert.deepEqual(work.eventBranches[0].history.map(x=>[x.kind,x.revision]),[['fork',13],['merge',16],['undo',17]])
  const beforeResolution=await plan(id)
  work=await command({kind:'merge',id,preview:beforeResolution.token,choices:Object.fromEntries(
    beforeResolution.changes.filter(row=>row.id!==belief.id).map(row=>[row.id,{side:'child'}]))})
  assert.ok(packet('unrelated',{viewerId:'actor'}).blocked.some(v=>v.includes('合并冲突')))
  assert.ok(!packet('unrelated',{viewerId:'actor',time:2,reveal:2}).blocked.some(v=>v.includes('合并冲突')))
  assert.ok(!packet('unrelated',{viewerId:'other'}).blocked.some(v=>v.includes('合并冲突')))
  const newPlan=await plan(id)
  const restored=newPlan.changes.find(row=>row.id===belief.id)
  assert.ok(restored.conflict)
  const edited=restored.child.value.map((row,i)=>i?{...row,value:'在西港'}:row)
  work=await command({kind:'merge',id,preview:newPlan.token,choices:{
    [belief.id]:{side:'manual',value:{exists:true,value:edited}},
  }})
  assert.match(beliefContext(work,null,later,'actor').rows[0].text,/在西港/)
  await save(thought(branch.name,'回到灯塔',6))
  assert.match(beliefContext(work,null,{...later,time:6,reveal:6},'actor').rows[0].text,/回到灯塔/)
  assert.match(beliefContext(work,null,later,'actor').rows[0].text,/在西港/)
  for(const [name,value] of [[branch.name,'东巷'],['主线','西巷']]){
    await save(appendBelief(work,null,{holderId:'other',entityId:'actor',branch:name,field:'门牌',
      value,kind:'belief',evidence:'看见门牌',start:2,reveal:2}))
  }
  const deletePlan=await plan(id)
  const address=deletePlan.changes.find(row=>row.label.includes('门牌'))
  assert.ok(address.conflict&&address.field===null)
  work=await command({kind:'merge',id,preview:deletePlan.token,choices:{
    [address.id]:{side:'manual',value:{exists:false}},
  }})
  const removed=beliefContext(work,null,later,'other')
  assert.equal(removed.guarded,true)
  assert.deepEqual(removed.rows,[])
  assert.match(beliefContext(work,null,later,'other',work.revision-1).rows[0].text,/东巷/)
  work=await command({kind:'undo',id})
  assert.match(beliefContext(work,null,later,'other').rows[0].text,/东巷/)
  console.log(JSON.stringify({store:url?'PostgreSQL':'SQLite',parentRevision:12,parentChangedRevision:15,
    appliedRevision:16,undoRevision:17,concurrentCommitted:1,affectedEpisodes:head.affected.length,oldReleaseUnchanged:true,
    oldMediaSha256,beliefConflict:true,historicalBeliefPreserved:true,onlyRelevantViewerBlocked:true,
    manualBeliefAndAppend:true,deletedTimelineKeptCharacterScope:true,invalidTimelineRejected:true,modelCalls:0}))
}finally{
  if(clean)await clean()
  await rm(temp,{recursive:true,force:true})
}
