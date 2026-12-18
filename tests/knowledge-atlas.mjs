import assert from 'node:assert/strict'
import {build} from 'esbuild'

const bundle=await build({
  entryPoints:['src/services/knowledge/storyAtlas.ts'],bundle:true,write:false,format:'esm',platform:'node',
  alias:{'@':process.cwd()+'/src'},plugins:[{name:'offline',setup(b){
    b.onResolve({filter:/^@\/services\/ai\/client$/},a=>({path:a.path,namespace:'offline'}))
    b.onLoad({filter:/.*/,namespace:'offline'},()=>({contents:'export const callLLM=()=>{throw Error("unexpected AI call")}'}))
  }}]
})
const {storyAtlas,atlasNotes}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
const work={id:'w',revision:8,entities:[{id:'a',name:'阿舟',kind:'角色',reveal:1},{id:'b',name:'桥',kind:'地点',reveal:1},
  {id:'pending',name:'待定角色',kind:'角色',reveal:1,inferred:true}],events:[],episodes:[],
  analysis:{progress:{chapterHash:{2:'h2',3:'h3',4:'old'},summaries:{2:'不应采用的章摘要',3:'半章',4:'旧稿'},complete:{3:false}}}}
const info={version:2,chapters:['卷首资料','第一章','第二章','第三章','第四章','尾页'].map((title,i)=>({
  title,number:i+1,hash:'h'+(i+1),chars:i===5?0:15,paragraphs:4,unchangedSince:i===4?2:1
}))}
const selection={workId:'w',revision:8,version:2,mode:'all'}
const ev=(id,time,more={})=>({id,time,title:'事件'+id,description:'内容'+id,entityIds:['a','b'],branch:'主线',reveal:time,changes:[],
  source:{chapter:time,paragraph:1,version:1},...more})
assert.deepEqual(atlasNotes(work,info,selection),[])
work.events.push(ev('卷首',1),ev('1',2),ev('2',3,{causeIds:['1','1','3','支线'],knownBy:['a']}),
  ev('3',4,{changes:[{knownBy:['a'],value:'不发送状态'}]}),ev('支线',2,{branch:'支线'}),ev('旧版',5),
  ev('待定',3,{inferred:true}),ev('驳回',3,{rejected:true}),ev('无效角色',4,{entityIds:['pending']}),
  ev('越界',4,{source:{chapter:4,paragraph:99,version:2}}),ev('手动',6,{source:undefined}))
const ep=(order,ids,season='春')=>({id:'ep'+order,title:'某一集',order,plan:{season,sourceVersion:1},
  chapter:order+1,fromChapter:order+1,branch:'主线',time:order+1,reveal:order+1,eventIds:ids})
work.episodes.push(ep(1,['1','支线','2']),ep(2,['2','2']),ep(3,['3'],'夏'),ep(4,['手动']))
const before=structuredClone(work)
const report=(opts={})=>storyAtlas(work,info,{...selection,...opts})
const notes=(opts={})=>atlasNotes(work,info,{...selection,...opts})
const ids=opts=>report(opts).events.map(e=>e.id)
assert.deepEqual(ids(),['1','支线','2','3','手动'])
const all=report()
assert.equal(all.people.length,1)
assert.equal(all.people[0].segments.size,4)
assert.equal(all.links.length,1,'同角色不自动推断因果，重复或逆序的引用不构成新因果')
assert.equal(all.crossing.length,1)
assert.equal(all.manual,1)
assert.deepEqual([all.done,all.covered,all.count],[1,3,4])
assert.deepEqual(all.gaps.map(g=>g.number),[5])
assert.deepEqual(ids({mode:'branch',branch:'主线'}),['1','2','3','手动'])
assert.deepEqual(ids({mode:'chapters',from:1,to:1}),['卷首'])
assert.deepEqual(ids({mode:'chapters',from:3,to:4}),['2','3'])
assert.deepEqual(ids({mode:'season',season:'春'}),['1','2'])
assert.deepEqual(report({mode:'season',season:'春'}).gaps.map(g=>g.number),[4])
assert.deepEqual(ids({mode:'episode',episodeId:'ep1'}),['1'])
assert.deepEqual(notes({mode:'episode',episodeId:'ep4'}),[])
for(const opts of [{mode:'invalid'},{mode:'chapters',from:4,to:3},{mode:'chapters',from:1,to:7},{mode:'episode'},
  {mode:'season',season:'不存在'},{mode:'branch'},{workId:'其他'},{revision:7},{version:1}]){
  assert.deepEqual(notes(opts),[])
}
const text=JSON.stringify(notes({mode:'chapters',from:3,to:4}))
assert.doesNotMatch(text,/event:1|支线|旧版|手动|越界|待定|无效角色|章摘要|旧稿|半章|不发送状态/)
assert.match(text,/event:2/)
assert.match(text,/角色 阿舟/)
assert.match(text,/含限知信息/)
assert.match(text,/目录 3 第 1 段/)
assert.ok(notes().some(n=>n.id.startsWith('atlas:cause:')&&n.value.includes('event:1')&&n.value.includes('event:2')))
assert.deepEqual(work,before,'汇总不应修改作品')
const original={...selection,version:0}
assert.deepEqual(storyAtlas(work,null,original).events.map(e=>e.id),['手动'])
assert.match(JSON.stringify(atlasNotes(work,null,original)),/无可统计章节/)

const many={...work,episodes:[],events:Array.from({length:20000},(_,i)=>ev(String(i),i+1,{
  source:undefined,description:'剧情'.repeat(200),causeIds:i?[String(i-1)]:[]
}))}
const start=performance.now()
const packed=atlasNotes(many,null,original)
const length=JSON.stringify(packed).length
assert.ok(packed.length<=35&&length<12000)
assert.equal(new Set(packed.map(n=>n.id)).size,packed.length)
assert.ok(packed.some(n=>n.id==='event:0')&&packed.some(n=>n.id==='event:19999'))
const seen=new Set(packed.filter(n=>n.id.startsWith('event:')).map(n=>n.label.split(' · ')[0]))
assert.equal(seen.size,12)
console.log('atlas: filters, coverage, explicit causality, source/version validity and scope isolation passed')
console.log('20,000 events →',packed.length,'notes /',length,'chars in',Math.round(performance.now()-start),'ms')
