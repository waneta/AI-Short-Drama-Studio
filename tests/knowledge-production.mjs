import assert from 'node:assert/strict'
import {build} from 'esbuild'
const pkg=await build({stdin:{contents:[
  "export * from './src/services/knowledge/context'",
  "export * from './src/services/knowledge/guide'",
  "export * from './src/services/knowledge/design'",
  "export * from './src/services/knowledge/revisions'",
  "export * from './src/services/knowledge/decisions'",
  "export {parseBook} from './scripts/workspaces/knowledgeSource'"
].join('\n'),resolveDir:process.cwd(),loader:'ts'},plugins:[{name:'offline',setup(b){
  b.onResolve({filter:/services\/ai\/client$/},args=>({path:args.path,external:true}))
}}],alias:{'@':process.cwd()+'/src'},target:'node22',platform:'node',format:'esm',bundle:true,write:false})
const {searchIntents,collisions,putDecision,insideEpisode,planNeedsReview,buildPacket,budgetPacket,formatPacket,parseBook,suggestRange,exceptionKey,lookAt,learned,phase,needsReview,designIssues,releaseProblem}=await import('data:text/javascript;base64,'+Buffer.from(pkg.outputFiles[0].contents).toString('base64'))
const info={...parseBook('卷首简介\n楔子\n一段往事\n'+Array.from({length:100},(_,i)=>'第'+(i+1)+'章 渡口\n一段 '+i+'\n二段').join('\n'),1),version:1}
const progress={summaries:{},complete:{},chapterHash:{}}
for(const c of info.chapters.slice(2)){
  progress.summaries[c.number]='已读';progress.complete[c.number]=true;progress.chapterHash[c.number]=c.hash
}
const at=n=>({chapter:n,time:n,reveal:n,branch:'主线'})
const p={id:'p',shots:[],subjects:[],scenes:[],script:{content:'试写'}}
const ep={id:'ep',projectId:'p',...at(12),fromChapter:3,order:1,eventIds:[],brief:'',handoff:''}
const w={id:'w',revision:1,updatedAt:1,entities:[],events:[],episodes:[ep],assets:[],bindings:{},relations:[],analysis:{progress}}
assert.deepEqual(suggestRange(w,info),[3,3])
for(let i=0;i<7;i++){
  w.events.push({id:'e'+i,title:'第'+i+'个事件',...at(i+3),entityIds:[],changes:[],description:'已确认',source:{chapter:i+3,paragraph:1,version:1}})
  ep.eventIds.push('e'+i)
}
const b=buildPacket(p,'script',w,{},[],'',1,info)
assert.equal(budgetPacket(b).payload.filter(r=>r.id.startsWith('event:')).length,7)
const huge={...w,id:'huge',events:w.events.map(e=>({...e,description:'字'.repeat(2000)}))}
assert.throws(()=>formatPacket(buildPacket(p,'script',huge,{},[],'',1,info)),/过长/)
const newer={...info,version:2,changedChapters:[3]}
const stale=buildPacket(p,'script',w,{},[],'',2,newer)
assert.ok(stale.blocked.length)
assert.ok(!stale.rows.some(r=>r.id==='event:e0'))
assert.ok(stale.rows.some(r=>r.id==='event:e1'))
assert(needsReview(w.events[0].source,newer))
w.events[0].source.reviewedThrough=2
assert(!needsReview(w.events[0].source,newer))
const fresh=buildPacket(p,'script',{...w,revision:2},{},[],'',2,newer)
assert.ok(fresh.rows.some(r=>r.id==='event:e0'))
assert.match(formatPacket(buildPacket(p,'script',w,at(3),[],'',1,info)),/第1章 渡口/)
const cost={id:'dress',entityId:'hero',libraryId:'shared',name:'成年装',description:'成年披风',parts:[],version:1}
const other={...w,id:'other',assets:[cost],entities:[{id:'hero',name:'阿澜',kind:'角色',aliases:[],description:'渡口学徒',reveal:1},{id:'lamp',kind:'招式',aliases:[],description:'亮灯',name:'点灯',reveal:1}],
  events:['学徒短衣','成年披风'].map((value,i)=>({...at(i+1),id:'e'+i,title:'更衣'+i,description:'更衣',entityIds:['hero'],changes:[{entityId:'hero',key:'服装',value}]}))}
