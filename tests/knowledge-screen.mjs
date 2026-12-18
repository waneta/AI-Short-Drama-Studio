import assert from 'node:assert/strict'
import {build} from 'esbuild'
const {outputFiles}=await build({
  stdin:{contents:`export * from './src/services/knowledge/productionTrace'
    export * from './src/services/knowledge/screenReleases'
    export * from './src/services/knowledge/imageEvidence'`,resolveDir:process.cwd()},
  bundle:true,platform:'node',format:'esm',target:'node22',write:false,alias:{'@':process.cwd()+'/src'}
})
const {productionTrace,screenIndex,buildScreenRelease,screenClock,screenAt,verifyScreenRelease,validateScreenReleases,adoptedImageInput}=await import(
  'data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'))
const ep={id:'ep',projectId:'p',title:'湖边',order:2}
const memory={id:'color',version:2,kind:'rule',text:'蓝徽章',status:'confirmed',evidence:'作者私密笔记'}
const work={id:'w',revision:7,episodes:[ep],projectIds:['p'],events:[{id:'rain',title:'湖边下雨',entityIds:[]}],entities:[],relations:[],assets:[],
  memories:[memory,{...memory,version:4,text:'红徽章'}]}
const p={id:'p',name:'湖边',finalVideoAssetId:'cut',shots:[{id:'s',index:0,videoAssetId:'video'}],
  canvas:{nodes:[{id:'frame',type:'imageGen',data:{outputAssetId:'pic'}},{id:'camera',type:'shotVideo',data:{shotId:'s'}}]},
  resourceHistories:{},promptHistories:{}}
const source={chapter:15,paragraph:4,version:1}
const edge=(assetId,kind,number=1)=>({assetId,kind,number})
for(const [nodeId,kind,id,key] of [['frame','image','pic','imageGen:frame'],['camera','video','video','shotVideo:s']]){
  const rows=[{id:'position'},{id:'event:rain',source},{id:'memory:color:v2'},{id:'entity:hidden'}]
  const packet={workId:work.id,workRevision:3,sourceVersion:1,projectId:p.id,nodeId,episodeId:ep.id,rows}
  const version='draft-'+nodeId
  const input=adoptedImageInput(p,packet,rows.slice(0,3),version,22)
  assert.equal(input.target,key)
  assert.deepEqual(input.excluded,['entity:hidden'])
  assert.deepEqual(input.sources,[{key:'event:rain',source}])
  const draft={id:version,text:'实际提示词',source:'optimize',createdAt:22,knowledgeInput:structuredClone(input)}
  p.promptHistories[nodeId]={versions:[draft],events:[{id:'submit',versionId:version,submittedTaskId:'remote-task'}]}
  const g={kind,model:'sample',simulated:kind==='video',createdAt:25,runId:'request',userPrompt:draft.text,
    promptVersionId:version,promptRunId:'submit',promptReferences:kind==='video'?[edge('pic','image')]:[],knowledgeInput:input}
  const v={id:'candidate-'+id,source:'generated',outputs:{output:id},runId:'runner',generation:{[id]:g}}
  p.resourceHistories[key]={versions:[v],adoptedVersionId:v.id}
}
const media={id:'cut',kind:'video',projectId:'p',duration:3.16,generation:{kind:'video',model:'ffmpeg',runId:'compose',
  promptReferences:[edge('video','video'),edge('pic','image',2),edge('music','audio',3)],
  composition:{format:'mp4',shots:[{id:'s',title:'第一镜',index:0}],timeline:[
    {enabled:true,id:'a',assetId:'video',shotId:'s',startTime:10,duration:1.15,sourceIn:.3,speed:2},
    {enabled:false,id:'dead',assetId:'unused',duration:9},
    {enabled:true,id:'b',assetId:'pic',shotId:'s',startTime:5,duration:2}
  ]}}}
