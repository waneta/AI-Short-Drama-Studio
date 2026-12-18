import type { Episode, SourceInfo, Work, StoryEvent } from './types'
import { analysisStatus, firstStoryChapter } from './guide'
import { progressOf } from './analysis'
import { copy, newId } from './state'
import { needsReview } from './revisions'

/** These are author notes. Only the adopted episode's fields can enter its script. */
export interface PlanSettings {
  from:number; to:number; seconds:number; shots:number; seasonSize:number; firstSeason:number
  branch:string; format:string; ratio:string; adaptation:string; narrative:string; note:string
  shotCost:number
}
export interface EpisodePlan {
  season:string; arc:string; goal:string; conflict:string; climax:string; hook:string
  seconds:number; shots:number; reason:string; sourceVersion:number; startParagraph?:number
}
export interface Clue { text:string; planted:number; paidOff?:number; branch?:string }
export interface Synopsis { story:string; world:string; clues:Clue[] }
export interface PlanBatch extends Synopsis {
  settings:PlanSettings; sourceVersion:number
  arcs:{title:string; summary:string; from:number; to:number}[]
  episodeIds?:string[]
}
export interface Planning extends PlanBatch {
  // Previous batches store only their own clues. The active clues list is the
  // de-duplicated, current-version index consumed by the series audit.
  history?:PlanBatch[]
  batchClues?:Clue[]
}
export interface Card {
  title:string; brief:string; plan:EpisodePlan; include:boolean
  fromChapter:number; chapter:number; paragraph?:number; eventIds:string[]
}
export interface Draft extends PlanBatch {
  workId:string; revision:number; cards:Card[]; mode:'local'|'ai'
}
interface Beat {
  chapter:number; start:number; end:number; title:string; topic:string; summary:string
  events:StoryEvent[]; seconds:number; turn:boolean
}
export interface Scope {
  workId:string; revision:number; version:number; settings:PlanSettings
  beats:Beat[]; ready:number; count:number; confirmed:number; skipped:number
}
const clip=(s:string,n=150)=>s.trim().slice(0,n)
const valid=(n:number,min:number,max:number)=>Number.isInteger(n)&&n>=min&&n<=max
const turn=/(却|突然|就在这时|竟然|真相|反转|发现|危急|危机|悬念|秘密|消失|决战|抉择|[！？!?])/
const opposition=/(不肯|争|阻|难|冲突|破|断|困|败|危|敌|损|躲|逃|追|杀|战|伤|洪水|暴雨)/
const change=/(突破|救|脱险|胜|亮|揭|击败|牺牲|战|抉择|获得|觉醒|领悟|重逢)/
const visible=(c:number,p:number,r?:{chapter:number;paragraph:number})=>!r||r.chapter<c||(r.chapter===c&&r.paragraph<=p)

export function initialSettings(info:SourceInfo,work:Work):PlanSettings {
  const last=work.episodes.slice().sort((a,b)=>b.order-a.order)[0]
  const prev=work.planning?.settings
  const first=firstStoryChapter(info)
  const start=Math.max(first,last&&last.chapter<info.chapters.length ? last.chapter+1 : first)
  return {seconds:120,shots:24,firstSeason:1,seasonSize:12,format:'2D 动漫',ratio:'16:9',
    adaptation:'适度精简',narrative:'原著顺序',branch:'主线',note:'',shotCost:0,...prev,
    from:start,to:Math.min(start+2,info.chapters.length)}
}

export function validateSettings(s:PlanSettings,n:number) {
  if(!valid(s.from,1,n)||!valid(s.to,s.from,n))throw Error('请按目录顺序选择起止章节。')
  if(!valid(s.seconds,15,3600))throw Error('单集时长可填 15 到 3600 秒的整数。')
  if(!valid(s.shots,1,600))throw Error('单集镜头上限可填 1 到 600 的整数。')
  if(!valid(s.firstSeason,1,9999)||!valid(s.seasonSize,1,9999))throw Error('季号和每季集数请填 1 到 9999 的整数。')
  if(!Number.isFinite(s.shotCost)||s.shotCost<0||s.shotCost>1e6)throw Error('请检查单镜预算。')
  if(!s.branch.trim())throw Error('请先选择故事线。')
}

