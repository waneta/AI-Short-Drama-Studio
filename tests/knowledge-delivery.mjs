/** Synthetic production data only. Exercise real state filtering, handoff and ZIP creation. */
import assert from 'node:assert/strict'
import {build} from 'esbuild'

const mocks={
  './api':'export const listWorks=async()=>[globalThis.ctx.work],sourceInfo=async()=>globalThis.ctx.info',
  '@/services/storage':`
    export const listProjects=async()=>globalThis.ctx.projects,
      loadAsset=async id=>globalThis.ctx.assets[id],
      loadAssetBlob=async id=>new Blob(['data-'+id])
  `,
  '@/stores':"export const useSettingsStore=()=>({config:{}}),endpointReady=()=>true",
  '@/services/ai/runtime':"export const getVisionConfig=()=>({model:'picture'}),getLlmConfig=()=>({model:'writer'})",
  '@/services/ai/client':`
    export const blobToChatImageUrl=async()=> 'data:image/jpeg;base64,xxx'
    export const callLLM=async args=>{
      globalThis.ctx.calls.push(args)
      return {content:JSON.stringify({summary:'提灯',review:'仅供导演确认'})}
    }
  `,
  '@/services/ffmpeg/probe':"export const playableMediaBlob=b=>b,extractVideoLastFrame=async b=>new Blob(['尾帧-',b])",
  '@/services/assets/download':`
    export {assetZip,safeAssetName} from './src/services/assets/download'
    export const downloadAssetBlob=(blob,name)=>globalThis.ctx.downloads.push({blob,name})
  `
}
const bundle=await build({
  stdin:{resolveDir:process.cwd(),contents:[
    "export * from './src/services/knowledge/delivery'",
    "export * from './src/services/knowledge/deliveryMedia'"
  ].join('\n')},
  alias:{'@':process.cwd()+'/src'},platform:'node',target:'node22',bundle:true,write:false,format:'esm',
  plugins:[{name:'mock',setup(b){
    b.onResolve({filter:/.*/},a=>Object.hasOwn(mocks,a.path)?{path:a.path,namespace:'mock'}:null)
    b.onLoad({filter:/.*/,namespace:'mock'},a=>({contents:mocks[a.path],resolveDir:process.cwd()}))
  }}]
})
const api=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'))

const measure=(left,right)=>api.soundTail({length:left.length,sampleRate:1000,numberOfChannels:2,getChannelData:n=>n===0?left:right})
const zero=Array(1200).fill(0),loud=Array(1200).fill(.25)
assert.equal(measure(zero,zero).peak,undefined)
assert.equal(measure(zero,zero).span,1)
assert.match(measure(loud,zero).description,/仍有声音/)
assert.match(measure(loud,loud.map(x=>-x)).description,/仍有声音/)
assert.match(measure([...loud.slice(0,1000),...zero.slice(0,200)],zero).description,/0\.20 秒音量很低/)
assert.match(measure(loud.slice(0,30),zero.slice(0,30)).description,/仍有声音/)
const abortController=new AbortController()
const empty=new Blob([])
await assert.rejects(api.measureEnding(empty,241,abortController.signal),/最长 4 分钟/)
await assert.rejects(api.measureEnding(empty,NaN,abortController.signal),/时长/)
abortController.abort()
await assert.rejects(api.measureEnding(empty,1,abortController.signal),{name:'AbortError'})
const shot=(id,index)=>({id,index,title:id,duration:6,sceneId:'dock',imageAssetId:'cover-'+id,
  subjectLooks:{a:{label:'白衣'}},audioDescription:'铃响',voiceover:'别动',audioAssetId:'audio-'+id,
  endState:{environment:'日出',propOwners:{lamp:'a'},gaze:{a:'b'},positions:{a:'桥下'}}})
const clip=(shotId,enabled=true)=>({shotId,enabled,duration:6})
const project={id:'project',name:'第一集',updatedAt:1,script:{content:'私密开篇'+'甲'.repeat(6100)+'结尾'},playApproved:true,
  subjects:[{id:'a',name:'小槐'},{id:'b',name:'白鹤'}],props:[{id:'lamp',name:'灯'}],scenes:[{id:'dock',name:'码头'}],
  shots:[shot('last',1),shot('first',0)],timeline:[clip('last'),clip('first'),clip('last',false)],finalVideoAssetId:'film'}
const film={id:'film',kind:'video',projectId:'project',duration:18,mimeType:'video/webm',generation:{
  composition:{timeline:[clip('first'),clip('last')]},promptReferences:[
    {kind:'image',assetId:'original1'},{kind:'audio',assetId:'bgm'},{kind:'video',assetId:'original2'}]}}
