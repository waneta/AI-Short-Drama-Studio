import assert from 'node:assert/strict'
import {mkdtemp,rm,writeFile,mkdir,copyFile,stat} from 'node:fs/promises'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'
assert.equal(process.argv.length,3,'Supply a standalone snapshot from A0')
const source=path.resolve(process.argv[2])
const journal=await stat(source+'-wal').catch(error=>{
  if(error.code!=='ENOENT')throw error
})
assert.ok(!journal?.size,'The supplied file must be an isolated standalone backup')
const temp=await mkdtemp(path.join(tmpdir(),'mesa-summary-legacy-probe-'))
try{
  const workPath=path.join(temp,'work')
  const folder=path.join(workPath,'_shared','knowledge')
  await mkdir(folder,{recursive:true})
  await copyFile(source,path.join(folder,'series.sqlite'))
  const {outputFiles}=await build({stdin:{resolveDir:process.cwd(),contents:
    "export {knowledgeRequest} from './scripts/workspaces/knowledge'"},
  platform:'node',bundle:true,format:'esm',target:'node22',write:false})
  const entry=path.join(temp,'report.mjs')
  await writeFile(entry,outputFiles[0].contents)
  const {knowledgeRequest}=await import(pathToFileURL(entry))
  const works=await knowledgeRequest(workPath,{op:'list'})
  const work=works.find(w=>/^《?牧神记》?$/.test(w.title))
  const info=await knowledgeRequest(workPath,{op:'info',workId:work.id})
  const query={op:'storySummaries',workId:work.id,revision:work.revision,expectedVersion:info.version,
    scope:{kind:'author',selection:{workId:work.id,revision:work.revision,version:info.version,mode:'all'}}}
  const report=await knowledgeRequest(workPath,query)
  const repeated=await knowledgeRequest(workPath,query)
  assert.match(report.coverage,/3\/1834|3 \/ 1,834|3\/1,834/)
  assert.ok(report.summaries[0].gaps>0)
  assert.equal(repeated.reused,report.summaries.length)
  assert.deepEqual(repeated.recomputed,[])
  console.log(JSON.stringify({coverage:report.coverage,uncovered:report.summaries[0].gaps,
    summaries:report.summaries.length,reused:repeated.reused,sourceVersion:info.version,revision:work.revision,modelCalls:0}))
}finally{await rm(temp,{recursive:true,force:true})}