// Partition on event paragraphs, keeping all simultaneous actions together.
// With no reviewed material a chapter is one placeholder, never an invented scene.
export function prepareScope(w:Work,info:SourceInfo,s:PlanSettings):Scope {
  validateSettings(s,info.chapters.length)
  const grouped=new Map<number,StoryEvent[]>()
  const people=new Map(w.entities.map(x=>[x.id,x]))
  let skipped=0,ready=0,count=0,confirmed=0
  for(const e of w.events) {
    const r=e.source
    if(!r||r.chapter<s.from||r.chapter>s.to||e.rejected||e.branch!==s.branch)continue
    if(e.inferred||e.knownBy?.length||e.changes?.some(x=>x.knownBy?.length)||needsReview(r,info)||e.reveal>r.chapter||e.time>r.chapter||
      !valid(r.paragraph,1,info.chapters[r.chapter-1].paragraphs)||e.entityIds.some(id=>{
        const x=people.get(id)
        return !x||x.inferred||x.rejected||x.reveal>r.chapter||(x.time||0)>r.chapter||
          needsReview(x.source,info)||!visible(r.chapter,r.paragraph,x.source)
      })){skipped++;continue}
    const group=grouped.get(r.chapter)||[]
    group.push(e);grouped.set(r.chapter,group);confirmed++
  }
  const beats:Beat[]=[]
  const p=progressOf(w)
  const pace=s.adaptation==='忠于原著'?1.3:s.adaptation==='大幅改编'?.68:1
  for(const c of info.chapters.slice(s.from-1,s.to)) {
    if(!c.chars)continue
    count++
    const events=(grouped.get(c.number)||[]).sort((a,b)=>a.source!.paragraph-b.source!.paragraph||a.time-b.time)
    const summary=analysisStatus(w,c)==='done'?clip(p.summaries[c.number],800):''
    if(events.length||summary)ready++
    const clusters:StoryEvent[][]=[]
    for(const e of events) {
      const last=clusters.at(-1)
      if(last&&last[0].source!.paragraph===e.source!.paragraph)last.push(e)
      else clusters.push([e])
    }
    if(!clusters.length)clusters.push([])
    let start=1
    clusters.forEach((items,i)=>{
      const end=i===clusters.length-1?c.paragraphs:items[0].source!.paragraph
      const topic=items.map(e=>e.title).join('、')||c.title
      const desc=items.map(e=>e.description).join('。')
      const text=clip(desc||summary||c.title,600)
      const weight=c.chars*(end-start+1)/Math.max(1,c.paragraphs)
      const seconds=Math.max(12,Math.round(pace*(Math.max(10,items.length*14)+Math.min(110,weight/26)+
        (change.test(text)?10:0)+(opposition.test(text)?6:0))))
      beats.push({chapter:c.number,start,end,title:c.title,topic,summary:items.length?clip(desc,600):summary,
        events:items,seconds,turn:turn.test(topic+text)||items.some(e=>!!e.boundary)})
      start=end+1
    })
  }
  if(!beats.length)throw Error('所选章节没有正文，请调整范围。')
  return {workId:w.id,revision:w.revision,version:info.version,settings:copy(s),beats,ready,count,confirmed,skipped}
}

export type CardText = Pick<Card,'title'|'brief'> & Omit<EpisodePlan,'season'|'arc'|'sourceVersion'|'startParagraph'>
export function makeCard(beats:Beat[],scope:Scope,index:number,arc:string,body:CardText):Card {
  const a=beats[0],b=beats.at(-1)!
  const {title,brief,...parts}=body
  const {firstSeason,seasonSize}=scope.settings
  return {title,brief,include:true,fromChapter:a.chapter,chapter:b.chapter,paragraph:b.end,
    eventIds:beats.flatMap(x=>x.events.map(e=>e.id)),plan:{...parts,season:'第 '+(firstSeason+Math.floor(index/seasonSize))+' 季',
    arc,sourceVersion:scope.version,startParagraph:a.start}}
}

