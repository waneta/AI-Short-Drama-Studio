<script setup lang="ts">
import {computed,nextTick,onBeforeUnmount,ref,shallowRef,watch} from 'vue'
import type {Work,SourceInfo,SourceRef,Entity,StoryEvent} from '@/services/knowledge/types'
import {availableAt} from '@/services/knowledge/state'
import {beliefContext} from '@/services/knowledge/beliefs'
import {needsReview,planNeedsReview} from '@/services/knowledge/revisions'
import {queryGraph} from '@/services/knowledge/graphApi'
import GraphOrbit from './GraphOrbit.vue'
import ClaimInspector from './ClaimInspector.vue'
import ProductionTrace from './ProductionTrace.vue'
import {GRAPH_PAGE,graphKinds,graphKey,type GraphKind,type GraphPage,type GraphNode} from '@/services/knowledge/graphTypes'

const props=defineProps<{work:Work;info:SourceInfo|null;focusKey?:string}>()
const emit=defineEmits<{source:[source:SourceRef,key?:string];go:[tab:number,id?:string];memory:[id?:string];discuss:[key:string]}>()
const episodeId=ref(''),viewerId=ref(''),query=ref(''),kind=ref<GraphKind|''>('')
const episodes=computed(()=>[...props.work.episodes].sort((a,b)=>a.order-b.order))
const episode=computed(()=>episodes.value.find(e=>e.id===episodeId.value))
const characterBeliefView=computed(()=>episode.value&&viewerId.value&&
  beliefContext(props.work,props.info,episode.value,viewerId.value).guarded)
const characters=computed(()=>{
  const ep=episode.value
  if(!ep||planNeedsReview(ep,props.info))return []
  return props.work.entities.filter(e=>e.kind==='角色'&&availableAt(e,ep)&&
    (!e.source||!!props.info&&!needsReview(e.source,props.info)))
})
const kinds=computed(()=>(Object.keys(graphKinds) as GraphKind[]).filter(k=>!episodeId.value||['entity','event','relation'].includes(k)))
const page=shallowRef<GraphPage>()
const offset=ref(0),neighborOffset=ref(0),group=ref(0)
const focus=ref(''),history=ref<{key:string;offset:number;group:number}[]>([])
const current=computed(()=>page.value?.focus)
const discussable=computed(()=>current.value&&['entity','event','relation'].includes(current.value.kind))
const pending=ref(false),error=ref('')
const list=ref<HTMLElement>(),details=ref<HTMLElement>()
const evidence=ref<HTMLDetailsElement>(),claims=ref<InstanceType<typeof ClaimInspector>>()
function showTimeline(){
  if(!evidence.value||episodeId.value||pending.value)return
  evidence.value.open=true
  claims.value?.openTimeline()
}
const groupSize=ref(5)
const filters=ref(false),browse=ref(false)
const scopeLabel=computed(()=>episode.value?'第 '+episode.value.order+' 集 · '+(viewerId.value?
  characters.value.find(c=>c.id===viewerId.value)?.name||'角色':'观众'):'作者视角')
function arrange(compact:boolean){
  const size=compact?4:5
  if(size!==groupSize.value){group.value=Math.floor(group.value/size)*size;groupSize.value=size}
}
function toggleBrowse(){browse.value=!browse.value;filters.value=false}
function toggleFilters(){filters.value=!filters.value;browse.value=false}
function hideTools(){browse.value=filters.value=false}
function find(){browse.value=true;filters.value=false;reset('',220)}

