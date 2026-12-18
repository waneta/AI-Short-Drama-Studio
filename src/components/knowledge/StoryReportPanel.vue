<script lang="ts">
// Scope caches to the immutable work snapshot. Returning from a linked event
// can reuse the same report. The GC can release it with the work itself.
const caches=new WeakMap<Work,SummaryCache>()
const places=new WeakMap<Work,{scope:string;tab:ReportOrder;selected:string;level:string;offset:number}>()
</script>
<script setup lang="ts">
import {computed,onBeforeUnmount,ref,shallowRef,watch} from 'vue'
import type {Work,SourceInfo,SourceRef,StoryEvent} from '@/services/knowledge/types'
import type {AtlasSelection} from '@/services/knowledge/storyAtlas'
import {limited} from '@/services/knowledge/storyAtlas'
import {audienceReport,storyReport,SummaryCache,goalKey,type ReportOrder,type StorySummarySet} from '@/services/knowledge/storyReport'
import {markKinds,appendMark,laterBeat,type StoryMark,type MarkKind} from '@/services/knowledge/storyMarks'
import {knowledgeRPC,readChapter} from '@/services/knowledge/api'
import KnowledgeDialog from './KnowledgeDialog.vue'

const props=defineProps<{work:Work;info:SourceInfo|null;selection:AtlasSelection;episodeId?:string;persist:(work:Work)=>Promise<Work>}>()
const emit=defineEmits<{focus:[key:string];discuss:[s:AtlasSelection];source:[r:SourceRef];busy:[v:boolean]}>()
const author=computed(()=>props.episodeId===undefined)
const cache=author.value&&caches.get(props.work)||new SummaryCache()
const savedSummary=shallowRef<StorySummarySet>()
const loadingReport=ref(true)
watch([()=>props.work.id,()=>props.work.revision,()=>props.info?.version,()=>props.selection,()=>props.episodeId],
  async(_,__,onCleanup)=>{
    savedSummary.value=undefined
    loadingReport.value=true
    let active=true
    onCleanup(()=>{active=false})
    const revision=props.work.revision,expectedVersion=props.info?.version||0
    try{
      const scope=author.value?{kind:'author',selection:props.selection}:{kind:'audience',episodeId:props.episodeId}
      const result=await knowledgeRPC<(StorySummarySet&{revision:number;sourceVersion:number;author:boolean})|null>({
        op:'storySummaries',workId:props.work.id,revision,expectedVersion,scope,
      })
      if(active&&result?.revision===revision&&result.sourceVersion===expectedVersion&&result.author===author.value)
        savedSummary.value={summaries:result.summaries,recomputed:result.recomputed,reused:result.reused}
    }catch{
      // An older local service can still render an in-memory report.
    }finally{
      if(active)loadingReport.value=false
    }
  },{immediate:true})
const report=computed(()=>loadingReport.value?undefined:author.value?
  storyReport(props.work,props.info,props.selection,cache,savedSummary.value):
  audienceReport(props.work,props.info,props.episodeId!,cache,savedSummary.value))
