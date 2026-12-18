import assert from 'node:assert/strict'
import {build} from 'esbuild'
const bundle=await build({
  stdin:{resolveDir:process.cwd(),contents:`
    export * from './src/services/knowledge/storyMarks'
    export * from './src/services/knowledge/storyReport'
  `},bundle:true,write:false,format:'esm',platform:'node',target:'node22',
  alias:{'@':process.cwd()+'/src'},plugins:[{name:'offline',setup(b){
    b.onResolve({filter:/^@\/services\/ai\/client$/},a=>({path:a.path,namespace:'offline'}))
    b.onLoad({filter:/.*/,namespace:'offline'},()=>({contents:'export const callLLM=()=>{throw Error("unexpected AI call")}'}))
  }}]
})
const {storyReport,audienceReport,appendMark,assertStoryMarks,SummaryCache,reportNotes}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
const info={version:1,chapters:Array.from({length:4},(_,i)=>({number:i+1,hash:'h'+(i+1),title:'第'+(i+1)+'章',
  chars:100,paragraphs:3,unchangedSince:1}))}
const row=(n,title,props={})=>({id:'e'+n,branch:'主线',title,time:n,reveal:n,description:'内容'+n,changes:[],
  source:{chapter:n,paragraph:1,version:1},entityIds:['p'],...props})
const entity=(id,name,more={})=>({id,name,reveal:1,aliases:[],description:'作者设定',kind:'角色',...more})
const ep=(n,ids,season='春',arc='初遇')=>({id:'ep'+n,order:n,title:'作者分集'+n,branch:'主线',time:n,reveal:n,fromChapter:n,
  chapter:n,eventIds:ids,plan:{season,arc,sourceVersion:1}})
let work={id:'w',revision:1,title:'桥上遇故人',entities:[entity('p','小北'),entity('pond','清溪',{kind:'地点'}),
  entity('b','神秘人',{reveal:3,aliases:['故友']}),entity('z','待核甲',{inferred:true})],
  events:[row(1,'捡到手帕',{boundary:'悬念',entityIds:['p','pond'],description:'未来真相',
    changes:[{entityId:'p',key:'目标',value:'物归原主'}]}),
    row(2,'追到故友桥',{causeIds:['e1'],entityIds:['p','pond']}),
    row(2,'独自起誓',{id:'secret',knownBy:['p'],changes:[{entityId:'p',key:'誓约',value:'远离桥'}]}),
    row(2,'私密变化',{id:'part',changes:[{entityId:'p',key:'想法',value:'离开',knownBy:['p']}]}),
    row(3,'得知真相',{causeIds:['e2','secret'],entityIds:['p','b'],changes:[{entityId:'p',key:'目标',value:'留在桥上'}]}),
    row(4,'第四章待核',{inferred:true}),row(2,'分支',{id:'other',branch:'支线'}),row(2,'关联待核',{id:'bad',entityIds:['z']})],
  episodes:[ep(1,['e1']),ep(2,['e2','secret','part','bad','other']),ep(3,['e3'],'夏','重逢')],
  analysis:{progress:{summaries:{1:'一',2:'二',3:'三'},chapterHash:{1:'h1',2:'h2',3:'h3'}}}}
const select=(opts={})=>({workId:work.id,revision:work.revision,version:info.version,mode:'all',...opts})
const cache=new SummaryCache()
const report=(opts={})=>storyReport(work,info,select(opts),cache)
const initial=report()
assert.equal(initial.groups.find(g=>g.title==='清溪').units.size,2)
assert.equal(initial.links.length,3)
assert.match(initial.coverage,/3\/4/)
assert.deepEqual([...new Set(initial.summaries.map(s=>s.level))],['全剧','季','篇章','章节','分集'])
assert.equal(initial.summaries.find(x=>x.title==='夏').events.length,1)
assert.equal(initial.candidates[0].id,'e1')
assert.equal(initial.reused,0)
assert.equal(report().recomputed.length,0)
assert.equal(initial.arcs.find(a=>a.branch==='主线').goals,2)
assert.equal(initial.arcs.find(a=>a.branch==='主线').missingMotive,true)
const make=(kind,text,props={})=>({eventId:'e1',entityId:'p',kind,text,...props})
const seed=make('seed','手帕为何仍在桥上',{entityId:undefined})
const add=(row,old,retired)=>{work=appendMark(work,info,row,old,retired);work.revision++}
for(const invalid of [make('motive',''),make('goal','找人',{entityId:'b'}),make('choice','离开',{eventId:'e4'}),
  {...seed,payoffId:'other'},{...seed,payoffId:'e1'},{...seed,eventId:'e3',payoffId:'e2'}])
  assert.throws(()=>appendMark(work,info,invalid))
