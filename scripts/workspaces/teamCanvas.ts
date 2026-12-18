import {constants} from 'node:fs'
import {lstat,open} from 'node:fs/promises'
import type {Stats} from 'node:fs'
import {createHash} from 'node:crypto'
import type {Asset} from '../../src/types'
import type {Episode,Work} from '../../src/services/knowledge/types'
import type {DiskProject} from '../../src/services/storage/workspaceProtocol'
import type {TeamCanvas,TeamCanvasAsset,TeamCanvasNode} from '../../src/services/knowledge/teamCanvasTypes'
import {digest,validId} from './files'
import {conflict} from './knowledgeDomain'
import {planNeedsReview} from '../../src/services/knowledge/revisions'
import type {PgClient} from './knowledgePg'
import type {SourceInfo} from '../../src/services/knowledge/types'
import type {Resource,ContentAction} from './workspaceAuthorization'
import type {WorkspaceStore} from './store'

export const teamCanvasActions={
  canvasList:'read',canvasRead:'read',canvasSources:'publish',canvasSource:'publish',
  canvasShare:'publish',canvasWithdraw:'publish',canvasEdit:'edit',canvasAsset:'download',
} as const satisfies Record<string,ContentAction>
export type CanvasOperation=keyof typeof teamCanvasActions

const canvasSchema=`
  CREATE TABLE IF NOT EXISTS mesa_team_canvas(
    space text NOT NULL REFERENCES mesa_access_workspace(space), work text NOT NULL,
    branch text NOT NULL, edition int NOT NULL, project text NOT NULL, episode text NOT NULL,
    revision int NOT NULL, active boolean NOT NULL, content jsonb NOT NULL,
    PRIMARY KEY(space,work,branch,edition,project)
  );
`
export async function ensureTeamCanvasSchema(db:PgClient){
  const found=(await db.query("SELECT to_regclass('mesa_team_canvas') AS id")).rows[0].id
  if(found)return
  await db.query("SELECT pg_advisory_xact_lock(hashtext('mesa-team-canvas-schema'))")
  await db.query(canvasSchema)
}

type ReleasedAsset=TeamCanvasAsset&{sha256:string}
type CanvasContent=Pick<TeamCanvas,'nodes'|'edges'>&{assets:ReleasedAsset[]}
type SavedCanvas={project:string;episode:string;revision:number;active:boolean;content:CanvasContent}
const fileStamp=(info:Stats)=>[info.dev,info.ino,info.size,info.ctimeMs,info.mtimeMs].join(':')
const denied=()=>Object.assign(Error('访问范围不可用。'),{status:403})
const coord=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value)&&Math.abs(value)<=10_000_000
function id(value:unknown){
  try{validId(value)}catch{throw denied()}
  return value
}
function cleanLabel(value:unknown,fallback:string){
  if(typeof value!=='string')return fallback
  return value.replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,300)||fallback
}
function assetName(meta:Asset){
  return cleanLabel(meta.filename,meta.id).replace(/[\\/]/g,'-').slice(0,160)
}
function publicAsset(meta:Asset):TeamCanvasAsset {
  return {id:meta.id,name:assetName(meta),kind:meta.kind,bytes:meta.size}
}
function publicNodes(project:DiskProject){
  const rows:TeamCanvasNode[]=[]
  for(const node of project.canvas?.nodes||[]){
    if(!coord(node.position?.x)||!coord(node.position?.y))continue
    id(node.id)
    rows.push({id:node.id,label:cleanLabel(node.data?.label,node.type),type:cleanLabel(node.type,'node'),
      x:node.position.x,y:node.position.y})
  }
  if(new Set(rows.map(row=>row.id)).size!==rows.length)throw denied()
  return rows
}
function allowedEpisodes(work:Work,info:SourceInfo|null,resource:Resource,owned:Set<string>){
  return work.episodes.filter(episode=>episode.branch===resource.branch&&owned.has(episode.projectId)&&
    (!info||!planNeedsReview(episode,info))&&(!episode.sourceVersion||episode.sourceVersion===resource.edition)&&
    (!episode.plan?.sourceVersion||episode.plan.sourceVersion===resource.edition))
}
const tuple=(space:string,resource:Resource)=>[space,resource.work,resource.branch,resource.edition]

