import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {DatabaseSync} from 'node:sqlite'

const bundle=await build({entryPoints:['scripts/workspaces/knowledgeGraph.ts'],bundle:true,
  platform:'node',format:'esm',target:'node22',write:false})
const {queryGraph,graphSchema,clearGraph}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
const db=new DatabaseSync(':memory:')
db.exec(graphSchema)
const source={chapter:1,paragraph:1,version:1,hashAtSource:'one'}
const info={version:1,chapters:[{hash:'one'},{hash:'two'}]}
const person=(id,name)=>({id,name,aliases:[],time:1,reveal:1,kind:'角色',description:'',source})
const scene=(id,title,extra={})=>({id,time:1,reveal:1,title,branch:'主线',description:'',entityIds:['a'],changes:[],source,...extra})
const episode=(order,eventIds)=>({id:'ep'+order,order,eventIds,sourceVersion:1,projectId:'p'+order,
  branch:'主线',time:order,reveal:order,fromChapter:order,chapter:order,paragraph:1,title:'分集'+order,brief:'梗概'})
const period={branch:'主线',start:1,reveal:1}
const memory={...period,id:'m',entityId:'a',kind:'rule',text:'不可拆卸徽章',evidence:'会议记录 012',version:1,status:'confirmed'}
const w={id:'demo',revision:3,
  entities:[{...person('a','豆包'),aliases:['ＤＯＧ','暗号'],description:'原来是金牌卧底'},
    person('b','主人'),{...person('x','金牌卧底'),reveal:3},{...person('q','不可信'),inferred:true},
    {...person('z','勿采用'),rejected:true},{...person('l','小院'),kind:'地点'},{...person('s','顶球'),kind:'招式'}],
  relations:[{id:'r',label:'陪伴',from:'a',to:'b',branch:'主线',time:1,reveal:1,end:2,source}],
  events:[scene('v1','狂风',{changes:[{entityId:'a',key:'暗语',value:'暗号',knownBy:['b']}],description:'偷看暗号'}),
    scene('v2','跌倒',{causeIds:['v1'],time:2,reveal:2,source:{...source,chapter:2,hashAtSource:'two'}}),
    scene('v3','密约',{knownBy:['b']}),scene('v4','未来一段',{source:{...source,paragraph:2}}),
    scene('v5','支线剧情',{branch:'外传'}),scene('v6','已废弃事件',{entityIds:['q']})],
  episodes:[episode(1,['v1']),episode(2,['v2'])],bindings:{p1:{script:{entityIds:['a']}}},
  memories:[memory,{...memory,id:'m2',text:'未通过',status:'draft'},{...memory,id:'m3',text:'旧记忆'},
    {...memory,id:'m3',version:2,status:'archived'}],
  decisions:[{...period,id:'d1',entityId:'a',text:'蓝徽章',field:'徽章',reason:'方便辨识'}],
  assets:[{id:'img',name:'豆包头像',entityId:'a',version:1,parts:[{}]}],
  designs:{looks:[{...period,id:'head',entityId:'a',title:'日常装束',release:'img'}],
    skills:[{...period,id:'level',owner:'a',skill:'s',eventId:'v1',name:'一星',rank:1}],casts:[{levelId:'level',from:'ep1',to:'ep2'}]},
  stages:{places:[{entityId:'l',layout:'篱笆',episodeIds:['ep1'],links:[],states:[{...period,id:'rain',weather:'下雨'}]}]}}