const saved=places.get(props.work)
const mark=saved&&saved.scope===JSON.stringify(props.selection)&&author.value?saved:undefined
const tab=ref<ReportOrder>(mark?.tab||'summary')
const level=ref(mark?.level||'全剧'),selected=ref(mark?.selected||''),offset=ref(mark?.offset||0)
const query=ref(''),showAll=ref(false),limit=ref(8),busy=ref(false),notice=ref(''),error=ref('')
const levels=computed(()=>[...new Set(report.value?.summaries.map(x=>x.level))])
const ready=computed(()=>report.value?.summaries.filter(x=>x.events.length)||[])
const computedCount=computed(()=>{
  const ids=new Set(report.value?.recomputed)
  return ready.value.filter(x=>ids.has(x.id)).length
})
const includeGaps=ref(false)
const emptyCount=computed(()=>report.value?.summaries.filter(x=>x.level===level.value&&!x.events.length).length||0)
const tabs=computed(()=>{
  const r=report.value
  if(!r)return []
  return [
    {id:'summary',name:'分层摘要',n:ready.value.length},
    {id:'arc',name:'角色弧线',n:r.arcs.length},
    {id:'thread',name:'跨篇关联',n:r.groups.length},
    {id:'links',name:'因果脉络',n:r.links.length},
    ...(author.value?[{id:'seed',name:'伏笔与回收',n:r.seeds.length}]:[])
  ] as {id:ReportOrder;name:string;n:number}[]
})
type Item={id:string;title:string;sub:string;description:string;ids:string[];keyIds?:string[]}
const items=computed<Item[]>(()=>{
  const r=report.value
  if(!r)return []
  if(tab.value==='summary')return r.summaries.filter(x=>x.level===level.value&&(x.events.length||includeGaps.value||level.value==='全剧')).map(x=>({
    id:x.id,title:x.title,sub:x.events.length?x.events.length+' 个事件':'待补充',
    description:x.text,ids:x.events,keyIds:x.points}))
  if(tab.value==='arc')return r.arcs.map(a=>({
    id:a.id,title:a.name,sub:a.branch+' · '+a.turns.length+' 个事件',
    description:'按故事时间梳理。记录了 '+a.goals+' 处目标，'+a.beats.length+' 个事件有标记、状态变化或明确起因。'+
      (a.missingMotive?'尚缺明确动机依据，可核对首次出现与转折处。':''),
    ids:a.turns.map(t=>t.event.id),keyIds:[...new Set([a.turns[0],...a.beats,a.turns.at(-1)!].map(x=>x.event.id))]}))
  if(tab.value==='thread')return r.groups.map(g=>({
    id:g.id,title:g.title,sub:g.reason+' · '+g.units.size+' 处',
    description:g.branch+' · '+g.reason+'，跨越 '+g.units.size+' 个章节、分集或剧情时刻。共同出现不代表因果。',
    ids:g.events.map(e=>e.id)}))
  if(tab.value==='links')return r.links.map(l=>({
    id:JSON.stringify([l.from.id,l.to.id]),title:l.to.title,sub:'起因 · '+l.from.title,
    description:l.from.title+' → '+l.to.title,ids:[l.from.id,l.to.id]}))
  return r.seeds.map(m=>({
    id:m.id,title:m.text,sub:(m.payoffId?'已回收':'待回收')+' · V'+m.version,
    description:m.payoffId?'作者标记了铺垫和回收两处事件。':'只有铺垫，尚未确认回收。',ids:[m.eventId,...m.payoffId?[m.payoffId]:[]]}))
})
const list=computed(()=>items.value.filter(x=>!query.value.trim()||x.title.includes(query.value.trim())||x.sub.includes(query.value.trim())))
const current=computed(()=>list.value.find(x=>x.id===selected.value)??list.value[0])
const ids=computed(()=>!showAll.value&&current.value?.keyIds?current.value.keyIds:current.value?.ids||[])
const details=computed(()=>ids.value.slice(0,limit.value).map(id=>report.value!.byId.get(id)!))
const summary=computed(()=>tab.value==='summary'?report.value?.summaries.find(x=>x.id===current.value?.id):undefined)
const arc=computed(()=>tab.value==='arc'?report.value?.arcs.find(x=>x.id===current.value?.id):undefined)
const turns=computed(()=>new Map(arc.value?.turns.map(t=>[t.event.id,t])))
const goals=computed(()=>arc.value?.turns.flatMap(t=>[
  ...t.marks.filter(m=>m.kind==='goal').map(m=>({event:t.event,text:m.text})),
  ...t.changes.filter(c=>goalKey(c.key)).map(c=>({event:t.event,text:c.value||'目标解除'}))
])||[])
const grouped=computed(()=>{
  const map=new Map<string,StoryMark[]>()
  for(const m of report.value?.marks||[]){
    if(!map.has(m.eventId))map.set(m.eventId,[])
    map.get(m.eventId)!.push(m)
  }
  return map
})
const editing=shallowRef<StoryEvent>(),prior=shallowRef<StoryMark>()
const kind=ref<MarkKind>('goal'),text=ref(''),who=ref(''),payoff=ref(''),match=ref(''),problem=ref('')
const actors=computed(()=>[...new Set(editing.value?.entityIds)].flatMap(id=>{
  const p=report.value?.entities.get(id)
  return p?.kind==='角色'?[p]:[]
}))
const payoffs=computed(()=>report.value?.events.filter(e=>editing.value&&laterBeat(editing.value,e)&&
  e.title.includes(match.value.trim()))||[])
