import type { Asset, Project, Shot, ShotWorldState } from '@/types'
import type { Episode, SourceInfo, Work } from './types'
import { resolveState } from './state'
import {inPeriod} from './productionState'
import {currentFacts,insideEpisode,needsReview,planNeedsReview} from './revisions'

export interface DeliveryIssue {
  episodeId?: string
  title: string
  detail: string
}
export interface HandoffRecord {
  projectId: string
  stamp: string
  confirmedAt: number
  summary: string
  review: string
  finalId?: string
  shotId?: string
  frameId?: string
  soundId?: string
  visualSource?: string
  sourceVersion?: number
  episodeScope: string
  decisionScope?: string
}
export interface Delivery { records: Record<string,HandoffRecord> }

export interface CutEdge {
  id: string
  name: string
  place: string
  environment: string
  positions: string
  standing: [string,string][]
  gaze: [string,string][]
  objects: [string,string][]
  looks: [string,string][]
  dialogue: string
  sound: string
  action: string
  imageId?: string
  videoId?: string
  audioId?: string
}
export interface EpisodeCut {
  projectId: string
  name: string
  stamp: string
  approved: boolean
  script: string
  first?: CutEdge
  last?: CutEdge
  finalId?: string
  finalMissing: boolean
  duration: number
  source: '成片记录'|'剪辑时间线'|'分镜计划'
  count: number
  missingShots: number
  continuity: string[]
  bgmId?: string
}

type Media = Pick<Asset,'id'|'kind'|'projectId'|'generation'> & {duration?:number}
const clean = (s?:string) => s?.trim() || ''
const limit = (s:string,n:number) => s.length<=n?s:s.slice(0,n)+'…'
const joined = (xs:(string|undefined)[]) => xs.filter(Boolean).join('，')
const linked = (pairs:[string,string][]) => pairs.map(([key,value])=>key+' · '+value).join('、')

function edge(p:Project, s:Shot|undefined, state?:ShotWorldState):CutEdge|undefined {
  if(!s)return
  const person=(id:string)=>p.subjects?.find(x=>x.id===id)?.name||id
  const prop=(id:string)=>p.props?.find(x=>x.id===id)?.name||id
  const standing:[string,string][]=Object.entries(state?.positions||{}).map(([id,v])=>[person(id),v])
  const gaze:[string,string][]=Object.entries(state?.gaze||{}).map(([id,v])=>[person(id),person(v)])
  return {
    id:s.id, name:'第 '+(s.index+1)+' 镜 · '+s.title,
    place:p.scenes?.find(x=>x.id===s.sceneId)?.name||'',
    environment:clean(state?.environment),
    standing,gaze,
    positions:joined([linked(standing)||s.blocking,linked(gaze.map(([name,v])=>[name,'看向'+v]))||s.eyeline]),
    objects:Object.entries(state?.propOwners||{}).map(([id,v])=>[prop(id),person(v)]),
    looks:Object.entries(s.subjectLooks||{}).map(([id,v])=>[person(id),v.label]),
    dialogue:clean(s.voiceover),sound:clean(s.audioDescription),action:clean(s.continuity||s.propFocus||s.visualPrompt),
    imageId:s.lastFrameAssetId||s.imageAssetId,videoId:s.videoAssetId,audioId:s.audioAssetId
  }
}

/** Follow the saved render's clip order, not the panel order. A free-form clip
 * without a shot binding must not inherit a different shot's narrative state. */
