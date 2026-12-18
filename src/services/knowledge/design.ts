import type {Work, Cursor, Episode, SeriesAsset} from './types'
import {resolveState} from './state'
import {stageAt} from './stages'
import {decisionValues,inPeriod,visualField,costumeField} from './productionState'
export {inPeriod} from './productionState'

export interface Period { branch:string; start:number; end?:number; reveal:number }
export interface Look extends Period {
  id:string; entityId:string; parentId?:string; stage:string; title:string; identity:string; style:string
  clothes:string; hair:string; accessories:string; voice:string; release:string; preferred:boolean
}
export interface SkillLevel extends Period {
  id:string; owner:string; skill:string; rank:number; name:string; eventId:string
  motion:string; effect:string; sound:string; actionAsset:string; effectAsset:string; audioAsset:string
}
export interface Cast {
  id:string; levelId:string; from:string; to:string; first:number; last:number
  result:string; tail:string; interrupted:boolean
}
export interface DesignLibrary { looks:Look[]; skills:SkillLevel[]; casts:Cast[] }
export interface Decision extends Period {field?:string; origin?:string; id:string;entityId:string; text:string; reason:string; createdAt:number}
export type Issue={title:string;detail:string;episodeId?:string}
export const emptyDesigns=():DesignLibrary=>({looks:[],skills:[],casts:[]})
export function checkPeriod(p:Period) {
  if(!p.branch.trim() || !Number.isFinite(p.start) || !Number.isFinite(p.reveal) || p.start<0 || p.reveal<0 ||
    (p.end!=null&&(!Number.isFinite(p.end)||p.end<=p.start)))throw Error('请核对故事线、开始和揭示时刻。结束时刻必须晚于开始。')
}
export function lookAt(w:Work,id:string,at:Cursor) {
  const choices=(w.designs?.looks||[]).filter(l=>l.entityId===id&&inPeriod(l,at))
    .sort((a,b)=>Number(b.preferred)-Number(a.preferred)||b.start-a.start)
  if(choices.length>1&&choices[0].preferred===choices[1].preferred&&choices[0].start===choices[1].start)return
  return choices[0]
}
export const describeLook=(l:Look)=>[l.stage,l.title,l.identity,l.style,l.hair,l.clothes,l.accessories,l.voice&&'音色 '+l.voice].filter(Boolean).join(' · ')
export function describeLevel(l:SkillLevel) {
  return [l.rank+' 阶 '+l.name,l.motion,l.effect,l.sound].filter(Boolean).join(' · ')
}
export function learned(w:Work,l:SkillLevel,at:Cursor,viewer?:string) {
  const s=resolveState(w,at,viewer)
  return inPeriod(l,at) && s.entities.some(e=>e.id===l.owner) && s.entities.some(e=>e.id===l.skill)
    && (!l.eventId||s.events.some(e=>e.id===l.eventId))
}
export function phase(w:Work,c:Cast,e:Episode,shot?:number) {
  const first=w.episodes.find(x=>x.id===c.from),last=w.episodes.find(x=>x.id===c.to)
  if(!first||!last||first.branch!==e.branch||last.branch!==e.branch||first.order>e.order||last.order<e.order)return
  if(shot!=null && ((first.id===e.id&&shot<c.first)||(last.id===e.id&&shot>c.last)))return
  const start=first.id===e.id&&(shot==null||shot===c.first)
  const end=last.id===e.id&&(shot==null||shot===c.last)
  if(c.interrupted)return start?'起手后中断，不产生施展结果':'已中断，不延续特效'
  return [start?'起手并释放':'承接上次施展，不重复起手',c.result,end?'在此收束':c.tail].filter(Boolean).join(' · ')
}
export function releaseProblem(w:Work,a:SeriesAsset,c:Cursor,viewer?:string) {
  if(!a.entityId)return ''
  const id=a.entityId
  const looks=w.designs?.looks.filter(l=>l.entityId===id&&l.release===a.id)||[]
  if(looks.length&&!looks.some(l=>inPeriod(l,c)))return '造型超出适用时期'
  const place=w.stages?.places.find(p=>p.entityId===id)
  if(place?.states.some(x=>x.assetId===a.id)&&stageAt(w,id,c)?.assetId!==a.id)return '布景与剧情时期不符'
  const levels=w.designs?.skills.filter(l=>[l.actionAsset,l.effectAsset,l.audioAsset].includes(a.id))||[]
  if(levels.length&&!levels.some(l=>learned(w,l,c,viewer)))return '此时还不能使用该等级的参考'
  // Only nominate an image for a decided visual attribute when its own
  // description or a linked design actually establishes the new value.
  const now=resolveState(w,c,viewer).values[id]||{}
  const text=a.name+' '+a.description
  if(!levels.length && a.parts.some(p=>p.kind==='image')){
    const stage=stageAt(w,id,c)
    const links=looks.filter(l=>inPeriod(l,c)).map(describeLook)
    if(stage?.assetId===a.id)links.push([stage.name,stage.weather,stage.changes].join(' '))
    for(const d of decisionValues(w,id,c)){
      if(visualField(d.field)&&![text,...links].some(s=>s.includes(d.text)))
        return '定稿未能确认制作决定中的'+d.field+'，请核对版本'
    }
  }
  // Legacy assets have no effective dates. Detect a competing, known wardrobe value.
  for(const [key,value] of Object.entries(now)){
    if(!costumeField(key)||!value||text.includes(value))continue
    if(w.events.some(e=>!e.inferred&&!e.rejected&&e.changes.some(x=>x.entityId===id&&x.key===key&&x.value.length>=2&&text.includes(x.value))))
      return '定稿与当前'+key+'不一致'
  }
  return ''
}
export function exceptionKey(w:Work,a:SeriesAsset,c:Cursor,viewer?:string){
  return JSON.stringify([a.id,c.branch,c.time,c.reveal,c.chapter,c.paragraph,viewer,resolveState(w,c,viewer).values[a.entityId],releaseProblem(w,a,c,viewer)])
}
export function suggestedRelease(w:Work,id:string,at:Cursor) {
  const plan=lookAt(w,id,at)?.release || stageAt(w,id,at)?.assetId
  const assets=w.assets.filter(a=>a.entityId===id&&a.parts.some(p=>p.kind==='image')&&!releaseProblem(w,a,at))
  if(plan)return assets.find(a=>a.id===plan)
  return assets.length===1?assets[0]:undefined
}
export function designIssues(w:Work):Issue[] {
  const issues:Issue[]=[]
  for(const cast of w.designs?.casts||[]){
    const level=w.designs?.skills.find(x=>x.id===cast.levelId)
    for(const ep of w.episodes){
      if(!phase(w,cast,ep))continue
      if(!level||!learned(w,level,ep))issues.push({title:'招式越级或未习得',detail:ep.title+' · '+(level?.name||'等级丢失'),episodeId:ep.id})
    }
    const a=w.episodes.find(x=>x.id===cast.from),b=w.episodes.find(x=>x.id===cast.to)
    if(!a||!b||a.order>b.order||a.branch!==b.branch)issues.push({title:'施展范围需复核',detail:level?.name||'等级丢失',episodeId:a?.id})
  }
  for(const ep of w.episodes){
    const s=resolveState(w,ep)
    const present=new Set(s.events.filter(ev=>ep.eventIds.includes(ev.id)).flatMap(ev=>ev.entityIds))
    for(const e of s.entities.filter(e=>present.has(e.id)&&e.kind==='角色')){
      const list=w.designs?.looks.filter(l=>l.entityId===e.id&&inPeriod(l,ep)&&l.preferred)||[]
      if(list.length>1)issues.push({title:'默认造型重叠',detail:ep.title+' · '+e.name+' · '+list.map(l=>l.title).join('、'),episodeId:ep.id})
    }
  }
  return issues
}
