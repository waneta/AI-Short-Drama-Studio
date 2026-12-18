import type { Project, Shot } from '@/types'
import type { Entity, Episode, SeriesAsset, SourceInfo, Work } from './types'
import { applySeriesAsset, assetLabel, eligibleShots, scenesPin } from './assets'
import { inPeriod, lookAt, phase, releaseProblem, suggestedRelease } from './design'
import { stageAt } from './stages'
import { copy, availableAt, eventAvailable } from './state'
import { currentFacts, insideEpisode, planNeedsReview } from './revisions'
import { nodeCursor } from './context'
import {decisionValues,visualField} from './productionState'

type Kind = '角色'|'地点'|'道具'
type Mode = 'look'|'scene'|'extra'
export type MatchStatus = 'ready'|'missing'|'review'|'protected'|'done'|'planned'
export interface MatchRow {
  id:string
  kind:Kind
  name:string
  targetId:string
  entityId?:string
  shotId?:string
  shotTitle?:string
  label?:string
  releaseId?:string
  libraryId?:string
  status:MatchStatus
  reason:string
}
export interface MatchPlan {
  workId:string
  revision:number
  sourceVersion?:number
  episodeId:string
  projectId:string
  rows:MatchRow[]
  inputs:Record<string,string>
}

const modeFor:Record<Kind,Mode> = {角色:'look',地点:'scene',道具:'extra'}
const exact = (s:string)=>s.trim().normalize('NFKC').toLowerCase()
const consumers = ['shotBoard','shotImage','shotFrames','shotVideo']

function protectedReason(project:Project,shot:Shot,row:MatchRow,a:SeriesAsset) {
  const nodes=(project.canvas?.nodes || []).filter(n=>n.data.shotId===shot.id)
  const keys=consumers.map(c=>c+':'+shot.id)
  const histories=keys.map(k=>project.resourceHistories?.[k])
  if (nodes.some(n=>n.data.videoTaskId || n.status==='pending' || n.status==='running') ||
      histories.some(h=>h?.attempts.some(t=>t.status==='pending')) || shot.videoTaskId) return '镜头正在生成'
  if (project.finalVideoAssetId || nodes.some(n=>n.data.outputAssetId) || histories.some(h=>h?.adoptedVersionId) ||
      (shot.status && shot.status!=='draft') || shot.imageAssetId || shot.videoAssetId || shot.boardAssetId ||
      shot.firstFrameAssetId || shot.lastFrameAssetId) return '已有成片或镜头结果'
  const id=row.targetId
  const source=({角色:'subject',地点:'scene',道具:'prop'})[row.kind]+':'+id+'#output'
  if(keys.some(k=>project.resourcePins?.[k]?.[source])) return '已有固定参考'
  if(row.kind==='角色' && shot.subjectLooks?.[id]) return '已有固定造型'
  if(row.kind==='地点' && scenesPin(project,shot).length) return '已有固定场景'
  if(row.kind==='道具' && project.props?.find(p=>p.id===id)?.designSheetAssetId) return '已指定本集道具图'
  if(shot.omittedRefAssetIds?.includes(a.libraryId)) return '本镜已明确排除此图'
  return ''
}

function alreadyUsed(p:Project,shot:Shot,row:MatchRow,a:SeriesAsset) {
  if (row.kind==='角色') return shot.subjectLooks?.[row.targetId]?.assetId===a.libraryId
  if (row.kind==='地点') {
    const pins=scenesPin(p,shot)
    return pins.length===consumers.length && pins.every(pin=>pin?.assetId===a.libraryId)
  }
  return shot.referenceAssetIds?.includes(a.libraryId) || p.props?.find(t=>t.id===row.targetId)?.designSheetAssetId===a.libraryId
}

// When planning many episodes, inspect only referenced events and people.
// Keep the same chapter, reveal and viewer checks as resolveState.
function needIndex(w:Work){
  const people=new Map(w.entities.map(e=>[e.id,e]))
  const events=new Map(w.events.map(e=>[e.id,e]))
  return (ep:Episode)=>{
    const allowed=(id:string)=>{
      const e=people.get(id)
      return !!e&&availableAt(e,ep)
    }
    const visibleEvent=(id:string)=>{
      const e=events.get(id)
      return e&&eventAvailable(e,ep,allowed)?e:undefined
    }
    const needed=new Set<string>()
    let skipped=0
    for(const id of new Set(ep.eventIds)){
      const e=visibleEvent(id)
      if(!e||!insideEpisode(e.source,ep)){skipped++;continue}
      for(const person of e.entityIds)needed.add(person)
    }
    for(const location of w.stages?.places || []) if(location.episodeIds.includes(ep.id)) needed.add(location.entityId)
    return {allowed,needed,skipped,visibleEvent}
  }
}