const neighbors=computed(()=>page.value?.neighbors.slice(group.value,group.value+groupSize.value)||[])
const rangeStart=computed(()=>neighborOffset.value+group.value)
let ticket=0, timer:ReturnType<typeof setTimeout>|undefined
function invalidate(){
  ticket++
  clearTimeout(timer)
}
onBeforeUnmount(invalidate)
function load(delay=0,scroll=false){
  invalidate()
  const token=ticket
  error.value='';pending.value=true
  const run=async()=>{
    try{
      const result=await queryGraph(props.work,props.info,{
        episodeId:episodeId.value||undefined,viewerId:viewerId.value||undefined,
        query:query.value.trim(),kind:kind.value||undefined,focus:focus.value||undefined,
        offset:offset.value,neighborOffset:neighborOffset.value
      })
      if(token!==ticket)return
      page.value=result
      if(scroll){
        await nextTick()
        if(token===ticket&&details.value&&details.value.getBoundingClientRect().top>window.innerHeight/2)
          details.value.scrollIntoView({block:'start'})
      }
    }catch(e){
      if(token===ticket){page.value=undefined;error.value=e instanceof Error?e.message:'无法读取图谱，请刷新作品。'}
    }finally{if(token===ticket)pending.value=false}
  }
  if(delay)timer=setTimeout(run,delay)
  else void run()
}
function reset(key='',delay=0){
  page.value=undefined;focus.value=key;offset.value=neighborOffset.value=group.value=0
  history.value=[]
  load(delay)
}
// Only seed the first author visit. Subsequent searches, audience changes
// and paging always use the server's own selection in that exact scope.
function initialFocus(){
  if(props.focusKey)return props.focusKey
  const valid=(v:Entity|StoryEvent)=>!v.inferred&&!v.rejected&&(!v.source||!!props.info&&!needsReview(v.source,props.info))
  const entities=new Map(props.work.entities.filter(valid).map(e=>[e.id,e]))
  const appearances=new Map<string,number>()
  for(const event of props.work.events){
    if(!valid(event)||!event.entityIds.every(id=>entities.has(id)))continue
    for(const id of new Set(event.entityIds))appearances.set(id,(appearances.get(id)||0)+1)
  }
  let best='',highest=0
  for(const e of entities.values()){
    const score=appearances.get(e.id)||0
    if(e.kind==='角色'&&score>highest){best=e.id;highest=score}
  }
  return best?graphKey('entity',best):''
}
function changeScope(id:string,viewer=''){
  episodeId.value=id;viewerId.value=viewer
  kind.value='';query.value=''
  reset()
}
watch(()=>[props.work.id,props.work.revision,props.info?.version,props.focusKey] as const,(_,old)=>{
  if(!old||props.work.id!==old[0]||props.focusKey!==old[3]){
    episodeId.value=viewerId.value=query.value=kind.value=''
    hideTools()
    reset(initialFocus())
  }else{
    // Never silently expand a restricted view to author scope after a revision.
    if((episodeId.value&&!episode.value)||(viewerId.value&&!characters.value.some(c=>c.id===viewerId.value))){
      invalidate();page.value=undefined;pending.value=false;history.value=[]
      error.value='先前的视角已失效，请重新选择查看范围。'
      return
    }
    reset()
  }
},{immediate:true})
function stepList(delta:number){
  offset.value+=delta*GRAPH_PAGE
  focus.value=''
  neighborOffset.value=group.value=0;history.value=[]
  if(list.value)list.value.scrollTop=0
  load()
}
function select(key:string,scroll=true){
  if(pending.value)return
  hideTools()
  if(current.value?.key===key){
    if(scroll)details.value?.scrollIntoView({block:'nearest'})
    return
  }
  if(current.value){
    history.value.push({key:current.value.key,offset:neighborOffset.value,group:group.value})
    if(history.value.length>32)history.value.shift()
  }
  focus.value=key;neighborOffset.value=group.value=0
  load(0,scroll)
}
function back(){
  const last=history.value.pop()
  if(!last)return
  focus.value=last.key;neighborOffset.value=last.offset;group.value=Math.floor(last.group/groupSize.value)*groupSize.value
  load()
}
function stepNeighbors(delta:number){
  const next=group.value+delta*groupSize.value
  if(next>=0&&next<GRAPH_PAGE){group.value=next;return}
  neighborOffset.value+=delta*GRAPH_PAGE
  group.value=delta>0?0:GRAPH_PAGE-groupSize.value
  load()
}
function stepLinkList(delta:number){
  neighborOffset.value+=delta*GRAPH_PAGE
  group.value=0
  load()
}
function showAll(){hideTools();query.value='';kind.value='';reset()}
function title(n:GraphNode){return graphKinds[n.kind]+' · '+n.title}
function linkText(row:GraphPage['neighbors'][number]){
  return row.link.from===current.value?.key?
    current.value.title+' → '+row.link.label+' → '+row.node.title:
    row.node.title+' → '+row.link.label+' → '+current.value?.title
}
</script>
<template>
  <section class="graph-explorer" @keydown.esc="hideTools">
    <header class="bar">
      <h2>创作图谱</h2>
      <div class="find">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>
        <input aria-label="搜索图谱" type="search" maxlength="300" v-model="query" @input="find"
          @keydown.enter="hideTools" placeholder="搜索名称、别名或关键词">
      </div>
      <button class="mode" aria-label="筛选与视角" :aria-expanded="filters" :class="{selected:episodeId||kind}" @click="toggleFilters">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7h3m4 0h11M3 17h11m4 0h3"/><circle cx="8" cy="7" r="2"/><circle cx="16" cy="17" r="2"/></svg>
        <span>{{scopeLabel}}{{kind?' · '+graphKinds[kind]:''}}</span><span aria-hidden="true">⌄</span>
      </button>
      <button class="mode" aria-label="浏览资料" :aria-expanded="browse" @click="toggleBrowse">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13M3 6h.5M3 12h.5M3 18h.5"/></svg>
        浏览资料
      </button>
    </header>
    <section v-if="filters" class="scope kb-panel kb-stack">
      <div class="kb-row">
        <label class="kb-grow">查看范围
          <select aria-label="图谱查看范围" :value="episodeId" @change="changeScope(($event.target as HTMLSelectElement).value)">
            <option value="">整部作品 · 作者视角</option>
            <option v-for="ep in episodes" :key="ep.id" :value="ep.id">第 {{ep.order}} 集</option>
          </select>
        </label>
        <label class="kb-grow" v-if="episodeId">谁能知道
          <select aria-label="图谱角色视角" :value="viewerId" @change="changeScope(episodeId,($event.target as HTMLSelectElement).value)">
            <option value="">观众可见</option>
            <option v-for="e in characters" :key="e.id" :value="e.id">{{e.name}}</option>
          </select>
        </label>
        <label class="kb-grow">资料类型
          <select aria-label="图谱资料类型" v-model="kind" @change="reset()">
            <option value="">全部类型</option>
            <option v-for="k in kinds" :key="k" :value="k">{{graphKinds[k]}}{{page?.counts[k]!=null?' · '+page.counts[k]:''}}</option>
          </select>
        </label>
      </div>
      <div class="kb-row">
        <small class="kb-grow" v-if="characterBeliefView">这个角色有独立认知，仅显示此时能表达的内容。</small>
        <small class="kb-grow" v-else-if="episodeId">仅显示本集此时可知的档案、事件与关系。</small>
        <small class="kb-grow" v-else>作者能看到后续剧情和秘密。选择分集即可检查观众或角色知道什么。</small>
        <button v-if="!episodeId" class="kb-flat" @click="emit('memory')">查看作品记忆</button>
        <button @click="hideTools">收起筛选</button>
      </div>
    </section>
    <div class="kb-row kb-note" v-if="error">
      <p class="kb-warn kb-grow" role="alert">{{error}}</p>
      <button @click="load()">重试</button>
    </div>
    <p role="status" v-else-if="!page">正在整理图谱…</p>
    <div v-else-if="page.total||page.focus" class="graph-content" :aria-busy="pending">
      <aside v-if="browse||!current" class="graph-results kb-panel kb-stack">
        <div class="kb-row pager">
          <strong class="kb-grow">匹配资料 · {{page.total.toLocaleString()}}</strong>
          <template v-if="page.total>GRAPH_PAGE">
            <button :disabled="pending||!offset" @click="stepList(-1)">上一页</button>
            <small>{{offset/GRAPH_PAGE+1}} / {{Math.ceil(page.total/GRAPH_PAGE)}}</small>
            <button :disabled="pending||offset+GRAPH_PAGE>=page.total" @click="stepList(1)">下一页</button>
          </template>
        </div>
        <div class="kb-scroll results-grid" ref="list">
          <button v-for="n in page.items" :key="n.key" class="kb-item" :aria-pressed="current?.key===n.key"
            :aria-label="title(n)" :disabled="pending" @click="select(n.key)">
            <small>{{graphKinds[n.kind]}}</small><span>{{n.title}}</span>
          </button>
          <small v-if="!page.items.length">当前筛选没有结果。</small>
        </div>
      </aside>
      <div class="graph-focus" ref="details" v-if="current">
        <GraphOrbit :focus="current" :neighbors="neighbors" :pending="pending" :can-go-back="!!history.length"
          @compact="arrange" @back="back" @select="select($event,false)"/>
        <div class="inspector">
          <div class="kb-row">
            <h3 aria-live="polite">{{current.title}}</h3>
            <small class="kb-grow">{{graphKinds[current.kind]}} · {{page.neighborTotal}} 条直接关联</small>
            <template v-if="page.neighborTotal>groupSize">
              <div class="kb-row pager">
                <button :disabled="pending||!rangeStart" @click="stepNeighbors(-1)">上一组</button>
                <small>{{rangeStart+1}}–{{rangeStart+neighbors.length}} / {{page.neighborTotal}}</small>
                <button :disabled="pending||rangeStart+neighbors.length>=page.neighborTotal" @click="stepNeighbors(1)">下一组</button>
              </div>
            </template>
          </div>
          <div class="kb-row">
            <p class="kb-grow kb-prose kb-scroll" v-if="current.detail">{{current.detail}}</p>
            <template v-if="!episodeId">
              <button v-if="claims?.moments" class="kb-flat source" :disabled="pending" @click="showTimeline">状态变化 · {{claims.moments}} 处</button>
              <button v-if="current.source" class="kb-flat source" @click="emit('source',current.source,current.key)">回看原文</button>
              <button class="kb-primary" v-if="discussable" @click="emit('discuss',current.key)">围绕此项构思</button>
              <button v-if="current.kind==='memory'" @click="emit('memory',current.id)">打开这条记忆</button>
              <button v-if="current.episodeId||current.kind==='episode'" @click="emit('go',1,current.episodeId||current.id)">打开分集</button>
            </template>
          </div>
        </div>
      </div>
      <p v-else class="kb-note">此项已不可见，请从匹配资料中重新选择。</p>
      <div class="folds" v-if="current" :key="current.key">
        <details class="graph-evidence" v-if="!episodeId" ref="evidence">
          <summary>出处与使用记录</summary>
          <div class="kb-stack">
            <small v-if="current.source">原著 V{{current.source.version}} · 目录第 {{current.source.chapter}} 项 · 第 {{current.source.paragraph}} 段</small>
            <ClaimInspector ref="claims" :work="work" :info="info" :focus="current" @source="emit('source',$event,current.key)"/>
            <ProductionTrace :work="work" :info="info" :focus="current" @go="(tab,id)=>emit('go',tab,id)"/>
          </div>
        </details>
        <details class="graph-episodes" v-if="!episodeId&&page.episodes.length">
          <summary>关联分集 · {{page.episodes.length}}</summary>
          <div class="kb-stack">
            <small>按关联线索追踪最多 6 层，列出前 20 集。实际使用的素材请查看画布记录。</small>
            <div class="kb-row">
              <button v-for="ep in page.episodes" :key="ep.key" @click="emit('go',1,ep.episodeId||ep.id)">{{ep.title}}</button>
            </div>
          </div>
        </details>
        <details class="graph-links" v-if="page.neighbors.length">
          <summary>关联列表 · {{neighborOffset+1}}–{{neighborOffset+page.neighbors.length}}</summary>
          <div v-if="page.neighborTotal>GRAPH_PAGE" class="kb-row pager">
            <button :disabled="pending||!neighborOffset" @click="stepLinkList(-1)">上页关联</button>
            <small>{{neighborOffset/GRAPH_PAGE+1}} / {{Math.ceil(page.neighborTotal/GRAPH_PAGE)}}</small>
            <button :disabled="pending||neighborOffset+GRAPH_PAGE>=page.neighborTotal" @click="stepLinkList(1)">下页关联</button>
          </div>
          <div class="kb-scroll" :key="current.key+':'+neighborOffset">
            <button class="kb-item" v-for="(r,i) in page.neighbors" :key="i" :disabled="pending" @click="select(r.node.key)">
              {{linkText(r)}}
            </button>
          </div>
        </details>
      </div>
    </div>
    <div v-else class="kb-note kb-row">
      <template v-if="query||kind">
        <p class="kb-grow">当前范围内没有匹配资料。</p>
        <button @click="showAll">清除筛选</button>
      </template>
      <p v-else-if="episodeId">当前视角没有可见的资料，可以换一集查看。</p>
      <template v-else>
        <p class="kb-grow">先记录一个灵感，或在「核对资料」里确认人物和事件。</p>
        <button @click="emit('memory')">记录灵感</button>
        <button @click="emit('go',2)">去核对资料</button>
      </template>
    </div>
  </section>