const editor=api.describeCut(project)
assert.equal(editor.source,'剪辑时间线')
assert.equal(editor.last.id,'first')
assert.equal(editor.finalMissing,true)
assert.equal(api.describeCut({...project,timeline:[]}).last.id,'last')
assert.equal(api.describeCut({...project,timeline:[clip('first'),clip('detached')]}).last,undefined)
assert.equal(api.describeCut(project,{...film,projectId:'other'}).finalId,undefined)
const broken={...project,shots:[{
  ...shot('last',1),subjectLooks:{a:{label:'绿衣'}},
  startState:{positions:{a:'河面'},gaze:{a:'a'},environment:'日落',propOwners:{lamp:'b'}}
},shot('first',0)]}
const badCut=api.describeCut(broken,film)
assert.equal(badCut.continuity.length,1)
assert.match(badCut.continuity[0],/第 1 镜末尾 → 第 2 镜开头.+造型.+道具归属.+码头.+站位.+视线/)
for(const sequence of [['first','detached','last'],['last','last'],['last','first']]) {
  const tmp=api.describeCut({...broken,timeline:sequence.map(id=>clip(id))})
  assert.ok(!tmp.continuity.some(s=>s.includes('站位')))
}
const cut=api.describeCut(project,film)
assert.equal(cut.source,'成片记录')
assert.equal(cut.last.id,'last')
assert.equal(cut.last.videoId,'original2')
assert.equal(cut.last.imageId,undefined)
assert.equal(cut.duration,18)
for(const line of ['小槐','桥下','看向白鹤','灯 · 小槐','白衣','铃响','日出'])
  assert.ok(api.localHandoff(cut).includes(line),line)
assert.ok(!api.localHandoff(cut).includes('私密开篇'))

const info={version:1,chapters:[{title:'章一',hash:'h1'},{title:'章二'},{title:'章三'}]}
const e={id:'ep',title:'渡河',order:1,time:1,reveal:1,branch:'主线',brief:'过河',projectId:'project',handoff:'手写提示',
  eventIds:['ev'],fromChapter:1,chapter:1,plan:{season:'第一季',arc:'江边',seconds:90}}
const e2={...e,id:'ep2',title:'另集',projectId:'next',order:2,eventIds:['ev','future'],time:2,reveal:2,
  fromChapter:3,chapter:3,plan:{season:'第二季',arc:'山顶'}}
const event={id:'ev',title:'摆渡',time:1,reveal:1,branch:'主线',entityIds:['a'],source:{version:1,chapter:1,paragraph:1},
  changes:[{entityId:'a',key:'位置',value:'河中'},{entityId:'a',key:'心事',value:'秘密',knownBy:['b']}]}
const work={id:'book',title:'长篇',revision:5,episodes:[e2,e],entities:[{id:'a',name:'小槐',time:1,reveal:1}],relations:[],
  events:[event,{...event,id:'future',title:'未揭示内容',reveal:5},{...event,id:'gap',title:'上岸',source:{version:1,chapter:2}}],
  planning:{clues:[{planted:1,paidOff:2,text:'丢失的灯'},{planted:1,paidOff:3,text:'已回收'}]},assets:[]}
const before=structuredClone(work)
assert.deepEqual(api.deliveryScope(work),[e,e2])
assert.deepEqual(api.deliveryScope(work,'第一季','江边'),[e])
assert.deepEqual(api.deliveryScope(work,'第二季','江边'),[])
assert.deepEqual(api.planFacts(work,e,info),{events:['摆渡'],status:['小槐 · 位置＝河中']})
const updated={...info,version:2,changedChapters:[1]}
assert.deepEqual(api.planFacts(work,e,updated).events,[])
const mid={...e,plan:{...e.plan,startParagraph:2,sourceVersion:1}}
const midWork={...work,episodes:[mid]}
assert.deepEqual(api.planFacts(midWork,mid,info).events,[])
const alerts=api.reviewSeries(midWork,updated,new Map([['project',badCut]]))
for(const title of ['集内接镜待核对','分集原文已变','事件超出剧情范围'])assert.ok(alerts.some(row=>row.title===title))
assert.throws(()=>api.confirmHandoff(midWork,mid,cut,updated,'内容',''),/分集所用原文有变化/)
assert.ok(api.confirmHandoff(midWork,mid,cut,{...updated,changedChapters:[2]},'内容',''))
assert.throws(()=>api.confirmHandoff(work,e,{...cut,projectId:'else'},info,'交接',''))
assert.throws(()=>api.confirmHandoff(work,e,cut,info,' ',''))
const done=api.confirmHandoff(work,e,cut,info,' 提灯 ','独立备注')
const ep=done.episodes.find(x=>x.id===e.id)
const record=done.delivery.records.ep
assert.equal(ep.handoff,'提灯')
assert.ok(api.handoffCurrent(ep,cut,record,info))
assert.ok(!api.handoffCurrent(ep,cut,record,updated))
assert.ok(!api.handoffCurrent({...ep,handoff:'改写'},cut,record,info))
assert.ok(!api.handoffCurrent({...ep,plan:{...ep.plan,seconds:20}},cut,record,info))
assert.ok(!api.handoffCurrent(ep,editor,record,info))
const next=api.describeCut({...project,id:'next',timeline:[],finalVideoAssetId:undefined,shots:[
  {...shot('open',0),subjectLooks:{a:{label:'青衣'}},startState:{propOwners:{lamp:'b'},environment:'夜'}}]})
