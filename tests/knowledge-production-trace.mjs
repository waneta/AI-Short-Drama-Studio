import assert from 'node:assert/strict'
import {build} from 'esbuild'

const {outputFiles}=await build({
  stdin:{contents:`export * from './src/services/knowledge/productionTrace'
    export * from './src/services/knowledge/imageEvidence'
    export {buildPacket,formatPacket} from './src/services/knowledge/context'`,resolveDir:process.cwd()},
  bundle:true,platform:'node',format:'esm',target:'node22',write:false,alias:{'@':process.cwd()+'/src'}
})
const {productionTrace,buildPacket,formatPacket,adoptedImageInput,imageInput}=await import(
  'data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'))
const cursor={branch:'主线',time:1,reveal:1,chapter:1}
const episode={id:'ep1',projectId:'p1',order:1,title:'入夜',fromChapter:1,...cursor,eventIds:['rain'],brief:'遇雨',handoff:''}
const entity={id:'a',kind:'角色',name:'小川',aliases:[],reveal:0,description:'穿蓝衣'}
const event={...cursor,id:'rain',title:'下雨',entityIds:['a'],description:'小川避雨',changes:[]}
const memory={id:'rule',text:'不用旁白',evidence:'创作手记',kind:'rule',branch:'主线',start:0,
  reveal:0,status:'confirmed',version:2,createdAt:1}
const old={id:'w',revision:3,title:'雨夜',style:'水墨',projectIds:['p1','p2'],
  episodes:[episode,{...episode,id:'ep2',projectId:'p2',order:2}],
  bindings:{p1:{script:{}},p2:{script:{}}},entities:[entity],events:[event],relations:[],assets:[],memories:[memory]}
const project={id:'p1',name:'第一集画布',script:{content:'小川'},shots:[],subjects:[],scenes:[]}
const now={...old,revision:5,entities:[{...entity,description:'穿白衣'}],events:[{...event,title:'雷雨'}],
  memories:[memory,{...memory,version:4,text:'只在片头用旁白'}]}
const info={version:2,chapters:[]}
const focus=(kind,id,episodeId)=>({kind,id,key:kind+':'+id,episodeId})
const rule=focus('memory','rule')
const rain=focus('event','rain')
const hero=focus('entity','a')
const script=focus('canvas','["p1","script"]','ep1')
const act=focus('episode','ep1')
const owners=[now,{id:'other',projectIds:['p3']}]
function adopted(p,at,binding={}){
  const formatted=formatPacket(buildPacket(p,'script',old,binding,[],'',1))
  return {workId:old.id,revision:3,createdAt:at,nodeId:'script',evidence:formatted,
    instruction:'不要传播指令',original:'不要传播原稿',result:'不要传播采用稿',range:[0,7]}
}
const revise=(record,patch)=>{
  const lines=record.evidence.split('\n')
  lines[2]=JSON.stringify({...JSON.parse(lines[2]),...patch})
  return {...record,evidence:lines.join('\n')}
}
const entry=adopted(project,100)
const body=JSON.parse(entry.evidence.split('\n')[2])
const character=adopted(project,120,{viewerId:'a',entityIds:['a']})
const second={...project,id:'p2',name:'第二集画布'}
const saved=[{...project,knowledgeEdits:[entry,character]},{...second,knowledgeEdits:[adopted(second,110)]}]
const scan=(node,edits,extra=[])=>productionTrace(now,info,node,[{...project,knowledgeEdits:edits},...extra],owners,info)
const before=JSON.stringify([saved,now])
const report=productionTrace(now,info,rule,saved,owners,info)
assert.equal(JSON.stringify([saved,now]),before)
assert.equal(report.checked,3)
assert.deepEqual(report.entries.map(e=>e.createdAt),[110,100])
assert.equal(report.entries[0].sourceVersion,1)
assert.equal(report.entries[0].revision,3)
assert.equal(report.entries[0].viewer,'观众视角')
const row=report.entries[0].citations[0]
assert.equal(row.text,memory.text)
assert.equal(row.version,2)
assert.deepEqual(row.current,{version:4,text:'只在片头用旁白'})
assert.equal(row.same,false)
assert.doesNotMatch(JSON.stringify(report),/不要传播|小川避雨/)
assert.equal(scan(hero,[entry]).entries[0].citations[0].current.text,'穿白衣')
assert.equal(scan(rain,[entry]).entries[0].citations[0].same,false)
assert.match(scan(hero,[character]).entries[0].viewer,/角色视角 · 小川/)
assert.equal(scan(hero,[character]).entries[0].viewerId,'a')
assert.match(scan(hero,[revise(character,{viewerId:undefined})]).entries[0].viewer,/未知/)
assert.equal(scan(rule,[adopted(project,140,{excluded:['memory:rule:v2']})]).entries.length,0)
assert.equal(scan(rule,[character]).entries.length,0)
for(const target of [script,act]){
  const found=productionTrace(now,info,target,saved,owners,info)
  assert.equal(found.linked,1)
  assert.deepEqual(found.entries.map(e=>e.createdAt),[120,100])
  assert.ok(found.entries[1].citations.some(c=>c.version===2))
}
console.log('PASS 已采用的真实格式快照、记忆版本、角色和旧版视角、分集、同名节点、当时和当前资料对照')

