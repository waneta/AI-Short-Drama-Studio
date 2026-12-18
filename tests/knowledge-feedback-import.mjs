import assert from 'node:assert/strict'
import {build} from 'esbuild'

const {outputFiles}=await build({entryPoints:['src/services/knowledge/feedback.ts'],bundle:true,format:'esm',write:false})
const {planFeedbackImport,validateFeedback,latestFeedback,findScenes}=await import(
  'data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'))
const release={id:'r1',version:1,title:'隔离成片',duration:4,finalAssetId:'asset1',finalVersionId:'render1',
  clips:[{id:'c',label:'镜头',start:0,end:4,inputs:[]}]}
const work={id:'w',revision:7,screenReleases:[release,{...release,id:'r2',version:2,finalAssetId:'asset2'}],
  events:[{id:'frozen',title:'已采用的剧情'}]}
const first={releaseId:'r1',start:0,end:2,version:1,status:'live',sample:100,retained:68,note:'沙箱样本',reason:'',
  imported:{platform:'fixture-platform',batch:'week-1',definition:'首次观看',releaseVersion:1,finalAssetId:'asset1',finalVersionId:'render1'}}
const packet=(...rows)=>({format:1,rows})
const second={...first,version:2,retained:72,reason:'修正采集'}
const withdrawn={...second,version:3,status:'withdrawn',reason:'重复来源'}
const unrelated={...first,start:2,end:4,imported:{...first.imported,batch:'week-2'}}
const initial=planFeedbackImport(work,packet(first,unrelated),100)
assert.equal(initial.changes.length,2)
assert.deepEqual(work.events,initial.work.events)
assert.equal(work.feedback,undefined)
validateFeedback(work,initial.work)
const repeated=planFeedbackImport(initial.work,packet(first,unrelated),101)
assert.equal(repeated.duplicates,2)
assert.equal(repeated.changes.length,0)
assert.throws(()=>planFeedbackImport(initial.work,packet({...first,retained:73}),102),/内容不同/)
assert.throws(()=>planFeedbackImport(initial.work,packet({...second,releaseId:'r2'}),103),/版本/)
assert.throws(()=>planFeedbackImport(initial.work,packet({...second,imported:{...first.imported,definition:'跨窗口'}}),104),/口径/)
assert.throws(()=>planFeedbackImport(initial.work,packet({...second,retained:101}),105),/人数/)
assert.throws(()=>planFeedbackImport(initial.work,packet({...second,version:3}),106),/版本/)
const amended=planFeedbackImport(initial.work,packet(second,withdrawn),107)
validateFeedback(initial.work,amended.work)
const notes=latestFeedback(amended.work)
assert.equal(notes.length,2)
assert.equal(notes.find(n=>n.imported.batch==='week-1').status,'withdrawn')
assert.equal(notes.find(n=>n.imported.batch==='week-1').retained,72)
assert.equal(amended.work.feedback.length,4)
assert.deepEqual(amended.work.feedback.slice(0,2),initial.work.feedback)
assert.equal(findScenes(amended.work,'0:00.500','r1')[0].notes.length,1)
assert.equal(findScenes(amended.work,'','r2')[0].notes.length,0)
assert.deepEqual(amended.work.screenReleases,work.screenReleases)
console.log('PASS local feedback file: batch deduplication, pinned release outputs, denominator checks, correction, withdrawal and immutable story/releases')