</template>
<style scoped>
.graph-explorer,.graph-content{display:grid;grid-template-columns:minmax(0,1fr);gap:13px;min-width:0;align-content:start}
.graph-explorer{container-type:inline-size}
.bar,.mode,.find{display:flex;align-items:center;gap:9px;min-width:0}
.bar h2{flex:1 0 auto;margin-right:8px}
.mode,.find{border:1px solid var(--kb-line);background:#1d232e;border-radius:11px;color:#d7e1ec}
.mode{padding:8px 13px;white-space:nowrap}
.mode span{overflow:hidden;text-overflow:ellipsis}
.mode.selected,.mode[aria-expanded=true]{color:var(--kb-accent);background:var(--kb-tint);border-color:#80dfce55}
.bar svg{width:17px;height:17px;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;fill:none;flex:none}
.find{color:#a2acba;flex:0 1 295px;padding-left:13px}
.find input{border:0;min-width:0;flex:1;background:transparent;padding-left:0;color:#edf4fa}
.find:focus-within{outline:2px solid var(--kb-accent)}
.find input:focus-visible{outline:none}
.scope select{width:100%;text-overflow:ellipsis}
.graph-focus{border-radius:18px;overflow:hidden;scroll-margin:14px;border:1px solid #303945;background:#1c222c}
.inspector{border-top:1px solid #303945;padding:17px 22px 20px;display:grid;gap:7px}
.inspector h3{font-size:21px}
.inspector .kb-prose{max-height:100px;line-height:1.7}
.inspector .source{color:var(--kb-accent)}
.graph-results,.scope{padding:15px}
.results-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,184px),1fr));gap:4px}
.graph-results .kb-scroll{max-height:148px}
.graph-results .kb-item{gap:0;margin:0;padding:5px 10px}
.graph-results .kb-item span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pager{gap:6px;justify-content:space-between}
.pager button{padding:5px 8px;font-size:13px}
.folds>details{padding:11px 5px;border-bottom:1px solid var(--kb-line)}
.folds>details>summary{color:#bcc9d9;font-size:14px}
.folds>details[open]>summary,.folds>details>summary:hover{color:var(--kb-accent)}
.folds>details>div{margin-top:12px}
.graph-links .kb-item{margin-top:4px}
.graph-episodes button{text-align:left}
@container(max-width:710px){
  .bar{flex-wrap:wrap}
  .find{order:3;flex-basis:100%}
  .mode{padding-inline:9px;font-size:13px;max-width:45%}
  .bar h2{font-size:20px}
  .inspector{padding:14px}
}
@container(max-width:365px){
  .bar h2{flex-basis:100%}
  .mode{max-width:58%}
}
</style>
