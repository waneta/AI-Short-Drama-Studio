import assert from 'node:assert/strict'
import {build} from 'esbuild'

// Keep the real eligibility, stage/time resolution, batch writer and pinning logic.
const mocks={
  '@/services/ai/dashscopeMedia':'export const isWan3VideoProfile=()=>false,isDashScopeEndpoint=()=>false',
  '@/services/storage':'export const loadAsset=()=>{},loadLibraryAssetBlob=()=>{},loadAssetBlob=()=>{},saveLibraryAsset=()=>{}',
  '@/services/ai/runtime':'export const getVideoConfig=()=>({})',
  '@/services/ai/client':'export const callLLM=()=>{}',
  '@/services/ffmpeg/probe':'export const ensurePlayableBlob=()=>{},probeMedia=()=>{}',
  '@/services/canvas/characterLooks':'export const createCharacterLook=()=>{}'
}
const bundle=await build({stdin:{contents:['matching','state','design','decisions','delivery','context','continuity','assets','network','generationHistory'].map(n=>"export * from './src/services/knowledge/"+n+"'").join(';'),resolveDir:process.cwd()},platform:'node',target:'node22',alias:{'@':process.cwd()+'/src'},
  plugins:[{name:'offline',setup(b){
    b.onResolve({filter:/.*/},a=>Object.hasOwn(mocks,a.path)?{path:a.path,namespace:'mock'}:null)
    b.onLoad({filter:/.*/,namespace:'mock'},a=>({contents:mocks[a.path],resolveDir:process.cwd()}))
  }}],bundle:true,format:'esm',write:false})
const api=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
const at=n=>({time:n,reveal:n,chapter:n,branch:'主线'})
const entityId='hero'
const ep={...at(2),id:'ep',projectId:'p',title:'渡口',order:1,eventIds:['rain'],fromChapter:1,brief:'',handoff:''}
const release=name=>({id:name,name,entityId,version:1,description:name,libraryId:'lib'+name,parts:[{libraryId:'lib'+name,kind:'image'}]})
const event={id:'rain',...at(2),title:'过河',description:'渡口起雾',entityIds:[entityId],source:{version:1,chapter:2,paragraph:1},
  changes:[{entityId,key:'服装',value:'青衫'},{entityId,key:'动机',value:'寻找师父'}]}
const decision={id:'d',field:'服装',entityId,text:'湿披风',reason:'本地草稿',start:2,end:4,reveal:2,branch:'主线'}
const raw={id:'book',revision:1,entities:[{id:entityId,name:'阿澜',aliases:[],kind:'角色',reveal:1,description:'青衫'}],
  episodes:[ep],bindings:{},relations:[],assets:[release('青衫'),release('湿披风')],events:[event]}
const w=api.putDecision(raw,decision)
const shot={id:'s',index:1,subjectIds:['a'],sceneId:'dock',startState:{environment:'大雨'}}
const prev={id:'past',index:0,sceneId:'dock',endState:{environment:'薄雾',positions:{a:'桥下'}}}
const p={id:'p',subjects:[{id:'a',name:'阿澜'}],shots:[shot,prev],scenes:[{id:'dock',name:'渡口',lighting:'黄昏斜光'}],
  canvas:{nodes:[{id:'pic',type:'shotImage',data:{shotId:'s'}},{id:'older',type:'shotImage',data:{shotId:'past'}}]}}
