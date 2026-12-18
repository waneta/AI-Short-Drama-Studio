<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { knowledgeRPC,searchBook } from '@/services/knowledge/api'
import type {SearchRecord} from '@/services/knowledge/records'
import { chapterLabel } from '@/services/knowledge/revisions'
import { evidenceLabel, evidenceLevel, evidenceSummary } from '@/services/knowledge/evidence'
import { compareSearch, hitId, labels, modes, searchRecords, validateRange, verdict,
  type Review, type Sample } from '@/services/knowledge/searchCheck'
import type { Hit, SourceInfo, SourceRef, Work } from '@/services/knowledge/types'
const props=defineProps<{work:Work;info:SourceInfo|null}>()
const emit=defineEmits<{source:[SourceRef]}>()
const query=ref(''),from=ref<number|''>(''),to=ref<number|''>('')
const request=shallowRef<AbortController>()
const checked=ref<Review>({})
const samples=shallowRef<Sample[]>([])
const mixed=computed(()=>samples.value.find(s=>s.mode==='hybrid'))
const ranked=computed(()=>samples.value.find(s=>s.mode==='rerank'))
const canRank=computed(()=>(mixed.value?.hits.length??0)>1)
const local=shallowRef<ReturnType<typeof searchRecords>>()
const error=ref(''),stopped=ref(false)
const notes=shallowRef<SearchRecord[]>(),indexing=ref('')
const range=computed(()=>{
  try{return validateRange(props.info,from.value===''?undefined:from.value,to.value===''?undefined:to.value)}
  catch{return null}
})
const title=(n:number)=>chapterLabel(props.info,n)
const short=(text:string)=>{
  if(text.length<=155)return text
  const start=Math.max(0,text.toLowerCase().indexOf(query.value.trim().toLowerCase())-40)
  return (start?'…':'')+text.slice(start,start+150)+(start+150<text.length?'…':'')
}
function location(s:SourceRef){
  const label=s.version===props.info?.version?title(s.chapter):'目录第 '+s.chapter+' 项'
  return 'V'+s.version+' · '+label+' · 第 '+s.paragraph+' 段'
}
function stop(){
  request.value?.abort()
  indexing.value=''
  request.value=undefined
  stopped.value=true
}
function clear(){
  stop()
  error.value=''
  samples.value=[]
  checked.value={}
  local.value=undefined
  notes.value=undefined
  stopped.value=false
}
watch([query,from,to,()=>props.work.id,()=>props.work.revision,()=>props.info?.version],clear)
onBeforeUnmount(stop)
async function findNotes(){
  if(!query.value.trim()||!range.value||request.value)return
  const params={op:'searchNotes',workId:props.work.id,revision:props.work.revision,expectedVersion:props.info?.version||0,
    query:query.value.trim(),...range.value}
  const ctl=new AbortController()
  request.value=ctl;stopped.value=false;error.value='';notes.value=undefined
  try{
    let start=0
    indexing.value='正在本机准备作品资料索引，可随时停止…'
    while(!ctl.signal.aborted){
      const result=await knowledgeRPC<{next:number;total:number;hits:SearchRecord[]}>({...params,start})
      if(ctl.signal.aborted)return
      if(result.next===result.total){notes.value=result.hits;return}
      if(result.next<=start)throw Error('索引没有更新，请重试。')
      start=result.next
      indexing.value='本机作品资料索引 '+start+' / '+result.total+' 项，停止后可复用已完成的部分。'
    }
  }catch(e:any){if(!ctl.signal.aborted)error.value=e.message}
  finally{if(request.value===ctl){request.value=undefined;indexing.value=''}}
}
function mark(h:Hit,value:'yes'|'no'){
  const k=hitId(h)
  if(checked.value[k]===value)delete checked.value[k]
  else checked.value[k]=value
}
async function run(rerank=false){
  if(!query.value.trim()||!range.value||request.value)return
  if(rerank){
    if(!canRank.value)return
    samples.value=samples.value.filter(s=>s.mode!=='rerank')
    error.value='';stopped.value=false
  }else clear()
  const ctl=new AbortController()
  request.value=ctl
  try{
    if(!rerank)local.value=searchRecords(props.work,props.info,query.value,range.value)
    if(props.info)await compareSearch(props.work.id,props.info,query.value,range.value,searchBook,
      result=>samples.value=[...samples.value,result],ctl.signal,rerank?'rerank':'quick')
  }catch(e){
    if(!ctl.signal.aborted)error.value=e instanceof Error?e.message:'检索失败，请重试。'
  }finally{if(request.value===ctl)request.value=undefined}
}
</script>
<template>
  <div class="kb-stack search-check">
    <form class="kb-panel kb-stack" @submit.prevent="run()">
      <div class="kb-row"><h3>检索测试</h3><small>仅作者查看 · 包含未揭示剧情 · 不进入画布</small></div>
      <p>试试人物别名、地点或一句剧情。先在原文中找到出处，再判断哪些段落能支持你的说法。</p>
      <div class="kb-row">
        <input type="search" v-model="query" class="kb-grow" aria-label="测试关键词或问题" required maxlength="300" placeholder="如，暴雨后栈桥还在吗？">
        <template v-if="info">
          <label class="kb-inline">起始序号<input v-model.number="from" type="number" min="1" :max="info.chapters.length" placeholder="开头"></label>
          <label class="kb-inline">结束序号<input v-model.number="to" type="number" min="1" :max="info.chapters.length" placeholder="末尾"></label>
        </template>
        <button v-if="request" type="button" @click="stop">{{indexing?'停止准备':'停止对比'}}</button>
        <button v-else class="kb-primary" :disabled="!query.trim()||!range">{{info?'开始对比':'搜索作品资料'}}</button>
      </div>
      <template v-if="info">
        <small v-if="range">原文 V{{info.version}} · {{title(range.from)}} 至 {{title(range.to)}} · 全书语义索引 {{info.indexed}} / {{info.total}} 段</small>
        <small v-else class="kb-warn">请使用目录序号（含卷首资料），从 1 到 {{info.chapters.length}}，结束不能早于起始。</small>
        <small>先对比全文和混合检索，各取前 5 条。混合检索会在已建索引的片段中补充相近剧情。</small>
      </template>
      <small v-else>未导入原著，可先查找本机档案、事件、关系和制作决定。</small>
      <div class="kb-row">
        <button type="button" :disabled="!!request||!query.trim()||!range" @click="findNotes">按意思查作品资料</button>
        <small class="kb-grow">查摘要、档案、剧情、设定和制作决定。首次会在本机分批建索引，限定章节时仅查有出处的资料。</small>
      </div>
      <div v-if="indexing" role="status">{{indexing}}</div>
      <div role="status" v-else-if="request||stopped">
        {{request?(samples.length===2?'本机模型正在重排，可能需要几十秒…':'正在进行'+labels[modes[samples.length]]+'检索…'):'已停止。当前本机查询可能仍在结束中。'}}
      </div>
      <p v-if="error" role="alert" class="kb-warn">{{error}}</p>
    </form>
    <section v-if="notes" class="kb-panel kb-stack">
      <h3>语义相近的作品资料 · {{notes.length}} 项</h3>
      <small>{{notes.length?'仅为相近线索，不能据此确认剧情。请核对来源。':'未找到可查资料，可调整章节范围。'}}</small>
      <div class="kb-scroll"><article v-for="(r,i) in notes" :key="i">
        <strong>{{r.kind}} · {{r.title}}</strong><p class="kb-prose">{{r.text}}</p>
        <button v-if="r.source" @click="emit('source',r.source)">回看{{location(r.source)}} ↗</button>
        <small v-else>作者设定 · 无原文出处</small>
      </article></div>
    </section>
    <template v-if="info&&samples.length">
      <div class="kb-row">
        <small class="kb-grow">核对原文后再标记。相同片段的标记会在各列同步，仅本次有效。</small>
        <template v-if="canRank&&(!ranked||ranked.error)&&!request">
          <small>本机模型重新排序可能需要几十秒</small>
          <button @click="run(true)">{{ranked?.error?'重试重排':'按需重排'}}</button>
        </template>
        <small v-else-if="mixed&&!mixed.error&&!canRank">候选不足两条，无需重排</small>
      </div>
      <div class="methods" :class="{three:ranked}">
        <section v-for="s in samples" :key="s.mode" class="kb-panel">
          <div class="kb-row"><h3>{{labels[s.mode]}}</h3><small class="kb-push">{{s.elapsed}} 毫秒</small></div>
          <strong class="verdict" :class="{verified:s.hits.some(h=>checked[hitId(h)]==='yes')}">{{verdict(s,checked)}}</strong>
          <p v-if="s.error" role="alert" class="kb-warn">{{s.error}}</p>
          <template v-else>
            <small v-if="!s.hits.some(h=>checked[hitId(h)]==='yes')">{{evidenceSummary(s.hits,query)}}</small>
            <small v-if="s.note">{{s.note}}</small>
          </template>
          <article v-for="(h,i) in s.hits" :key="hitId(h)">
            <strong>{{i+1}} · {{title(h.chapter)}}</strong>
            <small>第 {{h.paragraph}}<template v-if="h.endParagraph!==h.paragraph">–{{h.endParagraph}}</template> 段 · <span :class="{'kb-warn':evidenceLevel(h,query)!=='exact'}">{{evidenceLabel(evidenceLevel(h,query))}}</span></small>
            <p>{{short(h.text)}}</p>
            <details><summary>查看片段与命中原因</summary>
              <small>{{h.reason}}</small>
              <p class="kb-prose">{{h.text}}</p>
              <button @click="emit('source',h)">回看原文 ↗</button>
            </details>
            <div class="kb-row">
              <button :aria-pressed="checked[hitId(h)]==='yes'" @click="mark(h,'yes')">核为依据</button>
              <button :aria-pressed="checked[hitId(h)]==='no'" @click="mark(h,'no')">排除</button>
            </div>
          </article>
        </section>
      </div>
    </template>
    <section v-if="local" class="kb-panel kb-stack">
      <div class="kb-row"><h3>作品资料</h3><small>完整关键词 · 共 {{local.count}} 项{{local.count>200?' · 显示前 200 项':''}}</small></div>
      <small>包含已确认档案、事件、关系、制作决定和本版完整章摘要。限制目录范围后隐藏无原文出处的资料。AI 摘要需对照原文核实。</small>
      <div v-if="local.count" class="kb-scroll">
        <article v-for="(r,i) in local.matches" :key="i">
          <strong>{{r.kind}} · {{r.title}}</strong>
          <p class="kb-prose">{{r.text}}</p>
          <div v-if="r.source"><button @click="emit('source',r.source)">{{location(r.source)}} ↗</button></div>
          <small v-else>无原文出处</small>
        </article>
      </div>
      <p v-else>没有找到资料，可试试缩短关键词。</p>
    </section>
  </div>
</template>
<style scoped>
.methods{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;align-items:start}
.methods.three{grid-template-columns:repeat(3,minmax(0,1fr))}
.methods section{padding:15px}
.methods section>small,.verdict{margin-top:6px;display:block}
.verdict.verified{color:var(--kb-accent)}
.methods article,.search-check .kb-scroll article{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;overflow-wrap:anywhere}
.methods summary{font-size:13px;color:var(--kb-muted)}
.methods button{font-size:13px;padding:6px 9px}
.methods .kb-prose{max-height:300px;overflow:auto}
.methods .kb-prose,.methods details small{display:block;margin:8px 0}
@media(max-width:1160px){.methods.three{grid-template-columns:minmax(0,1fr)}}
@media(max-width:920px){.methods{grid-template-columns:minmax(0,1fr)}}
</style>