export function describeCut(p:Project,media?:Media):EpisodeCut {
  const final=media && media.id===p.finalVideoAssetId && media.kind==='video' && media.projectId===p.id?media:undefined
  const composition=final?.generation?.composition
  const timeline=composition?.timeline||p.timeline||[]
  const clips=timeline.filter(row=>row.enabled)
  const byId=new Map(p.shots.map(s=>[s.id,s]))
  const shots=timeline.length?clips.map(c=>byId.get(c.shotId)):[...p.shots].sort((a,b)=>a.index-b.index)
  const start=shots[0],end=shots.at(-1)
  const last=edge(p,end,end?.endState)
  if(last && clips.length){
    const original=composition && final?.generation?.promptReferences?.filter(r=>r.kind!=='audio')[clips.length-1]
    const explicit=clips.at(-1)?.assetId
    if(original){
      last.videoId=original.kind==='video'?original.assetId:undefined
      last.imageId=original.kind==='image'?original.assetId:undefined
    }else if(explicit && explicit!==last.videoId && explicit!==last.imageId){
      last.videoId=last.imageId=undefined
    }
  }
  // Compare consecutive, distinct shots in the actual playback order. A free cut
  // (or two adjacent clips from the same shot) cannot be compared this way.
  const continuity:string[]=[]
  for(let i=1;i<shots.length;i++){
    const before=shots[i-1],after=shots[i]
    if(!before||!after||before.id===after.id)continue
    const changes=compareEdges(edge(p,before,before.endState),edge(p,after,after.startState))
    if(changes.length)continuity.push('第 '+(before.index+1)+' 镜末尾 → 第 '+(after.index+1)+' 镜开头。'+changes.join('。')+'。')
  }
  const duration=final?.duration || (clips.length?clips:shots).reduce((n,c)=>n+Math.max(0,c?.duration||0),0)
  return {
    projectId:p.id, name:p.name, approved:!!p.playApproved,
    stamp:JSON.stringify([p.id,p.updatedAt,(p as Project & {storageRevision?:number}).storageRevision,
      p.finalVideoAssetId,!!final,p.script?.id,p.playApproved,clips.length,end?.id,end?.videoAssetId,end?.imageAssetId,end?.audioAssetId]),
    script:clean(p.script?.content), first:edge(p,start,start?.startState), last, finalId:final?.id,
    finalMissing:!!p.finalVideoAssetId&&!final, duration:Math.round(duration*10)/10,
    source:composition?'成片记录':timeline.length?'剪辑时间线':'分镜计划', count:shots.length,
    missingShots:shots.filter((s,i)=>!clips[i]?.assetId && !s?.videoAssetId&&!s?.imageAssetId).length,
    continuity,bgmId:p.bgmAssetId
  }
}

export function episodeScope(e:Episode) {
  return JSON.stringify([e.projectId,e.branch,e.time,e.reveal,e.fromChapter,e.chapter,e.paragraph,e.eventIds,e.brief,e.plan])
}

// A correction to a later costume or another branch must not invalidate
// unrelated handoffs. Reasons and timestamps never become model input.
export function decisionScope(work:Work,e:Episode) {
  if(!work.decisions?.length)return ''
  const ids=new Set(e.eventIds)
  const used=new Set(work.events.filter(v=>ids.has(v.id)).flatMap(v=>v.entityIds))
  for(const b of Object.values(work.bindings[e.projectId]||{}))
    for(const id of b.entityIds||[])used.add(id)
  const applicable=work.decisions.filter(d=>inPeriod(d,e)&&(!d.entityId||used.has(d.entityId)))
    .map(d=>JSON.stringify([d.entityId,d.field,d.text])).sort()
  return applicable.join('\n')
}

// Evaluate the chapters at the time of handoff, even if someone has since
// acknowledged a newer edition on the episode card.
export function handoffSourceCurrent(e:Episode,record:HandoffRecord,info?:SourceInfo|null,latest=info?.version){
  const version=record.sourceVersion
  if(version===latest)return true
  if(!version||!latest||!info||latest!==info.version||version>latest)return false
  return !planNeedsReview({...e,sourceVersion:version,plan:undefined},info,latest)
}

export function handoffCurrent(e:Episode, cut:EpisodeCut|undefined, record:HandoffRecord|undefined, info:SourceInfo|null,work?:Work) {
  return !!(cut && record && !planNeedsReview(e,info) && cut.projectId===e.projectId && record.projectId===e.projectId &&
    record.stamp===cut.stamp && record.summary===e.handoff && record.episodeScope===episodeScope(e) &&
    handoffSourceCurrent(e,record,info) && (!work||(record.decisionScope||'')===decisionScope(work,e)))
}

export function planFacts(work:Work,e:Episode,info:SourceInfo|null) {
  const {events,entities,values}=resolveState(currentFacts(work,info),e,undefined,true,info?.version)
  const selected=new Set(e.eventIds)
  const relevant=events.filter(x=>selected.has(x.id)&&insideEpisode(x.source,e))
  const people=new Set(relevant.flatMap(x=>x.entityIds))
  const rows=entities.filter(x=>people.has(x.id)).map(x=>{
    const fields=Object.entries(values[x.id]||{}).map(([key,v])=>key+'＝'+v)
    return fields.length?x.name+' · '+fields.join('、'):''
  }).filter(Boolean)
  return {events:relevant.map(x=>x.title),status:rows}
}

export function localHandoff(cut:EpisodeCut):string {
  const s=cut.last
  const rows:string[]=[]
  const write=(label:string,value?:string)=>{if(value?.trim())rows.push(label+' · '+limit(value.trim(),250))}
  if(s){
    write('地点与环境',joined([s.place,s.environment]))
    write('人物',joined([s.positions,linked(s.looks)]))
    write('道具',linked(s.objects))
    write('动作衔接',s.action)
    write('末句',s.dialogue)
    write('声音',s.sound)
  }
  if(!rows.length && cut.script)write('剧本结尾',cut.script.slice(-220))
  return rows.join('\n')
}

