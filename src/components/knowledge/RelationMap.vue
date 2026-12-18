<script setup lang="ts">
import {computed,ref,watch} from 'vue'
import type {Work,SourceInfo,SourceRef,Cursor,StoryEvent} from '@/services/knowledge/types'
import {chapterTitle,firstStoryChapter,graphProgress} from '@/services/knowledge/guide'
import {defaultCursor,resolveState} from '@/services/knowledge/state'
import {authorProjection,timeline} from '@/services/knowledge/network'
import RelationNetwork from './RelationNetwork.vue'
import CausalMap from './CausalMap.vue'

const props=defineProps<{work:Work;info:SourceInfo|null}>()
const emit=defineEmits<{source:[SourceRef]}>()
const progress=computed(()=>graphProgress(props.work,props.info))
function latestCursor():Cursor {
  const chapter=progress.value.latest??firstStoryChapter(props.info)
  return {...defaultCursor(),time:chapter,reveal:chapter,chapter}
}
const cursor=ref<Cursor>(latestCursor())
function sourceTitle(s:SourceRef) {
  return s.version===props.info?.version?chapterTitle(props.info,s.chapter):'原文 V'+s.version+' · 目录第 '+s.chapter+' 项'
}
const ep=ref(''),viewer=ref(''),focus=ref(''),query=ref('')
const author=computed(()=>viewer.value==='@author')
const mode=ref<'graph'|'timeline'|'causes'|'growth'>('graph')
const causeStart=ref('')
const kind=ref(''),order=ref<'time'|'reveal'|'source'>('time'),search=ref(''),branch=ref(''),personal=ref(false)
const base=ref(0),start=ref(0),relatedLimit=ref(12),historyLimit=ref(8)
const size=25
function locate(){
  clearFilters()
  const e=props.work.episodes.find(x=>x.id===ep.value)
  if(!e){cursor.value=latestCursor();return}
  cursor.value={time:e.time,reveal:e.reveal,branch:e.branch,chapter:e.chapter,paragraph:e.paragraph}
}
if(!progress.value.latest&&props.work.episodes.length){ep.value=props.work.episodes[0].id;locate()}
const atLatest=computed(()=>{
  const c=cursor.value,n=progress.value.latest
  return !ep.value && c.chapter===n && c.time===n && c.reveal===n && !c.paragraph && c.branch===defaultCursor().branch
})
function goToLatest(){
  ep.value=''
  cursor.value=latestCursor()
}
const normal=computed(()=>resolveState(props.work,cursor.value,undefined,false,props.info?.version))
const characters=computed(()=>normal.value.entities.filter(x=>x.kind==='角色'))
watch(characters,people=>{
  if(viewer.value&&!author.value&&!people.some(x=>x.id===viewer.value))viewer.value=''
})
const resolved=computed(()=>author.value?authorProjection(props.work,cursor.value):viewer.value?
  resolveState(props.work,cursor.value,viewer.value,false,props.info?.version):normal.value)
const names=computed(()=>new Map(resolved.value.entities.map(e=>[e.id,e.name])))
const kinds=computed(()=>[...new Set(resolved.value.entities.map(e=>e.kind))])
const available=computed(()=>resolved.value.entities.filter(e=>(!kind.value||e.kind===kind.value)&&
  [e.name,...e.aliases].some(s=>s.includes(query.value.trim()))))
const chosen=computed(()=>available.value.find(x=>x.id===focus.value)||available.value[0])
const edges=computed(()=>resolved.value.relations.filter(r=>r.from===chosen.value?.id||r.to===chosen.value?.id))
const history=computed(()=>resolved.value.events.filter(e=>e.entityIds.includes(chosen.value?.id||'')||
  e.changes.some(c=>c.entityId===chosen.value?.id)))
const growth=computed(()=>{
  const id=chosen.value?.id
  if(!id)return []
  const changes=history.value.flatMap(e=>e.changes.filter(c=>c.entityId===id).map(c=>({
    time:e.time,branch:e.branch,title:c.key+' → '+(c.value||'解除'),detail:e.title,source:e.source
  })))
  const looks=(props.work.designs?.looks||[]).filter(l=>l.entityId===id&&(author.value||
    l.branch===cursor.value.branch&&l.start<=cursor.value.time&&l.reveal<=cursor.value.reveal))
    .map(l=>({time:l.start,branch:l.branch,title:'造型 · '+l.stage,detail:l.title,source:undefined}))
  return [...changes,...looks].sort((a,b)=>a.time-b.time)
})
const branches=computed(()=>[...new Set(resolved.value.events.map(e=>e.branch))])
const sequence=computed(()=>timeline(resolved.value.events,order.value,search.value,
  personal.value?chosen.value?.id||'': '',branch.value))
