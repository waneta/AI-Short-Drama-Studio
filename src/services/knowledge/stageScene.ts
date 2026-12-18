import type { CanvasNode } from '@/types/canvas'
import type { AspectRatio } from '@/types/project'
import { isPerformer, models, type Placement, type PrevisStage, type StageView, type Vector } from '@/types/previs'
import { sceneFiles } from '../../../packages/previs-editor/storage'
import { copy, newId } from './state'
import { stageAt, stagePlace, withStagePlace } from './stages'
import type { Work } from './types'

type Dict = Record<string, unknown>
type Point = {x:number; y:number; z:number}
type WhiteScene = {
  version: 1
  objects: (Dict & {id:string; name:string; asset:Dict; position:Point; rotation:Point; scale:Point})[]
  cameras: {id:string; name:string; frame:{position:Point; target:Point; focalLength:number; roll?:number}; enabled?:boolean}[]
  objectGroups?: {id:string; name:string; objectIds:string[]}[]
  view: {position:Point; target:Point; fov?:number}
  gridVisible: boolean
  life?: {groups?: {visual?:{objectId?:string}}[]; tracks?: {objectId?:string}[]}
} & Dict

type Snapshot = {kind:'directorStage'; scene:PrevisStage} | {kind:'trumanMap'; scene:WhiteScene}
export type StageSet = Snapshot & {
  workId:string
  id:string
  entityId:string
  name:string
  version:number
  aspectRatio?:AspectRatio
  removed:number
  createdAt:number
}

function invalid(): never { throw Error('片场数据不完整，请在原片场检查并保存后重试。') }
function vector(v:Vector):Vector {
  if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) invalid()
  return [...v]
}
function pose(p:Placement):Placement {
  if (!Number.isFinite(p.yaw)) invalid()
  return {position:vector(p.position), yaw:p.yaw, pitch:p.pitch, roll:p.roll, size:p.size && vector(p.size)}
}
function view(v:StageView):StageView {
  if (!v || !Number.isFinite(v.fov)) invalid()
  return {eye:vector(v.eye),target:vector(v.target),fov:v.fov}
}

/** Re-key internal references, leave actor motion and source asset ids in the episode. */
export function directorSnapshot(source?:PrevisStage):PrevisStage {
  if (!source || !Array.isArray(source.objects) || !Array.isArray(source.cameras) || !source.cameras.length) invalid()
  const ids = new Map<string,string>()
  const objects = source.objects.filter(o => Object.hasOwn(models,o.kind) && !isPerformer(o.kind)).map(o => {
    const id = newId()
    if (!o.id || ids.has(o.id)) invalid()
    ids.set(o.id,id)
    return {id,kind:o.kind,name:o.name,color:o.color,...pose(o),size:vector(o.size)}
  })
  const cameras = source.cameras.map(c => {
    const poses: Record<string,Placement> = {}
    for (const [key,place] of Object.entries(c.poses || {})) {
      const id = ids.get(key)
      if (id) poses[id] = pose(place)
    }
    return {id:newId(),name:c.name,view:view(c.view),ratio:c.ratio,role:'scene' as const,entityId:'',poses}
  })
  const env = source.environment
  const selected = source.cameras.findIndex(c => c.id === source.activeId)
  return copy({objects,cameras,activeId:cameras[Math.max(0,selected)].id,overview:view(source.overview),
    environment:env && {sky:env.sky,ground:env.ground,grid:env.grid,light:env.light}})
}

function point(p:Point): Point {
  if (!p || ![p.x,p.y,p.z].every(Number.isFinite)) invalid()
  return {x:p.x,y:p.y,z:p.z}
}
function pick(data:Dict, names:string):Dict {
  return Object.fromEntries(names.split(' ').filter(key=>Object.hasOwn(data,key)).map(key=>[key,data[key]]))
}

/** The editor persists a SceneDocument separately from its canvas node. Keep only
 * embedded geometry, static camera framing, weather, terrain and lighting. */
