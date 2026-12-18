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
const bundle=await build({entryPoints:['src/services/knowledge/matching.ts'],platform:'node',target:'node22',alias:{'@':process.cwd()+'/src'},
  plugins:[{name:'offline',setup(b){
    b.onResolve({filter:/.*/},a=>Object.hasOwn(mocks,a.path)?{path:a.path,namespace:'mock'}:null)
    b.onLoad({filter:/.*/,namespace:'mock'},a=>({contents:mocks[a.path],resolveDir:process.cwd()}))
  }}],bundle:true,format:'esm',write:false})
const {matchEpisode,applyMatches,seriesNeeds}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
const at={chapter:3,time:4,reveal:4,branch:'主线'}
const ep={id:'ep',projectId:'p',eventIds:['evt'],...at}
const subjects=[{id:'actor',name:'陆叔'}],scenes=[{id:'place',name:'码头'}],props=[{id:'prop',name:'风灯'}]
const shot={id:'shot',title:'夜渡',subjectIds:['actor'],sceneId:'place',propIds:['prop'],index:0,status:'draft'}
const p={id:'p',shots:[shot],canvas:{nodes:[]},subjects,scenes,props}
const entities=[['hero','角色','老陆',['陆叔']],['dock','地点','码头'],['lamp','道具','风灯'],['dog','角色','白狗'],['other','道具','包裹']]
  .map(([id,kind,name,aliases=[]])=>({id,kind,name,aliases,reveal:1}))
const asset=id=>({id:'release-'+id,entityId:id,libraryId:'img-'+id,name:id+'定稿',version:1,parts:[{kind:'image',role:'main',libraryId:'img-'+id}]})
const w={id:'series',revision:1,updatedAt:1,episodes:[ep],entities,relations:[],bindings:{},events:[
  {id:'evt',entityIds:entities.map(e=>e.id),changes:[],...at}],
  assets:entities.slice(0,4).map(e=>asset(e.id))}
const preview=matchEpisode(w,null,ep.id,p)
const selected=preview.rows.filter(r=>r.status==='ready').map(r=>r.id)
assert.equal(selected.length,3)
assert.equal(preview.rows.find(r=>r.name==='白狗').status,'planned')
assert.equal(preview.rows.find(r=>r.name==='包裹').status,'missing')
assert.equal(shot.subjectLooks,undefined)
const next=structuredClone(p)
assert.equal(applyMatches(next,w,null,preview,selected),3)
assert.equal(next.shots[0].subjectLooks.actor.assetId,'img-hero')
assert.deepEqual(next.shots[0].referenceAssetIds,['img-lamp'])
assert.equal(next.resourcePins['shotVideo:shot']['scene:place#output'].assetId,'img-dock')
assert.equal(matchEpisode(w,null,ep.id,next).rows.filter(r=>r.status==='done').length,3)
assert.throws(()=>applyMatches(next,w,null,preview,selected),/重新预览/)
assert.throws(()=>applyMatches(p,{...w,revision:2},null,preview,selected),/重新预览/)
assert.throws(()=>applyMatches(p,w,{version:2},preview,selected),/重新预览/)
assert.throws(()=>matchEpisode(w,null,ep.id,{...p,id:'alien'}),/唯一/)
const variants=[
  {...p,shots:[{...shot,videoAssetId:'movie'}]},
  {...p,finalVideoAssetId:'movie'},
  {...p,shots:[{...shot,videoTaskId:'render'}]},
  {...p,canvas:{nodes:[{id:'node',data:{shotId:'shot'},status:'running'}]}},
  {...p,resourceHistories:{'shotImage:shot':{attempts:[{status:'pending'}]}}}
]
for(const project of variants) {
  assert.equal(matchEpisode(w,null,ep.id,project).rows.filter(r=>r.status==='protected').length,3)
  assert.throws(()=>applyMatches(project,w,null,preview,selected),/重新预览/)
}
const pinned={...p,resourcePins:{'shotImage:shot':{'scene:place#output':{assetId:'mine'}}}}
assert.throws(()=>applyMatches(pinned,w,null,preview,selected),/重新预览/)
assert.equal(pinned.resourcePins['shotImage:shot']['scene:place#output'].assetId,'mine')
assert.equal(pinned.shots[0].subjectLooks,undefined)
const collision={...w,entities:[...entities,{...entities[0],id:'someone'}],revision:3}
assert.equal(matchEpisode(collision,null,ep.id,p).rows[0].status,'review')
const ambiguous={...w,assets:[...w.assets,{...asset('hero'),id:'second'}],revision:4}
assert.equal(matchEpisode(ambiguous,null,ep.id,p).rows[0].status,'review')
const early={...w,designs:{skills:[],looks:[{entityId:'hero',release:'release-hero',start:5,branch:'主线',reveal:1}]},revision:5}
assert.equal(matchEpisode(early,null,ep.id,p).rows[0].status,'review')
const bound={...p,canvas:{nodes:[{id:'node',data:{shotId:'shot'}}]}}
const flashback={...early,episodes:[{...ep,time:6}],bindings:{p:{node:{time:1}}},revision:6}
assert.equal(matchEpisode(flashback,null,ep.id,bound).rows[0].status,'review')
const excluded={...w,bindings:{p:{node:{excluded:['entity:hero']}}},revision:7}
assert.equal(matchEpisode(excluded,null,ep.id,bound).rows[0].status,'protected')
// An unlinked episode still contributes needs. Derive each costume separately by period.
const season={...w,revision:8,assets:[...w.assets,asset('dupe')].map(a=>a.id==='release-dupe'?{...a,entityId:'hero'}:a),
  episodes:[{...ep,order:1,fromChapter:1,plan:{season:'冬',arc:'守灯',sourceVersion:1}},
    {...ep,id:'after',projectId:'',order:2,time:7,fromChapter:1,plan:{season:'春',arc:'寻灯',sourceVersion:1}}],
  designs:{skills:[],casts:[],looks:[
    {entityId:'hero',title:'学徒',start:1,end:5,branch:'主线',reveal:1,release:'release-hero'},
    {entityId:'hero',title:'成年',start:5,branch:'主线',reveal:1,release:'release-dupe'}
  ]}}