watch([level,tab],()=>{includeGaps.value=false;query.value=''})
watch([tab,level,query,includeGaps],()=>{selected.value='';offset.value=0;notice.value=error.value=''})
watch(()=>current.value?.id,()=>{showAll.value=false;limit.value=8})
watch([()=>props.work.id,()=>props.episodeId,()=>props.selection.mode,()=>props.selection.episodeId,()=>props.selection.branch,
  ()=>props.selection.from,()=>props.selection.to,()=>props.selection.season],()=>{
  selected.value=query.value='';offset.value=0;level.value='全剧';tab.value='summary'
  notice.value=error.value='';editing.value=undefined
})
onBeforeUnmount(()=>{
  if(author.value)caches.set(props.work,cache)
  else cache.clear()
  if(author.value)places.set(props.work,{scope:JSON.stringify(props.selection),tab:tab.value,selected:selected.value,level:level.value,offset:offset.value})
})
function changePage(delta:number){
  offset.value=Math.max(0,offset.value+delta)
  selected.value=list.value[offset.value]?.id||''
}
function position(e:StoryEvent){
  const s=e.source
  if(!s)return '时刻 '+e.time+' · 揭示 '+e.reveal
  return (props.info?.chapters[s.chapter-1]?.title||'目录 '+s.chapter)+' · 第 '+s.paragraph+' 段'
}
function setBusy(on:boolean){busy.value=on;emit('busy',on)}
async function source(e:StoryEvent){
  const s=e.source
  if(!s||!author.value||busy.value)return
  const id=props.work.id,rev=props.work.revision
  setBusy(true);error.value=''
  let ref=s
  try{
    if(!s.chunkId){
      const rows=await readChapter(id,s.chapter,s.version)
      const row=rows.find(c=>c.paragraph<=s.paragraph&&s.paragraph<=c.endParagraph)
      if(!row)throw Error('没有定位到这段原文，请检查版本。')
      ref={...s,chunkId:row.chunkId}
    }
  }catch(e:any){error.value=e.message}
  finally{setBusy(false)}
  if(!error.value&&author.value&&id===props.work.id&&rev===props.work.revision)emit('source',ref)
}
function open(e:StoryEvent,row?:StoryMark,seed=false){
  if(!author.value||busy.value)return
  editing.value=e;prior.value=row
  who.value=row?.entityId||actors.value.find(x=>x.id===arc.value?.entityId)?.id||actors.value[0]?.id||''
  kind.value=row?.kind||(seed||!actors.value.length?'seed':'goal')
  text.value=row?.text||(seed?e.title.slice(0,250):'')
  payoff.value=row?.payoffId||'';match.value=problem.value=notice.value=error.value=''
}
async function save(retire?:StoryMark){
  if(!author.value||busy.value)return
  if(retire&&!confirm('撤回这条剧情标记？历史版本仍会保留。'))return
  setBusy(true);problem.value=error.value=''
  try{
    const input=retire||{eventId:editing.value!.id,kind:kind.value,text:text.value,
      ...(kind.value==='seed'?{payoffId:payoff.value}:{entityId:who.value})}
    const next=appendMark(props.work,props.info,input,retire||prior.value,!!retire)
    await props.persist(next)
    editing.value=undefined
    if(tab.value==='seed'&&retire){offset.value=0;selected.value=''}
    notice.value=retire?'已撤回标记，保留历史记录。':'已保存'+markKinds[input.kind]+'标记。可在'+(input.kind==='seed'?'「伏笔与回收」':'「角色弧线」')+'查看。'
  }catch(e:any){if(retire)error.value=e.message;else problem.value=e.message}
  finally{setBusy(false)}
}
function discuss(){
  if(author.value&&current.value?.ids.length&&!busy.value)
    emit('discuss',{...props.selection,report:{topic:tab.value,id:current.value.id}})
}
</script>
<template>
  <p v-if="loadingReport" role="status">正在整理全剧报告…</p>
  <section class="story-report kb-stack" v-else-if="report">
    <nav class="tabs" aria-label="报告内容">
      <button v-for="t in tabs" :key="t.id" :aria-pressed="tab===t.id" :disabled="busy" @click="tab=t.id">
        {{t.name}} <small>{{t.n}}</small>
      </button>
    </nav>
    <div v-if="!author" class="preview">
      <strong>{{report.title}} · {{report.coverage}}</strong>
      <p>只看截至本集、同故事线内明确编入的公开事件。隐藏作者标记、原文、限知变化和后续剧情。</p>
    </div>
    <div v-if="tab==='summary'&&levels.length>1" class="levels">
      <button v-for="name in levels" :key="name" :aria-pressed="level===name" @click="level=name">{{name==='全剧'?'范围总览':name}}</button>
    </div>
    <div v-if="tab==='summary'&&level!=='全剧'&&emptyCount" class="kb-row">
      <small class="kb-grow">当前层级有 {{emptyCount}} 项缺少事件依据，未计入摘要。</small>
      <button class="kb-flat" :aria-pressed="includeGaps" @click="includeGaps=!includeGaps">{{includeGaps?'隐藏待补位置':'查看待补位置'}}</button>
    </div>
    <p class="kb-warn" v-if="error" role="alert">{{error}}</p>
    <small class="saved" v-if="notice" role="status">{{notice}}</small>
    <div class="report-body" :class="{single:items.length<2}">
      <aside v-if="items.length>1">
        <input v-if="items.length>8" placeholder="在本栏查找" type="search" aria-label="查找报告条目" v-model="query"/>
        <button v-for="row in list.slice(offset,offset+8)" :key="row.id" :aria-pressed="row.id===current?.id"
          class="pick" @click="selected=row.id"><b>{{row.title}}</b><small>{{row.sub}}</small></button>
        <footer v-if="list.length>8">
          <button class="kb-flat" aria-label="上组条目" :disabled="offset===0" @click="changePage(-8)">←</button>
          <small>{{offset+1}}–{{Math.min(offset+8,list.length)}} / {{list.length}}</small>
          <button class="kb-flat" aria-label="下组条目" :disabled="offset+8>=list.length" @click="changePage(8)">→</button>
        </footer>
      </aside>
      <main v-if="current">
        <section class="headline">
          <div class="kb-row">
            <small class="kb-grow">{{current.sub}}</small>
            <button v-if="author&&current.ids.length" class="link" :disabled="busy" @click="discuss">带着依据构思 <span aria-hidden="true">↗</span></button>
          </div>
          <h3>{{current.title}}</h3>
          <p class="outline">{{current.description}}</p>
          <p class="goals" v-if="goals.length">
            <b>目标轨迹</b>
            <button v-for="(g,i) in goals.slice(0,6)" :key="i" :disabled="!author" :title="position(g.event)"
              @click="emit('focus','event:'+g.event.id)">{{i?'→ ':''}}{{g.text}}</button>
            <small v-if="goals.length>6">另有 {{goals.length-6}} 处，见下方事件</small>
          </p>
          <div class="kb-row" v-if="summary">
            <small>覆盖 {{summary.units-summary.gaps}} / {{summary.units}} 个位置</small>
            <small class="warn" v-if="summary.incomplete">{{summary.incomplete}} 处未完整提取或待核对</small>
            <small class="warn" v-if="summary.conflicts">{{summary.conflicts}} 个事件存在同刻状态分歧</small>
          </div>
        </section>
        <div class="kb-row evidence" v-if="current.ids.length">
          <b class="kb-grow">{{showAll?'全部事件':'事件依据'}} · {{ids.length}} / {{current.ids.length}}</b>
          <button v-if="current.keyIds&&current.keyIds.length!==current.ids.length" class="link"
            @click="showAll=!showAll;limit=8">{{showAll?'只看关键事件':'展开全部事件'}}</button>
        </div>
        <div class="trail">
          <div v-for="(e,i) in details" :key="e.id" class="beat">
            <div class="kb-row">
              <small class="stamp">{{tab==='seed'?(i?'回收':'埋下'):tab==='links'?(i?'结果':'起因'):position(e)}}</small>
              <small v-if="author&&limited(e)" class="warn">限知</small>
              <small v-if="report.conflicts.has(e.id)" class="warn">同刻分歧，待核对</small>
              <button class="link kb-push" v-if="author" :disabled="busy" @click="open(e,undefined,tab==='seed')">＋ 标记剧情</button>
            </div>
            <button class="title" v-if="author" @click="emit('focus','event:'+e.id)">{{e.title}} ↗</button>
            <strong v-else>{{e.title}}</strong>
            <p v-if="e.description" class="kb-prose">{{e.description}}</p>
            <p class="goal" v-for="(c,k) in turns.get(e.id)?.changes" :key="k">
              <b>{{c.key}}</b>　{{c.previous?c.previous+' → ':''}}{{c.value||'已解除'}}
            </p>
            <small v-if="!author&&tab!=='arc'">公开记录 · 时刻 {{e.time}}</small>
            <div v-for="m in grouped.get(e.id)" :key="m.id" class="tag">
              <b>{{markKinds[m.kind]}}</b>
              <span>{{m.entityId?report.entities.get(m.entityId)?.name+' · ':''}}{{m.text}}</span>
              <small>作者标注 V{{m.version}}</small>
              <button class="link" :disabled="busy" @click="open(e,m)">{{m.kind==='seed'&&!m.payoffId?'标记回收':'修订'}}</button>
              <button class="link" :disabled="busy" @click="save(m)">撤回</button>
            </div>
            <p v-if="report.before.has(e.id)&&tab!=='links'">
              <small>明确起因　</small>
              <template v-for="c in report.before.get(e.id)" :key="c.id">
                <button class="link" v-if="author" @click="emit('focus','event:'+c.id)">{{c.title}} ↗</button>
                <span v-else>{{c.title}}　</span>
              </template>
            </p>
            <button v-if="author&&e.source" class="link" :disabled="busy" @click="source(e)">核对原文 · V{{e.source.version}} · {{position(e)}} ↗</button>
          </div>
        </div>
        <button class="link" v-if="ids.length>limit" @click="limit+=12">继续看事件 · 还剩 {{ids.length-limit}} 条</button>
      </main>
      <section v-else class="empty">
        <h3 v-if="query">没有匹配的条目</h3>
        <template v-else-if="tab==='seed'">
          <h3>还没有标记伏笔</h3><p>在摘要里选一个事件，点「标记剧情」再选「伏笔」。以后随时可以加上回收事件。</p>
          <button class="link" @click="tab='summary';level='全剧'">去选事件 →</button>
        </template>
        <template v-else-if="tab==='links'">
          <h3>因果尚待整理</h3><p>只展示明确记录、早于或同刻发生且同故事线的因果。可在「核对资料」里为后续事件指定起因。</p>
        </template>
        <p v-else-if="tab==='thread'">尚无跨篇关联。重复出现的人物组合、目标、阻碍、地点、物件、规则、明确因果和伏笔回收可形成跨篇线索。</p>
        <p v-else>这部分还没有可用记录。</p>
      </section>
    </div>
    <template v-if="author">
      <details v-if="tab==='seed'&&report.candidates.length" class="annotations">
        <summary>悬念候选 {{report.candidates.length}} 处 · 由你决定是否作为伏笔</summary>
        <button v-for="e in report.candidates" :key="e.id" class="link" @click="open(e,undefined,true)">{{e.title}} · 标为伏笔</button>
      </details>
      <details v-if="tab==='links'&&report.missing.length" class="annotations">
        <summary>有 {{report.missing.length}} 条事件的起因不在范围内或需要复核</summary>
        <button class="link" v-for="e in report.missing" :key="e.id" @click="emit('focus','event:'+e.id)">{{e.title}} ↗</button>
      </details>
      <details v-if="report.stale.length" class="annotations">
        <summary>另有 {{report.stale.length}} 条标记的依据已变更或不在范围内</summary>
        <div class="tag" v-for="m in report.stale" :key="m.id">
          <span>{{m.text}} · V{{m.version}}</span>
          <button class="link" v-if="report.byId.has(m.eventId)" @click="open(report.byId.get(m.eventId)!,m)">重新核对</button>
          <button class="link" @click="save(m)">撤回</button>
        </div>
      </details>
      <small class="method">作品修订 {{work.revision}} · {{info?'原著 V'+info.version:'原创'}} · 本次重算 {{computedCount}} 份摘要，复用 {{ready.length-computedCount}} 份。依据已核实事件在本机归纳，未覆盖处保持未知。</small>
    </template>
    <KnowledgeDialog v-if="author&&editing" :title="prior?'修订剧情标记':'标记剧情'" @close="!busy&&(editing=undefined)">
      <form class="kb-stack" @submit.prevent="save()">
        <h4>{{editing.title}}</h4>
        <nav class="levels">
          <button v-for="(name,id) in markKinds" :key="id" type="button" :disabled="!actors.length&&id!=='seed'"
            :aria-pressed="kind===id" @click="kind=id">{{name}}</button>
        </nav>
        <label v-if="kind!=='seed'">角色<select aria-label="标记角色" v-model="who">
          <option v-for="p in actors" :value="p.id" :key="p.id">{{p.name}}</option>
        </select></label>
        <label>{{markKinds[kind]}}内容
          <textarea v-model="text" maxlength="250" required rows="3" aria-label="剧情标记内容" placeholder="写下你从这件事中确认的线索。"></textarea>
        </label>
        <template v-if="kind==='seed'">
          <small>可先留空，后续只能选同一故事线、揭示位置更晚的事件。</small>
          <input v-if="(report.events.length>25)" type="search" v-model="match" placeholder="按标题筛选回收事件" aria-label="筛选回收事件"/>
          <label>回收事件<select v-model="payoff" aria-label="回收事件">
            <option value="">尚未回收</option>
            <option v-for="p in payoffs" :key="p.id" :value="p.id">{{p.title}} · {{position(p)}}</option>
          </select></label>
          <small v-if="payoff&&!payoffs.some(e=>e.id===payoff)" class="kb-warn">原事件不在可选范围，请重新选择。</small>
        </template>
        <small>仅作者可见。会用于此作品的报告，点「带着依据构思」时可预览并排除。</small>
        <p v-if="problem" class="kb-warn" role="alert">{{problem}}</p>
        <div class="kb-row">
          <button type="button" class="kb-flat kb-push" :disabled="busy" @click="editing=undefined">取消</button>
          <button class="kb-primary" :disabled="!text.trim()||busy||kind==='seed'&&!!payoff&&!payoffs.some(e=>e.id===payoff)">确认标记</button>
        </div>
      </form>
    </KnowledgeDialog>
  </section>
  <p v-else class="kb-note">当前范围已经变化或分集需要复核，请重新选择。</p>
