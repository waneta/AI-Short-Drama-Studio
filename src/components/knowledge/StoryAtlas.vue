<script lang="ts">
// Keep a reader's place while visiting a graph node. Never persist private
// titles or share a cursor with a reloaded work or a different revision.
const bookmarks=new WeakMap<Work,{scope:AtlasSelection;segment:number;unit:number;event:number;report:boolean}>()
</script>
<script setup lang="ts">
import {computed,nextTick,onBeforeUnmount,ref,watch} from 'vue'
import HomeIcon from '@/components/common/HomeIcon.vue'
import StoryReportPanel from './StoryReportPanel.vue'
import type {Work,SourceInfo,SourceRef} from '@/services/knowledge/types'
import {firstStoryChapter} from '@/services/knowledge/guide'
import {graphKey} from '@/services/knowledge/graphTypes'
import {storyAtlas,atlasPosition,limited,type AtlasSelection} from '@/services/knowledge/storyAtlas'

const props=defineProps<{work:Work;info:SourceInfo|null;persist:(work:Work)=>Promise<Work>}>()
const emit=defineEmits<{focus:[key:string];discuss:[selection:AtlasSelection];source:[source:SourceRef];busy:[state:boolean]}>()
const report=ref(false),preview=ref(false),busy=ref(false),until=ref('')
function updateBusy(value:boolean){busy.value=value;emit('busy',value)}
const mode=ref<AtlasSelection['mode']>('all')
const episodeScope=computed(()=>mode.value==='episode'||mode.value==='season')
const branches=computed(()=>[...new Set(props.work.events.filter(e=>!e.inferred&&!e.rejected&&e.branch).map(e=>e.branch))])
const episodes=computed(()=>[...props.work.episodes].sort((a,b)=>a.order-b.order))
const seasons=computed(()=>[...new Set(episodes.value.map(e=>e.plan?.season||'').filter(Boolean))])
const branch=ref(''),season=ref(''),episodeId=ref(''),from=ref(1),to=ref(1)
watch([()=>props.work.id,()=>props.info?.version],()=>{
  const saved=bookmarks.get(props.work)?.scope
  const choice=saved&&saved.revision===props.work.revision&&saved.version===(props.info?.version||0)?saved:undefined
  report.value=!!choice&&!!bookmarks.get(props.work)?.report
  preview.value=false
  until.value=episodes.value[0]?.id||''
  mode.value=choice?.mode||'all'
  branch.value=choice?.branch||branches.value[0];season.value=choice?.season||seasons.value[0]
  episodeId.value=choice?.episodeId||episodes.value[0]?.id
  from.value=choice?.from||firstStoryChapter(props.info);to.value=choice?.to||props.info?.chapters.length||1
},{immediate:true})
const selection=computed<AtlasSelection>(()=>({
  workId:props.work.id,revision:props.work.revision,version:props.info?.version||0,mode:mode.value,
  ...(mode.value==='branch'?{branch:branch.value}:mode.value==='season'?{season:season.value}:
    mode.value==='episode'?{episodeId:episodeId.value}:mode.value==='chapters'?{from:from.value,to:to.value}:{})
}))
const atlas=computed(()=>storyAtlas(props.work,props.info,selection.value))
const active=ref(0),unit=ref(-1),event=ref(0),pageSize=10
const seenPeople=ref(6),seenLinks=ref(5),seenGaps=ref(12)
const segment=computed(()=>atlas.value?.segments[active.value])
const chapter=computed(()=>segment.value?.rows[unit.value])
const events=computed(()=>chapter.value?.events??segment.value?.events??[])
const offset=computed(()=>Math.floor(event.value/pageSize)*pageSize)
const people=computed(()=>new Map(atlas.value?.people.map(p=>[p.entity.id,p.entity.name])))
const cast=(ids:string[])=>[...new Set(ids)].filter(id=>people.value.has(id))
const rail=ref<HTMLElement>()
function follow(){
  // Move the chapter strip only, without jumping the entire workspace.
  void nextTick(()=>{
    const nav=rail.value
    const item=nav?.children[active.value] as HTMLElement|undefined
    if(nav&&item)nav.scrollLeft=item.offsetLeft-(nav.clientWidth-item.offsetWidth)/2
  })
}
function select(i:number){
  active.value=i;unit.value=-1;event.value=0
  follow()
}
watch(atlas,a=>{
  const mark=bookmarks.get(props.work)
  if(mark&&JSON.stringify(mark.scope)===JSON.stringify(selection.value)&&a?.segments[mark.segment]){
    active.value=mark.segment;unit.value=mark.unit;event.value=mark.event
    follow()
  }else select(Math.max(0,a?.segments.findIndex(s=>s.events.length)||0))
  bookmarks.delete(props.work)
  seenPeople.value=6;seenLinks.value=5;seenGaps.value=12
},{immediate:true})
onBeforeUnmount(()=>{
  if(atlas.value)bookmarks.set(props.work,{scope:selection.value,segment:active.value,unit:unit.value,event:event.value,report:report.value})
})
function narrow(){
  const s=segment.value
  if(!s)return
  from.value=chapter.value?.number??s.rows[0].number
  to.value=chapter.value?.number??s.rows.at(-1)!.number
  mode.value='chapters'
}
const focus=(kind:'entity'|'event',id:string)=>emit('focus',graphKey(kind,id))
const reading=ref<HTMLElement>()
function move(i:number){
  event.value=i
  void nextTick(()=>reading.value?.scrollIntoView({block:'nearest'}))
}
const readingTitle=computed(()=>{
  const rows=segment.value?.rows
  if(!rows)return ''
  return chapter.value?.title|| (rows.length===1?rows[0].title:rows[0].title+' 至 '+rows.at(-1)!.title)
})
const canNarrow=computed(()=>segment.value?.label.startsWith('目录')&&mode.value!=='branch'&&
  (mode.value!=='chapters'||(chapter.value?.number??segment.value.rows[0].number)!==from.value||
    (chapter.value?.number??segment.value.rows.at(-1)!.number)!==to.value))