async function source(store:WorkspaceStore,episode:Episode){
  const {projectId}=episode
  const project=await store.project(projectId)
  if(!project?.canvas||project.id!==projectId||!project.folderPath)throw denied()
  const nodes=publicNodes(project)
  const assets=(await store.manifest(project.folderPath)).filter(meta=>meta.projectId===project.id&&!meta.library&&
    ['image','video','audio'].includes(meta.kind)&&Number.isSafeInteger(meta.size)&&meta.size>0)
  const edges=project.canvas.edges||[]
  const available:Asset[]=[],stamps=new Map<string,string>()
  for(const meta of assets){
    const item=publicAsset(meta)
    try{
      const info=await lstat(await projectAsset(store,project.id,item))
      if(!info.isFile()||info.size!==item.bytes)continue
      if(stamps.has(item.id))throw denied()
      stamps.set(item.id,fileStamp(info))
      available.push(meta)
    }catch(error){
      const issue=error as NodeJS.ErrnoException&{status?:number}
      if(issue.code==='ENOENT'||issue.status===403&&!stamps.has(item.id))continue
      throw error
    }
  }
  const sourceTag=digest([project.storageRevision||0,nodes,edges.map(({source,target})=>[source,target]),
    available.map(row=>[publicAsset(row),stamps.get(row.id)])])
  return {nodes,assets:available,edges,sourceTag,stamps}
}

async function projectAsset(store:WorkspaceStore,projectId:string,asset:TeamCanvasAsset){
  const file=await store.assetFile(asset.id,false,projectId)
  if(!file||file.meta.projectId!==projectId||file.meta.library||file.meta.kind!==asset.kind||
    file.size!==asset.bytes||file.meta.size!==asset.bytes)throw denied()
  return file.file
}

async function checkedFile(file:string,bytes:number,stamp?:string){
  let handle:Awaited<ReturnType<typeof open>>|undefined
  try{
    handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    const before=await handle.stat()
    if(!before.isFile()||before.size!==bytes)throw denied()
    if(stamp&&fileStamp(before)!==stamp)conflict('素材已更新，请重新预览。')
    const sha=createHash('sha256')
    for await(const chunk of handle.createReadStream({start:0,autoClose:false}))sha.update(chunk)
    const after=await handle.stat()
    if(after.size!==before.size||after.ctimeMs!==before.ctimeMs||after.mtimeMs!==before.mtimeMs)throw denied()
    return {handle,sha256:sha.digest('hex')}
  }catch(error){
    await handle?.close().catch(()=>{})
    if((error as NodeJS.ErrnoException).code)throw denied()
    throw error
  }
}