const malformed=[
  {work:'other'},{project:'p2'},{node:'x'},{revision:2},{episode:'ep2'},{viewerId:42},{viewerId:'a'},
  {position:null},{evidence:[]},{evidence:body.evidence.concat(body.evidence)},
  {evidence:body.evidence.map(r=>r.id==='memory:rule:v2'?{...r,text:'伪造内容'}:r)}
].map(p=>revise(entry,p))
malformed.push({...entry,evidence:'格式错误'},{...entry,revision:7},{...entry,createdAt:0})
const bad=scan(rule,malformed)
assert.equal(bad.entries.length,0)
assert.equal(bad.unknown,malformed.length)
assert.equal(bad.missing,1)
assert.equal(scan(rule,undefined).withoutLog,1)
assert.equal(scan(rule,[{...entry,workId:'else'}]).entries.length,0)
assert.equal(scan(rule,[],[{...project,id:'p3',knowledgeEdits:[entry]}]).entries.length,0)
assert.equal(scan(rule,[entry],[project]).entries.length,0)
assert.equal(scan(rule,[],[{...second,agentState:{workflows:[{knowledge:entry.evidence}]}}]).entries.length,0)
const prose=revise(entry,{evidence:[body.evidence[0],{id:'style',title:'描述',why:'剧本',text:'memory:rule:v2 不用旁白'}]})
assert.equal(scan(rule,[prose]).entries.length,0)
assert.throws(()=>scan(focus('canvas','["p1","script"]','ep2'),[entry]),/已变化/)
assert.throws(()=>scan({...rain,key:'entity:a'},[entry]),/已变化/)
assert.throws(()=>productionTrace(now,info,rain,saved,[old],info),/更新/)
assert.throws(()=>productionTrace(now,info,rain,saved,owners,{version:3}),/更新/)
assert.throws(()=>productionTrace(now,info,rain,saved,owners.concat({id:'else',projectIds:['p1']}),info),/关联/)
assert.throws(()=>productionTrace({...now,entities:[{...entity,inferred:true}]},info,rain,saved,owners,info),/已变化/)
assert.throws(()=>productionTrace({...now,events:[{...event,source:{version:1,chapter:1}}]},info,rain,saved,owners,info),/已变化/)
console.log('PASS 隔离其他作品项目、校验全部归属与修订、旧原著和未核实档案、缺项和伪造内文、忽略未采用记录')

const shot={id:'shot',index:0,imageAssetId:'pic',sourceExcerpt:'不用旁白'}
const node={id:'node',type:'shotImage',data:{shotId:shot.id}}
const film={...project,shots:[shot],canvas:{nodes:[node]}}
const line={nodeId:'node',projectId:project.id,workId:old.id,workRevision:3,episodeId:episode.id,
  memoryBranch:'试拍',rows:[...body.evidence,{id:'memory:denied:v2',text:'不记录我的私密笔记'}]}
const input=adoptedImageInput(film,line,body.evidence,'v',123)
assert.equal(input.memoryBranch,'试拍')
assert.deepEqual(input.excluded,['memory:denied:v2'])
assert.doesNotMatch(JSON.stringify(input),/不记录我的私密笔记|不用旁白|作者笔记|apiKey/)
const draft={id:'v',text:'雨夜，静默',source:'optimize',createdAt:123,knowledgeInput:input}
film.promptHistories={node:{versions:[draft],activeVersionId:'v',events:[]}}
const target={type:'shotImage',id:shot.id}
assert.deepEqual(imageInput(film,target,draft.text),input)
assert.equal(imageInput(film,target,'雨夜，静默。'),undefined)
assert.equal(imageInput(film,{...target,type:'shotBoard'},draft.text),undefined)
assert.equal(imageInput({...film,id:'other'},target,draft.text),undefined)
film.promptHistories.node.activeVersionId='v2'
assert.equal(imageInput(film,target,draft.text),undefined)
const generation={version:1,runId:'run-image',kind:'image',createdAt:130,userPrompt:draft.text,model:'fixture',
  prompt:'指令前缀 '+draft.text,promptVersionId:'v',knowledgeInput:structuredClone(input),simulated:false}
const version={id:'output-v1',source:'generated',outputs:{output:'pic'},generation:{pic:generation},runId:'run-resource'}
film.resourceHistories={'shotImage:shot':{versions:[version],adoptedVersionId:version.id,revision:1}}
const imageReport=(p=film,w=now)=>productionTrace(w,info,rule,[p],owners,info)
const found=imageReport()
assert.equal(found.entries.length,0)
assert.equal(found.mentions.length,1)
assert.equal(found.outputs.length,1)
assert.equal(found.outputs[0].adopted,true)
assert.equal(found.outputs[0].memories[0].version,2)
const archived={...now,memories:[...now.memories,{...memory,status:'archived',version:5}]}
assert.equal(imageReport(film,archived).outputs.length,1)
assert.equal(imageReport({...film,shots:[{...shot,imageAssetId:'different'}]}).outputs[0].adopted,false)
for(const patch of [{parametersUnknown:true},{promptVersionId:'wrong'},{userPrompt:'被改写'},
  {knowledgeInput:{...input,used:[...input.used,'memory:denied:v2']}},
  {knowledgeInput:{...input,projectId:'p2'}},{knowledgeInput:{...input,workId:'x'}},
  {knowledgeInput:{...input,episodeId:'ep2'}},{knowledgeInput:{...input,nodeId:'other'}}]){
  const copy=structuredClone(film)
  Object.assign(copy.resourceHistories['shotImage:shot'].versions[0].generation.pic,patch)
  assert.equal(imageReport(copy).outputs.length,0)
}
console.log('PASS 分镜图片版本、实验分支、改稿记录过期后按结果追溯、停用不丢证据、手改与错误归属不计入')
