import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {build} from 'esbuild'
import {createHash} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {realpath} from 'node:fs/promises'
import path from 'node:path'

assert.equal(process.argv.length,3,'Supply an isolated SQLite snapshot')
const file=await realpath(process.argv[2])
assert.ok(!file.startsWith(path.resolve('data')+path.sep),'Use an isolated snapshot')
const digest=async()=>{
  const hash=createHash('sha256')
  for await(const chunk of createReadStream(file))hash.update(chunk)
  return hash.digest('hex')
}
const before=await digest()
const {outputFiles}=await build({entryPoints:['src/services/knowledge/claims.ts'],
  bundle:true,platform:'node',format:'esm',target:'node22',write:false})
const {projectClaims,activeClaims}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'))
const db=new DatabaseSync(file,{readOnly:true})
try{
  const rows=db.prepare("SELECT data FROM works WHERE title IN ('牧神记','《牧神记》')").all()
  assert.equal(rows.length,1)
  const work=JSON.parse(rows[0].data)
  const {info}=db.prepare("SELECT info FROM books WHERE work=? ORDER BY version DESC LIMIT 1").get(work.id)
  const source=JSON.parse(info)
  const qin=work.entities.find(row=>row.name==='秦牧')
  assert.ok(qin)
  const passage=db.prepare(`SELECT r.chunkId FROM refs r WHERE work=? AND version=? AND chapter=2
    AND paragraph<=? AND endParagraph>=?`)
  for(const paragraph of [51,57])assert.ok(passage.get(work.id,source.version,paragraph,paragraph))
  const claims=projectClaims(work,source,{kind:'entity',id:qin.id})
  const relevant=claims.filter(c=>c.type==='change'&&c.source?.chapter===2&&[51,57].includes(c.source.paragraph))
  assert.ok(relevant.some(c=>c.source.paragraph===51&&/遇险/.test(c.object.value)))
  assert.ok(relevant.some(c=>c.source.paragraph===57&&/脱险|回村/.test(c.object.value)))
  const risks=relevant.find(c=>c.source.paragraph===51&&/遇险/.test(c.object.value))
  const state=paragraph=>activeClaims(claims,{branch:risks.branch,time:risks.start,reveal:risks.reveal,through:{chapter:2,paragraph}})
  assert.ok(state(51).some(c=>c.id===risks.id))
  assert.ok(state(51).every(c=>c.source?.chapter!==2||c.source.paragraph<=51))
  assert.ok(state(57).some(c=>c.predicate===risks.predicate&&c.source?.paragraph===57))
  assert.equal(work.knowledgeLedger,undefined,'Legacy sample unexpectedly contains new ledger records')
  assert.equal(await digest(),before)
  console.log(JSON.stringify({status:'success',sourceFingerprint:before,revision:work.revision,edition:source.version,
    chapter:2,paragraphs:[51,57],legacyBridge:'existing projection',modelCalls:0}))
}finally{db.close()}
