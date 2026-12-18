<script setup lang="ts">
import FactHistory from './FactHistory.vue'
import {computed,nextTick,ref,watch} from 'vue'
import type {SourceInfo,SourceRef,Work} from '@/services/knowledge/types'
import type {GraphNode} from '@/services/knowledge/graphTypes'
import {activeClaims,disputedClaims,eventClaims,projectClaims,type Claim,type ClaimState} from '@/services/knowledge/claims'

const props=defineProps<{work:Work;info:SourceInfo|null;focus:GraphNode}>()
const emit=defineEmits<{source:[ref:SourceRef]}>()
const enabled=computed(()=>['entity','event','relation','memory'].includes(props.focus.kind))
const rows=computed(()=>enabled.value?projectClaims(props.work,props.info,props.focus):[])
const index=computed(()=>new Map(props.work.entities.map(e=>[e.id,e.name])))
const statuses:Record<ClaimState,string>={confirmed:'已采用',draft:'草稿',archived:'已归档',superseded:'历史版',review:'需复核'}
const name=(key:string)=>key.startsWith('entity:')?index.value.get(key.slice(7))||'原档案已移除':
  key.startsWith('work:')?props.work.title:'剧情事件'
const audience=(row:Claim)=>row.knownBy===null?'公开':row.knownBy.length?
  '仅 '+row.knownBy.map(id=>index.value.get(id)||'档案已移除').join('、'):'事件和变化的知情者没有交集'
const value=(row:Claim)=>row.object.type==='node'?name(row.object.value):row.object.value||'清除此属性'
const mode=ref<'history'|'at'>('history')
const branch=ref(''),viewer=ref('')
const time=ref<number|''>(0),reveal=ref<number|''>(0)
const chapter=ref<number|''>(''),paragraph=ref<number|''>('')
const sourceError=computed(()=>chapter.value!==''&&(!Number.isSafeInteger(chapter.value)||chapter.value<1||
  !props.info?.chapters[chapter.value-1]||paragraph.value!==''&&(!Number.isSafeInteger(paragraph.value)||
    paragraph.value<1||paragraph.value>props.info.chapters[chapter.value-1].paragraphs)))
