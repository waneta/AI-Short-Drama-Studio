import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'

const home=await mkdtemp(path.join(tmpdir(),'mesa-settings-test-'))
const workspace=path.join(home,'work'),space=randomUUID(),url=process.env.MESA_KB_TEST_PG_URL
try{
  if(url){
    const target=new URL(url)
    assert.ok(['postgres:','postgresql:'].includes(target.protocol)&&['127.0.0.1','[::1]'].includes(target.hostname)&&
      !target.search&&!target.hash&&target.pathname.includes('test'))
    process.env.MESA_KB_PG_URL=url
    const folder=path.join(workspace,'_shared','knowledge')
    await mkdir(folder,{recursive:true})
    await writeFile(path.join(folder,'postgres.json'),JSON.stringify({space}))
  }
  async function startProcessAdapter(name){
    const outfile=path.join(home,name+'.mjs')
    await build({stdin:{resolveDir:process.cwd(),contents:"export {knowledgeRequest} from './scripts/workspaces/knowledge'"},
      outfile,platform:'node',target:'node22',format:'esm',bundle:true})
    const {knowledgeRequest}=await import(pathToFileURL(outfile))
    return (op,fields={})=>knowledgeRequest(workspace,{op,...fields})
  }
  const first=await startProcessAdapter('first'),second=await startProcessAdapter('second')
  const work=await first('create',{title:'初版'})
  const draft={id:randomUUID(),workId:work.id,revision:work.revision,sourceVersion:0,createdAt:Date.now(),
    base:{title:work.title,style:work.style},edited:{title:'离线改名',style:'离线美术'}}
  const preview=(client,row=draft,workId=work.id)=>client('offlineSettingsPreview',{workId,draft:row})
  const apply=(client,plan,choices={},row=draft)=>client('offlineSettingsApply',{workId:work.id,draft:row,token:plan.token,choices})
  const stale=await preview(first)
  const current=await second('save',{work:{...work,style:'另一设备美术'},expectedVersion:0})
  await assert.rejects(apply(first,stale),/重新对照/)
  const plan=await preview(first)
  assert.deepEqual(plan.conflicts,[{field:'style',base:'',current:'另一设备美术',edited:'离线美术'}])
  await assert.rejects(apply(first,plan),/逐项确认/)
  const restarted=await startProcessAdapter('reconnected')
  const [a,b]=await Promise.all([apply(first,plan,{style:'current'}),apply(restarted,plan,{style:'current'})])
  assert.equal(a.work.title,'离线改名')
  assert.equal(a.work.style,'另一设备美术')
  assert.equal(a.appliedRevision,current.revision+1)
  assert.equal(b.appliedRevision,a.appliedRevision)
  assert.equal((await second('get',{id:work.id})).revision,a.appliedRevision)
  assert.equal((await preview(restarted)).appliedRevision,a.appliedRevision)
  await assert.rejects(preview(first,{...draft,edited:{...draft.edited,title:'替换重放载荷'}}),/编号已提交/)
  const other=await first('create',{title:'其他作品'})
  await assert.rejects(preview(first,draft,other.id),/草稿无效/)
  await assert.rejects(preview(first,{...draft,id:randomUUID(),createdAt:Date.now()-8*86400_000}),/七天/)
  await first('import',{workId:work.id,expectedVersion:0,name:'fixture.txt',text:'第一章\n离线合并。'})
  await assert.rejects(apply(restarted,plan,{style:'current'}),/原著版本/)
  console.log(JSON.stringify({store:url?'PostgreSQL':'SQLite',conflictingFields:1,committedRevisions:1,
    archivedReplay:true,stalePreviewRejected:true,crossWorkRejected:true,editionChangeRejected:true,expiredRejected:true}))
}finally{await rm(home,{recursive:true,force:true})}
