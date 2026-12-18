import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,rm,writeFile,mkdir,readdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'

const url=process.env.MESA_KB_TEST_PG_URL
if(!url){
  console.log('SKIP PostgreSQL 需要本机临时空库 MESA_KB_TEST_PG_URL')
  process.exit(0)
}
const target=new URL(url)
if(!['postgres:','postgresql:'].includes(target.protocol)||!['127.0.0.1','[::1]'].includes(target.hostname)||target.search)
  throw Error('只允许本机独立测试库')
process.env.MESA_KB_PG_URL=url
const root=await mkdtemp(path.join(tmpdir(),'mesa-pg-'))
const space=randomUUID(),other=randomUUID()
try{
  const entry=path.join(root,'test.mjs')
  await build({stdin:{contents:"export * from './scripts/workspaces/knowledge';export * from './scripts/workspaces/knowledgePg'",
    resolveDir:process.cwd()},bundle:true,platform:'node',format:'esm',target:'node22',outfile:entry})
  const {knowledgeRequest,pgTransaction}=await import(pathToFileURL(entry))
  const folder=s=>path.join(root,s,'_shared','knowledge')
  for(const s of [space,other]){
    await mkdir(folder(s),{recursive:true})
    await writeFile(path.join(folder(s),'postgres.json'),JSON.stringify({space:s}))
  }
  const run=(op,args={},s=space)=>knowledgeRequest(path.join(root,s),{op,...args})
  const title='蓝色徽章'
  let w=await run('create',{title}),edition=0
  const call=(op,args={})=>run(op,{workId:w.id,revision:w.revision,expectedVersion:edition,...args})
  const count=async()=>pgTransaction({space,url},async db=>(await db.query(
    'SELECT count(*)::int AS n FROM mesa_outbox WHERE space=$1 AND work=$2 AND processed_at IS NULL',[space,w.id])).rows[0].n)
  const save=async fields=>{w=await call('save',{work:{...w,...fields}})}
  const history=async(asOf)=>(await call('history',{scope:'author',kind:'entity',factId:'a',asOf})).rows[0]
  const recycle=kind=>call('recycle',{kind,confirmation:title})
  const restore=async entry=>{w=await run('restore',{trashId:entry.id})}
  const purge=entry=>run('purge',{trashId:entry.id,confirmation:title})
  const upload=text=>call('import',{text,name:'徽章.txt'})
  const get=()=>run('get',{id:w.id})
  assert.equal(await count(),1)
  assert.deepEqual(await run('list',{},other),[])
  await assert.rejects(run('get',{id:w.id},other),/不存在/)
  assert.deepEqual(await get(),w)
  const book='第一章 小巷\n蓝色徽章。\n藏在木箱里。\n第二章 出发\n豆包启程。'
  const info=await upload(book)
  edition=1
  assert.equal(info.version,1)
  assert.equal((await upload(book)).newChunks,0)
  assert.equal(await count(),2)
  const hits=await call('search',{query:'徽章',options:{chapter:1,paragraph:1}})
  assert.equal(hits[0].text,'蓝色徽章。')
  assert.deepEqual(await call('search',{query:'木箱',options:{chapter:1,paragraph:1}}),[])
  const next=await upload(book.replace('启程','回家'))
  edition=2
  assert.deepEqual(next.changedChapters,[2])
  assert.equal(next.newChunks,1)
  assert.equal(await call('original',{version:1}),book)
  assert.equal((await call('chapter',{chapter:1}))[0].text,'蓝色徽章。\n藏在木箱里。')
  await assert.rejects(call('save',{work:w,expectedVersion:1}),/原著/)
  await assert.rejects(run('save',{work:w}),/原著/)
  await assert.rejects(call('import',{text:book,name:'test',expectedVersion:1}),/原著/)
  console.log('PASS PostgreSQL 工作区隔离、原著版本、跨版去重、按段裁切与中文检索')
  const source={chapter:1,paragraph:1,version:2,hashAtSource:next.chapters[0].hash}
  const entity={id:'a',kind:'角色',name:'豆包',aliases:[],time:1,reveal:1,description:'',source}
  const event={id:'v',time:1,reveal:1,title:'小巷',description:'',branch:'主线',entityIds:['a'],changes:[],source}
  const ep={id:'ep',order:1,projectId:'p',title:'小巷',eventIds:['v'],branch:'主线',time:1,reveal:1,
    sourceVersion:2,fromChapter:1,chapter:1,paragraph:1,brief:'小巷'}
  const draft={id:'m',entityId:'a',version:1,branch:'主线',start:1,reveal:1,status:'draft',createdAt:1,
    text:'蓝色徽章',evidence:'手记',kind:'rule'}
  await save({entities:[entity],events:[event],episodes:[ep]})
  const base=w.revision
  await save({memories:[draft]})
  await save({memories:[draft,{...draft,version:2,status:'confirmed',createdAt:2}]})
  assert.deepEqual(await get(),w)
  await assert.rejects(save({memories:[draft]}))
  assert.equal((await call('graph',{query:{focus:'entity:a'}})).episodes[0].id,'ep')
  assert.equal((await call('graph',{query:{episodeId:'ep',kind:'event'}})).total,1)
  assert.equal((await history()).revision,base)
  await save({entities:[{...entity,name:'警长'}]})
  assert.equal((await history()).payload.name,'警长')
  assert.equal((await history(base)).payload.name,'豆包')
  const n=await count()
  const race=await Promise.allSettled(['旧','新'].map(style=>call('save',{work:{...w,style}})))
  assert.equal(race.filter(r=>r.status==='fulfilled').length,1)
  assert.equal(race.find(r=>r.status==='rejected').reason.status,409)
  w=await get()
  assert.equal(await count(),n+1)
  const b=await run('create',{title})
  await assert.rejects(run('save',{work:{...b,episodes:[ep]},expectedVersion:0}),/已经关联/)
  assert.deepEqual(await run('get',{id:b.id}),b)
  console.log('PASS 记忆逐版确认、分集图谱、事实历史、并发冲突、项目归属回滚、事务内通知')
  const sourceBin=await recycle('source')
  assert.equal(await call('info'),null)
  await restore(sourceBin)
  assert.equal(await call('original',{version:1}),book)
  const clear=await recycle('clear'),empty=w.revision+1
  assert.equal((await get()).entities.length,0)
  await restore(clear)
  assert.equal((await history(empty)).action,'delete')
  assert.equal((await history()).action,'restore')
  assert.equal((await history(base)).payload.name,'豆包')
  const bin=await recycle('work')
  await assert.rejects(get(),/不存在/)
  await assert.rejects(run('restore',{trashId:bin.id},other))
  await restore(bin)
  assert.deepEqual(await get(),w)
  assert.equal((await history(base)).payload.name,'豆包')
  const old=await recycle('source')
  edition=0
  w=await get()
  edition=(await upload(book)).version
  assert.equal(edition,3)
  const recent=await recycle('source')
  await assert.rejects(restore(old),/原著/)
  await restore(recent)
  await purge(old)
  const removed=await recycle('work')
  await purge(removed)
  assert.deepEqual(await run('trashList'),[])
  await assert.rejects(restore(removed))
  await assert.rejects(get())
  assert.deepEqual(await readdir(folder(space)),['postgres.json'])
  await writeFile(path.join(folder(other),'series.sqlite'),'')
  await assert.rejects(run('list',{},other),/两种/)
  console.log('PASS 清空期间历史、回收与恢复、乱序恢复保护、永久清除、双库拒绝混用')
}finally{await rm(root,{recursive:true,force:true})}