const branches=computed(()=>Array.from(new Set(rows.value.map(r=>r.branch||'主线'))))
// One stop for simultaneous assignments. The actual state calculation
// remains in activeClaims so manual filters and timeline taps agree.
type Moment={key:string;row:Claim;fields:Set<string>}
const timeline=computed(()=>{
  const byPosition=new Map<string,Moment>()
  for(const row of rows.value){
    if(row.type!=='change'||row.state!=='confirmed'||row.end!=null&&row.end<=row.start||
      row.knownBy!==null&&!row.knownBy.includes(viewer.value)||
      props.focus.kind==='event'&&row.origin!==props.focus.key)continue
    const src=row.source
    if(src&&(row.sourceState!=='current'||!props.info?.chapters[src.chapter-1]||
      !Number.isSafeInteger(src.paragraph)||src.paragraph<1||src.paragraph>props.info.chapters[src.chapter-1].paragraphs))continue
    const key=JSON.stringify([row.branch,row.start,row.reveal,src?.chapter,src?.paragraph])
    if(!byPosition.has(key))byPosition.set(key,{key,row,fields:new Set()})
    byPosition.get(key)!.fields.add(row.predicate)
  }
  return [...byPosition.values()].sort(({row:a},{row:b})=>
    (a.source?.chapter??Infinity)-(b.source?.chapter??Infinity)||
    (a.source?.paragraph??0)-(b.source?.paragraph??0)||a.start-b.start||a.reveal-b.reveal)
})
const shown=ref(24)
const audit=ref<HTMLDetailsElement>()
function openTimeline(){
  if(!audit.value)return
  audit.value.open=true
  byMoment()
  void nextTick(()=>{
    audit.value?.scrollIntoView({block:'start'})
    audit.value?.querySelector<HTMLElement>('.claim-timeline button[aria-pressed=true]')?.focus({preventScroll:true})
  })
}
defineExpose({openTimeline,moments:computed(()=>timeline.value.length)})
function choose(row:Claim){
  branch.value=row.branch||'主线'
  time.value=row.start;reveal.value=row.reveal
  chapter.value=row.source?.chapter??'';paragraph.value=row.source?.paragraph??''
  onlyIssues.value=false
}
function matches(row:Claim){
  return row.branch===branch.value&&row.start===time.value&&row.reveal===reveal.value&&
    (row.source?.chapter??'')===chapter.value&&(row.source?.paragraph??'')===paragraph.value
}
function byMoment(){
  if(mode.value==='at')return
  mode.value='at'
  if(timeline.value.length)choose(timeline.value[0].row)
}
const limit=ref(8),onlyIssues=ref(false)
const incomplete=computed(()=>mode.value==='at'&&(time.value===''||reveal.value===''||sourceError.value))
const selected=computed(()=>mode.value==='history'?rows.value:incomplete.value?[]:activeClaims(rows.value,{
  branch:branch.value,time:Number(time.value),reveal:Number(reveal.value),viewerId:viewer.value,
  through:chapter.value===''?undefined:{chapter:chapter.value,paragraph:paragraph.value||undefined}
}))
const disputed=computed(()=>disputedClaims(selected.value))
const issue=(r:Claim)=>disputed.value.has(r.id)||r.state==='review'
const relevant=computed(()=>{
  const list=props.focus.kind==='event'?eventClaims(selected.value,props.focus.key,disputed.value):selected.value
  return [...list].sort((a,b)=>Number(issue(b))-Number(issue(a))||
    (mode.value==='at'?Number(b.type==='change')-Number(a.type==='change')||
      (b.source?.chapter??0)-(a.source?.chapter??0)||(b.source?.paragraph??0)-(a.source?.paragraph??0):0)||
    (b.memory?.version??0)-(a.memory?.version??0)||b.start-a.start)
})
const issues=computed(()=>relevant.value.filter(issue))
const visible=computed(()=>onlyIssues.value?issues.value:relevant.value)
watch([()=>props.focus.key,()=>props.work.revision,()=>props.info?.version],()=>{
  const row=rows.value.find(r=>r.origin===props.focus.key&&r.state!=='superseded')
  branch.value=row?.branch||branches.value[0]||'主线'
  time.value=row?.start||0;reveal.value=row?.reveal||0
  chapter.value=paragraph.value=''
  viewer.value='';mode.value='history';onlyIssues.value=false;shown.value=24
},{immediate:true})
watch([mode,time,reveal,branch,viewer,chapter,paragraph],()=>{onlyIssues.value=false;limit.value=8})
watch([onlyIssues,()=>props.focus.key],()=>limit.value=8)
</script>
<template>
  <FactHistory v-if="['entity','relation','event'].includes(focus.kind)" :key="JSON.stringify([work.id,work.revision,info?.version,focus.key])"
    :work="work" :info="info" :focus="focus" />
  <details class="claim-audit" ref="audit" v-if="rows.length" :key="focus.key">
    <summary>设定依据与变化记录 · {{relevant.length}} 条 <span v-if="issues.length" class="kb-warn"> · {{issues.length}} 条需核对</span></summary>
    <div class="kb-stack">
      <small>作者核对 · 当前作品修订 {{work.revision}}。同一时刻有多个值，可能是同章内的先后变化。可按时刻和原文位置核对。制作决定另行生效。</small>
      <div class="kb-row">
        <button type="button" :aria-pressed="mode==='history'" @click="mode='history'">全部记录</button>
        <button type="button" :aria-pressed="mode==='at'" @click="byMoment">按时刻核对</button>
        <button type="button" v-if="issues.length" :aria-pressed="onlyIssues" @click="onlyIssues=!onlyIssues">只看需核对</button>
      </div>
      <template v-if="mode==='at'">
        <template v-if="timeline.length">
          <div class="kb-row">
            <strong>状态变化 · {{timeline.length}} 处</strong>
            <small>点一个位置，查看当时生效的设定。</small>
          </div>
          <div class="claim-timeline" role="group" aria-label="状态变化时间线">
            <button v-for="{key,row,fields} in timeline.slice(0,shown)" :key="key" type="button"
              :data-chapter="row.source?.chapter" :data-paragraph="row.source?.paragraph"
              :aria-pressed="matches(row)" @click="choose(row)">
              <strong v-if="row.source" :title="info?.chapters[row.source.chapter-1]?.title">{{info?.chapters[row.source.chapter-1]?.title.split(/\s/)[0].slice(0,8)||'目录 '+row.source.chapter}} · 第 {{row.source.paragraph}} 段</strong>
              <strong v-else>剧情时刻 {{row.start}}</strong>
              <span>{{row.branch}} · {{[...fields].join('、')}}</span>
            </button>
            <button type="button" v-if="shown<timeline.length" @click="shown+=24">更多位置</button>
          </div>
        </template>
        <div class="kb-note" role="status" v-if="!incomplete">
          {{branch}} · 剧情时刻 {{time}} · 揭示 {{reveal}} · {{viewer?index.get(viewer):'公开记录'}}
          <template v-if="chapter!==''"> · {{info?.chapters[chapter-1]?.title||'目录 '+chapter}} · {{paragraph===''?'章末':'第 '+paragraph+' 段'}}</template>
        </div>
        <details class="claim-manual" :open="!timeline.length">
        <summary>手动调整时刻与知情范围</summary>
        <div class="kb-form">
          <label>故事线<select v-model="branch" aria-label="核对故事线"><option v-for="b in branches" :key="b">{{b}}</option></select></label>
          <label>剧情时刻<input v-model.number="time" type="number" min="0" step="any" aria-label="核对剧情时刻"></label>
          <label>揭示位置<input v-model.number="reveal" type="number" min="0" step="any" aria-label="核对揭示位置"></label>
          <label>知情范围<select v-model="viewer" aria-label="核对知情范围"><option value="">公开记录</option>
            <option v-for="p in work.entities.filter(p=>p.kind==='角色'&&!p.inferred&&!p.rejected)" :key="p.id" :value="p.id">{{p.name}}</option>
          </select></label>
        </div>
        <template v-if="info">
          <div class="kb-form">
            <label>读到目录第几项<input aria-label="核对目录序号" v-model.number="chapter" min="1" :max="info.chapters.length" type="number" placeholder="不限"></label>
            <label>读到第几段<input aria-label="核对原文段落" v-model.number="paragraph" :disabled="chapter===''" min="1" type="number" placeholder="章末"></label>
          </div>
          <small v-if="sourceError" class="kb-warn">请核对目录序号和段落范围。</small>
          <small v-else>填写目录序号后，同版同章同一时刻的属性取已读到的最后一段。倒叙需另行核对。</small>
        </template>
        <small>按设定时刻和知情人筛选。此处仍可看到作者资料。检查剧透请在图谱查看范围选择分集。</small>
        </details>
      </template>
      <small v-if="!visible.length">{{sourceError?'请修正原文位置。':incomplete?'请填入剧情时刻和揭示位置。':'此范围没有匹配记录。'}}</small>
      <div class="kb-scroll" v-else>
        <article v-for="c in visible.slice(0,limit)" :key="c.id">
          <div class="kb-row">
            <strong class="kb-grow">{{name(c.subject)}} · {{c.predicate}} → {{value(c)}}</strong>
            <span v-if="disputed.has(c.id)" class="kb-warn">同刻不同值，需核对先后</span>
            <small :class="{'kb-warn':c.state==='review'}">{{statuses[c.state]}}</small>
          </div>
          <small>{{c.branch||'各故事线'}} · 时刻 {{c.start}}{{c.type==='event'?' 发生':c.end==null?' 起':' 至 '+c.end+' 前'}} · 揭示 {{c.reveal}} · {{audience(c)}}</small>
          <small v-if="c.type==='change'">来自事件「{{c.originTitle}}」</small>
          <template v-if="c.memory">
            <small>记忆 V{{c.memory.version}} · {{statuses[c.memory.status]}} · {{new Date(c.memory.createdAt).toLocaleString('zh-CN')}}</small>
            <small>来源笔记 · {{c.memory.evidence}}</small>
          </template>
          <div class="kb-row" v-else-if="c.source">
            <small v-if="c.sourceState==='removed'" class="kb-warn">原著 V{{c.source.version}} 已移除</small>
            <template v-else>
              <button type="button" @click="emit('source',c.source)">核对 V{{c.source.version}} · 目录 {{c.source.chapter}} · 第 {{c.source.paragraph}} 段</button>
              <small v-if="c.sourceState==='changed'" class="kb-warn">换版后待核对</small>
            </template>
          </div>
          <small v-else>无关联原段</small>
        </article>
        <button type="button" v-if="limit<visible.length" @click="limit+=8">再看 {{Math.min(8,visible.length-limit)}} 条记录</button>
      </div>
    </div>
  </details>
</template>
<style scoped>
.claim-audit{border-top:1px solid var(--kb-line);padding-top:10px;overflow-wrap:anywhere}
.claim-audit summary{color:var(--kb-accent)}
.claim-audit .kb-stack{margin-top:12px;gap:10px}
.claim-audit article{display:grid;grid-template-columns:minmax(0,1fr);gap:5px}
.claim-audit .kb-form{grid-template-columns:repeat(auto-fit,minmax(min(100%,125px),1fr));gap:8px}
.claim-audit .kb-scroll{max-height:360px}
.claim-audit button{padding:6px 9px;font-size:13px}
.claim-audit .claim-timeline{display:flex;gap:9px;overflow:auto;scrollbar-width:thin;padding:4px 3px 8px}
.claim-timeline button{flex:none;display:grid;gap:5px;text-align:left;min-width:130px;max-width:210px;border-radius:11px}
.claim-timeline button span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:12px;color:var(--kb-muted)}
.claim-timeline button[aria-pressed=true] span{color:inherit}
.claim-audit .claim-manual summary{color:var(--kb-muted);font-size:13px}
.claim-manual .kb-form{margin:10px 0}
</style>