function localText(beats:Beat[],scope:Scope):CardText {
  const first=beats[0],last=beats.at(-1)!
  const conflict=beats.find(b=>opposition.test(b.topic+b.summary))
  const peak=beats.slice().reverse().find(b=>change.test(b.topic+b.summary))
  const seconds=Math.min(3600,beats.reduce((total,x)=>total+x.seconds,0))
  const body=beats.flatMap(b=>b.events.map(e=>e.title+' · '+e.description))
  return {
    title:clip((peak||last).topic,60),
    brief:clip(body.join('\n'),1200),
    goal:first.events[0]?.title||'',conflict:conflict?.events[0]?.title||'',
    climax:peak?.events.at(-1)?.title||'',hook:last.turn?last.events.at(-1)?.title||'':'',
    seconds,shots:Math.min(scope.settings.shots,Math.max(1,Math.ceil(seconds/5))),
    reason:(body.length?body.length+' 个已确认事件':'仅按目录和字数估时')+
      (last.turn?'，在转折处收尾':'，按目标时长断开')+(beats.length===1&&seconds>scope.settings.seconds?'。单段偏长，可补充事件后重排':'')
  }
}

export function localPlan(scope:Scope,w:Work):Draft {
  const {settings,beats}=scope
  const target=Math.min(settings.seconds,settings.shots*7)
  const groups:Beat[][]=[]
  let group:Beat[]=[],time=0
  function flush(){if(group.length)groups.push(group);group=[];time=0}
  for(const beat of beats) {
    if(group.length&&(time+beat.seconds>target*1.16||group.length>=10))flush()
    group.push(beat);time+=beat.seconds
    if(time>=target||(time>=target*.6&&beat.turn))flush()
  }
  flush()
  const arcs:Planning['arcs']=[]
  const cards:Card[]=[]
  let episodeCount=0,volume=''
  for(const g of groups) {
    const v=g[0].title.split(' · ')
    const part=v.length>1?v[0]:''
    const prev=cards.at(-1)
    if(!prev||cards.length%settings.seasonSize===0||episodeCount>=6||part!==volume||(episodeCount>=3&&prev.plan.hook)) {
      arcs.push({title:clip(part||g[0].topic,60),summary:'',from:g[0].chapter,to:g.at(-1)!.chapter})
      volume=part;episodeCount=0
    }
    const arc=arcs.at(-1)!
    const card=makeCard(g,scope,cards.length,arc.title,localText(g,scope))
    arc.summary=clip([arc.summary,card.title].filter(Boolean).join(' → '),360)
    arc.to=card.chapter
    cards.push(card);episodeCount++
  }
  const world=w.entities.filter(e=>!e.rejected&&!e.inferred&&['规则','势力'].includes(e.kind)&&
    e.reveal<=settings.to&&(e.time??0)<=settings.to&&(!e.source||(e.source.version===scope.version||e.source.reviewedThrough===scope.version)&&e.source.chapter<=settings.to))
    .map(e=>e.name+' · '+e.description).join('\n')
  return {mode:'local',settings:copy(settings),sourceVersion:scope.version,workId:scope.workId,revision:scope.revision,
    cards,arcs,story:clip(arcs.map(a=>a.title).join(' → '),3200),world:clip(world,3200),clues:[]}
}