const visiblePeople=computed(()=>available.value.slice(base.value,base.value+size))
const sourceOwner=computed(()=>{
  const index=new Map<string,string[]>()
  for(const episode of props.work.episodes){
    if(!author.value&&(episode.branch!==cursor.value.branch||episode.time>cursor.value.time||
      episode.reveal>cursor.value.reveal||episode.chapter>cursor.value.chapter||
      episode.chapter===cursor.value.chapter&&cursor.value.paragraph&&(episode.paragraph??Infinity)>cursor.value.paragraph))continue
    for(const id of episode.eventIds){
      const items=index.get(id)||[]
      items.push('第 '+episode.order+' 集');index.set(id,items)
    }
  }
  return index
})
function navigate(id:string){
  if(!names.value.has(id))return
  focus.value=id;query.value='';kind.value=''
  base.value=Math.max(0,Math.floor(available.value.findIndex(x=>x.id===id)/size)*size)
}
function travel(e:StoryEvent){
  ep.value=''
  cursor.value={time:e.time,reveal:e.reveal,branch:e.branch,chapter:e.source?.chapter||props.info?.chapters.length||1,
    paragraph:e.source?.paragraph}
  if(e.entityIds.length)navigate(e.entityIds[0])
  mode.value='graph'
}
function reset(){base.value=0;focus.value=''}
function chapterChanged(){
  cursor.value.time=cursor.value.reveal=cursor.value.chapter
  delete cursor.value.paragraph
}
function clearFilters(){kind.value='';query.value='';search.value='';branch.value='';personal.value=false;reset()}
watch(viewer,clearFilters)
watch(sequence,()=>{start.value=0})
watch(chosen,()=>{relatedLimit.value=12;historyLimit.value=8})
watch(available,list=>{if(base.value>=list.length)base.value=0})
watch(kinds,list=>{if(kind.value&&!list.some(k=>k===kind.value))kind.value=''})
</script>
<template>
  <section class="kb-stack relations">
    <div class="kb-panel kb-stack">
      <div v-if="info" class="kb-row graph-progress">
        <small class="kb-grow" role="status">
          <template v-if="progress.latest">
            当前原著已完整分析 {{progress.count}} 章 ·
            <template v-if="author||cursor.chapter>=progress.latest">最新<strong>「{{chapterTitle(info,progress.latest)}}」</strong></template>
            <template v-else>后续章节也有分析结果</template>
            <span v-if="progress.gaps" class="kb-warn">此前还有 {{progress.gaps}} 章正文未完成分析。</span>
          </template>
          <template v-else>当前原著暂无完整分析的章节，仍可查看已确认的资料。</template>
        </small>
        <button v-if="progress.latest&&!atLatest" @click="goToLatest">回到最新</button>
      </div>
      <div class="kb-form">
        <label>看到哪一集<select v-model="ep" @change="locate"><option value="">按原文章节查看</option><option v-for="e in work.episodes" :key="e.id" :value="e.id">{{e.title}}</option></select></label>
        <label v-if="!ep&&info">看到哪一章<select v-model.number="cursor.chapter" @change="chapterChanged">
          <option v-for="c in info.chapters" :key="c.number" :value="c.number">{{c.title}}</option>
        </select></label>
        <label>用谁的视角看<select v-model="viewer"><option value="">观众</option>
          <option value="@author">创作者 · 全剧</option>
          <option v-for="x in characters" :key="x.id" :value="x.id">{{x.name}}</option>
        </select></label>
      </div>
      <div v-if="author" class="kb-note kb-warn">创作者可浏览所有故事线、未揭示的身份和秘密。关系含历史与未来，属性按当前故事线和时刻还原。此视角只用于浏览，不会传给画布或模型。</div>
      <small v-else>只显示此时已知的人物、关系和经历。<template v-if="ep&&info">本集原文截至「{{chapterTitle(info,cursor.chapter)}}」。</template></small>
      <details>
        <summary>高级设置 · 闪回和剧情揭示</summary>
        <div class="kb-form">
          <label>故事线<input v-model="cursor.branch"></label>
          <label>故事时刻<input type="number" step="any" v-model.number="cursor.time"></label>
          <label>揭示位置<input type="number" step="any" v-model.number="cursor.reveal"></label>
          <label v-if="ep||!info">截至目录序号<input type="number" min="1" v-model.number="cursor.chapter"></label>
          <label v-if="cursor.paragraph">原文截至段<input type="number" min="1" v-model.number="cursor.paragraph"></label>
        </div>
      </details>
    </div>
    <div class="kb-columns">
      <aside class="kb-panel kb-stack">
        <input v-model="query" type="search" placeholder="检索可见档案" aria-label="检索可见档案" @input="reset">
        <select aria-label="档案分类" v-model="kind" @change="reset">
          <option value="">全部分类</option><option v-for="k in kinds" :key="k">{{k}}</option>
        </select>
        <small>{{available.length}} 份匹配档案 · {{resolved.events.length}} 个可见事件</small>
        <div class="kb-scroll"><button class="kb-item" v-for="x in visiblePeople" :key="x.id" :aria-pressed="chosen?.id===x.id" @click="focus=x.id"><small>{{x.kind}} </small>{{x.name}}</button></div>
        <div class="kb-row pager" v-if="available.length>size">
          <button :disabled="!base" @click="base-=size">上一页</button><small>{{Math.floor(base/size)+1}}</small>
          <button :disabled="base+size>=available.length" @click="base+=size">下一页</button>
        </div>
      </aside>
      <section class="kb-stack">
        <section class="kb-panel kb-stack">
          <div class="kb-row">
            <button :aria-pressed="mode==='graph'" @click="mode='graph'">关系网络</button>
            <button :aria-pressed="mode==='timeline'" @click="mode='timeline'">事件时间轴</button>
            <button :aria-pressed="mode==='causes'" @click="causeStart='';mode='causes'">剧情因果图</button>
            <button :aria-pressed="mode==='growth'" @click="mode='growth'">成长与变化</button>
            <small class="kb-push">{{cursor.branch}} · 时刻 {{cursor.time}}</small>
          </div>
          <template v-if="mode==='graph'">
            <RelationNetwork v-if="chosen" :entities="resolved.entities" :relations="resolved.relations" :chosen="chosen.id"
              @choose="navigate" @source="emit('source',$event)"/>
            <p v-else>{{resolved.entities.length?'没有找到匹配档案，请调整筛选条件。':'这里还没有可显示的档案。可以换一章或检查分集范围，也可以去「核对资料」确认人物和事件。'}}</p>
          </template>
          <CausalMap v-else-if="mode==='causes'" :events="resolved.events" :owners="sourceOwner"
            :start="causeStart" @source="emit('source',$event)"/>
          <template v-else-if="mode==='growth'">
            <h3>{{chosen?.name||'请先选择档案'}} · {{growth.length}} 次变化</h3>
            <p v-if="!growth.length">尚无可见变化。可以选择其他角色，或核对事件状态和角色造型。</p>
            <div v-else class="rail kb-scroll">
              <article class="kb-stack moment" v-for="(item,i) in growth.slice(0,historyLimit)" :key="i">
                <small>{{item.branch}} · 时刻 {{item.time}}</small>
                <h4>{{item.title}}</h4>
                <div class="kb-row">{{item.detail}}
                  <button v-if="item.source" @click="emit('source',item.source)">{{sourceTitle(item.source)}} ↗</button>
                </div>
              </article>
              <button v-if="growth.length>historyLimit" @click="historyLimit+=20">查看更多变化</button>
            </div>
          </template>
          <template v-else>
            <div class="kb-form">
              <label>按什么排序<select v-model="order"><option value="time">故事发生时间</option><option value="reveal">观众揭示顺序</option><option value="source">原著顺序</option></select></label>
              <label v-if="author">故事线筛选<select v-model="branch"><option value="">全部故事线</option><option v-for="item in branches" :key="item">{{item}}</option></select></label>
              <label>查找剧情<input type="search" v-model="search" placeholder="输入事件、变化或关键词"></label>
            </div>
            <div class="kb-row">
              <label v-if="chosen" class="kb-inline"><input type="checkbox" v-model="personal">只看「{{chosen.name}}」的经历</label>
              <small class="kb-push">共 {{sequence.length}} 件</small>
            </div>
            <div v-if="sequence.length" class="rail">
              <article class="kb-stack moment" v-for="e in sequence.slice(start,start+size)" :key="e.id">
                <div class="kb-row"><small>{{e.branch}} · 发生于 {{e.time}} · 揭示于 {{e.reveal}}</small>
                  <small v-if="sourceOwner.has(e.id)">{{sourceOwner.get(e.id)?.join('、')}}</small>
                  <small v-if="e.knownBy?.length" class="kb-warn">限知情人</small></div>
                <h4>{{e.title}}</h4><p>{{e.description}}</p>
                <div class="kb-row">
                  <button v-for="id in e.entityIds" :key="id" @click="navigate(id);mode='graph'">{{names.get(id)}}</button>
                  <button @click="causeStart=e.id;mode='causes'">追踪因果</button>
                  <button v-if="e.source" class="kb-flat kb-push" @click="emit('source',e.source)">{{sourceTitle(e.source)}} ↗</button>
                </div>
                <small v-for="(c,i) in e.changes" :key="i">{{names.get(c.entityId)}} · {{c.key}} → {{c.value||'解除'}} {{c.end?'（至 '+c.end+'）':''}}</small>
                <div v-if="author"><button @click="travel(e)">查看此时的状态</button></div>
              </article>
            </div>
            <p v-else>当前条件下没有可见事件。</p>
            <div v-if="sequence.length>size" class="kb-row">
              <button :disabled="!start" @click="start-=size">前 25 条</button>
              <small>{{start+1}}–{{Math.min(sequence.length,start+size)}} / {{sequence.length}}</small>
              <button :disabled="start+size>=sequence.length" @click="start+=size">后 25 条</button>
            </div>
          </template>
        </section>
        <div class="kb-panel kb-stack" v-if="chosen&&mode==='graph'">
          <div class="kb-row"><h3>{{chosen.name}} <small>{{chosen.aliases.join(' · ')}}</small></h3>
            <button v-if="chosen.source" class="kb-flat kb-push" @click="emit('source',chosen.source)">{{sourceTitle(chosen.source)}} ↗</button>
          </div>
          <p>{{chosen.description}}</p>
          <div class="kb-row"><span class="kb-note" v-for="(value,key) in resolved.values[chosen.id]" :key="key">{{key}} · {{value}}</span></div>
          <h4>关联档案 · {{edges.length}}</h4>
          <div class="chain" v-for="r in edges.slice(0,relatedLimit)" :key="r.id">
            <button @click="navigate(r.from)">{{names.get(r.from)}}</button>
            <span>{{r.label}} →</span>
            <button @click="navigate(r.to)">{{names.get(r.to)}}</button>
            <small v-if="author">{{r.branch}} · 时刻 {{r.time}}{{r.end!=null?' 至 '+r.end:''}}</small>
            <button v-if="r.source" @click="emit('source',r.source)">出处</button>
          </div>
          <button v-if="edges.length>relatedLimit" @click="relatedLimit+=12">查看更多关系</button>
          <h4>事件与变化 · {{history.length}}</h4>
          <article v-for="e in history.slice(0,historyLimit)" :key="e.id" class="kb-stack">
            <div class="kb-row"><small>{{e.time}}</small><strong>{{e.title}}</strong><button v-if="e.source" @click="emit('source',e.source)">{{sourceTitle(e.source)}} ↗</button></div>
            <p>{{e.description}}</p>
            <div class="kb-row"><button v-for="id in e.entityIds" :key="id" @click="navigate(id)">{{names.get(id)}}</button></div>
            <small v-for="(c,i) in e.changes" :key="i">{{names.get(c.entityId)}} · {{c.key}} → {{c.value||'解除'}} {{c.end?'（至 '+c.end+'）':''}}</small>
          </article>
          <button v-if="history.length>historyLimit" @click="personal=true;mode='timeline'">在时间轴查看完整经历</button>
        </div>
      </section>
    </div>
  </section>
</template>
<style scoped>
.graph-progress strong{color:var(--kb-accent);font-weight:500}
.graph-progress button{padding:6px 10px}
.graph-progress .kb-warn{display:block}
.relations select{text-overflow:ellipsis}
.chain{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.chain span{color:var(--kb-accent);border-bottom:1px dashed currentColor;padding:0 10px 5px}
.relations details .kb-form{margin-top:12px}
.relations .pager button,.relations .moment button{padding:6px 9px;font-size:13px}
.rail{border-left:1px solid #42726b;margin:0 0 0 5px;padding-left:22px}
.rail .moment{gap:8px;position:relative}
.moment::before{content:'';position:absolute;left:-27px;top:20px;width:9px;height:9px;border-radius:50%;background:var(--kb-accent);box-shadow:0 0 0 5px #294643}
</style>
