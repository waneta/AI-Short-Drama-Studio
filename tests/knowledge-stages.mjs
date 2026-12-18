import assert from 'node:assert/strict'
import {build} from 'esbuild'
const {outputFiles}=await build({
  stdin:{contents:"export * from './src/services/knowledge/stages';export * from './src/services/knowledge/stageScene';export * from './src/types/previs'",resolveDir:process.cwd()},
  alias:{'@':process.cwd()+'/src'},target:'node22',platform:'node',write:false,bundle:true,format:'esm'
})
const api=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'))
const ep={id:'ep1',projectId:'target',title:'雨巷',eventIds:['evt'],branch:'主线',time:2,reveal:2,chapter:1,paragraph:3}
const place={id:'room',name:'茶馆',kind:'地点',time:1,reveal:1,source:{chapter:1,paragraph:2,version:1}}
const w={id:'w',episodes:[ep],events:[{id:'evt',entityIds:['room']},{id:'fake',inferred:true,entityIds:['garden']}],
 entities:[place,{...place,id:'garden',name:'后院',reveal:3},{...place,id:'town',name:'街巷'}],
 assets:[{id:'img',name:'南窗',entityId:'room',libraryId:'art',version:2,parts:[{kind:'image',libraryId:'art'}]}]}
const state={id:'normal',name:'雨前',weather:'阴天',changes:'窗户完整',start:1,end:3,reveal:1,branch:'主线',assetId:'img',setId:''}
const rain={...state,id:'rain',name:'暴雨',start:3,end:undefined,reveal:3,changes:'南窗破损',assetId:''}
const draft={entityId:'room',parentId:'town',layout:'门朝东',links:[{to:'garden',via:'后门'}],episodeIds:[],states:[rain,state]}
const current=api.withStagePlace(w,draft)
assert.equal(w.stages,undefined)
assert.deepEqual([...api.eventPlaces(w,{...ep,eventIds:['evt','fake']})],['room'])
assert.match(api.stageDescription(current,'room',ep),/街巷.*门朝东.*雨前.*阴天.*南窗 V2/)
assert.doesNotMatch(api.stageDescription(current,'room',ep),/后院|破损/)
assert.match(api.stageDescription(current,'room',{...ep,time:3,reveal:3}),/后门 → 后院.*破损/)
assert.equal(api.stageAt(current,'room',{...ep,time:3}),undefined)
assert.equal(api.stageAt(current,'room',{...ep,branch:'梦'}),undefined)
assert.equal(api.stageAt(current,'room',{...ep,paragraph:1}),undefined)
assert.equal(api.stageAt(current,'room',{...ep,time:3,reveal:3}).id,'rain')
assert.equal(api.stageIssues(current,ep).length,0)
assert.match(api.stageIssues(current,{...ep,time:3,reveal:3})[0],/定稿图/)
assert.throws(()=>api.withStagePlace(current,{...draft,states:[state,{...rain,start:2}]}),/重叠/)
assert.throws(()=>api.withStagePlace(current,{...draft,states:[{...state,end:1}]}),/结束/)
assert.throws(()=>api.withStagePlace(current,{...draft,states:[{...state,assetId:'no'}]}),/定稿/)
assert.throws(()=>api.withStagePlace(current,{...draft,entityId:'town',parentId:'room'}),/包含自己/)
assert.throws(()=>api.withStagePlace(current,{...draft,states:[{...state,setId:'wrong'}]}),/片场版本/)
const director=api.newStage('16:9')
const wall=api.newObject('wall','布景')
const actor=api.newObject('actor','演员'), mount=api.newObject('mount','坐骑')
director.objects=[wall,actor,mount]
director.cameras[0].entityId='foreign'
director.cameras[0].poses={[wall.id]:{...wall,actorPose:{hips:[1,1,1]}},[actor.id]:actor}
director.captures=[{assetId:'foreign'}]
director.timeline={tracks:[{targetId:actor.id}]}
const node={type:'directorStage',data:{previsStage:director,prompt:'foreign',directorChat:'foreign',outputAssetId:'foreign'}}
const set=api.stageSetDraft(current,'room','布景',node)
assert.equal(set.removed,2)
assert.equal(set.scene.cameras[0].id,set.scene.activeId)
assert.notEqual(set.scene.activeId,director.activeId)
assert.deepEqual(Object.keys(set.scene.cameras[0].poses),[set.scene.objects[0].id])
assert.doesNotMatch(JSON.stringify(set),/foreign|演员|坐骑|actorPose|captures|timeline/)
const published=api.publishSet(current,set,'normal')
assert.throws(()=>api.publishSet(published,set,'normal'),/变更/)
assert.throws(()=>api.publishSet(current,{...set,workId:'else'},'normal'),/变更/)
assert.throws(()=>api.copyNode({...published,id:'else'},set.id,'target',{}),/可见/)
assert.throws(()=>api.copyNode(published,set.id,'wrong',{}),/可见/)
const clone=api.copyNode(published,set.id,'target',{x:1,y:2})
assert.equal(clone.data.kind,'seriesStage:'+set.id)
assert.doesNotMatch(JSON.stringify(clone),/foreign|演员|坐骑/)
clone.data.previsStage.objects[0].position[0]=99
assert.equal(set.scene.objects[0].position[0],0)
assert.equal(director.objects[0].position[0],0)