const image={...p,shots:[{id:'s',index:0,subjectLooks:{hero:{groupId:'series:dress',assetId:'shared'}},subjectIds:['hero']}],canvas:{nodes:[{id:'img',type:'shotImage',data:{shotId:'s'}}]}}
const flash=buildPacket(image,'img',other,at(1))
assert.throws(()=>formatPacket(flash),/不一致/)
const approved=buildPacket(image,'img',other,{...at(1),exceptions:[exceptionKey(other,cost,at(1))]})
assert.match(formatPacket(approved),/成年披风/)
assert.doesNotMatch(formatPacket(approved),/服装＝学徒短衣/)
const level={id:'l',owner:'hero',skill:'lamp',rank:2,start:2,branch:'主线',reveal:2,eventId:'e1',name:'连灯'}
const cast={id:'a',from:'ep',to:'next',first:2,last:3,levelId:'l',result:'三灯',tail:'留余音'}
const past={...ep,...at(1),eventIds:[]}
const now={...ep,id:'next',projectId:'p2',order:2,eventIds:[]}
other.episodes=[past,now]
other.designs={looks:[{entityId:'hero',start:2,branch:'主线',reveal:2,release:cost.id}],skills:[level],casts:[cast]}
assert.equal(lookAt(other,'hero',at(1)),undefined)
assert(lookAt(other,'hero',at(2)))
assert(releaseProblem(other,cost,at(1)))
assert(!learned(other,level,at(1))&&learned(other,level,at(2)))
assert.equal(phase(other,cast,past,1),undefined)
assert.match(phase(other,cast,past,2),/起手并释放/)
assert.match(phase(other,cast,now,1),/承接/)
assert.match(phase(other,cast,now,3),/收束/)
assert.equal(phase(other,cast,now,4),undefined)
assert(designIssues(other).some(i=>i.episodeId==='ep'))
console.log('PASS 单章推荐、七事件完整传入与超限拦截、真实章名、原著复核、闪回定稿冲突与本镜例外、越级与跨集施展')

assert.equal(searchIntents('阿澜改衣服','改衣服，检查桥面，同时保持灯光',['阿澜']).length,3)
assert(!insideEpisode({paragraph:2,chapter:3},{...ep,plan:{startParagraph:3}}))
assert(planNeedsReview({...ep,sourceVersion:1},newer))
assert(!planNeedsReview({...ep,fromChapter:4,sourceVersion:1},newer))
const d={id:'d',branch:'主线',start:2,end:4,reveal:2,entityId:'hero',field:'服装',text:'雨衣',reason:'旧稿作废'}
const t=putDecision({...other,events:[...other.events,{...other.events[1],id:'extra',changes:[{entityId:'hero',key:'服装',value:'红袍'}]}]},d)
assert.equal(collisions(t).changes[0].resolved.id,'d')
assert.throws(()=>putDecision(t,{...d,id:'duplicated'}),/重叠/)
assert.doesNotThrow(()=>putDecision(t,{...d,id:'after',start:4,end:6}))
const hand={...now,...at(2),fromChapter:1,projectId:'p',eventIds:['e1']}
const story={...t,id:'trial',episodes:[{...past,projectId:'older',handoff:'上一集修改过的结尾'},hand],delivery:{records:{ep:{projectId:'older',episodeScope:'outdated'}}},designs:{looks:[],skills:[],casts:[]}}
const decided=formatPacket(buildPacket(p,'script',story,{}))
assert.match(decided,/服装＝雨衣/)
assert.doesNotMatch(decided,/红袍|成年披风|旧稿作废|上一集修改过的结尾/)
assert.doesNotMatch(formatPacket(buildPacket(p,'script',story,{...at(1),entityIds:['hero']})),/雨衣/)
console.log('PASS 多意图提问、换版影响范围、同章分集、跨集裁定时段隔离、失效交接不沿用')
