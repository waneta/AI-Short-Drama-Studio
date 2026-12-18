/** KB05 regression checks with a synthetic four-chapter / three-episode source. */
import assert from 'node:assert/strict'
import {build} from 'esbuild'

const bundle=await build({
  entryPoints:['src/services/knowledge/context.ts'],bundle:true,platform:'node',format:'esm',target:'node22',write:false,
  alias:{'@':process.cwd()+'/src'}
})
const {buildPacket,budgetPacket,formatPacket,searchIntents}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
assert.deepEqual(searchIntents('阿澜','阿澜',['阿澜',' 阿澜 ']),['阿澜'])
const hero='sub_1'
const project={id:'p3',script:{content:'阿澜看向河面。'},shots:[],subjects:[],scenes:[]}
const at=(time,reveal=time,chapter=time)=>({time,reveal,chapter,branch:'主线'})
const event=(id,time,changes)=>({id,title:id,description:id,...at(time),entityIds:[hero],changes:changes.map(([key,value,extra])=>({entityId:hero,key,value,...extra}))})
const work={
  id:'book',revision:1,updatedAt:1,style:'水墨',bindings:{},
  episodes:[1,2,3].map(n=>({...at(n),fromChapter:n===3?2:1,id:'e'+n,order:n,projectId:'p'+n,brief:'渡口',handoff:n===2?'三盏岸灯，第四盏在水面。':'',eventIds:[]})),
  entities:[
    {id:hero,name:'阿澜',aliases:['学徒'],kind:'角色',description:'衣领有蓝纹',reveal:1},
    {id:'teacher',name:'师父',aliases:[],kind:'角色',description:'守灯人',reveal:1},
    {id:'identity',name:'巡河使',aliases:['玉大人'],kind:'角色',description:'掌印',reveal:4},
    {id:'guess',name:'未核实',kind:'角色',aliases:[],description:'未核实',inferred:true,reveal:1}
  ],
  events:[
    event('学艺',1,[['服装','学徒短衣'],['栈桥','完整'],['灯','一盏练习灯']]),
    event('风起',2,[['服装','湿披风'],['栈桥','断桥'],['灯','三盏岸灯'],['余音','回响',{end:3.5}]]),
    {...event('密谈',2,[['口令','月隐河西',{knownBy:['teacher']}]]),source:{version:1,chapter:2,paragraph:2}},
    {...event('离岸',3,[]),description:'玉大人在场'},
    event('真相',4,[['阶段','二阶']]),
  ],
  assets:[1,2].map(version=>({version,id:'asset'+version,entityId:hero,name:'雨衣',description:'第'+version+'版',libraryId:'shared',parts:[]})),
  relations:[{id:'r',from:hero,to:'identity',...at(3),label:'暗中拜师'}]
}
const hit=(text,chapter,paragraph=1,version=1)=>({version,text,chapter,paragraph,endParagraph:paragraph,chunkId:text,reason:'全文匹配'})
const hits=[hit('阿澜在岸边',2),hit('阿澜私密段落',2,2),hit('阿澜月隐河西',3),hit('阿澜玉大人',3),hit('阿澜第四章',4),hit('阿澜旧版',2,1,99)]
const evidence=(binding={},w=work)=>formatPacket(buildPacket(project,'script',w,binding,hits,'',1))
const start=evidence()
assert.match(start,/湿披风/);assert.match(start,/断桥/);assert.match(start,/回响/);assert.match(start,/第四盏在水面/);assert.match(start,/岸边/)
assert.doesNotMatch(start,/巡河使|拜师|玉大人|私密段落|月隐河西|第四章|二阶|旧版|未核实/)
assert.doesNotMatch(evidence({viewerId:hero}),/月隐河西|岸边|私密段落/)
assert.match(evidence({viewerId:'teacher'}),/月隐河西/)
assert.throws(()=>evidence({entityIds:['identity']}),/不可见/)
assert.throws(()=>evidence({}, {...work,episodes:[]}),/没有关联/)
const flash=evidence(at(1))
assert.match(flash,/学徒短衣/);assert.match(flash,/一盏练习灯/);assert.match(flash,/完整/);assert.doesNotMatch(flash,/断桥|第四盏|湿披风|回响/)
const back=evidence(at(3.5,3,3))
assert.match(back,/湿披风/);assert.match(back,/断桥/);assert.doesNotMatch(back,/回响|二阶/)
const capped={...work,id:'capped',episodes:work.episodes.map(e=>({...e,paragraph:2})),
  events:[...work.events,
    {...event('末段以后',3,[['能力','未开放能力']]),source:{version:1,chapter:3,paragraph:3}},
    {...event('末章以后',3,[['装束','未来造型']]),source:{version:1,chapter:4,paragraph:1}}
  ]}
