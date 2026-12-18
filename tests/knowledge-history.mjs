import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'

const root=await mkdtemp(path.join(tmpdir(),'mesa-test-history-'))
try{
  const entry=path.join(root,'test.mjs')
  await build({entryPoints:['scripts/workspaces/knowledge.ts'],bundle:true,platform:'node',format:'esm',target:'node22',outfile:entry})
  const {knowledgeRequest}=await import(pathToFileURL(entry))
  const run=(op,args={})=>knowledgeRequest(root,{op,...args})
  const title='数据隔离'
  let work=await run('create',{title}),edition=0
  const b=await run('create',{title})
  const sql=fn=>{
    const db=new DatabaseSync(path.join(root,'_shared','knowledge','series.sqlite'))
    try{return fn(db)}finally{db.close()}
  }
  const count=id=>sql(db=>db.prepare('SELECT COUNT(*) AS n FROM factHistory WHERE work=?').get(id).n)
  const call=(op,args={})=>run(op,{workId:work.id,revision:work.revision,expectedVersion:edition,...args})
  const save=async fields=>{work=await call('save',{work:{...work,...fields}})}
  const history=(args={})=>call('history',{scope:'author',kind:'entity',factId:'a',...args})
  const at=async(asOf,args)=> (await history({asOf,...args})).rows[0]
  const recycle=kind=>call('recycle',{kind,confirmation:title})
  const restore=async entry=>{work=await run('restore',{trashId:entry.id})}
  const purge=entry=>run('purge',{trashId:entry.id,confirmation:title})
  const entity={id:'a',name:'旧名',time:71,reveal:2}
  const old={...work,revision:41,entities:[entity],events:[{id:'a',title:'事件'}],relations:[{id:'a',label:'关系'}]}
  sql(db=>{
    db.exec('DROP TABLE factHistory')
    db.prepare('UPDATE works SET data=?,revision=? WHERE id=?').run(JSON.stringify(old),41,work.id)
  })
  work=old
  await save({entities:[{...entity,name:'新名'}]})
  assert.equal(count(work.id),4)
  assert.equal((await at(41)).action,'baseline')
  assert.equal((await at(41)).payload.time,71)
  assert.equal((await at(42)).payload.name,'新名')
  assert.equal(await at(40),undefined)
  assert.equal((await at(42,{kind:'event'})).payload.title,'事件')
  assert.equal((await at(42,{kind:'relation'})).payload.label,'关系')
  await save({style:'写实'})
  assert.equal(count(work.id),4)
  await save({entities:[{...entity,rejected:true}]})
  assert.equal((await at(44)).payload.rejected,true)
  await save({entities:[]})
  assert.equal((await at(45)).action,'delete')
  assert.equal((await at(45)).payload,null)
  assert.equal((await at(43)).revision,42)
  assert.equal((await history({workId:b.id,revision:b.revision})).rows.length,0)
  for(const invalid of [{scope:'episode'},{viewerId:'a'},{revision:44},{expectedVersion:undefined},{asOf:46},{workId:'trash:x'}]){
    await assert.rejects(history(invalid))
  }
  sql(db=>{
    assert.throws(()=>db.exec("UPDATE factHistory SET payload='{}'"))
    assert.throws(()=>db.exec("DELETE FROM factHistory"))
    assert.throws(()=>db.exec("INSERT OR REPLACE INTO factHistory SELECT * FROM factHistory LIMIT 1"),/不能替换/)
    db.exec("CREATE TRIGGER failHistory BEFORE INSERT ON factHistory BEGIN SELECT RAISE(ABORT,'failHistory'); END")
  })
  await assert.rejects(save({entities:[entity]}),/failHistory/)
  assert.equal((await run('get',{id:work.id})).revision,45)
  sql(db=>db.exec('DROP TRIGGER failHistory'))
  console.log('PASS 老库基线、首次变化、未变不写、停用、删除、时刻与录入修订分离、跨作品隔离、作者限定、只追加与原子回滚')
  await call('import',{name:'虚构',text:'第一章 开端\n第一幕。'})
  await assert.rejects(history(),/原著/)
  edition=1
  for(let i=0;i<8;i++)await save({entities:[{...entity,name:'新名'+i}]})
  const latest=await history(),older=await history({before:latest.next})
  assert.equal(latest.rows.length,6)
  assert.equal(older.rows[0].revision,latest.next-1)
  assert.equal(latest.rows[0].edition,1)
  assert.equal((await at(41)).edition,0)
  const n=count(work.id)
  const source=await recycle('source')
  edition=0
  assert.equal(count(work.id),n)
  await restore(source)
  edition=1
  assert.equal(count(work.id),n)
  const clear=await recycle('clear')
  const cleared=work.revision+1
  assert.equal(count(work.id),0)
  assert.equal(count('trash:'+clear.id),n+3)
  await restore(clear)
  assert.equal((await at(cleared)).action,'delete')
  assert.equal((await at(work.revision)).action,'restore')
  assert.equal((await at(41)).payload.name,'旧名')
  const removed=await recycle('work')
  assert.equal(count(work.id),0)
  await assert.rejects(history())
  await restore(removed)
  assert.equal((await at(41)).payload.name,'旧名')
  const last=await recycle('work')
  await purge(last)
  assert.equal(count('trash:'+last.id),0)
  console.log('PASS 原著换版、游标翻页、仅移除原著保留历史、清空和整书回收恢复、永久清除')
}finally{await rm(root,{recursive:true,force:true})}