type Problem = {status:'missing'|'review'; reason:string}
type Choice = {release:SeriesAsset;choices:SeriesAsset[]; descriptor:string} | (Problem & {descriptor:string})

/** The same period and conflict rules are used for the season report and for the
 * shot preview. Never silently fill a new, empty design with an unrelated image. */
function chooseReference(w:Work,e:Entity,ep:Episode):Choice {
  const looks=(w.designs?.looks || []).filter(l=>l.entityId===e.id && inPeriod(l,ep))
  const look=lookAt(w,e.id,ep)
  const state=e.kind==='地点'?stageAt(w,e.id,ep):undefined
  const rules=decisionValues(w,e.id,ep).filter(d=>visualField(d.field))
  const descriptor=rules.length?rules.map(d=>d.field+'＝'+d.text).join('、'):look?.title || state?.name || ''
  const flag=(status:Problem['status'],reason:string)=>({status,reason,descriptor})
  if(looks.length && (!look || looks.filter(l=>l.preferred).length>1)) return flag('review','多个造型同时适用，先确认默认造型')
  const choices=w.assets.filter(r=>r.entityId===e.id && r.parts.some(t=>t.kind==='image'))
  if(!choices.length) return flag('missing','待发布图片定稿')
  if(look && !look.release) return flag('missing','当前造型尚未关联定稿')
  if(state && !state.assetId) return flag('missing','当前场景状态尚未关联定稿')
  // Action/effect references may be filed under their owner. That alone is
  // insufficient evidence for using them as the owner's default portrait.
  const explicit=look?.release || state?.assetId
  const candidates=choices.filter(r=>!releaseProblem(w,r,ep) && (explicit ||
    !w.designs?.skills.some(l=>l.actionAsset===r.id || l.effectAsset===r.id)))
  const a=explicit?suggestedRelease(w,e.id,ep):candidates.length===1?candidates[0]:undefined
  if(!a&&rules.length&&(!candidates.length||explicit))
    return flag('review','请按制作决定核对定稿 · '+descriptor)
  if(!a)return flag('review',candidates.length>1?'多个定稿可用，先指定当前版本':'未找到符合用途和时期的定稿，请检查当前状态')
  if(!a.parts.some(t=>t.kind==='image' && t.libraryId===a.libraryId)) return flag('review','请指定图片作为主定稿')
  return {release:a,choices,descriptor}
}

type NeedKind=Kind|'动作'|'特效'|'音效'|'剧情'
export interface Need {
  id:string; name:string; kind:NeedKind; status:Problem['status']|'available'; detail:string
  episodes:Episode[]
}

/** Author-facing planning, including episodes without projects. A stale or hidden
 * event gets a generic review reminder rather than exposing the names it contains. */
export function seriesNeeds(work:Work,info:SourceInfo|null,season='',arc='') {
  const w=currentFacts(work,info)
  const entities=new Map(w.entities.map(e=>[e.id,e]))
  const assets=new Map(w.assets.map(a=>[a.id,a]))
  const groups=new Map<string,Need>()
  const episodes=w.episodes.filter(e=>(!season||e.plan?.season===season)&&(!arc||e.plan?.arc===arc))
    .sort((a,b)=>a.order-b.order)
  const noData:Episode[]=[]
  const episodeNeeds=needIndex(w)
  for(const ep of episodes){
    let any=false
    const add=(source:string,name:string,kind:NeedKind,status:Need['status'],detail:string,release?:string)=>{
      any=true
      const id=JSON.stringify([source,kind,name,status,detail,release])
      if(!groups.has(id))groups.set(id,{id,name,kind,status,detail,episodes:[]})
      const list=groups.get(id)!.episodes
      if(list.at(-1)!==ep)list.push(ep)
    }
    if(planNeedsReview(ep,info)){
      add('', '原著发生变动','剧情','review','核对分集范围并重新保存')
      continue
    }
    const {allowed,needed,skipped,visibleEvent}=episodeNeeds(ep)
    if(skipped || [...needed].some(id=>!allowed(id)))add('','本集资料需核对','剧情','review','有事件或地点未确认、已失效或超出当前范围')
    for(const id of needed) {
      const e=entities.get(id)
      if(!e || !allowed(id) || !Object.hasOwn(modeFor,e.kind))continue
      const result=chooseReference(w,e,ep)
      const title=[e.name,result.descriptor].filter(Boolean).join(' · ')
      if('release' in result)add(id,title,e.kind as Kind,'available',assetLabel(result.release),result.release.id)
      else add(id,title,e.kind as Kind,result.status,result.reason)
    }
    // Count each skill level once per episode even if performed multiple times.
    for(const cast of w.designs?.casts || []) {
      if(!phase(w,cast,ep))continue
      const level=w.designs?.skills.find(l=>l.id===cast.levelId)
      if(!level||!allowed(level.owner)||!allowed(level.skill)||!inPeriod(level,ep)||
        (level.eventId&&!visibleEvent(level.eventId))){
        add('','本集施展需核对','剧情','review','请检查招式的习得时刻、等级和施展范围')
        continue
      }
      const label=[entities.get(level.owner)?.name,entities.get(level.skill)?.name,level.name].filter(Boolean).join(' · ')
      for(const [kind,id] of [['动作',level.actionAsset],['特效',level.effectAsset],['音效',level.audioAsset]] as const) {
        const a=assets.get(id)
        if(!id)add(level.id,label,kind,'missing','尚未指定'+kind+'参考')
        else if(!a || (a.entityId && a.entityId!==level.owner && a.entityId!==level.skill) ||
          !a.parts.some(p=>kind==='音效'?p.kind==='audio':p.kind!=='audio') || releaseProblem(w,a,ep))
          add(level.id,label,kind,'review','请核对'+kind+'参考的版本和适用时期')
        else add(level.id,label,kind,'available',assetLabel(a),a.id)
      }
    }
    if(!any)noData.push(ep)
  }
  const order={review:1,missing:0,available:2}
  const rows=[...groups.values()].sort((a,b)=>order[a.status]-order[b.status] || a.episodes[0].order-b.episodes[0].order)
  return {rows,episodes,noData}
}