const before=structuredClone(w)
const query=(q={},work=w,src=info)=>{
  db.exec('BEGIN IMMEDIATE')
  try{const out=queryGraph(db,work,src,q);db.exec('COMMIT');return out}
  catch(e){db.exec('ROLLBACK');throw e}
}
const countChanges=()=>db.prepare('SELECT total_changes() AS n').get().n
try{
  const author=query({focus:'event:v1'})
  assert.deepEqual(author.counts,{entity:5,event:5,relation:1,decision:1,stage:1,skill:1,episode:2,canvas:1,memory:1,asset:1,look:1})
  assert.deepEqual(author.focus.source,source)
  assert.deepEqual(author.episodes.map(e=>e.id),['ep1','ep2'])
  assert(author.neighbors.some(n=>n.link.label==='导致'&&n.node.key==='event:v2'))
  assert(author.neighbors.some(n=>n.link.label==='参与'&&n.node.key==='entity:a'))
  const orbit=query({focus:'entity:a'}).neighbors
  assert.deepEqual(orbit[0].node.relation,{from:'豆包',label:'陪伴',to:'主人'})
  assert.equal(new Set(orbit.slice(0,5).map(n=>n.node.kind)).size,5)
  assert.deepEqual(orbit.filter(n=>n.node.key==='event:v1').map(n=>n.link.label),['参与','在事件中变化'])
  const extra=query({query:'dog',related:true})
  assert(extra.related.some(r=>r.node.id==='b'&&r.why.includes('陪伴')))
  assert(!extra.related.some(r=>r.node.id==='q'||r.node.key==='entity:a'))
  assert.throws(()=>query({query:'dog',related:true,episodeId:'ep1'}),/作者/)
  const first=countChanges()
  assert.equal(query({query:'dog'}).focus.id,'a')
  assert.equal(query({kind:'stage',query:'下雨'}).focus.id,'l')
  assert.equal(query({query:'会议记录'}).focus.id,'m')
  for(const t of ['未通过','旧记忆','不可信','勿采用','已废弃事件'])assert.equal(query({query:t}).total,0)
  assert.equal(query({query:'没有匹配',focus:'decision:d1'}).focus.id,'d1')
  assert.equal(query({focus:'canvas:missing'}).focus,undefined)
  assert.equal(query({focus:'asset:img'}).neighbors.some(n=>n.node.key==='look:head'),true)
  assert.equal(query({focus:'entity:a'}).neighbors.some(n=>n.node.episodeId==='ep1'&&n.node.kind==='canvas'),true)
  assert.equal(query({focus:'memory:m'}).episodes.length,2)
  assert.equal(query({focus:'skill:level'}).episodes.length,2)
  assert.equal(countChanges(),first)
  assert.deepEqual(w,before)
  console.log('PASS 作者图十一类节点、双向引用、来源、关联分集、全文名称别名、最新已采纳记忆、缓存复用')
  const pub={episodeId:'ep1'}
  const limited=query({...pub,focus:'event:v1'})
  assert.deepEqual(limited.counts,{entity:4,event:1,relation:1})
  assert.equal(limited.focus.source,undefined)
  assert.deepEqual(limited.episodes,[])
  assert.doesNotMatch(JSON.stringify(limited),/密约|蓝徽章|暗号|金牌卧底|未来一段|支线剧情|跌倒|后续/)
  for(const term of ['金牌卧底','支线剧情','暗号','蓝徽章','密约'])assert.equal(query({...pub,query:term}).total,0)
  assert.equal(query({...pub,focus:'event:v3'}).focus,undefined)
  const secret=query({...pub,viewerId:'b',query:'密约'})
  assert.equal(secret.total,1)
  assert.equal(query({...pub,viewerId:'b',query:'暗号',kind:'event'}).total,1)
  assert.equal(query({...pub,viewerId:'a',query:'暗号'}).total,0)
  assert.equal(query({episodeId:'ep2',kind:'relation'}).total,0)
  assert.equal(query({episodeId:'ep2',kind:'event',query:'跌倒'}).total,1)
  for(const bad of [{offset:-1},{viewerId:'b'},{episodeId:'?'},
    {...pub,viewerId:'l'},{...pub,viewerId:'x'},{kind:'__proto__'},{query:'a'.repeat(301)}])
    assert.throws(()=>query(bad))
  assert.deepEqual(query({focus:'event:v1'}),author)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM graphVersions').get().n,2)
  console.log('PASS 不同分集/角色视角过滤先于搜索、聚合、邻居和选中项，无私密变化或隐藏别名泄漏')
  const other={...w,id:'demo2',entities:[person('a','同编号不同作品')],events:[],memories:[],decisions:[],episodes:[],assets:[],designs:undefined,stages:undefined}
  assert.equal(query({focus:'entity:a'},other).focus.title,'同编号不同作品')
  const changed={version:2,chapters:[{hash:'one',unchangedSince:1},{hash:'changed',unchangedSince:2}]}
  assert.equal(query({query:'跌倒'},w,changed).total,0)
  assert.equal(query({...pub,query:'狂风'},w,changed).total,1)
  assert.throws(()=>query({episodeId:'ep2'},w,changed),/复核/)
  const revised={...w,revision:4,entities:w.entities.map(e=>e.id==='a'?{...e,name:'花生'}:e)}
  assert.equal(query({focus:'entity:a'},revised,changed).focus.title,'花生')
  clearGraph(db,w.id)
  for(const table of ['graphNodes','graphLinks','graphVersions'])assert.equal(db.prepare('SELECT COUNT(*) AS n FROM '+table+' WHERE work=?').get(w.id).n,0)
  assert.equal(query({},other).total,1)
  assert.deepEqual(query({focus:'event:v1'}),author)
  console.log('PASS 工作隔离、作品修订及原文版本变化、清理缓存与重建')
  const large={id:'large',revision:1,entities:[{...person('a','小舟'),source:undefined}],
    relations:[],assets:[],episodes:[],events:Array.from({length:20000},(_,i)=>scene('id'+i,'事件'+i,{source:undefined}))}
  const start=performance.now()
  const firstPage=query({focus:'entity:a'},large,null)
  const built=performance.now()
  const secondPage=query({focus:'entity:a',offset:20,neighborOffset:20},large,null)
  assert.equal(firstPage.total,20001)
  assert.equal(firstPage.neighborTotal,20000)
  assert.equal(firstPage.items.length,20)
  assert.equal(secondPage.neighbors.length,20)
  assert.notEqual(firstPage.neighbors[0].node.id,secondPage.neighbors[0].node.id)
  console.log('PASS 原创作品无原著，2 万条事件分页，首建与二次查询 ms',Math.round(built-start),Math.round(performance.now()-built))
}finally{db.close()}