const cuts=new Map([['project',cut],['next',next]])
const issues=api.reviewSeries(done,info,cuts,[{title:'技能待审',detail:'核对'}])
for(const x of ['技能待审','事件多次使用','事件超出剧情范围','事件未分配','伏笔待核对','前后镜状态变化','时长偏离计划'])
  assert.ok(issues.some(r=>r.title===x),x)
assert.equal(issues.filter(x=>x.title==='伏笔待核对').length,1)
const branches={...done,episodes:[...done.episodes,{...e,id:'other',order:3,branch:'外传',chapter:2,fromChapter:2,eventIds:[],projectId:''}],
  planning:{...done.planning,sourceVersion:1,settings:{branch:'外传'},clues:[
    {branch:'主线',planted:1,paidOff:2,text:'主线未覆盖的章节'},
    {planted:2,text:'外传悬念'},
    {branch:'未开拍',planted:1,text:'未来内容'},
    {branch:'外传',planted:2,paidOff:3,text:'外传未到回收章'}
  ]}}
const split=api.reviewSeries(branches,info,cuts).filter(r=>r.title==='伏笔待核对')
assert.equal(split.length,2)
assert.ok(split.some(r=>r.episodeId==='ep'&&r.detail.includes('主线未覆盖')))
assert.ok(split.some(r=>r.episodeId==='other'&&r.detail.includes('外传悬念')))
const old=api.reviewSeries(branches,updated,cuts)
assert.equal(old.filter(r=>r.title==='改编规划来自旧版').length,1)
assert.ok(!old.some(r=>r.title==='伏笔待核对'))
assert.match(issues.find(x=>x.title==='前后镜状态变化').detail,/造型.+道具归属.+码头/)
assert.ok(api.reviewSeries(done,updated,cuts).some(x=>x.title==='事件来自旧版'))
const manifest=api.exportManifest(done,info,[ep],cuts,issues)
assert.ok(manifest.episodes[0].reviewed)
assert.doesNotMatch(JSON.stringify(manifest),/独立备注|另集|未揭示内容|私密开篇/)
assert.equal(api.exportManifest(done,updated,[ep],cuts,issues).episodes[0].handoff,undefined)

const ctx=globalThis.ctx={projects:[project,{...project,id:'other'}],assets:{film},info,work:done,calls:[],downloads:[]}
const signal=new AbortController().signal
assert.deepEqual([...(await api.readCuts([ep],signal)).keys()],['project'])
await api.stillCurrent(done,info,[ep],cuts,signal)
ctx.projects=[{...project,updatedAt:10}]
await assert.rejects(api.stillCurrent(done,info,[ep],cuts,signal),/项目版本/)
ctx.projects=[project]
ctx.info=updated
await assert.rejects(api.stillCurrent(done,info,[ep],cuts,signal),/原著有更新/)
ctx.info=info
const row=api.availableMedia(cut)[0]
const frame=await api.previewMedia(done,cut,row,true)
assert.equal(await frame.text(),'尾帧-data-film')
ctx.assets.film={...film,projectId:'other'}
await assert.rejects(api.previewMedia(done,cut,row,false),/不属于/)
ctx.assets.film=film
await api.deliver(done,info,[ep],cuts,issues,'zip',signal,()=>{})
const zip=await ctx.downloads[0].blob.text()
assert.match(zip,/E001-渡河.webm/)
assert.match(zip,/data-film/)
assert.match(zip,/交付清单.json/)
assert.match(zip,/已验收剧本.txt/)
assert.doesNotMatch(zip,/独立备注|未揭示内容/)
await assert.rejects(api.proposeSummary(done,info,ep,cut,'bad-key',signal),/配置已变化/)
await assert.rejects(api.proposeSummary(midWork,updated,mid,cut,api.chosenModel(false).key,signal),/分集所用原文有变化/)
assert.equal(ctx.calls.length,0)
for(const vision of [false,true]) {
  const proposal=await api.proposeSummary(done,info,ep,cut,api.chosenModel(vision).key,signal,vision?{blob:frame,label:'成片尾帧'}:undefined)
  const call=ctx.calls.at(-1)
  assert.equal(call.provider,vision?'vision':'llm')
  assert.equal(call.skipProjectContext,true)
  assert.equal(JSON.stringify(call).includes('image_url'),vision)
  assert.doesNotMatch(JSON.stringify(call.messages[1]),/私密开篇|秘密|独立备注|未揭示内容|另集/)
  assert.equal(proposal.review,'仅供导演确认')
}
assert.deepEqual(work,before)
console.log('PASS 交接分镜与成片顺序、授权素材、文字与单帧请求隔离、过期校验、跨集审核、清单和 ZIP 实包')