const pos={x:0,y:0,z:0}, to={x:0,y:1,z:1}
const box={id:'box',name:'房子',asset:{kind:'primitive',shape:'box',thumbnail:'file://else'},position:pos,rotation:pos,scale:to}
const raw={version:1,objects:[box,
 {...box,id:'a',asset:{kind:'primitive',shape:'riggedPerson'}},
 {...box,id:'b',asset:{kind:'model',path:'assets/local.glb'}},
 {...box,id:'c',asset:{kind:'model',url:'https://else'}},
 {...box,id:'d',asset:{kind:'model',model:{},itemType:'动物'}},
 {...box,id:'e'}],
 objectGroups:[{id:'group',name:'房间',objectIds:['box','a','b','e']}],
 cameras:[{id:'cam',name:'入口',frame:{position:pos,target:to,focalLength:45},track:{objectId:'a'},shots:[{note:'台词'}]}],
 view:{position:pos,target:to},life:{tracks:[{objectId:'e'}]},timeline:{},weather:{condition:'rain'}}
const white=api.stageSetDraft(published,'room','白模',{type:'trumanMap',data:{}},raw)
assert.equal(white.removed,5)
assert.equal(white.version,2)
assert.equal(white.scene.weather.condition,'rain')
assert.deepEqual(white.scene.objectGroups[0].objectIds,[white.scene.objects[0].id])
assert.doesNotMatch(JSON.stringify(white),/台词|else|local|riggedPerson|timeline|life|track/)
assert.throws(()=>api.trumanSnapshot(null),/不完整/)
const next=api.publishSet(published,white,'normal')
assert.equal(next.stages.sets.length,2)
assert.throws(()=>api.copyNode(next,set.id,'target',{}),/可见/)
const whiteNode=api.copyNode(next,white.id,'target',{x:10,y:10})
let saved=null, writes=0
globalThis.fetch=async (url,opts)=>{
  assert.ok(url.includes(whiteNode.id))
  if(opts.method==='PUT'){
    assert.equal(opts.headers['If-Match'],'"empty"')
    saved=JSON.parse(opts.body);writes++
    return new Response(null,{status:200})
  }
  return Response.json(saved,{headers:{etag:'"empty"'}})
}
await api.installWhiteScene('target',whiteNode,white)
assert.notEqual(saved.objects[0].id,white.scene.objects[0].id)
await assert.rejects(()=>api.installWhiteScene('target',whiteNode,white),/停止写入/)
assert.equal(writes,1)
console.log('场景时间、空间、定稿、3D 导演台和白模片场独立副本测试通过。')