const pane=ref<'people'|'links'>('people')
</script>
<template>
  <section class="story-atlas kb-stack">
    <header class="kb-row">
      <h2>全剧脉络</h2>
      <template v-if="preview">
        <small class="author">观众预览 · 仅公开事件</small>
        <label class="kb-inline">看到
          <select v-model="until" aria-label="观众看到哪一集">
            <option v-for="e in episodes" :key="e.id" :value="e.id">第 {{e.order}} 集</option>
          </select>
        </label>
        <button class="kb-flat kb-push" @click="preview=false">退出预览，回到作者视角</button>
      </template>
      <template v-else>
      <small class="author">作者视角 · 含限知剧情</small>
      <nav class="views" aria-label="脉络内容">
        <button :aria-pressed="!report" :disabled="busy" @click="report=false">读剧情</button>
        <button :aria-pressed="report" :disabled="busy" @click="report=true">全剧报告</button>
      </nav>
      <button v-if="episodes.length" class="kb-flat" :disabled="busy" @click="preview=true">观众预览</button>
      <button v-if="!report" class="kb-primary kb-push" :disabled="!atlas?.events.length" @click="emit('discuss',selection)">
        <HomeIcon name="wand" :size="16"/>围绕此范围构思
      </button>
      </template>
    </header>
    <StoryReportPanel v-if="preview" :work="work" :info="info" :selection="selection" :episode-id="until" :persist="persist"/>
    <template v-else>
    <div class="atlas-overview" :inert="busy">
      <div class="kb-row range">
        <label class="kb-inline">{{report?'报告范围':'构思范围'}}
          <select v-model="mode" aria-label="总览范围">
            <option value="all">整部作品</option>
            <option value="branch" :disabled="!branches.length">故事线</option>
            <option value="chapters" :disabled="!info?.chapters.length">章节范围</option>
            <option value="season" :disabled="!seasons.length">整季</option>
            <option value="episode" :disabled="!episodes.length">单集</option>
          </select>
        </label>
        <select v-if="mode==='branch'" v-model="branch" aria-label="故事线"><option v-for="name in branches" :key="name">{{name}}</option></select>
        <select v-if="mode==='season'" v-model="season" aria-label="选择季"><option v-for="name in seasons" :key="name">{{name}}</option></select>
        <select v-if="mode==='episode'" v-model="episodeId" aria-label="选择分集">
          <option v-for="ep in episodes" :key="ep.id" :value="ep.id">第 {{ep.order}} 集 · {{ep.title}}</option>
        </select>
        <template v-if="mode==='chapters'">
          <label class="kb-inline">目录起点<input type="number" min="1" :max="info?.chapters.length" v-model.number="from"></label>
          <label class="kb-inline">终点<input type="number" min="1" :max="info?.chapters.length" v-model.number="to"></label>
        </template>
        <div v-if="atlas" class="stats kb-push">
          <span>{{atlas.events.length}} 个事件</span><span>{{atlas.people.length}} 位角色</span><span>{{atlas.links.length}} 条因果</span>
        </div>
      </div>
      <small v-if="mode==='chapters'&&atlas">{{info?.chapters[from-1]?.title}} 至 {{info?.chapters[to-1]?.title}}</small>
      <p v-if="!atlas" class="kb-warn" role="alert">{{mode==='chapters'?'请按目录序号选择起止范围，包含卷首在内共 '+info?.chapters.length+' 项。':'所选范围已变更，请重新选择。'}}</p>
      <template v-else>
        <nav v-if="!report&&atlas.segments.length" ref="rail" class="chapter-strip" aria-label="剧情分段">
          <button v-for="(s,i) in atlas.segments" :key="i" :aria-pressed="i===active" @click="select(i)"
            :title="s.label+' · '+s.rows[0].title" :class="{empty:!s.events.length}">
            <span class="station"><i></i></span>
            <b>{{s.rows.length===1?s.rows[0].title:s.label}}</b>
            <small>{{s.events.length?'事件 '+s.events.length:'待补充'}}{{s.rows.length>1?' · 覆盖 '+s.covered+'/'+s.rows.length:''}}</small>
          </button>
        </nav>
        <details class="coverage">
          <summary><span v-if="atlas.count">{{atlas.progress}}</span><span v-if="atlas.manual">{{atlas.count?' · ':''}}手动事件 {{atlas.manual}} 个</span>
            <span v-if="!atlas.count&&!atlas.manual">收录范围</span>
            <span v-if="atlas.gaps.length" class="amber"> · {{atlas.gaps.length}} {{episodeScope?'集':'章'}}待补充</span>
          </summary>
          <p>{{episodeScope?'只统计各集明确引用且在本集范围内的事件，重复事件按首次引用定位。':'仅统计已采用、来源有效的事件。目录含卷首，默认从正文开始，跳过空章。手动事件按剧情时刻排列。'}}</p>
          <div v-if="atlas.gaps.length" class="kb-scroll gaps">
            <p v-for="(row,i) in atlas.gaps.slice(0,seenGaps)" :key="i">{{row.number}} · {{row.title}}　{{row.status}}</p>
            <button v-if="atlas.gaps.length>seenGaps" @click="seenGaps+=30">查看更多缺口</button>
          </div>
        </details>
        <p v-if="!atlas.events.length" class="empty-notice">{{episodeScope?'请检查分集引用的事件和原文版本。':'这个范围还没有可用的事件。可以换个范围，或先在资料核对中采用事件。'}}</p>
      </template>
    </div>
    <StoryReportPanel v-if="report" :work="work" :info="info" :selection="selection" :persist="persist"
      @busy="updateBusy" @source="emit('source',$event)" @focus="emit('focus',$event)" @discuss="emit('discuss',$event)"/>
    <div v-else-if="atlas?.events.length&&segment" class="reading-grid">
      <section class="reader">
        <div ref="reading" class="kb-row">
          <div class="kb-grow">
            <small class="marker">{{segment.label}} · {{events.length}} 个事件{{(chapter||segment.rows[0]).status&&(chapter||segment.rows.length===1)?' · '+(chapter||segment.rows[0]).status:''}}</small>
            <h3>{{readingTitle}}</h3>
          </div>
          <button v-if="canNarrow" class="link" @click="narrow">只看这段</button>
        </div>
        <select v-if="segment.rows.length>1" class="unit" aria-label="本段内选择章节或分集" v-model="unit" @change="event=0">
          <option :value="-1">这段的全部事件</option>
          <option v-for="(row,i) in segment.rows" :key="i" :value="i">{{row.number}} · {{row.title}} · {{row.events.length}} 个事件 {{row.status}}</option>
        </select>
        <p v-if="!events.length" class="empty-notice">这里还没有已采用的事件。</p>
        <div v-else class="thread">
          <article v-for="(e,i) in events.slice(offset,offset+pageSize)" :key="e.id" :class="{active:event===offset+i}">
            <button class="entry" :aria-expanded="event===offset+i" @click="event=offset+i">
              <small>{{e.source?((segment.rows.length>1&&!chapter?'目录 '+e.source.chapter+' · ':'')+'第 '+e.source.paragraph+' 段'):'时刻 '+e.time}}</small>
              <b>{{e.title}}</b>
              <span v-if="limited(e)" class="amber">限知</span>
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M4 2l5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>
            </button>
            <div v-if="event===offset+i" class="event-body">
              <p class="kb-prose">{{e.description||'还没有事件描述。'}}</p>
              <div class="cast" v-if="cast(e.entityIds).length">
                <button v-for="id in cast(e.entityIds)" :key="id" @click="focus('entity',id)" :title="'查看档案 · '+people.get(id)">{{people.get(id)}}</button>
              </div>
              <div class="kb-row">
                <small class="kb-grow">{{atlasPosition(e)}}</small>
                <button class="link" @click="focus('event',e.id)">在图谱中查看 <span aria-hidden="true">↗</span></button>
              </div>
            </div>
          </article>
        </div>
        <div v-if="events.length>pageSize" class="kb-row pages">
          <button class="link" :disabled="!offset" @click="move(offset-pageSize)">上一页</button>
          <small>{{offset+1}}–{{Math.min(offset+pageSize,events.length)}} / {{events.length}}</small>
          <button class="link" :disabled="offset+pageSize>=events.length" @click="move(offset+pageSize)">下一页</button>
        </div>
      </section>
      <aside class="connections">
        <div class="switcher">
          <button :aria-pressed="pane==='people'" @click="pane='people'">出场角色 <span>{{atlas.people.length}}</span></button>
          <button :aria-pressed="pane==='links'" @click="pane='links'">因果 <span>{{atlas.links.length}}</span></button>
        </div>
        <small class="scope-title">{{atlas.title}}</small>
        <template v-if="pane==='people'">
          <button class="person" v-for="p in atlas.people.slice(0,seenPeople)" :key="p.entity.id" @click="focus('entity',p.entity.id)">
            <span class="initial">{{Array.from(p.entity.name)[0]}}</span>
            <span><b>{{p.entity.name}}</b><small>{{p.segments.size}} 段 · {{p.events.size}} 个事件</small></span>
            <span class="arrow" aria-hidden="true">↗</span>
          </button>
          <button v-if="seenPeople<atlas.people.length" class="link" @click="seenPeople+=15">更多角色</button>
          <p v-if="!atlas.people.length">还没有关联角色。</p>
        </template>
        <template v-else>
          <small>只显示已记录的因果 · {{atlas.crossing.length}} 条跨段</small>
          <div v-for="(link,i) in atlas.links.slice(0,seenLinks)" :key="i" class="connection">
            <button :title="atlasPosition(link.cause)" @click="focus('event',link.cause.id)">{{link.cause.title}} ↗</button>
            <small>↓ 导致 · {{atlas.segments[link.from].label}} → {{atlas.segments[link.to].label}}</small>
            <button :title="atlasPosition(link.effect)" @click="focus('event',link.effect.id)">{{link.effect.title}} ↗</button>
          </div>
          <button v-if="seenLinks<atlas.links.length" class="link" @click="seenLinks+=10">更多因果</button>
          <p v-if="!atlas.links.length">这段剧情还没有记录因果。</p>
        </template>
      </aside>
    </div>
    </template>
  </section>
