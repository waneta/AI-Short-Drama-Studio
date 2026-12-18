import assert from 'node:assert/strict'
import {build} from 'esbuild'
const pkg=await build({entryPoints:['src/services/knowledge/claims.ts'],bundle:true,
  platform:'node',format:'esm',target:'node22',write:false})
const {projectClaims,activeClaims,disputedClaims,eventClaims}=await import('data:text/javascript;base64,'+Buffer.from(pkg.outputFiles[0].contents).toString('base64'))
const ref={chapter:1,paragraph:2,version:1,hashAtSource:'A'}
const source={version:1,chapters:[{hash:'A'}]}
const changed={version:2,chapters:[{hash:'B',unchangedSince:2}]}
const base={branch:'主线',reveal:1,time:1}
const work={id:'w',revision:7,entities:[{id:'a',kind:'角色',name:'豆包',reveal:1},{id:'b',kind:'角色',name:'主人',reveal:1}],
  relations:[{...base,id:'r',from:'a',to:'b',label:'陪伴',end:4}],events:[]}
const at=(time,viewerId,branch='主线',reveal=9)=>({branch,time,viewerId,reveal})
const event=(id,time,value,options={},change={})=>({...base,id,time,title:'事件'+id,entityIds:['a'],
  changes:[{entityId:'a',key:'徽章',value,...change}],...options})
work.events.push(event('wind',1,'蓝',{source:ref}),event('rain',1,'红',{reveal:2}),event('sun',2,'绿',{}, {end:4}),
  event('other',1,'橙',{branch:'外传'}),event('draft',1,'草稿',{inferred:true}),event('deny',1,'已否决',{rejected:true}))
const original=structuredClone(work)
const claims=projectClaims(work,source)
const values=list=>list.filter(x=>x.type==='change').map(x=>x.object.value)
assert.deepEqual(values(claims),['蓝','红','绿','橙'])
assert.equal(claims.find(c=>c.type==='relation').object.value,'entity:b')
assert(claims.every(c=>c.recordedRevision===7))
assert.equal(new Set(claims.map(x=>x.id)).size,claims.length)
const renamed=projectClaims({...work,revision:8,entities:work.entities.map(e=>({...e,name:'新名称'})),events:[...work.events].reverse()},source)
assert.deepEqual(renamed.map(r=>r.id).sort(),claims.map(r=>r.id).sort())
assert.deepEqual(values(activeClaims(claims,at(1,undefined,'主线',1))),['蓝'])
assert.deepEqual(values(activeClaims(claims,at(1))),['蓝','红'])
assert.equal(disputedClaims(claims).size,2)
assert.equal(disputedClaims(activeClaims(claims,at(1))).size,2)
assert.deepEqual(values(activeClaims(claims,at(2))),['绿'])
assert.equal(disputedClaims(activeClaims(claims,at(2))).size,0)
assert.deepEqual(values(activeClaims(claims,at(4))),['蓝','红'])
assert(!activeClaims(claims,at(4)).some(c=>c.type==='relation'))
assert.deepEqual(values(activeClaims(claims,at(2,undefined,'外传'))),['橙'])
assert.deepEqual(work,original)
const ordered=projectClaims({...work,events:[event('risk',2,'遇险',{source:{...ref,paragraph:51}}),
  event('safe',2,'回村',{source:{...ref,paragraph:57}})]},source)
const read=paragraph=>activeClaims(ordered,{...at(2),through:{chapter:1,paragraph}})
assert.deepEqual(values(read(50)),[])
assert.deepEqual(values(read(51)),['遇险'])
assert.deepEqual(values(read(57)),['回村'])
assert.deepEqual(values(read()),['回村'])
assert.equal(disputedClaims(read(57)).size,0)
assert.equal(disputedClaims(activeClaims(ordered,at(2))).size,2)
console.log('PASS 稳定主谓宾、读取修订、来源、分支和揭示位置、同刻争议、正常演进、有效期结束恢复')

const audit=projectClaims(work,changed,{kind:'entity',id:'a'})
assert.equal(audit.find(c=>c.origin==='event:wind').sourceState,'changed')
assert.equal(disputedClaims(audit).size,0)
assert.deepEqual(values(activeClaims(audit,at(1))),['红'])
assert.equal(projectClaims(work,null).find(c=>c.origin==='event:wind').sourceState,'removed')
const corrected={...work,events:work.events.map(e=>e.source?{...e,source:{...e.source,reviewedThrough:2}}:e)}
assert.equal(disputedClaims(projectClaims(corrected,changed)).size,2)
const single=projectClaims(work,source,{kind:'event',id:'wind'})
assert.equal(disputedClaims(single).size,2)
const multi=projectClaims({...work,events:[...work.events,event('other2',1,'青',{branch:'外传'}),
  event('sun2',2,'黑'),event('repeat',1,'蓝')]},source,{kind:'event',id:'wind'})
assert.equal(disputedClaims(multi).size,7)
assert.deepEqual(values(eventClaims(multi,'event:wind',disputedClaims(multi))),['蓝','红'])
assert.equal(projectClaims(work,source,{kind:'relation',id:'r'}).length,1)
const limited={...work,events:[event('v',1,'蓝',{knownBy:['a','b']},{knownBy:['b']}),
  event('u',1,'红',{knownBy:['a']}),event('q',1,'紫',{knownBy:['b']},{knownBy:['a']})]}
const privateRows=projectClaims(limited,source)
assert.equal(disputedClaims(privateRows).size,0)
assert.deepEqual(values(activeClaims(privateRows,at(1))),[])
assert.deepEqual(values(activeClaims(privateRows,at(1,'b'))),['蓝'])
assert.deepEqual(values(activeClaims(privateRows,at(1,'a'))),['红'])
limited.events.push(event('i',1,'红'))
assert.equal(disputedClaims(projectClaims(limited,source)).size,2)
assert.equal(disputedClaims(activeClaims(projectClaims(limited,source),at(1,'a'))).size,0)
console.log('PASS 原著换版、复核、来源移除、档案与事件聚焦、知情集合交集及独立视角隔离')

const m={id:'m',branch:'主线',start:1,reveal:1,kind:'rule',text:'保持蓝色徽章',evidence:'对话 01',createdAt:1000}
const story={...work,memories:[{...m,version:2,status:'confirmed'},{...m,version:1,status:'draft'}]}
const history=()=>projectClaims(story,source,{kind:'memory',id:'m'})
assert.deepEqual(history().map(c=>c.state),['confirmed','superseded'])
assert.equal(activeClaims(history(),at(1))[0].memory.evidence,'对话 01')
story.memories.push({...m,version:3,status:'archived'})
assert.deepEqual(history().map(c=>c.state),['superseded','superseded','archived'])
assert.equal(activeClaims(history(),at(1)).length,0)
console.log('PASS 历史记忆版本、来源笔记、归档后不再参与生效判断')
