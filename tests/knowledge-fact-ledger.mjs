import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtemp,rm,writeFile,mkdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {randomUUID} from 'node:crypto'
import {build} from 'esbuild'

const root=await mkdtemp(path.join(tmpdir(),'mesa-fact-ledger-'))
const url=process.env.MESA_KB_TEST_PG_URL
const space=randomUUID()
if(url){
  const parsed=new URL(url)
  assert.ok(['postgres:','postgresql:'].includes(parsed.protocol)&&
    ['127.0.0.1','[::1]'].includes(parsed.hostname)&&!parsed.search&&!parsed.hash)
  assert.ok(/test/i.test(parsed.pathname),'Use an explicitly designated PostgreSQL test database')
  process.env.MESA_KB_PG_URL=url
}
let pgTransaction
try{
  const entry=path.join(root,'engine.mjs')
  const {outputFiles}=await build({
    stdin:{resolveDir:process.cwd(),contents:[
      "export {knowledgeRequest} from './scripts/workspaces/knowledge'",
      "export {pgTransaction} from './scripts/workspaces/knowledgePg'",
      "export {resolveAlias} from './src/services/knowledge/factLedger'",
      "export {appendBelief} from './src/services/knowledge/beliefs'",
    ].join('\n')},bundle:true,platform:'node',format:'esm',target:'node22',preserveSymlinks:true,write:false,
  })
  await writeFile(entry,outputFiles[0].contents)
  const app=await import(pathToFileURL(entry))
  pgTransaction=app.pgTransaction
  if(url){
    const folder=path.join(root,'_shared','knowledge')
    await mkdir(folder,{recursive:true})
    await writeFile(path.join(folder,'postgres.json'),JSON.stringify({space}))
  }
  const run=(op,args={})=>app.knowledgeRequest(root,{op,...args})
  let work=await run('create',{title:'独立断言测试'})
  const book=await run('import',{workId:work.id,expectedVersion:0,name:'样本.txt',text:'第一章\n乙仍然活着。\n消息却传成乙已死。'})
  const actor=(id,name)=>({id,name,kind:'角色',aliases:[],description:'',time:1,reveal:1})
  const save=async(next)=>{work=await run('save',{expectedVersion:book.version,work:next})}
  await save({...work,entities:[actor('a','甲'),actor('b','乙'),actor('c','另一个乙')]})
  const draft=(fields)=>({...fields,recordedRevision:work.revision+1,reason:'测试记录依据，不可出现在受限查询'})
  const add=async(fields)=>save({...work,knowledgeLedger:[...work.knowledgeLedger||[],draft(fields)]})
  const current=()=>run('get',{id:work.id})
  const ledger=(fields={},asOf=work.revision)=>run('ledger',{
    workId:work.id,revision:work.revision,expectedVersion:book.version,
    query:{scope:'author',asOf,branch:'主线',storyAt:8,...fields},
  })
  const yes={kind:'assertion',id:'survives',version:1,subject:'b',predicate:'生死',
    object:{type:'literal',value:'还活着'},period:{branch:'主线',from:6},decision:'confirmed'}
  await add(yes)
  const first=work.revision
  const [chunk]=await run('chapter',{workId:work.id,version:book.version,chapter:1})
  const ref={chapter:1,paragraph:1,version:book.version,chunkId:chunk.chunkId,hashAtSource:book.chapters[0].hash}
  const statement={id:'survives',version:1}
  const basis={kind:'evidence',id:'support',version:1,assertion:statement,stance:'supports',
    source:ref,digest:createHash('sha256').update(chunk.text).digest('hex'),use:'author',withdrawn:false}
  await assert.rejects(add({...basis,digest:'0'.repeat(64)}),/摘要不一致/)
  assert.equal((await current()).revision,first)
  await add(basis)
  await add({...basis,id:'refutation',stance:'refutes',source:{...ref,paragraph:2}})
  const position=(episode,scriptVersion=1)=>({scriptVersion,episode,scene:1,shot:1})
  const disclosure={kind:'disclosure',id:'to-audience',version:1,assertion:statement,
    position:position(20),recipient:{kind:'audience'},withdrawn:false}
  await add(disclosure)
  await add({...disclosure,id:'to-a',position:position(35),recipient:{kind:'character',entity:'a',knowsAt:35}})
  const starts={holderId:'a',entityId:'b',branch:'主线',field:'生死',kind:'belief',value:'已死',
    start:8,reveal:8,evidence:'甲听到的流言'}
  await save(app.appendBelief(work,book,{...starts,kind:'mistake'}))
  await save(app.appendBelief(work,book,{...starts,kind:'belief',start:35,reveal:35,value:'还活着',previousId:work.beliefs.at(-1).id}))
  const audience=episode=>ledger({scope:'audience',position:position(episode)})
  assert.equal((await audience(19)).status,'unknown')
  const appear=await audience(20)
  assert.equal(appear.assertions[0].object.value,'还活着')
  assert.doesNotMatch(JSON.stringify(appear),/refutation|测试记录依据|digest/)
  assert.equal((await ledger({scope:'audience',position:position(40,2)})).status,'unknown')
  const character=(episode,knowsAt)=>ledger({scope:'character',position:position(episode),viewer:'a',knowsAt,through:{chapter:1}})
  assert.match((await character(8,8)).beliefs[0].text,/已死/)
  assert.equal((await character(21,21)).assertions.length,0)
  assert.match((await character(21,21)).beliefs[0].text,/已死/)
  assert.equal((await character(36,36)).assertions[0].object.value,'还活着')
  assert.match((await character(36,36)).beliefs[0].text,/还活着/)
  assert.match((await character(36,8)).beliefs[0].text,/已死/)
  assert.equal((await character(36,8)).assertions.length,0)
  assert.equal((await ledger({predicate:'因果'})).status,'unknown')
  assert.equal((await ledger({storyAt:5})).status,'unknown')
  assert.deepEqual((await ledger()).assertions[0].evidence.map(row=>row.stance),['supports','refutes'])

  const alias={kind:'identity',id:'alias-b',version:1,from:'b',operation:{kind:'alias',name:'老乙'}}
  await add(alias)
  await add({...alias,id:'alias-c',from:'c'})
  assert.deepEqual(app.resolveAlias(work,'老乙',work.revision),['b','c'])
  const redirect={kind:'identity',id:'redirect-c',version:1,from:'c',operation:{kind:'redirect',to:'b'}}
  await add(redirect)
  assert.deepEqual(app.resolveAlias(work,'老乙',work.revision),['b'])
  await assert.rejects(add({...redirect,id:'cycle',from:'b',operation:{kind:'redirect',to:'c'}}),/循环/)
  const merged=work.revision
  await add({...redirect,version:2,previous:1,operation:{kind:'withdraw'}})
  assert.deepEqual(app.resolveAlias(work,'老乙',work.revision),['b','c'])
  assert.deepEqual(app.resolveAlias(work,'老乙',merged),['b'])

  await assert.rejects(add({...basis,version:2,previous:1,withdrawn:true,digest:'0'.repeat(64)}),/保留原依据/)
  await add({...basis,version:2,previous:1,withdrawn:true})
  assert.equal((await ledger()).assertions[0].evidence.find(r=>r.id==='support').withdrawn,true)
  await add({...yes,version:2,previous:1,decision:'withdrawn'})
  assert.equal((await audience(36)).status,'unknown')
  assert.equal((await ledger({},first)).assertions[0].decision,'confirmed')
  assert.equal((await ledger()).assertions[0].decision,'withdrawn')
  await assert.rejects(save({...work,knowledgeLedger:work.knowledgeLedger.slice(1)}),/只能追加/)
  assert.deepEqual(await current(),work)
  console.log('PASS independent assertions, verified supporting and contradicting evidence, four query clocks, flashback, alias history and merge rollback, no inferred cause')
}finally{
  if(url&&pgTransaction){
    await pgTransaction({space,url},async db=>{
      for(const table of ['mesa_outbox','mesa_owner','mesa_record','mesa_passage','mesa_source','mesa_trash','mesa_work']){
        await db.query('DELETE FROM '+table+' WHERE space=$1',[space])
      }
    })
  }
  await rm(root,{recursive:true,force:true})
}