/** Only exact, explicit shot bindings are writable. Narrative mentions and event
 * participants may be off screen, so those remain checklist entries. */
export function matchEpisode(work:Work,info:SourceInfo|null,episodeId:string,p:Project):MatchPlan {
  const w=currentFacts(work,info)
  const candidate=w.episodes.find(e=>e.id===episodeId)
  if(!candidate || !candidate.projectId || candidate.projectId!==p.id || w.episodes.filter(e=>e.projectId===p.id).length!==1) {
    throw Error('请先把本集关联到唯一的画布项目。')
  }
  const ep=candidate
  const rows:MatchRow[]=[], inputs:Record<string,string>=Object.create(null)
  const {allowed,needed}=needIndex(w)(ep)
  const entities=w.entities.filter(e=>!e.inferred && !e.rejected && Object.hasOwn(modeFor,e.kind))
  const preflight=new Map<string,Map<string,ReturnType<typeof eligibleShots>[number]>>()
  const bindings=w.bindings[p.id] || {}
  const stale=planNeedsReview(ep,info)

  function append(kind:Kind,name:string,targetId:string,shot?:Shot,existing?:Entity,invalid?:string) {
    const id=JSON.stringify([kind,shot?.id,targetId])
    const row:MatchRow={id,kind,name,targetId,shotId:shot?.id,shotTitle:shot && ('第 '+(shot.index+1)+' 镜 · '+(shot.title || '未命名')),status:'review',reason:''}
    rows.push(row)
    const stop=(status:MatchStatus,reason:string)=>{row.status=status;row.reason=reason}
    if (invalid) return stop('review',invalid)
    const matches=existing?[existing]:entities.filter(e=>e.kind===kind && [e.name,...e.aliases].some(n=>n && exact(n)===exact(name)))
    if(matches.length!==1) return matches.length ? stop('review','同名或别名对应多个档案') : stop('missing','未找到同名的已确认档案')
    const e=matches[0]
    row.entityId=e.id
    needed.delete(e.id)
    if(stale) return stop('review','分集规划来自旧版原著，请重新核对')
    if(!allowed(e.id)) return stop('review','本集尚不可见，核对剧情时刻和原著范围')
    const result=chooseReference(w,e,ep)
    if(!('release' in result))return stop(result.status,result.reason)
    const {release:a,choices}=result
    row.libraryId=a.libraryId;row.releaseId=a.id;row.label=assetLabel(a)
    if(!shot) return stop('planned','本集需要，尚未绑定分镜')
    if(alreadyUsed(p,shot,row,a)) return stop('done','已使用这份定稿')
    const reason=protectedReason(p,shot,row,a)
    if(reason) return stop('protected',reason)
    const shotBindings=(p.canvas?.nodes || []).filter(n=>n.data.shotId===shot.id).map(n=>bindings[n.id]).filter(Boolean)
    for(const binding of shotBindings) {
      if(binding.excluded?.some(key=>['entity:'+e.id,'asset:'+a.id,'stage:'+e.id].includes(key))) return stop('protected','镜头已排除此档案或定稿')
      const shotChoice=chooseReference(w,e,{...ep,...nodeCursor(ep,binding)})
      if(!('release' in shotChoice)||shotChoice.release.id!==a.id) return stop('review','镜头时间与分集适用的定稿不同')
    }
    if(kind==='道具') {
      const other=new Set(choices.flatMap(r=>r.parts.map(t=>t.libraryId)))
      if(shot.referenceAssetIds?.some(id=>other.has(id))) return stop('protected','已有其他道具版本')
    }
    const mode=modeFor[kind]
    const key=JSON.stringify([mode,targetId,a.id])
    if(!preflight.has(key)) preflight.set(key,new Map(eligibleShots(p,mode,targetId,w,a).map(v=>[v.shot.id,v])))
    const match=preflight.get(key)?.get(shot.id)
    if(!match || match.hidden) return stop('review','镜头绑定失效或此时不可用')
    if(match.busy || match.pinned || match.produced) return stop('protected','正在生成、已有产物或已固定')
    stop('ready',kind==='道具'?'添加分镜参考图':kind==='角色'?'固定本镜造型':'固定本镜场景')
  }

  for(const shot of p.shots) {
    inputs[shot.id]=JSON.stringify([shot.id,shot.index,shot.title,shot.sourceKey,shot.subjectIds,shot.sceneId,shot.propIds,shot.referenceAssetIds,shot.visualPrompt,shot.videoPrompt])
    for(const token of new Set(shot.subjectIds || [])) {
      const byId=p.subjects?.find(s=>s.id===token)
      const candidates=byId?[byId]:(p.subjects || []).filter(s=>exact(s.name)===exact(token))
      const sub=candidates[0]
      append('角色',sub?.name || token,sub?.id || token,shot,undefined,candidates.length===1?undefined:'本集角色绑定缺失或不唯一')
    }
    if(shot.sceneId) {
      const scene=p.scenes?.find(s=>s.id===shot.sceneId)
      append('地点',scene?.name || '未找到场景',shot.sceneId,shot,undefined,!scene?'本集场景绑定已失效':undefined)
    }
    for(const id of new Set(shot.propIds || [])) {
      const prop=p.props?.find(s=>s.id===id)
      append('道具',prop?.name || '未找到道具',id,shot,undefined,!prop?'本集道具绑定已失效':undefined)
    }
  }
  for(const e of entities) if(needed.has(e.id) && allowed(e.id)) append(e.kind as Kind,e.name,e.id,undefined,e)
  const counts=new Map<string,number>()
  for(const row of rows) if(row.shotId && row.entityId) {
    const key=JSON.stringify([row.shotId,row.entityId])
    counts.set(key,(counts.get(key) || 0)+1)
  }
  for(const row of rows) if(row.status==='ready' && (counts.get(JSON.stringify([row.shotId,row.entityId])) || 0)>1) {
    row.status='review';row.reason='同镜多个对象对应同一档案'
  }
  return {workId:w.id,revision:w.revision,sourceVersion:info?.version,episodeId,projectId:p.id,rows,inputs}
}