const status=(work,time=2)=>api.resolveState(work,at(time)).values.hero?.服装
assert.equal(status(raw),'青衫')
assert.equal(status(w),'湿披风')
assert.equal(status(w,1),undefined)
assert.equal(status(w,4),'青衫')
assert.equal(status(raw),'青衫')
assert.equal(api.authorProjection(w,ep).values.hero.服装,'湿披风')
assert.equal(api.resolveState(w,{...ep,reveal:1}).values.hero,undefined)
assert.equal(api.resolveState(w,{...ep,branch:'支线'}).values.hero,undefined)
assert.equal(api.suggestedRelease(w,entityId,ep).name,'湿披风')
assert.match(api.seriesNeeds(w,null).rows[0].detail,/湿披风/)
assert.equal(api.matchEpisode(w,null,'ep',p).rows[0].releaseId,'湿披风')
assert.equal(api.matchEpisode({...w,assets:[release('青衫')]},null,'ep',p).rows[0].status,'review')
assert.throws(()=>api.applySeriesAsset(p,w,'青衫',{mode:'canvas',libraryId:'lib青衫'}),/制作决定/)
assert.match(api.planFacts(w,ep,null).status[0],/服装＝湿披风/)
const cut={projectId:'p',stamp:'cut'}
const confirmed=api.confirmHandoff(w,ep,cut,null,'岸边','')
const valid=project=>api.handoffCurrent(confirmed.episodes[0],cut,confirmed.delivery.records.ep,null,project)
assert(valid(w));assert(!valid(raw))
assert(valid({...w,decisions:[decision,{...decision,start:5}]}))
const packet=(binding={},work=w,project=p)=>api.buildPacket(project,'pic',work,binding)
const normal=packet()
const text=api.formatPacket(normal)
assert.match(text,/湿披风/)
assert.match(text,/动机＝寻找师父/)
assert.match(text,/薄雾/)
assert.match(text,/黄昏斜光/)
assert.doesNotMatch(text,/青衫|本地草稿/)
assert(normal.warnings.some(s=>s.includes('上一镜末尾')))
for(const limited of [packet({viewerId:entityId}),packet(at(1)),packet({}, {...w,bindings:{p:{older:{time:1}}}}),
  packet({},w,{...p,shots:[{...prev,sceneId:'other'},shot]})])assert.doesNotMatch(api.formatPacket(limited),/薄雾/)
const change=api.continuityReport(normal.rows,'让表情愤怒，保持服装','平静，湿披风','愤怒，红衣')
assert.deepEqual(change.targets,['表情'])
assert(change.check.includes('服装')&&change.risks.length&&change.available.includes('人物动机'))
const info={version:2,changedChapters:[2],chapters:[{},{},{}]}
const later={...ep,...at(3),id:'late',eventIds:['home'],projectId:'q'}
const impacted=api.impacts({...raw,events:[event,{...event,id:'home',source:undefined,changes:[]}],
  episodes:[{...later,...at(1),id:'young',projectId:'y'},ep,later],
  bindings:{q:{right:{entityIds:['hero']},wrong:{entityIds:['hero'],time:1},other:{entityIds:['x']}}}},info)
assert.deepEqual(impacted.map(x=>x.ep.id),['ep','late'])
assert.deepEqual(impacted.at(-1).nodes,['right'])
console.log('PASS 制作决定覆盖、期限、造型定稿、备料、交接失效、镜头末态、角色动机、光线、改稿保留项、视角边界及换版关联范围')
const image={id:'image',projectId:'p',kind:'image',source:'ai-generated',filename:'第一版.png',shotId:'s',createdAt:1,
  generation:{model:'StudioTest',prompt:'红灯照亮栈桥',userPrompt:'阿澜学艺'}}
const list=api.historicalImages([ep,later],[p,{id:'q',shots:[]},{id:'foreign',shots:[]}],[
  image,{...image,id:'older',createdAt:0},{...image,id:'latest',projectId:'q',createdAt:2},
  ...[{projectId:'foreign'},{library:true},{source:'uploaded'},{kind:'audio'},{seriesArchive:'book'},
    {projectId:undefined}].map((extra,i)=>({...image,id:'unrelated'+i,...extra}))])
assert.deepEqual(list.map(x=>x.asset.id),['latest','image','older'])
assert.deepEqual(api.findImages(list,'阿澜 红灯 studiotest','p','StudioTest').map(x=>x.asset.id),['image','older'])
assert.equal(api.findImages(list,'第一版','q','other').length,0)
console.log('PASS 历史出图按作品、项目、素材来源和成片类型隔离，新旧尝试均可检索，模型与多词交叉筛选')
