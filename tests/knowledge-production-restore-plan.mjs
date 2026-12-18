import assert from 'node:assert/strict'
import {build} from 'esbuild'
const {outputFiles}=await build({entryPoints:['src/services/knowledge/productionReview.ts'],bundle:true,platform:'node',
  target:'node22',format:'esm',write:false})
const {appendProductionSupplement,validateProductionSupplements,latestSupplements,traceCoverage,redoCandidates,
  previewProductionRedo,submitReviewedRedo}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'))
const record={assetId:'video-1',runId:'run-1',taskId:'task-1',versionId:'output-1',model:'fixture-video',nodeId:'v1',simulated:false}
const clip={id:'clip-1',assetId:'video-1',runId:'run-1',versionId:'output-1',records:[record],unknown:0,start:0,end:2}
const release={id:'cut-1',workId:'work',version:1,clips:[clip,{id:'old',assetId:'raw',unknown:1,records:[]}]}
const work={id:'work',revision:7,episodes:[{id:'e1',projectId:'p1'},{id:'e2',projectId:'p2'}],screenReleases:[release]}
assert.deepEqual(traceCoverage(release),{total:2,complete:1})
const note={id:'proof',version:1,at:100,status:'recorded',releaseId:release.id,clipId:'old',assetId:'raw',kind:'receipt',
  note:'旧版出站回执',source:'独立隔离文件',reason:'',receipt:'fixture-123'}
const augmented=appendProductionSupplement(work,note)
assert.throws(()=>appendProductionSupplement(work,{...note,assetId:'wrong'}),/核对/)
assert.throws(()=>appendProductionSupplement(work,{...note,releaseId:'another-work'}),/核对/)
assert.throws(()=>appendProductionSupplement(augmented,{...note,version:2,status:'withdrawn',reason:'复核',receipt:'换回执'}),/保留/)
const revoked=appendProductionSupplement(augmented,{...note,version:2,at:105,status:'withdrawn',reason:'来源待复查'})
assert.equal(latestSupplements(revoked)[0].status,'withdrawn')
assert.deepEqual(revoked.screenReleases,work.screenReleases)
assert.deepEqual(traceCoverage(release),{total:2,complete:1})
assert.throws(()=>validateProductionSupplements(revoked,augmented),/留痕/)

const first={episodeId:'e1',projectId:'p1',order:1,record}
const second={episodeId:'e2',projectId:'p2',order:2,
  record:{...record,assetId:'video-2',nodeId:'v2',taskId:'task-2',versionId:'output-2'}}
const image={episodeId:'e1',input:{projectId:'p1'},order:1,assetId:'image',nodeId:'i1',versionId:'frame1',runId:'image-run',model:'image'}
const candidates=redoCandidates(work,{videos:[first,first,second,{...second,episodeId:'detached'}],outputs:[image]})
assert.equal(candidates.length,3)
const selected=candidates.filter(item=>item.kind==='video').map(item=>item.id)
assert.throws(()=>previewProductionRedo(work,2,candidates,selected,{video:50},99),/超过预算/)
assert.throws(()=>previewProductionRedo(work,2,candidates,selected,{image:1},100),/单次/)
const preview=previewProductionRedo(work,2,candidates,selected,{video:50,image:1},100)
const scope=()=>({workId:work.id,revision:work.revision,sourceVersion:2})
const sent=[]
await submitReviewedRedo(preview,async()=>scope(),async row=>{sent.push(row.nodeId);return row.nodeId})
assert.deepEqual(sent,['v1','v2'])
let calls=0
await assert.rejects(submitReviewedRedo(preview,async()=>({...scope(),revision:work.revision+calls++}),
  async row=>row.nodeId),error=>error.accepted.length===1&&/重新预览/.test(error.message))
console.log(JSON.stringify({status:'success',manualHistory:revoked.productionSupplements.length,
  unknownPreserved:true,deduplicatedCandidates:candidates.length,selectedDispatches:sent.length,paidRequests:0}))