export function trumanSnapshot(raw:unknown):WhiteScene {
  const src = raw as WhiteScene
  if (!src || src.version !== 1 || !src.view || !Array.isArray(src.objects) ||
      (src.cameras && !Array.isArray(src.cameras))) invalid()
  const actors = new Set([...(src.life?.tracks || []).map(t=>t.objectId),...(src.life?.groups || []).map(g=>g.visual?.objectId)])
  const ids = new Map<string,string>()
  const objects = src.objects.flatMap(o=>{
    const a = o.asset
    if (!a || !o.id || ids.has(o.id)) invalid()
    if (actors.has(o.id) || /person$/i.test(String(a.shape)) || ['人物','动物'].includes(String(a.itemType)) ||
        a.path || a.url || a.provider || a.kiln ||
        !(a.kind === 'primitive' && a.shape || a.kind === 'model' && (a.model || a.recipe || a.blueprint))) return []
    const id = newId()
    ids.set(o.id,id)
    const asset = pick(a,'id name category theme state itemType variantOf recipe blueprint kind shape normalize contentTransform model')
    return [{id,name:o.name,asset,position:point(o.position),rotation:point(o.rotation),scale:point(o.scale),
      ...pick(o,'color visible height gravityEnabled navigation')}]
  })
  const objectGroups = (src.objectGroups || []).flatMap(g=>{
    const objectIds = g.objectIds.flatMap(id => ids.get(id) || [])
    return objectIds.length ? [{id:newId(),name:g.name,objectIds}] : []
  })
  const cameras = (src.cameras || []).map(c=>{
    const f=c.frame
    if (!f || !Number.isFinite(f.focalLength)) invalid()
    return {id:newId(),name:c.name,enabled:c.enabled,frame:{
      position:point(f.position),target:point(f.target),focalLength:f.focalLength,roll:f.roll
    }}
  })
  const snapshot:WhiteScene = {version:1,objects,objectGroups,cameras,gridVisible:!!src.gridVisible,
    view:{position:point(src.view.position),target:point(src.view.target),fov:src.view.fov},
    ...pick(src,'display film atmosphere terrain time weather')}
  return copy(snapshot)
}

export function stageSetDraft(work:Work, entityId:string, name:string, node:CanvasNode, raw?:unknown):StageSet {
  const snapshot:Snapshot = node.type === 'directorStage'
    ? {kind:'directorStage',scene:directorSnapshot(node.data.previsStage)}
    : node.type === 'trumanMap' ? {kind:'trumanMap',scene:trumanSnapshot(raw)} : invalid()
  if (new Blob([JSON.stringify(snapshot.scene)]).size > 32*1024*1024) throw Error('片场超过 32 MB，请简化地形或模型。')
  if (!name.trim()) throw Error('请填写片场名。')
  const original = node.type === 'directorStage' ? node.data.previsStage! : raw as WhiteScene
  return {...snapshot,id:newId(),workId:work.id,entityId,name:name.trim(),
    createdAt:Date.now(),aspectRatio:node.data.aspectRatio,
    version:1+Math.max(0,...(work.stages?.sets || []).filter(s=>s.entityId===entityId).map(s=>s.version)),
    removed:original.objects.length-snapshot.scene.objects.length}
}

export function publishSet(work:Work, set:StageSet, stateId:string):Work {
  const p = copy(stagePlace(work,set.entityId))
  const state = p.states.find(s=>s.id===stateId)
  const sets = work.stages?.sets || []
  if (!state || set.workId!==work.id || sets.some(s=>s.id===set.id || (s.entityId===set.entityId && s.version>=set.version))) {
    throw Error('地点、状态或版本已变更，请重新预览。')
  }
  state.setId = set.id
  return withStagePlace({...work,stages:{places:work.stages?.places || [],sets:[...sets,set]}},p)
}

export function copyNode(work:Work, setId:string, projectId:string, position:CanvasNode['position']):CanvasNode {
  const set = work.stages?.sets.find(s=>s.id===setId)
  const episode = work.episodes.find(e=>e.projectId && e.projectId===projectId)
  if (!set || set.workId!==work.id || !episode || stageAt(work,set.entityId,episode)?.setId!==set.id) {
    throw Error('请先在目标集可见的场景状态中选用该版本。')
  }
  return {id:set.kind+'_'+newId(),type:set.kind,position,status:'idle',data:{
    kind:'seriesStage:'+set.id,label:set.name+' V'+set.version,aspectRatio:set.aspectRatio,
    ...(set.kind==='directorStage' ? {previsStage:directorSnapshot(set.scene)} : {})
  }}
}

export async function installWhiteScene(projectId:string, node:CanvasNode, set:StageSet) {
  if (node.type!=='trumanMap' || set.kind!=='trumanMap' || node.data.kind!=='seriesStage:'+set.id) invalid()
  const files = sceneFiles(projectId,node.id)
  if (await files.read('scene.json') !== null) throw Error('新节点已有布景，已停止写入。')
  // Same handle sends the ETag read above. Concurrent editor changes must win.
  await files.write('scene.json',trumanSnapshot(set.scene))
}