</template>
<style scoped>
.story-report {container-type:inline-size;overflow-wrap:anywhere}
.tabs,.levels,.tag,footer,.goals{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.tabs{border-bottom:1px solid var(--kb-line);gap:6px 24px}
.story-report :is(.tabs button,.levels button,.pick,.link,.title,.goals button){border:none;background:none}
.tabs button{padding:7px 1px 12px;border-radius:0;font-size:15px;color:var(--kb-muted)}
.tabs small{margin-left:4px;font-size:12px}
.tabs button:is(:hover,[aria-pressed=true]),.tabs button[aria-pressed=true] small{color:var(--kb-accent)}
.tabs button[aria-pressed=true]{box-shadow:0 2px var(--kb-accent)}
.levels button{font-size:13px;padding:6px 11px;border-radius:15px;color:var(--kb-muted)}
.levels button:is(:hover,[aria-pressed=true]),.pick:is(:hover,[aria-pressed=true]){background:#80dfce14;color:var(--kb-accent)}
.report-body{display:grid;grid-template-columns:minmax(194px,24%) minmax(0,1fr);gap:24px;align-items:start}
.report-body.single{grid-template-columns:minmax(0,1fr)}
.report-body main,.report-body aside,.headline,.empty,.preview,.annotations{min-width:0}
.report-body aside{padding:10px;border:1px solid var(--kb-line);border-radius:15px;display:grid;gap:4px;grid-template-columns:minmax(0,1fr)}
.pick{display:grid;text-align:left;gap:4px;padding:10px;grid-template-columns:minmax(0,1fr)}
.pick b,.pick small{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.pick b{font-size:14px}
.pick small{font-size:12px}
footer{justify-content:center}
.headline,.empty,.preview,.annotations{padding:18px 22px;border-radius:15px;background:linear-gradient(115deg,#202539,#1c2c34);border:1px solid var(--kb-line)}
.headline h3,.empty h3{font-size:21px;margin:6px 0 9px}
.headline .outline{white-space:pre-line}
.headline p{color:#d4dbea;line-height:1.8;margin-bottom:9px}
.story-report .link{padding:4px 0;color:var(--kb-accent);font-size:13px}
.link:hover,.title:hover{text-decoration:underline}
.evidence{margin:20px 0 9px}
.evidence b{font-size:14px;color:var(--kb-muted)}
.goals button{color:#edd0a1;padding:3px 0;opacity:1}
.goals b{font-size:13px}
.trail{padding-inline-start:9px}
.beat{position:relative;padding:0 12px 24px 26px}
.beat:not(:last-child):before{content:'';position:absolute;top:15px;bottom:-14px;left:0;border-left:1px solid #80dfce42}
.beat:after{content:'';position:absolute;left:-4px;top:9px;border-radius:50%;width:9px;height:9px;background:#88dacb;box-shadow:0 0 0 4px #80dfce19}
.beat .title{display:block;padding:4px 0;font-size:17px;font-weight:600;text-align:left;color:#eef4f8}
.beat .kb-prose{margin:6px 0}
.beat .stamp{color:var(--kb-accent);max-width:80%}
.beat .goal{padding:3px 0;color:#e3d2fa}
.story-report .warn,.tag b,.annotations summary{color:#f3c485}
.tag{background:#ffffff06;padding:8px 13px;margin:10px 0;border-radius:8px;gap:10px}
.tag span{flex:1;min-width:110px}
.tag b,.tag span{font-size:14px}
.annotations>button{display:block;text-align:left}
.story-report .saved{color:var(--kb-accent)}
.method{border-top:1px solid var(--kb-line);padding-top:12px}
.story-report form select{width:100%;text-overflow:ellipsis}
@container(max-width:680px){
 .tabs{gap:4px 14px}
 .tabs button{font-size:13px;padding:5px 0}
 .levels{gap:2px}
 .levels button{padding:6px 9px}
 .report-body{grid-template-columns:minmax(0,1fr);gap:12px}
 .report-body aside{display:flex;overflow:auto;scrollbar-width:thin;align-items:center;padding:7px;gap:4px}
 .report-body aside>*{flex:none;max-width:165px}
 .pick{padding:8px}
 .headline,.empty,.preview,.annotations{padding:14px}
 .beat{padding-right:0;padding-left:16px}
 .beat .stamp{max-width:70%}
 .headline h3{font-size:18px}
 .beat .title{font-size:16px}
 .headline small.kb-grow{flex-basis:auto}
}
</style>
