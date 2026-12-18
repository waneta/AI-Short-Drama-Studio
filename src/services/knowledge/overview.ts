import type {Asset,Project} from '@/types'
import type {Work,SourceInfo} from './types'
import {analysisStatus,firstStoryChapter} from './guide'
import {needsReview,planNeedsReview,insideEpisode} from './revisions'
import {describeCut,handoffCurrent} from './delivery'
import {seriesNeeds,type Need} from './matching'
import {impacts} from './decisions'

export function ratio(done:number,total:number){
  const full=!!total&&done===total
  const percent=total?full?100:Math.min(99.9,Math.round(1000*done/total)/10):0
  return {done,total,full,percent,label:!total?'待开始':done&&!percent?'<0.1%':percent+'%'}
}
export function overview(work:Work,info:SourceInfo|null,projects:Project[],assets:Asset[]){
  const first=firstStoryChapter(info)
  const chapters=info?.chapters.filter(c=>c.number>=first&&c.chars>0)||[]
  const analysis=ratio(chapters.filter(c=>analysisStatus(work,c)==='done').length,chapters.length)
  const facts=[...work.entities,...work.relations,...work.events].filter(r=>!r.rejected)
  const review=ratio(facts.filter(r=>!r.inferred&&!needsReview(r.source,info)).length,facts.length)
  const events=work.events.filter(r=>!r.rejected&&!r.inferred&&!r.knownBy?.length&&
    !r.changes.some(x=>x.knownBy?.length)&&!needsReview(r.source,info))
  const byEvent=new Map(events.map(e=>[e.id,e]))
  const arranged=new Set<string>()
  const changes=new Map(impacts(work,info).map(x=>[x.ep.id,x]))
  const linked=new Map(projects.map(p=>[p.id,p]))
  const files=new Map(assets.map(a=>[a.id,a]))
  const needs=new Map<string,Need[]>()
  const plan=seriesNeeds(work,info)
  for(const row of plan.rows)for(const ep of row.episodes){
    if(!needs.has(ep.id))needs.set(ep.id,[])
    needs.get(ep.id)!.push(row)
  }
  const rows=plan.episodes.map(ep=>{
    const changed=changes.get(ep.id)
    const dep=needs.get(ep.id)||[]
    const missing=dep.filter(r=>r.status!=='available')
    const invalid=planNeedsReview(ep,info)||dep.some(r=>r.kind==='剧情')
    if(!invalid)for(const id of ep.eventIds){
      const ev=byEvent.get(id)
      if(ev&&insideEpisode(ev.source,ep)&&ep.branch===ev.branch&&ep.time>=ev.time&&ep.reveal>=ev.reveal)arranged.add(id)
    }
    const p=linked.get(ep.projectId)
    const cut=p&&describeCut(p,files.get(p.finalVideoAssetId||''))
    const shots=p?.shots.length||0
    const videos=p?.shots.filter(s=>{
      const a=files.get(s.videoAssetId||'')
      return a?.kind==='video'&&a.projectId===p.id
    }).length||0
    const checked=!changed&&!invalid&&handoffCurrent(ep,cut,work.delivery?.records[ep.id],info,work)
    const ready=!changed&&!!dep.length&&!missing.length
    const next=changed||invalid?{tab:1,text:'核对换版或关联资料'}:
      !p?{tab:1,text:ep.projectId?'检查画布关联':'新建或关联画布'}:
      !cut?.approved||!cut.script?{tab:1,text:cut?.script?'确认剧本':'编写剧本'}:
      missing.length?{tab:11,text:missing[0].name+' · '+missing[0].detail}:
      !shots?{tab:1,text:'拆分镜头'}:!cut.finalId?{tab:1,text:videos<shots?'补齐镜头视频':'剪辑成片'}:
      !checked?{tab:10,text:'核对片尾并确认交接'}:undefined
    return {ep,cut,shots,videos,checked,needs:dep.length,missing,ready,next,changed,invalid,linked:!!p}
  })
  const planning=ratio(arranged.size,events.length)
  return {analysis,review,planning,rows,...rollup(rows)}
}
export type OverviewRow=ReturnType<typeof overview>['rows'][number]
export function rollup(rows:{linked:boolean;ready:boolean;checked:boolean;cut?:{finalId?:string}}[]){
  const count=(fn:(r:typeof rows[number])=>boolean)=>ratio(rows.filter(fn).length,rows.length)
  return {assigned:count(x=>x.linked),materials:count(x=>x.ready),finals:count(x=>!!x.cut?.finalId),handoffs:count(x=>x.checked)}
}