const all=seriesNeeds(season,null)
assert.equal(all.episodes.length,2)
assert.equal(all.rows.length,6)
assert.deepEqual(all.rows.filter(r=>r.name.startsWith('老陆')).map(r=>r.name),['老陆 · 学徒','老陆 · 成年'])
assert.equal(all.rows.filter(r=>r.status==='missing').length,1)
assert.equal(all.rows.find(r=>r.name==='包裹').episodes.length,2)
assert.equal(seriesNeeds(season,null,'春','寻灯').rows.find(r=>r.name.startsWith('老陆')).episodes[0].id,'after')
assert.equal(seriesNeeds(season,null,'春','守灯').rows.length,0)
const clean={version:2,chapters:[1,2,3,4].map(number=>({number,hash:'ref'+number})),changedChapters:[4]}
const dirty={...clean,changedChapters:[2]}
assert.equal(matchEpisode(season,clean,ep.id,p).rows.filter(r=>r.status==='ready').length,3)
assert.ok(matchEpisode(season,dirty,ep.id,p).rows.every(r=>r.status==='review'))
assert.ok(seriesNeeds(season,dirty).rows.every(r=>r.kind==='剧情'))
const future={...season,revision:9,events:[{...w.events[0],source:{version:1,chapter:4,paragraph:1}}]}
assert.ok(seriesNeeds(future,null).rows.every(r=>r.kind==='剧情'))
const cast={...season,revision:10,
  entities:[...season.entities,{id:'spell',kind:'招式',name:'点灯',aliases:[],reveal:1}],
  designs:{...season.designs,skills:[{id:'lv',name:'一阶',owner:'hero',skill:'spell',eventId:'evt',start:1,reveal:1,branch:'主线',actionAsset:'release-hero'}],
    casts:[{id:'c',levelId:'lv',from:'ep',to:'ep',first:1,last:1}]}}
const effectOnly={...cast,revision:11,designs:{...cast.designs,looks:[]},assets:w.assets}
assert.equal(matchEpisode(effectOnly,null,ep.id,p).rows[0].status,'review')
const withCostume={...effectOnly,revision:12,assets:[...w.assets,{...asset('costume'),entityId:'hero'}]}
assert.equal(matchEpisode(withCostume,null,ep.id,p).rows[0].releaseId,'release-costume')
const castRows=seriesNeeds(cast,null).rows
assert.ok(castRows.some(r=>r.kind==='动作'&&r.status==='available'))
assert.ok(castRows.some(r=>r.kind==='音效'&&r.status==='missing'))
assert.ok(castRows.some(r=>r.kind==='特效'&&r.status==='missing'))
console.log('按季、篇的角色阶段、地点、道具、施展、缺项和新版原著检查均通过。')
console.log('本集备料：事件、别名、分镜、批量复用、缺项、成片保护、歧义和失效回退均通过。')