/** Recompute every selected row against live inputs, then publish only changed
 * fields after all asset operations succeed. Existing shot objects stay live. */
export function applyMatches(project:Project,work:Work,info:SourceInfo|null,preview:MatchPlan,selected:string[]) {
  const next=matchEpisode(work,info,preview.episodeId,project)
  const refuse=():never=>{throw Error('资料、分镜或定稿已变化，未应用本批。请重新预览。')}
  if(!selected.length || preview.workId!==next.workId || preview.revision!==next.revision ||
    preview.sourceVersion!==next.sourceVersion || preview.projectId!==next.projectId) refuse()
  const before=new Map(preview.rows.map(r=>[r.id,r])), now=new Map(next.rows.map(r=>[r.id,r]))
  const batches=new Map<string,{row:MatchRow;shots:string[]}>()
  for(const id of new Set(selected)) {
    const row=now.get(id)
    if(!row || row.status!=='ready' || !row.shotId || JSON.stringify(row)!==JSON.stringify(before.get(id)) ||
        preview.inputs[row.shotId]!==next.inputs[row.shotId]) return refuse()
    const key=JSON.stringify([row.kind,row.targetId,row.releaseId])
    if(!batches.has(key)) batches.set(key,{row,shots:[]})
    batches.get(key)!.shots.push(row.shotId)
  }
  const draft={...project,shots:copy(project.shots),resourcePins:copy(project.resourcePins || {})}
  const w=currentFacts(work,info)
  for(const {row,shots} of batches.values()) {
    applySeriesAsset(draft,w,row.releaseId!,{mode:modeFor[row.kind],targetId:row.targetId,shots,libraryId:row.libraryId!})
  }
  const updated=new Map(draft.shots.map(s=>[s.id,s]))
  const original=new Map(project.shots.map(s=>[s.id,s]))
  for(const {row,shots} of batches.values()) {
    if(row.kind==='地点') project.resourcePins=draft.resourcePins
    for(const id of shots) {
      const old=original.get(id)!, source=updated.get(id)!
      if(row.kind==='角色') old.subjectLooks=source.subjectLooks
      if(row.kind==='道具') old.referenceAssetIds=source.referenceAssetIds
    }
  }
  return new Set(selected).size
}