for(const binding of [at(8,8,8),at(8,8,3),{...at(8,8,3),paragraph:20}]) {
  const packet=buildPacket(project,'script',capped,binding,hits,'',1)
  assert.deepEqual(packet.cursor,{...at(8,3,3),paragraph:2})
  assert.doesNotMatch(formatPacket(packet),/未开放能力|未来造型|末段以后|末章以后|巡河使|真相|二阶|回响/)
}
assert.equal(evidence(),start)
{
  const note=(id,kind='rule',extra={})=>({id,kind,version:2,status:'confirmed',branch:'主线',start:2,reveal:2,
    text:'提示'+id,evidence:'私有手记',createdAt:100,...extra})
  const annotated={...work,memories:[note('遵循','rule',{entityId:hero,end:4}),note('遵循','rule',{version:1,text:'已替代'}),
    note('草稿','rule',{status:'draft'}),note('未揭示','rule',{reveal:4}),note('支线','rule',{branch:'梦境'}),
    note('停用','rule',{status:'archived'}),note('别的人','rule',{entityId:'teacher'}),note('创意','idea'),
    note('经验','experience'),note('偏好','preference')]}
  const msg=evidence({},annotated)
  assert.match(msg,/提示遵循/)
  assert.doesNotMatch(msg,/私有手记|已替代|提示(?:草稿|未揭示|支线|停用|别的人|创意|经验|偏好)/)
  for(const scope of [at(1),at(4),{viewerId:hero},{excluded:['memory:遵循:v2']}]){
    assert.doesNotMatch(evidence(scope,annotated),/提示遵循/)
  }
  assert.match(evidence({viewerId:hero},annotated),/"viewerId":"sub_1"/)
  const reviewed=buildPacket(project,'script',annotated,{})
  reviewed.accepted=['memory:经验:v2','memory:偏好:v2']
  assert.match(formatPacket(reviewed),/提示经验/)
  assert.match(formatPacket(reviewed),/提示偏好/)
  reviewed.excluded=['memory:偏好:v2']
  assert.doesNotMatch(formatPacket(reviewed),/提示偏好/)
  console.log('PASS 画布记忆按人、时段、故事线、揭示与状态选择，偏好经验勾选，来源笔记隔离')
}
assert.doesNotMatch(evidence({excluded:['entity:'+hero,'position','state:'+hero]}),/衣领有蓝纹/)
assert.match(evidence({excluded:['entity:'+hero,'position','state:'+hero]}),/湿披风/)
assert.doesNotMatch(evidence({}, {...work,id:'other',events:[],entities:[{...work.entities[0],description:'另一作品'}]}),/湿披风|衣领有蓝纹/)
assert.throws(()=>evidence({note:'文'.repeat(11000)}),/固定约束过长/)
const long=buildPacket(project,'script',work,{},[hit('阿澜'+'文'.repeat(11000),2)])
assert.equal(budgetPacket(long).skipped.size,1)
const candidates=buildPacket(project,'script',work,{chapter:8},[
  hit('阿澜过早',1),hit('阿澜过晚',4),hit('零散词语无关',3),
  {...hit('阿澜仅向量',2),reason:'语义相似 + 模型重排',score:1}
])
assert.doesNotMatch(JSON.stringify(candidates.rows),/过早|过晚/)
assert.doesNotMatch(formatPacket(candidates),/仅向量|零散词语无关/)
assert.equal(candidates.rows.filter(r=>r.needsConfirmation).length,2)
candidates.accepted=['source:1:阿澜仅向量']
assert.match(formatPacket(candidates),/仅向量/)
assert.doesNotMatch(formatPacket(candidates),/零散词语无关/)
const shot={id:'s',subjectLooks:{[hero]:{groupId:'series:asset1',assetId:'shared'}},subjectIds:[hero]}
const imageProject={...project,shots:[shot],canvas:{nodes:[{id:'img',type:'shotImage',data:{shotId:'s'}}]}}
const image=formatPacket(buildPacket(imageProject,'img',work,{}))
assert.match(image,/第1版/);assert.doesNotMatch(image,/第2版|前集交接/)
assert.throws(()=>formatPacket(buildPacket(imageProject,'img',work,{shotId:'previous'})),/分镜已变化/)
console.log('PASS 三集交接、受限知情、未来别名、推断排除、闪回与恢复、版本锁定、跨作品同名隔离、输入预算')