export function confirmHandoff(work:Work, e:Episode, cut:EpisodeCut, info:SourceInfo|null, summary:string, review:string, visualSource?:string):Work {
  const ep=work.episodes.find(x=>x.id===e.id)
  if(!ep || !e.projectId || e.projectId!==cut.projectId || episodeScope(ep)!==episodeScope(e))throw Error('分集或关联项目已更新，请刷新后核对。')
  if(planNeedsReview(ep,info))throw Error('分集所用原文有变化，请先在分集页核对，并保存本集。')
  if(!summary.trim()||summary.length>2000||review.length>1500)throw Error('请填写 1 至 2,000 字的交接内容，复核备注限 1,500 字。')
  const record:HandoffRecord={projectId:e.projectId,stamp:cut.stamp,confirmedAt:Date.now(),summary:summary.trim(),review:review.trim(),
    finalId:cut.finalId,shotId:cut.last?.id,frameId:cut.last?.imageId,soundId:cut.last?.audioId,
    visualSource,sourceVersion:info?.version,episodeScope:episodeScope(e),decisionScope:decisionScope(work,e)}
  return {...work,episodes:work.episodes.map(x=>x.id===e.id?{...x,handoff:record.summary}:x),
    delivery:{records:{...work.delivery?.records,[e.id]:record}}}
}

export function deliveryScope(work:Work,season='',arc='') {
  return work.episodes.filter(e=>(!season||e.plan?.season===season)&&(!arc||e.plan?.arc===arc)).sort((a,b)=>a.order-b.order)
}

function compareEdges(a?:CutEdge,b?:CutEdge) {
  if(!a||!b)return []
  const changes:string[]=[]
  function compare(label:string,one:[string,string][],two:[string,string][]){
    for(const [name,value] of one){
      const matched=two.filter(([k])=>k===name)
      if(one.filter(([k])=>k===name).length===1&&matched.length===1&&matched[0][1]!==value&&value&&matched[0][1])
        changes.push(label+'「'+name+'」由「'+value+'」变为「'+matched[0][1]+'」')
    }
  }
  compare('造型',a.looks,b.looks)
  compare('道具归属',a.objects,b.objects)
  if(a.place && a.place===b.place) {
    if(a.environment && b.environment && a.environment!==b.environment)
      changes.push(a.place+'从「'+a.environment+'」变为「'+b.environment+'」')
    compare('站位',a.standing,b.standing)
    compare('视线',a.gaze,b.gaze)
  }
  return changes
}