add(seed)
assert.equal(report().seeds.length,1)
const first=work.storyMarks[0]
add({...seed,payoffId:'e3'},first)
assert.equal(report().seeds[0].version,2)
assert.equal(report().candidates.length,0)
assert.throws(()=>appendMark(work,info,seed,first))
assert.throws(()=>assertStoryMarks({...work,storyMarks:[]},work,info))
assert.throws(()=>assertStoryMarks({...work,storyMarks:[first,{...work.storyMarks[1],text:'篡改'}]},work,info))
add(make('motive','看到手帕上的名字'))
assert.equal(report().arcs[0].missingMotive,false)
const focus=report().arcs[0]
const discussion=reportNotes(work,info,select({report:{topic:'arc',id:focus.id}}))
assert.match(JSON.stringify(discussion),/看到手帕上的名字/)
assert.doesNotMatch(JSON.stringify(discussion),/支线|分支|关联待核/)
assert.deepEqual(reportNotes(work,info,select({revision:1,report:{topic:'arc',id:focus.id}})),[])
assert.deepEqual(reportNotes(work,info,select({report:{topic:'arc',id:'fake'}})),[])
assert.equal(report({mode:'season',season:'春'}).seeds.length,0)
assert.equal(report({mode:'episode',episodeId:'ep3'}).links.length,0)
assert.equal(report({mode:'episode',episodeId:'ep3'}).missing.length,1)
console.log('PASS 章节、分集、篇章、季、全剧摘要，明确因果和跨章地标，角色目标与动机，伏笔追加、回收、冲突及过期选题')
const restricted=audienceReport(work,info,'ep2',cache)
const flatten=r=>JSON.stringify(r,(_,v)=>v instanceof Map?[...v]:v)
assert.equal(restricted.events.length,2)
assert.equal(restricted.links.length,1)
assert.equal(restricted.reused,0)
assert.doesNotMatch(flatten(restricted),/故友|得知真相|作者设定|作者分集|未来真相|独自起誓|secret|私密变化|神秘人|手帕为何|看到手帕|内容|chapter|支线/)
assert.equal(audienceReport(work,info,'ep3').links.length,2)
assert.equal(audienceReport(work,info,'unknown'),undefined)
const seen=report()
assert.equal(seen.reused,0)
const diff={...info,version:2,chapters:info.chapters.map(c=>c.number===3?{...c,hash:'rewrite',unchangedSince:2}:c)}
const revised=storyReport(work,diff,select({version:2}),cache)
assert.equal(revised.seeds.length,0)
assert.equal(revised.stale.length,1)
assert.equal(revised.arcs[0].goals,1)
assert.ok(revised.reused>0&&revised.recomputed.includes('ch:3')&&revised.recomputed.includes('all'))
assert.equal(revised.summaries.find(s=>s.id==='ch:2'),seen.summaries.find(s=>s.id==='ch:2'))
assert.equal(audienceReport(work,diff,'ep3'),undefined)
assert.doesNotMatch(flatten(revised.summaries),/得知真相/)
const active=work.storyMarks[1]
add(active,active,true)
assert.equal(report().seeds.length,0)
assert.throws(()=>appendMark(work,info,seed,active))
console.log('PASS 作者与观众隔离、隐藏边不透传、原著换版仅失效相关摘要与上层、过期标记隔离和撤回')
const old=structuredClone(work)
const tiny={...work,events:[row(1,'抵达',{changes:[{entityId:'p',key:'姿态',value:'站'}]}),
  row(1,'离开',{id:'e2',changes:[{entityId:'p',key:'姿态',value:'坐'}]})],storyMarks:[]}
assert.equal(storyReport(tiny,info,select()).conflicts.size,2)
tiny.events[1].source.paragraph=2
assert.equal(storyReport(tiny,info,select()).conflicts.size,0)
assert.deepEqual(work,old)
const many={...tiny,events:Array.from({length:20000},(_,i)=>row(i+1,'事件'+i,{source:undefined,
  causeIds:i?['e'+i]:[],entityIds:['p','pond']})),episodes:[],analysis:undefined}
const t=performance.now()
const all=storyReport(many,null,select({version:0}),cache)
assert.equal(all.events.length,20000)
assert.equal(all.links.length,19999)
assert.ok(all.groups.some(g=>g.events.length===20000))
console.log('PASS 同刻分歧和段落消歧，2 万事件全量报告用时 ms',Math.round(performance.now()-t))

const repeat={...tiny,events:[
  row(1,'短暂目标',{entityIds:['p','b'],changes:[{entityId:'p',key:'目标',value:'找桥',end:2}]}),
  row(2,'再次出发',{entityIds:['p','b'],changes:[{entityId:'p',key:'目标',value:'找桥'}]})]}
const repeated=storyReport(repeat,info,select())
assert.ok(repeated.groups.some(g=>g.reason==='相同目标'))
assert.ok(repeated.groups.some(g=>g.reason==='同一组角色'))
assert.equal(repeated.arcs[0].goals,2)
assert.equal(repeated.arcs[0].turns.at(-1).changes[0].previous,undefined)
const few={...many,events:many.events.slice(0,100)}
const marked=appendMark(few,null,make('motive','陪同家人',{eventId:'e2'}))
const notes=reportNotes(marked,null,select({version:0,report:{topic:'arc',id:all.arcs[0].id}}))
assert.equal(notes.length,19)
assert.match(JSON.stringify(notes),/陪同家人/)
assert.equal(notes.at(-1).id,'event:e100')
console.log('PASS 相同目标和人物组，临时状态到期，长弧线取样优先标记与首尾事件')