// A blank image should suggest only participants in selected events that this
// viewer can see. Nothing enters the prompt before the user picks an archive.
const promptProject={...project,canvas:{nodes:[{id:'visual',type:'imageGen',data:{label:'画面',prompt:'一场考验'}}]}}
const visualWork={...work,id:'visual-book',style:'',episodes:[{...work.episodes[2],eventIds:['wind','secret','before','later','discarded']}],
  events:[
    {...event('wind',2,[['天气','阵雨']]),source:{version:1,chapter:2,paragraph:3}},
    {...event('secret',2,[]),entityIds:['teacher'],knownBy:['teacher'],source:{version:1,chapter:2,paragraph:2}},
    {...event('before',1,[]),entityIds:['teacher'],source:{version:1,chapter:1,paragraph:1}},
    {...event('later',4,[]),entityIds:['identity']},
    {...event('discarded',2,[]),inferred:true,entityIds:['teacher']}
  ]}
const suggest=(b={},w=visualWork,info)=>buildPacket(promptProject,'visual',w,b,[],'',info?.version,info)
const imageHints=suggest()
assert.deepEqual(imageHints.suggestions.map(s=>s.id),[hero])
assert.doesNotMatch(formatPacket(imageHints),/阿澜|师父|阵雨|推荐/)
assert.match(formatPacket(suggest({entityIds:[hero]})),/阿澜|阵雨/)
assert.equal(suggest({entityIds:[hero]}).suggestions,undefined)
assert.deepEqual(suggest({viewerId:'teacher'}).suggestions.map(s=>s.id),[hero,'teacher'])
assert.deepEqual(suggest({excluded:['entity:'+hero]}).suggestions,[])
assert.deepEqual(suggest({excluded:['event:wind']}).suggestions,[])
assert.deepEqual(suggest({chapter:2,paragraph:2}).suggestions,[])
assert.deepEqual(suggest({branch:'支线'}).suggestions,[])
assert.deepEqual(suggest({},visualWork,{version:2,changedChapters:[2],chapters:[{},{}]}).suggestions,[])
assert.deepEqual(suggest({},{...visualWork,id:'homonyms',entities:[...work.entities,{...work.entities[0],id:'twin'}]}).suggestions,[])
const partial=buildPacket(project,'script',work,{},[hit('阿澜站在雨里',2)],'阿澜后来到了哪里',1)
assert.equal(partial.rows.find(r=>r.id.startsWith('source:')).needsConfirmation,true)
assert.doesNotMatch(formatPacket(partial),/站在雨里/)
const used=budgetPacket(partial)
assert.equal(used.usedSize,JSON.stringify(used.payload).length)
console.log('PASS 图片节点推荐、采用前隔离、同名冲突、知情人、章节段落、换版、排除、部分词语需确认、实际容量')