const make=(project=p,asset=media)=>buildScreenRelease(work,ep.id,project,asset,'r1',30)
const r=make()
const frozen=JSON.stringify(r)
assert.equal(r.duration,3.15)
assert.equal(screenAt(r,0).shotIndex,0)
assert.equal(screenAt(r,1.149).id,'a')
assert.equal(screenAt(r,1.15).id,'b')
assert.equal(screenAt(r,3.15),undefined)
assert.equal(screenAt(r,-1),undefined)
assert.equal(screenClock(3700.5555),'01:01:40.556')
assert.equal(r.clips[0].records[0].taskId,'remote-task')
assert.equal(r.clips[0].records[0].simulated,true)
assert.equal(r.clips[0].records[1].simulated,false)
assert.deepEqual(r.clips[0].inputs.filter(i=>i.memoryVersion).map(i=>i.text),['蓝徽章','蓝徽章'])
assert.deepEqual(r.clips[0].inputs[0].source,source)
assert.doesNotMatch(frozen,/作者私密笔记|实际提示词|红徽章/)
p.timeline=[]
p.shots[0].index=42
assert.equal(JSON.stringify(make()),frozen)
const next={...work,revision:8,screenReleases:[r]}
validateScreenReleases(work,next)
verifyScreenRelease(work,r,p,media)
const focus={kind:'memory',key:'memory:color',id:'color'}
const scan=(w=work,pjs=[p],assets=[media],f=focus)=>productionTrace(w,null,f,pjs,[w],null,assets)
assert.equal(scan().videos[0].adopted,true)
assert.deepEqual(scan().screens.map(c=>c.target),['current:ep@0','current:ep@1.15'])
assert.deepEqual(scan(next).screens.map(c=>c.target),['r1@0','r1@1.15'])
assert.equal(scan(next,[p],[media],{kind:'event',key:'event:rain',id:'rain'}).screens.length,2)
assert.equal(scan({...next,episodes:[],projectIds:[]},[],[]).screens.length,2)
console.log('PASS 按合成顺序定位区间与入点、直接及参考图间接依据、实际与模拟区分、原著定位、历史记忆、多向反查和解除关联后留档')
for(const bad of [
  {...media,projectId:'other'}, {...media,generation:{}},
  {...media,generation:{...media.generation,promptReferences:[edge('pic','image')]}},
  {...media,generation:{...media.generation,promptReferences:[edge('pic','image'),edge('video','video')]}}
])assert.throws(()=>make(p,bad))
for(const patch of [
  g=>g.knowledgeInput.workId='alien',g=>g.knowledgeInput.nodeId='frame',g=>g.userPrompt='手工新词',
  g=>g.knowledgeInput.episodeId='unlinked',g=>g.parametersUnknown=true,g=>delete g.promptRunId,
  g=>g.knowledgeInput.excluded.push('memory:color:v2')
]){
  const changed=structuredClone(p)
  patch(changed.resourceHistories['shotVideo:s'].versions[0].generation.video)
  assert.ok(make(changed).clips[0].inputs.every(i=>i.assetId!=='video'))
}
const cycle=structuredClone(p)
cycle.resourceHistories['imageGen:frame'].versions[0].generation.pic.promptReferences=[edge('video','video')]
assert.equal(screenIndex(work,ep,cycle).trace('video','video').records.length,2)
const forged=structuredClone(r)
forged.clips[0].inputs[0].title='非法修改'
assert.throws(()=>verifyScreenRelease(work,forged,p,media))
assert.throws(()=>validateScreenReleases(next,{...next,screenReleases:[forged]}))
assert.throws(()=>validateScreenReleases(next,{...next,screenReleases:[]}))
assert.throws(()=>validateScreenReleases(next,{...next,screenReleases:[r,{...r,id:'r2',version:2,workRevision:8}]}))
const second=buildScreenRelease(next,ep.id,{...p,finalVideoAssetId:'cut2'},{...media,id:'cut2'},'r2',35)
validateScreenReleases(next,{...next,screenReleases:[r,second]})
assert.equal(second.version,2)
console.log('PASS 伪造、旧版、手改、跨项目、缺失任务、循环引用、拒绝重复发布和覆盖、独立版本追加')
