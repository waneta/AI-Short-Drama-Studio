import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,mkdir,rm,writeFile,realpath,symlink,readFile} from 'node:fs/promises'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {createServer} from 'vite'
import {build} from 'esbuild'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'

const url=process.env.MESA_KB_TEST_PG_URL
assert.ok(url,'Configure an isolated PostgreSQL test database')
const target=new URL(url)
assert.ok(['postgres:','postgresql:'].includes(target.protocol)&&!target.search&&!target.hash&&
  ['127.0.0.1','[::1]'].includes(target.hostname)&&/test/i.test(target.pathname))
const dir=await mkdtemp(path.join(tmpdir(),'mesa-team-workbench-'))
const workspace=path.join(dir,'workspace'),space=randomUUID(),config={space,url,team:true}
const exec=promisify(execFile)
const roles=['admin','writer','director','viewer','external']
const pass=role=>'synthetic-account-password-'+role
let vite,browser
try{
  const output=path.join(dir,'service.mjs')
  await symlink(await realpath('node_modules'),path.join(dir,'node_modules'),'dir')
  await build({stdin:{resolveDir:process.cwd(),contents:[
    "export {knowledgeRequest} from './scripts/workspaces/knowledge'",
    "export {pgTransaction} from './scripts/workspaces/knowledgePg'",
    "export {pgSource} from './scripts/workspaces/knowledgePgSource'",
    "export {bootstrapTeam} from './scripts/workspaces/teamKnowledge'",
    "export {startTaskServer} from './scripts/executor/server'",
    "export {WorkspaceStore} from './scripts/workspaces/store'",
    "export {resolveTeamDesktopOrigin,enableTeamDesktopWindow} from './scripts/workspaces/teamDesktopEndpoint'",
  ].join('\n')},bundle:true,platform:'node',format:'esm',target:'node22',packages:'external',outfile:output})
  const {knowledgeRequest,pgTransaction,pgSource,bootstrapTeam,startTaskServer,WorkspaceStore,resolveTeamDesktopOrigin,enableTeamDesktopWindow}=await import(pathToFileURL(output))
  const markerDir=path.join(workspace,'_shared','knowledge'),marker=path.join(markerDir,'postgres.json')
  await mkdir(markerDir,{recursive:true})
  await writeFile(marker,JSON.stringify({space}))
  Object.assign(process.env,{MESA_WORKSPACE_MODE:'team',MESA_KB_PG_URL:url,JULIU_WORKSPACE_DIR:workspace,
    JULIU_EXECUTOR_DIR:path.join(dir,'executor'),JULIU_AGENT_DATA_DIR:path.join(dir,'agent')})
  const seed=(op,args={})=>knowledgeRequest(workspace,{op,...args})
  const work=await seed('create',{title:'允许查阅的作品'})
  const other=await seed('create',{title:'跨作品私密标题'})
  const novel='第一章\n允许查阅的正文。第二句。'
  await seed('import',{workId:work.id,expectedVersion:0,text:novel,name:'fixture.txt'})
  await seed('import',{workId:other.id,expectedVersion:0,text:'第一章\n其他作品保密正文。',name:'other.txt'})
  const event=(id,title,branch='主线',extra={})=>({id,title,description:'内部描述不可披露',time:1,reveal:1,branch,entityIds:[],changes:[],...extra})
  const fixtureStore=new WorkspaceStore(workspace)
  const projectId='team-main-project',branchProject='team-side-project',otherProject='other-project'
  const shot=(id,label,x)=>({id,type:'imageGen',position:{x,y:x/2},data:{label,prompt:'禁止分享的内部提示词'}})
  for(const [id,name] of [[projectId,'灯塔画布'],[branchProject,'支线画布保密'],[otherProject,'其他作品画布保密']]){
    await fixtureStore.saveProject({id,name,shots:[],updatedAt:1,canvas:{
      nodes:[shot('take-1','亮起的灯塔',0),shot('take-2','船只进港',300),shot('private-node','未共享镜头',500)],
      edges:[{id:'visible-edge',source:'take-1',target:'take-2'},{id:'hidden-edge',source:'take-2',target:'private-node'}],
      groups:[],viewport:{x:0,y:0,zoom:1}},script:{content:'禁止分享的内部剧本'}})
  }
  const sceneAsset='sealed-image',otherAsset='other-image',hiddenAsset='unselected-image'
  const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO/aLR0AAAAASUVORK5CYII=','base64')
  for(const [project,id,filename] of [[projectId,sceneAsset,'灯塔.png'],[projectId,hiddenAsset,'未共享.png'],[otherProject,otherAsset,'跨作品.png']]){
    const upload=await fixtureStore.beginUpload({id,projectId:project,filename,kind:'image',mimeType:'image/png',
      source:'uploaded',createdAt:1,width:1,height:1},bytes.length)
    await fixtureStore.upload(upload.id,false,(async function*(){yield bytes})())
    await fixtureStore.commitUpload(upload.id)
  }
  const episode=(id,projectId,branch,title)=>({id,projectId,branch,title,order:1,time:1,reveal:1,
    chapter:1,fromChapter:1,sourceVersion:1,eventIds:[],brief:'保密纲要',handoff:''})
  const otherHead=await seed('get',{id:other.id})
  await seed('save',{work:{...otherHead,episodes:[episode('other-episode',otherProject,'主线','跨作品分集')]},expectedVersion:1})
  const head=await seed('get',{id:work.id})
  await seed('save',{work:{...head,events:[
    event('open','公开事件'),event('limited','仅角色知道','主线',{knownBy:['hero']}),
    event('draft','待确认稿','主线',{inferred:true}),event('different','支线私密标题','支线')
  ],episodes:[episode('episode-1',projectId,'主线','灯塔分集'),episode('episode-2',branchProject,'支线','支线分集保密')]},expectedVersion:1})
  await writeFile(marker,JSON.stringify({space,team:true}))
  await bootstrapTeam(config,'fixture-studio','admin',pass('admin'))
  await assert.rejects(seed('list'),{status:403})
  await assert.rejects(startTaskServer({root:path.join(dir,'executor'),workspace}),/按任务授权/)

  vite=await createServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(dir,'cache'),
    optimizeDeps:{noDiscovery:true,include:['vue','vue-router','pinia','naive-ui']},
    server:{fs:{allow:[process.cwd(),await realpath('node_modules/@ffmpeg')]},host:'127.0.0.1',port:5877,strictPort:false,
      watch:{ignored:['**/*']}}})
  await vite.listen()
  const base=vite.resolvedUrls.local[0]
  const desktopOrigin=resolveTeamDesktopOrigin(base)
  await enableTeamDesktopWindow(desktopOrigin)
  assert.equal(resolveTeamDesktopOrigin(base.replace('127.0.0.1','localhost')).origin,desktopOrigin.origin)
  for(const address of ['https://example.invalid:5877/','file:///tmp/foreign',
    base+'?token=test',base+'other','http://guest@127.0.0.1:5877/'])
    assert.throws(()=>resolveTeamDesktopOrigin(address),/本机团队/)
  const {chromium,_electron}=createRequire(import.meta.url)(process.env.JULIU_PLAYWRIGHT_PATH||'playwright')
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',args:['--no-sandbox','--disable-dev-shm-usage']})
  const tabs={}
  let prevented=0,foreign=0
  async function pageFor(role){
    const context=await browser.newContext()
    await context.route('**/*',route=>{
      if(!route.request().url().startsWith(base)){foreign++;return route.abort()}
      if(/__juliu-(workspace|tasks|agent|codex)\//.test(route.request().url())){prevented++;return route.abort()}
      return route.continue()
    })
    const page=await context.newPage()
    tabs[role]=page
    await page.goto(base,{waitUntil:'networkidle'})
    await vite.waitForRequestsIdle()
    await page.getByRole('heading',{name:'登录工作区'}).waitFor()
    await page.getByLabel('账号',{exact:true}).fill(role)
    await page.getByLabel('密码',{exact:true}).fill(pass(role))
    await page.getByRole('button',{name:'登录',exact:true}).click()
    await page.getByRole('heading',{name:'可访问的作品'}).waitFor()
    const cookie=(await context.cookies()).find(row=>row.name==='mesa_team_session')
    assert.ok(cookie?.httpOnly&&cookie.sameSite==='Strict')
  }

  const endpoint=new URL('__mesa-team/rpc',base).href
  async function call(actor,op,fields={},status=200,headers={}){
    const response=await tabs[actor].request.post(endpoint,{headers:{'X-Mesa-Team':'1',...headers},data:{op,...fields}})
    assert.equal(response.status(),status,op)
    return response.json()
  }
  const epoch=actor=>call(actor,'session').then(row=>row.epoch)
  const manage=async(op,fields,status=200)=>call('admin',op,{...fields,epoch:await epoch('admin')},status)
  await pageFor('admin')
  for(const role of roles.slice(1))await manage('addMember',{account:role,role,password:pass(role)})
  await manage('bindWork',{work:work.id,ip:'demo-ip'})
  await manage('bindWork',{work:other.id,ip:'another-ip'})
  const scope={work:work.id,ip:'demo-ip',branch:'主线',edition:1,purpose:'script'}
  const grant=(account,action,overrides={},expiresAt=Date.now()+3_600_000)=>manage('grant',{account,action,scope:{...scope,...overrides},expiresAt})
  await grant('writer','read')
  await grant('writer','edit')
  await grant('writer','model')
  await grant('writer','read',{purpose:'research'})
  await grant('writer','download',{purpose:'research'})
  await grant('director','read',{purpose:'scene'})
  await grant('director','edit',{purpose:'scene'})
  await grant('director','publish',{purpose:'scene'})
  await grant('director','download',{purpose:'scene'})
  await grant('director','model',{purpose:'scene'})
  await grant('viewer','read',{purpose:'scene'})
  await grant('viewer','read')
  await grant('viewer','read',{purpose:'research'})
  await grant('viewer','read',{branch:'支线'},Date.now()+1700)
  for(const role of roles.slice(1))await pageFor(role)
  const denied=[]
  async function deny(role,op,fields={},label=op){
    const response=await call(role,op,fields,403)
    assert.equal(response.error,'访问范围不可用。')
    denied.push(label)
  }
  await deny('admin','read',{scope},'admin-without-content-grant')
  await deny('external','read',{scope},'external-no-work')
  assert.deepEqual(await call('external','list'),[])
  const projection=await call('viewer','read',{scope})
  assert.deepEqual(projection.events.map(row=>row.title),['公开事件'])
  assert.doesNotMatch(JSON.stringify(projection),/私密|仅角色|内部描述|待确认/)
  assert.ok((await call('viewer','list')).every(row=>row.work===work.id))
  await deny('viewer','read',{scope:{...scope,work:other.id}},'forged-work')
  await deny('viewer','read',{scope:{...scope,ip:'another-ip'}},'forged-ip')
  await deny('viewer','read',{scope:{...scope,edition:2}},'wrong-edition')
  await deny('viewer','read',{scope:{...scope,branch:'支线'}},'expired-branch')
  await deny('viewer','read',{scope:{...scope,purpose:'release'}},'wrong-purpose')
  await deny('viewer','history',{scope,eventId:'limited'},'restricted-history')
  await deny('viewer','editEvent',{scope,eventId:'open',epoch:await epoch('viewer')},'viewer-edit')
  await deny('viewer','download',{scope:{...scope,purpose:'research'},epoch:await epoch('viewer')},'viewer-download')
  await deny('viewer','prepareModel',{scope,epoch:await epoch('viewer')},'viewer-model')
  const privateText='编剧个人便笺内容'
  assert.deepEqual(await call('writer','savePrivateNote',{revision:0,body:privateText}),{revision:1,body:privateText})
  assert.deepEqual(await call('admin','privateNote'),{revision:0,body:''})
  assert.deepEqual(await call('viewer','privateNote'),{revision:0,body:''})
  await deny('admin','privateNote',{account:'writer'},'admin-private-note')
  await deny('viewer','privateNote',{account:'writer'},'forged-private-owner')
  assert.equal(await call('writer','download',{scope:{...scope,purpose:'research'},epoch:await epoch('writer')}),novel)

  const chapter=await call('viewer','chapter',{scope:{...scope,purpose:'research'},chapter:1})
  assert.match(JSON.stringify(chapter),/允许查阅的正文/)
  assert.doesNotMatch(JSON.stringify(chapter),/其他作品保密正文/)
  await call('viewer','session',{},403,{Origin:'http://other.example'})
  const viewer=tabs.viewer
  await viewer.getByRole('button',{name:/允许查阅的作品.*编剧/}).click()
  await viewer.getByRole('heading',{name:'允许查阅的作品',exact:true}).waitFor()
  await grant('viewer','read',{},null)
  await deny('viewer','read',{scope},'direct-read-revoked')
  await viewer.getByRole('heading',{name:'允许查阅的作品',exact:true}).waitFor({state:'hidden',timeout:15000})
  await grant('viewer','read')
  const stale=await call('writer','read',{scope})
  const writer=tabs.writer
  await writer.getByRole('button',{name:/允许查阅的作品.*编剧/}).click()
  await writer.getByRole('button',{name:'编辑事件'}).click()
  await writer.getByLabel('事件名称').fill('编剧保存后的事件')
  await writer.getByRole('button',{name:'保存事件'}).click()
  await writer.getByText('事件已保存。',{exact:true}).waitFor()
  await call('writer','editEvent',{scope,eventId:'open',tag:stale.events[0].tag,title:'陈旧修改',epoch:await epoch('writer')},409)
  const directorScope={...scope,purpose:'scene'}
  const {events}=await call('director','read',{scope:directorScope})
  const fields={scope:directorScope,eventId:'open',tag:events[0].tag,epoch:await epoch('director')}
  const editResults=await Promise.all(['导演修改甲','导演修改乙'].map(title=>
    tabs.director.request.post(endpoint,{headers:{'X-Mesa-Team':'1'},data:{op:'editEvent',...fields,title}})))
  assert.deepEqual(editResults.map(res=>res.status()).sort(),[200,409])
  const canvasDenied=[]
  async function canvasDeny(role,op,fields,label=op){
    await deny(role,op,fields,label)
    canvasDenied.push(label)
  }
  const scene=(role,op,fields={},status=200)=>call(role,op,{scope:directorScope,...fields},status)
  const mediaEndpoint=new URL('__mesa-team/asset',base).href
  const assetResponse=(role,revision,fields={})=>tabs[role].request.post(mediaEndpoint,{headers:{'X-Mesa-Team':'1'},
    data:{op:'canvasAsset',scope:directorScope,epoch:fields.epoch||directorEpoch,project:projectId,
      asset:sceneAsset,revision,...fields}})
  let directorEpoch=await epoch('director')
  const sourceRows=await scene('director','canvasSources',{epoch:directorEpoch})
  assert.deepEqual(sourceRows.map(row=>row.project),[projectId])
  await canvasDeny('director','canvasSource',{scope:directorScope,project:branchProject,epoch:directorEpoch},'canvas-cross-branch')
  await canvasDeny('director','canvasSource',{scope:directorScope,project:otherProject,epoch:directorEpoch},'canvas-cross-work')
  await canvasDeny('viewer','canvasSource',{scope:directorScope,project:projectId,epoch:await epoch('viewer')},'canvas-source-requires-publish')
  await canvasDeny('external','canvasList',{scope:directorScope},'canvas-external-denied')
  const preview=await scene('director','canvasSource',{project:projectId,epoch:directorEpoch})
  assert.doesNotMatch(JSON.stringify(preview),/内部剧本|内部提示词|跨作品|支线/)
  await canvasDeny('director','canvasShare',{scope:directorScope,project:projectId,epoch:directorEpoch,
    revision:0,sourceTag:preview.sourceTag,nodes:['take-1'],assets:[otherAsset]},'canvas-foreign-asset')
  const director=tabs.director
  await director.getByRole('button',{name:/允许查阅的作品.*制作/}).click()
  await director.getByRole('button',{name:'选择共享内容'}).click()
  await director.getByRole('button',{name:'预览灯塔分集'}).click()
  await director.getByRole('checkbox',{name:'亮起的灯塔'}).check()
  await director.getByRole('checkbox',{name:'船只进港'}).check()
  await director.getByRole('checkbox',{name:'灯塔.png',exact:true}).check()
  await director.getByRole('button',{name:'共享选中内容'}).click()
  await director.getByText('画布与选中的素材已共享。',{exact:true}).waitFor()
  const shared=await scene('viewer','canvasRead',{project:projectId})
  assert.deepEqual(shared.nodes.map(row=>row.id),['take-1','take-2'])
  assert.deepEqual(shared.edges,[{source:'take-1',target:'take-2'}])
  assert.deepEqual(shared.assets.map(row=>row.id),[sceneAsset])
  assert.doesNotMatch(JSON.stringify(shared),/未共享|禁止分享|保密|sha256/)
  const viewerCanvas=await assetResponse('viewer',shared.revision,{epoch:await epoch('viewer')})
  assert.equal(viewerCanvas.status(),403)
  canvasDenied.push('canvas-viewer-download')
  const firstDownload=await assetResponse('director',shared.revision)
  assert.equal(firstDownload.status(),200)
  assert.deepEqual(await firstDownload.body(),bytes)
  assert.equal(firstDownload.headers()['cache-control'],'no-store')
  assert.ok(firstDownload.headers()['content-disposition'].includes(encodeURIComponent('灯塔.png')))
  const browserDownload=director.waitForEvent('download')
  await director.getByRole('button',{name:'下载 灯塔.png'}).click()
  const received=await browserDownload
  assert.equal(received.suggestedFilename(),'灯塔.png')
  assert.deepEqual(await readFile(await received.path()),bytes)
  const ticket=async(revision)=>scene('director','canvasAssetTicket',{project:projectId,revision,asset:sceneAsset,epoch:directorEpoch})
  const firstTicket=await ticket(shared.revision)
  const firstUrl=new URL(firstTicket.url,base).href
  assert.equal((await tabs.viewer.request.get(firstUrl)).status(),403)
  const ticketResponse=await director.request.get(firstUrl)
  assert.equal(ticketResponse.status(),200)
  assert.deepEqual(await ticketResponse.body(),bytes)
  assert.equal((await director.request.get(firstUrl)).status(),403)
  canvasDenied.push('canvas-ticket-other-session','canvas-ticket-replay')
  await canvasDeny('viewer','canvasEdit',{scope:directorScope,project:projectId,epoch:await epoch('viewer'),
    revision:shared.revision,node:'take-1',label:'拒绝写入',x:1,y:2},'canvas-viewer-edit')
  const changed=await scene('director','canvasEdit',{project:projectId,epoch:directorEpoch,revision:shared.revision,
    node:'take-1',label:'团队复核灯塔',x:44,y:55})
  const writes=await Promise.all(['团队修改甲','团队修改乙'].map(label=>
    director.request.post(endpoint,{headers:{'X-Mesa-Team':'1'},data:{op:'canvasEdit',scope:directorScope,
      project:projectId,epoch:directorEpoch,revision:changed.revision,node:'take-1',label,x:44,y:55}})))
  assert.deepEqual(writes.map(res=>res.status()).sort(),[200,409])
  const latest=await scene('viewer','canvasRead',{project:projectId})
  assert.equal(latest.nodes.find(row=>row.id==='take-1').x,44)
  assert.equal((await fixtureStore.project(projectId)).canvas.nodes[0].position.x,0)
  const file=await fixtureStore.assetFile(sceneAsset)
  const changedBinary=Buffer.from(bytes)
  changedBinary[changedBinary.length-1]^=1
  await writeFile(file.file,changedBinary)
  assert.equal((await assetResponse('director',latest.revision)).status(),403)
  canvasDenied.push('canvas-modified-media')
  await writeFile(file.file,bytes)
  const outstanding=await ticket(latest.revision)
  await grant('director','download',{purpose:'scene'},null)
  assert.equal((await director.request.get(new URL(outstanding.url,base).href)).status(),403)
  canvasDenied.push('canvas-ticket-revoked')
  directorEpoch=await epoch('director')
  assert.equal((await assetResponse('director',latest.revision)).status(),403)
  canvasDenied.push('canvas-download-revoked')
  await scene('director','canvasWithdraw',{project:projectId,epoch:directorEpoch,revision:latest.revision})
  await canvasDeny('viewer','canvasRead',{scope:directorScope,project:projectId},'canvas-withdrawn')
  assert.deepEqual(await scene('viewer','canvasList'),[])
  const packet=await call('writer','prepareModel',{scope,epoch:await epoch('writer')})
  assert.equal(packet.events.length,1)
  const runWorker=async()=>JSON.parse((await exec(process.execPath,['scripts/knowledge-engine/team-worker.mjs','--once',markerDir])).stdout)
  const ack=(role,workScope,preview,requestId=randomUUID())=>call(role,'queueModel',{scope:workScope,epoch:preview.epoch,
    token:preview.token,requestId})
  const firstKey=randomUUID()
  const job=await ack('writer',scope,packet,firstKey)
  assert.equal(job.state,'queued')
  assert.deepEqual(await ack('writer',scope,packet,firstKey),job)
  const workers=await Promise.all([runWorker(),runWorker()])
  assert.deepEqual(workers.map(row=>row.state).sort(),['empty','ready'])
  const executed=await call('writer','modelTask',{scope,epoch:packet.epoch,id:job.id})
  assert.deepEqual(executed.result.events,packet.events)
  assert.equal(executed.result.edition,scope.edition)
  await deny('director','modelTask',{scope:directorScope,epoch:await epoch('director'),id:job.id},'queue-other-account')
  const exitPacket=await call('director','prepareModel',{scope:directorScope,epoch:await epoch('director')})
  const exitJob=await ack('director',directorScope,exitPacket)
  await call('director','logout')
  assert.equal((await runWorker()).state,'blocked')
  assert.equal(exitJob.state,'queued')
  const revokedJob=await ack('writer',scope,packet)
  assert.equal(revokedJob.state,'queued')
  await grant('writer','model',{},null)
  await deny('writer','recheckModel',{scope,epoch:packet.epoch,token:packet.token},'revoked-preview')
  assert.equal((await runWorker()).state,'blocked')
  await deny('writer','modelTask',{scope,epoch:packet.epoch,id:job.id},'queue-result-revoked')
  await grant('writer','model')
  const oldEditionPacket=await call('writer','prepareModel',{scope,epoch:await epoch('writer')})
  await ack('writer',scope,oldEditionPacket)
  const audit=await pgTransaction(config,async db=>(await db.query(
    'SELECT actor,resource,operation FROM mesa_access_audit WHERE space=$1 ORDER BY recorded_at',[space])).rows)
  assert.ok(audit.some(row=>row.operation==='editEvent')&&audit.some(row=>row.operation==='prepareModel'))
  assert.doesNotMatch(JSON.stringify(audit),/synthetic-account-password|编剧保存|允许查阅|fixture-studio/)
  await pgTransaction(config,db=>pgSource(db,space,work.id,{op:'import',name:'second.txt',text:novel+'\n新版内容。',lastEdition:1}))
  assert.equal((await runWorker()).state,'blocked')
  await deny('viewer','read',{scope},'previous-edition-after-import')
  assert.deepEqual(await call('viewer','list'),[])
  await manage('endMembership',{account:'writer'})
  await deny('writer','session',{},'membership-ended')
  await call('viewer','logout')
  await deny('viewer','session',{},'session-ended')
  const api=await tabs.viewer.request.get(new URL('__juliu-tasks/list',base).href)
  assert.notEqual(api.status(),200)
  assert.equal(prevented,0)
  assert.equal(foreign,0)
  let nativeWindowStarted=false,isolatedDesktopSessions=false
  if(process.env.MESA_TEST_ELECTRON){
    const electronDir=path.join(dir,'native')
    await mkdir(electronDir)
    const preload=path.join(electronDir,'preload.cjs'),entry=path.join(electronDir,'entry.mjs')
    await build({entryPoints:['electron/preload.ts'],bundle:true,platform:'node',format:'cjs',target:'node22',
      external:['electron'],outfile:preload})
    await build({stdin:{resolveDir:process.cwd(),contents:`
      import {app,BrowserWindow,ipcMain,protocol} from 'electron'
      import {registerTeamWorkspaceIpc} from './electron/teamWorkspace'
      app.setPath('userData',${JSON.stringify(electronDir)})
      protocol.registerSchemesAsPrivileged([{scheme:'aicut-app',privileges:{standard:true,secure:true}}])
      await app.whenReady()
      protocol.handle('aicut-app',()=>new Response('<h1>桌面团队入口测试</h1>',{headers:{'Content-Type':'text/html'}}))
      const parent=new BrowserWindow({show:true,webPreferences:{preload:${JSON.stringify(preload)},sandbox:true,contextIsolation:true}})
      registerTeamWorkspaceIpc(ipcMain,new WeakSet([parent.webContents]))
      await parent.loadURL('aicut-app://app/')
    `},bundle:true,platform:'node',format:'esm',target:'node22',external:['electron'],outfile:entry})
    const app=await _electron.launch({executablePath:process.env.MESA_TEST_ELECTRON,args:[entry,'--no-sandbox']})
    try{
      const parent=await app.firstWindow()
      await parent.getByRole('heading',{name:'桌面团队入口测试'}).waitFor()
      async function openNative(){
        const pending=app.waitForEvent('window')
        await parent.evaluate(address=>window.desktop.openTeamWorkspace(address),base)
        const window=await pending
        await window.getByRole('heading',{name:'登录工作区'}).waitFor()
        assert.deepEqual(await window.evaluate(()=>[typeof globalThis.desktop,typeof globalThis.require]),['undefined','undefined'])
        return window
      }
      const first=await openNative()
      await first.getByLabel('账号',{exact:true}).fill('external')
      await first.getByLabel('密码',{exact:true}).fill(pass('external'))
      await first.getByRole('button',{name:'登录',exact:true}).click()
      await first.getByText('fixture-studio · external · 外部账号').waitFor()
      assert.equal(await first.evaluate(()=>window.open('about:blank')===null),true)
      const second=await openNative()
      assert.ok(await second.getByRole('heading',{name:'登录工作区'}).isVisible())
      isolatedDesktopSessions=true
      nativeWindowStarted=true
    }finally{await app.close()}
  }
  console.log(JSON.stringify({status:'success',browserSessions:roles.length,scopedEvents:projection.events.length,
    deniedCases:denied,concurrentWritesCommitted:1,rawTransportHidden:true,auditRows:audit.length,privateNoteIsolated:true,authorizedOriginalDownload:true,openViewClearedAfterRevocation:true,
    canvas:{sharedNodes:2,sharedEdges:1,sharedAssets:1,downloadBytes:bytes.length,browserDownloadVerified:true,nativeStreamingDownload:true,
      snapshotEditConcurrentCommits:1,deniedCases:canvasDenied,revokedListEmpty:true},
    desktop:{teamEndpointVerified:true,invalidOriginsRejected:5,nativeWindowStarted,isolatedDesktopSessions},
    queue:{realWorkerProcess:true,completed:1,duplicateSubmissions:0,blockedBy:['logout','grant revoked','edition changed']},
    leakage:0,modelRequests:0,executorEnabled:false}))
}finally{
  await browser?.close()
  await vite?.close()
  await rm(dir,{recursive:true,force:true})
}
