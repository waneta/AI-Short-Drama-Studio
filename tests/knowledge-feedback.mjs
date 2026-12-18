import assert from 'node:assert/strict'
import {build} from 'esbuild'

const bundle=await build({entryPoints:['src/services/knowledge/feedback.ts'],bundle:true,format:'esm',write:false})
const {feedbackAppend,validateFeedback,findScenes,latestFeedback}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
const inputs=[{title:'徽章',text:'红色珐琅'}]
const clip={id:'first',label:'跟拍',start:0,end:2,model:'试验模型',inputs}
const release={id:'r1',title:'离岸',version:1,order:1,clips:[clip,{...clip,id:'last',label:'停留',start:2,end:3}],duration:3}
const w={screenReleases:[release,{...release,id:'r2',version:2}]}
const first={id:'f',status:'live',start:0,end:2,releaseId:'r1',channel:'周末试映',sample:30,retained:24,version:1,at:1,reason:'',note:'字幕出现'}
for(const row of [{sample:0},{sample:-1},{retained:1.1},{retained:31},{retained:-1},{channel:''},{releaseId:'unknown'},
  {status:'withdrawn',reason:'已注销'},{version:2},{start:-1},{start:2},{end:3.1},{end:Infinity},{start:NaN}])
  assert.throws(()=>feedbackAppend(w,{...first,...row}))
const v1=feedbackAppend(w,first)
assert.equal(findScenes(v1,'红色 跟拍').length,2)
assert.equal(findScenes(v1,'0:01.999 红色 跟拍').length,2)
assert.equal(findScenes(v1,'0:02.000 跟拍').length,0)
assert.equal(findScenes(v1,'00:00:02.00','r1')[0].clip.label,'停留')
assert.equal(findScenes(v1,'字幕 V2').length,0)
assert.equal(findScenes(v1,'字幕 试验模型').length,1)
assert.equal(findScenes(v1,'','r1')[1].notes.length,0)
const next={...first,at:2,version:2,sample:40,reason:'补齐遗漏',end:2.1}
assert.throws(()=>feedbackAppend(v1,{...next,reason:''}))
assert.throws(()=>feedbackAppend(v1,{...next,releaseId:'r2'}))
assert.throws(()=>validateFeedback(v1,w))
assert.throws(()=>validateFeedback(v1,{...w,feedback:[{...first,note:'改写历史'}]}))
const v2=feedbackAppend(v1,next)
assert.equal(findScenes(v2,'字幕').length,2)
assert.equal(latestFeedback(v2).length,1)
const stop={...next,status:'withdrawn',version:3,at:3,reason:'重复采集'}
assert.throws(()=>feedbackAppend(v2,{...stop,sample:44}))
const v3=feedbackAppend(v2,stop)
assert.equal(findScenes(v3,'字幕').length,0)
assert.equal(v3.feedback.length,3)
assert.throws(()=>feedbackAppend(v3,{...first,version:4,reason:'错误复用'}))
console.log('PASS 版本隔离、时间码边界、跨镜样本、更正与撤回、旧记录防改、无效分母拒绝')