export function planBatches(plan?:Planning):PlanBatch[]{
  if(!plan)return []
  const {history=[],batchClues,...current}=plan
  return [...history,{...current,clues:batchClues??plan.clues}]
}
export function clueKey(c:Clue,branch:string){
  return JSON.stringify([branch,c.planted,c.text.normalize('NFKC').trim().replace(/\s+/g,' ')])
}
export function openClues(plan:Planning|undefined,draft:Draft){
  if(!plan||plan.sourceVersion!==draft.sourceVersion)return []
  const {from,branch}=draft.settings
  return plan.clues.filter(c=>(c.branch??plan.settings.branch)===branch&&!c.paidOff&&c.planted<from)
}
export function adoptedWork(w:Work,info:SourceInfo,draft:Draft):Work {
  if(w.id!==draft.workId||info.version!==draft.sourceVersion||w.revision!==draft.revision)
    throw Error('作品或原著已更新，请刷新后重新规划。')
  const {settings,story,world,clues,arcs,sourceVersion}=draft
  const cards=draft.cards.filter(c=>c.include)
  if(!cards.length)throw Error('至少保留一集。')
  validateSettings(settings,info.chapters.length)
  const next=copy(w)
  const byId=new Map(prepareScope(w,info,settings).beats.flatMap(b=>b.events.map(e=>[e.id,e] as const)))
  const used=new Set<string>()
  let order=next.episodes.reduce((n,e)=>Math.max(n,e.order),0)
  for(const [i,c] of cards.entries()) {
    const p=c.plan,chapter=info.chapters[c.chapter-1]
    if(!c.title.trim()||!p.arc.trim()||!p.season.trim()||!valid(p.seconds,1,3600)||!valid(p.shots,1,settings.shots))
      throw Error('第 '+(i+1)+' 张已选卡片缺少标题、季、篇章，或时长和镜头数超出范围。')
    if(!chapter||!valid(c.fromChapter,settings.from,c.chapter)||c.chapter>settings.to||
      !valid(p.startParagraph??1,1,info.chapters[c.fromChapter-1].paragraphs)||
      !valid(c.paragraph??chapter.paragraphs,c.chapter===c.fromChapter?p.startParagraph??1:1,chapter.paragraphs))
      throw Error('请核对「'+c.title+'」的原文范围。')
    for(const id of c.eventIds) {
      const r=byId.get(id)?.source
      if(!r||used.has(id)||r.chapter<c.fromChapter||r.chapter===c.fromChapter&&r.paragraph<(p.startParagraph??1)||
        !visible(c.chapter,c.paragraph??chapter.paragraphs,r))throw Error('请核对「'+c.title+'」的事件出处。')
      used.add(id)
    }
    const e:Episode={id:newId(),title:c.title.trim(),brief:c.brief,order:++order,branch:settings.branch,projectId:'',
      chapter:c.chapter,fromChapter:c.fromChapter,time:c.chapter,reveal:c.chapter,eventIds:c.eventIds.slice(),
      handoff:'',plan:copy(p)}
    if(c.paragraph&&c.paragraph<chapter.paragraphs)e.paragraph=c.paragraph
    next.episodes.push(e)
  }
  const {branch,from,to}=settings
  const inherited=new Set(openClues(w.planning,draft).map(c=>clueKey(c,branch)))
  for(const c of clues){
    const carried=inherited.has(clueKey(c,branch))
    if(!c.text.trim()||(!carried&&!valid(c.planted,from,to))||
      (carried&&c.paidOff==null)||(c.paidOff!=null&&!valid(c.paidOff,Math.max(from,c.planted),to)))
      throw Error('请核对伏笔内容、埋下和回收的章节。')
  }
  const merged=new Map<string,Clue>()
  function include(c:Clue,line:string){
    const key=clueKey(c,line)
    // A blank suggestion never erases a previously confirmed payoff.
    if(!merged.has(key)||c.paidOff!=null)merged.set(key,{...c,branch:line})
  }
  if(w.planning?.sourceVersion===sourceVersion){
    const previous=w.planning.settings.branch
    for(const c of w.planning.clues)include(c,c.branch??previous)
  }
  for(const c of clues)include(c,branch)
  next.planning=copy({settings,story,world,arcs,sourceVersion,
    episodeIds:next.episodes.slice(w.episodes.length).map(e=>e.id),
    history:planBatches(w.planning),batchClues:clues,clues:[...merged.values()]})
  return next
}
