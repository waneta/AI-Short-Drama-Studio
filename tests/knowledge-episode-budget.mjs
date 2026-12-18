import assert from 'node:assert/strict'
import {build} from 'esbuild'

const bundle=await build({
  stdin:{contents:[
    "export * from './src/services/knowledge/episodeBudget'",
    "export * from './src/services/knowledge/context'"
  ].join('\n'),resolveDir:process.cwd()},
  bundle:true,platform:'node',format:'esm',target:'node22',write:false,alias:{'@':process.cwd()+'/src'}
})
const {episodeBudget,buildPacket,budgetPacket,CONTEXT_LIMIT}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
const info={version:1,chapters:Array.from({length:3},(_,i)=>({number:i+1,title:'第'+(i+1)+'章 雪夜',paragraphs:40}))}
const at=n=>({chapter:n,time:n,reveal:n,branch:'主线'})
const events=Array.from({length:47},(_,i)=>{
  const n=1+Math.floor(i/16),entityId='person'+(i%6)
  return {...at(n),id:'e'+i,entityIds:[entityId],title:'事件'+i,description:'清晨渡口。'.repeat(46),
    source:{chapter:n,paragraph:i%16+1,version:1},boundary:i%7===0?'转场':undefined,
    changes:[{entityId,key:'近况',value:'第'+i+'次改变'}]}
})
const ep={...at(3),id:'episode',projectId:'',fromChapter:1,order:2,brief:'渡口',title:'雪夜',handoff:'',
  eventIds:events.map(e=>e.id),plan:{season:'冬',arc:'渡河',seconds:60,shots:12,goal:'赴约',sourceVersion:1}}
const heroes=Array.from({length:6},(_,i)=>({id:'person'+i,name:'船夫'+i,aliases:[],kind:'角色',description:'船上',time:1,reveal:1}))
const work={id:'series',revision:1,updatedAt:1,style:'水墨',episodes:[{...ep,order:1,id:'earlier',eventIds:[]}],
  bindings:{p:{script:{entityIds:['person0'],note:'雨后'}}},events,entities:heroes,relations:[],assets:[],
  decisions:[{id:'d',entityId:'person1',text:'落雪',field:'天气',branch:'主线',start:1,reveal:1}]}

function verify(w,episode){
  const result=episodeBudget(w,info,episode)
  const project={id:episode.projectId||'new',script:null,shots:[]}
  const packet=buildPacket(project,'script',{...w,episodes:[...w.episodes,{...episode,projectId:project.id}]},
    w.bindings[project.id]?.script||{},[],'',1,info)
  const actual=budgetPacket(packet)
  assert.equal(result.overflow,actual.overflow)
  assert.equal(result.fixedSize,JSON.stringify(packet.rows.filter(r=>r.fixed)).length)
  return result
}
for(const draft of [ep,{...ep,projectId:'p'}]){
  const snapshot=JSON.stringify([work,draft])
  const full=verify(work,draft)
  assert(full.overflow&&!full.blocked)
  assert(full.groups.length>1)
  assert.deepEqual(full.groups.flatMap(g=>g.ids),ep.eventIds)
  for(const group of full.groups){
    const small=verify(work,{...draft,eventIds:group.ids})
    assert.equal(group.size,small.fixedSize)
    assert(!small.overflow&&!small.blocked)
  }
  assert.equal(JSON.stringify([work,draft]),snapshot)
}
console.log('PASS 47 个事件的无画布及已绑定预检、状态与决定去重、分组与实际剧本固定引用一致、草稿不变')
const single={...ep,eventIds:['e0']}
const manual={...work,id:'manual',events:[{...events[0],source:undefined,description:'字'.repeat(CONTEXT_LIMIT)}]}
const huge=episodeBudget(manual,null,single)
assert(huge.overflow&&huge.groups.length===1&&huge.groups[0].size>CONTEXT_LIMIT)
assert.equal(verify({...work,style:'字'.repeat(CONTEXT_LIMIT)},single).groups.length,0)
const privateFact=verify({...work,id:'private',events:[{...events[0],knownBy:['person3']}]},single)
assert(privateFact.blocked&&privateFact.groups.length===0)
const changed=episodeBudget(work,{...info,version:2,changedChapters:[1]},ep)
assert(changed.blocked&&!changed.groups.length)
const exact={...work,id:'limit',events:[{...events[0],description:'字'}]}
const room=CONTEXT_LIMIT-verify(exact,single).fixedSize
exact.events[0].description+='字'.repeat(room)
assert.equal(verify({...exact,revision:2},single).overflow,false)
exact.events[0].description+='字'
assert.equal(verify({...exact,revision:3},single).overflow,true)
console.log('PASS 未导入原文、单项过长、非事件固定约束超长、知情限制、原著换版、容量临界值')