// Asset descriptors live inside the service. HTTP serves the verified file via
// the same handle, so atomic replacement of a workspace asset cannot swap bytes.
export class TeamCanvasDownload {
  constructor(readonly asset:ReleasedAsset,private readonly file:string){}
  async open(){
    const result=await checkedFile(this.file,this.asset.bytes)
    if(result.sha256===this.asset.sha256)return result.handle
    await result.handle.close()
    throw denied()
  }
}
function canvasSummary(board:SavedCanvas,episode:Episode){
  return {project:board.project,episode:board.episode,title:episode.title,revision:board.revision}
}
function selection(value:unknown,max:number){
  if(!Array.isArray(value)||value.length>max||new Set(value).size!==value.length)throw denied()
  return value.map(id)
}
function sameBoard(board:SavedCanvas|undefined,episode:Episode){
  return board?.episode===episode.id
}
export async function teamCanvasRequest(db:PgClient,space:string,resource:Resource,op:CanvasOperation,
  work:Work,info:SourceInfo|null,input:any,store:WorkspaceStore){
  if(resource.purpose!=='scene')throw denied()
  await ensureTeamCanvasSchema(db)
  const key=tuple(space,resource)
  const owners=(await db.query('SELECT project FROM mesa_owner WHERE space=$1 AND work=$2',[space,work.id])).rows
  const episodes=allowedEpisodes(work,info,resource,new Set(owners.map(row=>row.project)))
  const params=[...key,episodes.map(row=>row.projectId)]
  if(op==='canvasList'||op==='canvasSources'){
    const {rows}=await db.query(`SELECT project,episode,revision,active FROM mesa_team_canvas
      WHERE (space,work,branch,edition)=($1,$2,$3,$4) AND project=ANY($5::text[])`,params)
    const byProject=new Map<string,SavedCanvas>(rows.map(row=>[row.project,row]))
    return episodes.flatMap(episode=>{
      const row=byProject.get(episode.projectId)
      if(op==='canvasList')return row?.active&&sameBoard(row,episode)?[canvasSummary(row,episode)]:[]
      return [{project:episode.projectId,episode:episode.id,title:episode.title,
        revision:row?.revision||0,active:!!row?.active&&sameBoard(row,episode)}]
    })
  }
  const project=id(input.project),episode=episodes.find(row=>row.projectId===project)
  if(!episode)throw denied()
  const boardKey=[...key,project]
  const board:SavedCanvas|undefined=(await db.query(`SELECT project,episode,revision,active,content FROM mesa_team_canvas
    WHERE (space,work,branch,edition,project)=($1,$2,$3,$4,$5)`,boardKey)).rows[0]
  if(op==='canvasSource'){
    const preview=await source(store,episode)
    return {project,episode:episode.id,title:episode.title,revision:board?.revision||0,
      active:!!board?.active&&sameBoard(board,episode),nodes:preview.nodes,assets:preview.assets.map(publicAsset),sourceTag:preview.sourceTag}
  }
  if(op==='canvasShare'){
    if(input.revision!==(board?.revision||0))conflict('共享画布已更新，请重新核对。')
    const nodesSelected=new Set(selection(input.nodes,200)),assetsSelected=new Set(selection(input.assets,100))
    if(!nodesSelected.size&&!assetsSelected.size)throw denied()
    const preview=await source(store,episode)
    if(input.sourceTag!==preview.sourceTag)conflict('项目画布或素材已更新，请重新预览。')
    const nodes=preview.nodes.filter(row=>nodesSelected.has(row.id))
    const assets=preview.assets.filter(row=>assetsSelected.has(row.id))
    if(nodes.length!==nodesSelected.size||assets.length!==assetsSelected.size||new Set(assets.map(row=>row.id)).size!==assets.length)throw denied()
    const content:CanvasContent={nodes,edges:preview.edges.filter(row=>nodesSelected.has(row.source)&&nodesSelected.has(row.target))
      .map(({source,target})=>({source,target})),assets:[]}
    for(const row of assets){
      const item=publicAsset(row)
      const {handle,sha256}=await checkedFile(await projectAsset(store,project,item),item.bytes,preview.stamps.get(item.id))
      await handle.close()
      content.assets.push({...item,sha256})
    }
    const {rows}=await db.query(`INSERT INTO mesa_team_canvas(space,work,branch,edition,project,episode,revision,active,content)
      VALUES($1,$2,$3,$4,$5,$6,1,true,$7::jsonb) ON CONFLICT(space,work,branch,edition,project) DO UPDATE
      SET episode=excluded.episode,revision=mesa_team_canvas.revision+1,active=true,content=excluded.content RETURNING revision`,
      [...boardKey,episode.id,JSON.stringify(content)])
    return {revision:rows[0].revision}
  }
  if(!board?.active||!sameBoard(board,episode))throw denied()
  if(op==='canvasRead'){
    const {nodes,edges,assets}=board.content
    const visible:TeamCanvas={...canvasSummary(board,episode),nodes,edges,assets:assets.map(({sha256:_,...row})=>row)}
    return visible
  }
  if(board.revision!==input.revision)conflict('共享画布已更新，请重新打开。')
  if(op==='canvasAsset'){
    const item=board.content.assets.find(row=>row.id===input.asset)
    if(!item)throw denied()
    return new TeamCanvasDownload(item,await projectAsset(store,project,item))
  }
  if(op==='canvasWithdraw'){
    await db.query(`UPDATE mesa_team_canvas SET active=false,revision=revision+1
      WHERE (space,work,branch,edition,project)=($1,$2,$3,$4,$5)`,boardKey)
    return {ok:true}
  }
  const node=board.content.nodes.find(row=>row.id===input.node)
  if(!node||typeof input.label!=='string'||!input.label.trim()||input.label.trim().length>300||
    /[\x00-\x1f\x7f]/.test(input.label)||!coord(input.x)||!coord(input.y))throw denied()
  Object.assign(node,{label:input.label.trim(),x:input.x,y:input.y})
  const {rows}=await db.query(`UPDATE mesa_team_canvas SET content=$6::jsonb,revision=revision+1
    WHERE (space,work,branch,edition,project)=($1,$2,$3,$4,$5) RETURNING revision`,[...boardKey,JSON.stringify(board.content)])
  return {revision:rows[0].revision}
}