/** Warnings are review suggestions only. Never edit a source, a shot, or a release in response to these checks. */
export function reviewSeries(work:Work,info:SourceInfo|null,cuts:Map<string,EpisodeCut>,extra:DeliveryIssue[]=[]):DeliveryIssue[] {
  const rows=extra.slice()
  function flag(e:Episode|undefined,title:string,detail:string){rows.push({episodeId:e?.id,title,detail})}
  const episodes=deliveryScope(work)
  const plan=new Map<string,Episode>()
  const media=new Map<string,Episode>()
  const previous=new Map<string,Episode>()
  const facts=new Map(work.events.map(item=>[item.id,item]))
  for(const e of episodes){
    const cut=cuts.get(e.projectId)
    const record=work.delivery?.records[e.id]
    if(planNeedsReview(e,info))flag(e,'分集原文已变','请在分集页重新核对本集的原文章节、段落及事件。')
    if(!e.projectId)flag(e,'未关联画布','在分集页选择或新建一个项目。')
    else if(!cut)flag(e,'项目不可用','未能读取关联项目，请核对关联。')
    if(record&&!handoffCurrent(e,cut,record,info,work))
      flag(e,'交接依据已变','分集、原著版本、项目或交接文字有变化，请重新核对。')
    else if(!record)flag(e,'等待交接',e.handoff?'已有手写提示，仍需核对拍摄结果。':'核对片尾动作、造型和声音后，给下一集留下提示。')
    if(cut){
      for(const detail of cut.continuity)flag(e,'集内接镜待核对',detail)
      if(!cut.script || !cut.approved)flag(e,'剧本待验收',cut.script?'当前剧本尚未验收，请确认采用版本。':'项目中还没有剧本正文。')
      if(!cut.finalId)flag(e,cut.finalMissing?'成片不可读取':'尚未合成',cut.finalMissing?'找不到该项目的成片，请核对工作区。':'可先根据剧本和分镜交接，合成后再复核。')
      if(!cut.finalId&&cut.missingShots)flag(e,'镜头待补',cut.missingShots+' 个镜头没有采用的视频或图片。')
      const target=e.plan?.seconds
      if(target && cut.duration && Math.abs(target-cut.duration)>Math.max(5,target*.2))
        flag(e,'时长偏离计划','目标 '+target+' 秒，'+cut.source+'约 '+cut.duration+' 秒，请核对节奏。')
      if(cut.count && cut.duration && (cut.duration/cut.count<1.5||cut.duration/cut.count>12))
        flag(e,'复核镜头节奏','平均每镜约 '+(cut.duration/cut.count).toFixed(1)+' 秒，请确认是否符合风格。')
      if(cut.finalId){
        const first=media.get(cut.finalId)
        if(first)flag(e,'成片重复','与第 '+first.order+' 集指向同一个视频。')
        else media.set(cut.finalId,e)
      }
      const prev=previous.get(e.branch)
      const prior=prev && cuts.get(prev.projectId)
      if(prev&&prior&&e.time>=prev.time){
        const changes=compareEdges(prior.last,cut.first)
        if(changes.length)flag(e,'前后镜状态变化','对照第 '+prev.order+' 集末镜与本集开场。'+changes.join('。')+'。如有跳时或换装可保留。')
      }
    }
    previous.set(e.branch,e)
    for(const id of e.eventIds){
      const event=facts.get(id)
      if(!event || event.inferred || event.rejected)flag(e,'分集事件失效','有事件未确认或已移除，请返回分集页重选。')
      else{
        if(needsReview(event.source,info))flag(e,'事件来自旧版',event.title+'，请重新核对原文。')
        if(event.branch!==e.branch||event.time>e.time||event.reveal>e.reveal||!insideEpisode(event.source,e))
          flag(e,'事件超出剧情范围','「'+event.title+'」的故事线、原文章段、时刻或揭示位置与本集不同。')
        const first=plan.get(id)
        if(first)flag(e,'事件多次使用','「'+event.title+'」也出现在第 '+first.order+' 集，请确认是续接、回忆还是重复改编。')
        else plan.set(id,e)
      }
    }
  }
  // Keep source ranges separate. A branch covering chapter 3 does not pay
  // off a chapter 3 clue from a different version of the story.
  type BranchRange={episodes:Episode[];first:number;last:number}
  const lines=new Map<string,BranchRange>()
  for(const e of episodes){
    const line:BranchRange=lines.get(e.branch)??{episodes:[],first:e.fromChapter,last:e.chapter}
    line.episodes.push(e)
    line.first=Math.min(line.first,e.fromChapter)
    line.last=Math.max(line.last,e.chapter)
    lines.set(e.branch,line)
  }
  for(const line of lines.values())line.episodes.sort((a,b)=>a.fromChapter-b.fromChapter)
  for(const ev of work.events){
    const line=lines.get(ev.branch),ref=ev.source
    if(!line||ev.inferred||ev.rejected||plan.has(ev.id)||!ref||ref.chapter<line.first||ref.chapter>line.last)continue
    const e=line.episodes.find(ep=>insideEpisode(ref,ep)) || line.episodes.find(ep=>ep.fromChapter>=ref.chapter)
    const where=info?.version===ref.version?info.chapters[ref.chapter-1]?.title:undefined
    flag(e,'事件未分配',joined([where,ev.title])+'。请确认是否有意省略。')
  }
  const planVersion=work.planning?.sourceVersion
  if(planVersion&&info?.version&&planVersion!==info.version){
    flag(undefined,'改编规划来自旧版','原著已变更，已跳过旧版伏笔。请重新核对规划及回收位置。')
  }else for(const clue of work.planning?.clues||[]){
    const branch=clue.branch??work.planning?.settings?.branch??'主线'
    const line=lines.get(branch)
    if(!line||clue.planted>line.last)continue
    const owner=(n:number)=>line.episodes.find(e=>e.fromChapter<=n&&n<=e.chapter)
    if(!clue.paidOff || clue.paidOff<=line.last && !owner(clue.paidOff))
      flag(owner(clue.planted)||line.episodes.find(ep=>ep.fromChapter>clue.planted),'伏笔待核对',
        clue.text+(clue.paidOff?'。计划回收的章节没有安排分集。':'。尚未记录回收位置。'))
  }
  const releases=new Map<string,string>()
  for(const a of work.assets){
    for(const part of a.parts){
      const key=part.libraryId
      const seen=releases.get(key)
      if(seen && seen!==a.familyId){flag(undefined,'多套定稿共用原件',a.name+' V'+a.version+' · '+part.filename+'。请确认是否为有意派生。');break}
      releases.set(key,a.familyId)
    }
  }
  return rows
}
