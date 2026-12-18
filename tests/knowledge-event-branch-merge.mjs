import assert from 'node:assert/strict'
import {build} from 'esbuild'
const {outputFiles}=await build({entryPoints:['src/services/knowledge/eventBranchMerge.ts'],
  bundle:true,platform:'node',format:'esm',target:'node22',write:false})
const {forkAtEvent,previewEventMerge,applyEventMerge,undoEventMerge}=await import(
  'data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'))
const row=(id,data,kind='event')=>({id,kind,data})
const base={revision:12,order:['a','b'],rows:[row('a',{title:'见面',time:1}),row('b',{title:'交接',time:2,causeIds:['a']}),
  row('b1',{value:'旧认知',eventIds:['a']},'belief'),row('d1',{episode:20,eventIds:['a']},'disclosure')]}
const fork=forkAtEvent('draft','main',base,'a')
const parent={revision:15,order:['a','b','c'],rows:[
  row('a',{title:'重逢',time:1}),row('b',{title:'交接改址',time:2,causeIds:['a']}),
  row('c',{title:'父线新增',time:3}),row('b1',{value:'父线认知',eventIds:['a']},'belief'),
  row('d1',{episode:21,eventIds:['a']},'disclosure')]}
const child={revision:14,order:['a','d'],rows:[row('a',{title:'告别',time:1}),row('d',{title:'子线新增',time:4}),
  row('b1',{value:'子线认知',eventIds:['a']},'belief'),row('d1',{episode:35,eventIds:['a']},'disclosure')]}
const old=structuredClone(child)
const plan=previewEventMerge(fork,parent,child)
assert.equal(fork.parentRevision,12)
assert.equal(fork.baseline.rows[0].data.title,'见面')
const find=(id,field,kind='event')=>plan.changes.find(item=>item.key===JSON.stringify([kind,id])&&item.field===field)
assert.equal(find('a','title').conflict,true)
assert.equal(find('b',null).conflict,true)
assert.equal(find('c',null).conflict,false)
assert.equal(find('b1','value','belief').conflict,true)
assert.equal(find('d1','episode','disclosure').conflict,true)
assert.equal(plan.changes.find(item=>item.key==='order').conflict,true)
const adopted=applyEventMerge(fork,parent,child,plan,{
  [find('c',null).id]:{side:'parent'},
  [find('a','title').id]:{side:'manual',value:{exists:true,value:'试写场景'}},
})
assert.deepEqual(child,old)
assert.equal(adopted.result.revision,15)
assert.deepEqual(adopted.result.order,['a','d','c'])
assert.equal(adopted.result.rows[0].data.title,'试写场景')
assert.ok(adopted.unresolved.includes(JSON.stringify(['event','b'])))
assert.throws(()=>applyEventMerge(fork,{...parent,revision:16},child,plan,{[find('c',null).id]:{side:'parent'}}),/重新预览/)
const restored=undoEventMerge(adopted.result,adopted)
assert.deepEqual(restored,{...child,revision:16})
assert.equal(fork.baseline.rows[0].data.title,'见面')
assert.throws(()=>undoEventMerge({...adopted.result,revision:16},adopted),/后续变更/)
const parentWithBrokenRef={...parent,rows:parent.rows.map(item=>item.id==='c'?{...item,data:{causeIds:['missing']}}:item)}
const broken=previewEventMerge(fork,parentWithBrokenRef,child)
assert.throws(()=>applyEventMerge(fork,parentWithBrokenRef,child,broken,
  {[broken.changes.find(item=>item.key===JSON.stringify(['event','c'])).id]:{side:'parent'}}),/失效/)
console.log('PASS revision-12 baseline, parent revision-15 edits, conflicting fields, deletion, concurrent adds, beliefs and reveals, selective adoption, stale preview, invalid links and undo')