</template>
<style scoped>
.views{display:flex;gap:2px;border-radius:12px;background:#0f141d;padding:3px}
.views button{border:0;border-radius:9px;background:transparent;padding:7px 14px;color:var(--kb-muted)}
.views button[aria-pressed=true]{background:#23423f;color:var(--kb-accent)}
.story-atlas header{row-gap:10px}
.story-atlas{overflow-wrap:anywhere;--violet:#c5b2ef;--amber:#e6bd85;container-type:inline-size}
.story-atlas :is(header button,.stats,.switcher,.cast,.person,.entry){display:flex;align-items:center;gap:8px}
.author,.story-atlas .amber{color:var(--amber)}
.atlas-overview,.connections{background:#1a202b;border:1px solid var(--kb-line);border-radius:16px;min-width:0;padding:18px 22px}
.atlas-overview{background:linear-gradient(120deg,#1d2b33 0%,#1b212e 48%,#202333)}
.range{margin-bottom:8px}
.range :is(input,select),.unit{padding:6px 10px;text-overflow:ellipsis;background:#141820}
.stats{font-size:13px;color:#c4cedb;flex-wrap:wrap;gap:12px}
.stats span:first-child{color:var(--kb-accent)}
.chapter-strip{display:flex;overflow:auto;position:relative;padding:8px 1px 10px;scrollbar-width:thin;scrollbar-color:#4e6271 transparent}
.chapter-strip button{position:relative;flex:1 0 128px;display:grid;grid-template-columns:minmax(0,1fr);justify-items:center;border:0;background:transparent;padding:6px 0 8px;gap:4px;color:#b8c3d3}
.chapter-strip button:is([aria-pressed=true],:hover){color:var(--kb-accent);background:#80dfce0a}
.chapter-strip button:focus-visible{outline-offset:-2px}
.chapter-strip b{max-width:95%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding-inline:7px}
.chapter-strip .station{display:flex;width:100%;align-items:center;height:30px}
.station:before,.station:after{content:'';flex:1;height:2px;background:#44615f}
.station i{width:11px;height:11px;border-radius:50%;background:#69928f;border:2px solid #1b2531}
.empty .station i{background:var(--amber)}
.chapter-strip [aria-pressed=true] .station i{width:15px;height:15px;background:var(--kb-accent);box-shadow:0 0 0 5px #80dfce25}
.chapter-strip [aria-pressed=true] small,.story-atlas .marker{color:var(--kb-accent)}
.coverage{font-size:13px;color:var(--kb-muted);padding-top:10px;border-top:1px solid var(--kb-line)}
.coverage p,.gaps{margin-top:8px;max-height:195px}
.reading-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(240px,29%);gap:clamp(16px,3cqw,36px);align-items:start}
.reader{min-width:0;padding:6px 0 0 8px}
.reader h3{font-size:21px;margin-top:4px}
.unit{width:100%;margin-top:12px}
.story-atlas :is(.link,.person,.connection button,.entry,.switcher button){background:transparent;border:0}
.story-atlas .link{color:var(--kb-accent);padding:4px 0;font-size:13px}
.story-atlas :is(.link,.connection button):hover{text-decoration:underline}
.thread{margin-top:16px;padding-left:23px}
.thread article{position:relative;padding:0;border-bottom:0}
.thread article:before{position:absolute;content:'';top:0;bottom:0;left:-19px;width:1px;background:#35434e}
.thread article:first-child:before{top:25px}
.thread article:last-child:before{bottom:auto;height:25px}
.thread article:only-child:before{display:none}
.thread article:after{position:absolute;content:'';left:-22px;top:22px;width:7px;height:7px;border-radius:50%;background:#526371}
.thread article.active:after{background:var(--kb-accent);box-shadow:0 0 0 4px #80dfce1c}
.thread article.active{background:linear-gradient(105deg,#1c302f,#1b2531);border-radius:12px;margin-bottom:6px}
.thread .entry{width:100%;text-align:left;padding:14px 15px;gap:14px;color:#dee4ec}
.thread .entry:where(:hover),.thread .active .entry{color:var(--kb-accent)}
.entry small{font-size:12px;flex:none}
.entry b{font-size:15px;font-weight:550}
.entry svg{margin-left:auto;flex:none;color:#a1acbd}
.active .entry svg{transform:rotate(90deg)}
.entry .amber{font-size:12px;flex:none}
.event-body{padding:0 16px 12px}
.event-body p{font-size:15px;line-height:1.9;color:#dce7eb}
.event-body .kb-row{margin-top:12px}
.event-body small{font-size:12px}
.cast{flex-wrap:wrap;margin-top:12px}
.cast button{padding:2px 9px;font-size:13px;color:var(--violet);background:#c5b2ef0d;border-color:#c5b2ef26;border-radius:15px}
.pages{justify-content:center;margin-top:12px}
.empty-notice{margin-block:20px}
.connections{padding:12px 18px}
.switcher{border-bottom:1px solid var(--kb-line)}
.switcher button{border-radius:0;padding:6px 0 10px;color:var(--kb-muted);margin-right:12px}
.switcher button[aria-pressed=true]{box-shadow:0 2px 0 var(--kb-accent);color:var(--kb-accent)}
.switcher span{font-size:12px}
.scope-title{display:block;margin:14px 0 5px}
.connections .person{gap:12px;width:100%;text-align:left;padding:10px 0}
.connections .person:hover{color:var(--kb-accent)}
.person small{display:block;font-size:12px}
.initial{display:grid;place-items:center;width:34px;height:34px;flex:none;color:var(--violet);background:#c5b2ef17;border-radius:50%}
.person:nth-child(3n) .initial{color:var(--amber);background:#e6bd8517}
.person:nth-child(3n+1) .initial{color:var(--kb-accent);background:#80dfce17}
.arrow{margin-left:auto;color:var(--kb-muted)}
.connection{display:grid;gap:6px;padding:14px 0;border-top:1px solid var(--kb-line)}
.connection button{text-align:left;padding:0}
.connection small{color:var(--amber)}
@container(max-width:730px){
  .reading-grid{grid-template-columns:minmax(0,1fr)}
  .stats{margin-left:0}
  .atlas-overview{padding:14px}
  .reader{padding:2px 0 0 5px}
  .thread .entry{padding-inline:10px;gap:8px}
  .thread{padding-left:17px}
  .event-body{padding-inline:12px}
  .story-atlas header .kb-primary{margin-left:0}
}
</style>
