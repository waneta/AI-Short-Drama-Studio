<script setup lang="ts">
import {computed,nextTick,ref,watch} from 'vue'
import type {Entity,EntityKind,SourceInfo,SourceRef,Work} from '@/services/knowledge/types'
import {needsReview} from '@/services/knowledge/revisions'
import {graphKey} from '@/services/knowledge/graphTypes'
import HomeIcon from '@/components/common/HomeIcon.vue'

const props=defineProps<{work:Work;info:SourceInfo|null;busy:boolean}>()
const emit=defineEmits<{graph:[key:string];find:[];source:[ref:SourceRef];discuss:[key:string];go:[tab:number]}>()
const valid=(x:{source?:SourceRef;inferred?:boolean;rejected?:boolean})=>!x.rejected&&!x.inferred&&
  (!x.source||!!props.info&&!needsReview(x.source,props.info))
const material=computed(()=>{
  const people=new Map(props.work.entities.filter(valid).map(e=>[e.id,e]))
  const events=props.work.events.filter(e=>valid(e)&&e.entityIds.every(k=>people.has(k)))
    .sort((a,b)=>a.reveal-b.reveal||(a.source?.chapter??0)-(b.source?.chapter??0)||(a.source?.paragraph??0)-(b.source?.paragraph??0)||a.time-b.time)
  const counts=new Map<string,number>()
  for(const e of events)for(const id of new Set(e.entityIds))counts.set(id,(counts.get(id)||0)+1)
  const byType=new Map<EntityKind,Entity[]>()
  for(const e of people.values()){
    if(!byType.has(e.kind))byType.set(e.kind,[])
    byType.get(e.kind)!.push(e)
  }
  for(const list of byType.values())list.sort((a,b)=>(counts.get(b.id)||0)-(counts.get(a.id)||0))
  const order:EntityKind[]=['角色','地点','道具','招式','势力','规则']
  return {events,counts,byType,types:order.filter(k=>byType.has(k)),people}
})
const type=ref<EntityKind>('角色'),selected=ref(''),start=ref(0),offset=ref(0)
const currentType=computed(()=>material.value.byType.has(type.value)?type.value:material.value.types[0])
const cards=computed(()=>material.value.byType.get(currentType.value)||[])
const pick=computed(()=>material.value.people.get(selected.value))
const episodes=computed(()=>selected.value?material.value.events.filter(e=>e.entityIds.includes(selected.value)):material.value.events)
function filter(kind:EntityKind){type.value=kind;selected.value='';start.value=0}
const thread=ref<HTMLElement>()
function follow(id:string){
  selected.value=selected.value===id?'':id
  if(selected.value&&matchMedia('(max-width:820px)').matches)
    void nextTick(()=>thread.value?.scrollIntoView({block:'start'}))
}
watch([selected,()=>props.work.revision],()=>offset.value=0)
watch(()=>props.work.revision,()=>{start.value=0;selected.value=''})
function location(s:SourceRef){return (props.info?.chapters[s.chapter-1]?.title||'目录 '+s.chapter)+' · 第 '+s.paragraph+' 段'}
const tones=['#8ae2d3','#f1bd83','#b6a6ef','#89b9ef','#e59eaa']
</script>
<template>
  <div v-if="material.people.size||material.events.length" class="story-window">
    <section class="shelf" v-if="material.people.size">
      <header><h3>故事档案</h3>
        <button @click="emit('find')" :disabled="busy"><HomeIcon name="search" :size="15"/>查找资料</button>
      </header>
      <div class="types">
        <button v-for="k in material.types" :key="k" :aria-pressed="currentType===k" @click="filter(k)">{{k}} <span>{{material.byType.get(k)?.length}}</span></button>
      </div>
      <div class="cast">
        <button class="profile" v-for="(e,i) in cards.slice(start,start+4)" :key="e.id" :style="{'--tone':tones[(i+start)%tones.length]}"
          :aria-label="'查看'+e.name+'的剧情'" :aria-pressed="selected===e.id" @click="follow(e.id)">
          <span class="crest" aria-hidden="true">{{Array.from(e.name)[0]}}</span>
          <span class="about"><strong>{{e.name}}</strong><small>{{e.description||e.aliases.join('、')||e.kind}}</small></span>
          <span class="appear">{{material.counts.get(e.id)||0}} 个事件</span>
        </button>
      </div>
      <footer v-if="cards.length>4">
        <span>{{start+1}}–{{Math.min(cards.length,start+4)}} / {{cards.length}}</span>
        <button aria-label="上一组档案" :disabled="!start" @click="start-=4;selected=''">←</button>
        <button aria-label="下一组档案" :disabled="start+4>=cards.length" @click="start+=4;selected=''">→</button>
      </footer>
    </section>
    <section class="thread" ref="thread">
      <header>
        <h3 aria-live="polite">{{pick?pick.name+'的剧情':'剧情片段'}}</h3>
        <button v-if="pick" @click="follow('')">看全部</button>
        <button v-else @click="emit('go',18)" :disabled="busy">完整脉络 ↗</button>
      </header>
      <div v-if="pick" class="follow">
        <p>{{pick.description||pick.aliases.join('、')||'尚未记录描述'}}</p>
        <button :disabled="busy" @click="emit('graph',graphKey('entity',pick.id))">看{{pick.name}}的关系 ↗</button>
        <button :disabled="busy" @click="emit('discuss',graphKey('entity',pick.id))">围绕此项构思</button>
      </div>
      <small v-else class="eyebrow">按揭示顺序 · 作者视角，含限知剧情</small>
      <ol>
        <li v-for="e in episodes.slice(offset,offset+4)" :key="e.id">
          <button class="story" :disabled="busy" @click="emit('graph',graphKey('event',e.id))">{{e.title}}</button>
          <button v-if="e.source" class="origin" :title="'回看原文 · '+location(e.source)" :disabled="busy" @click="emit('source',e.source)">{{location(e.source)}} ↗</button>
          <small v-else>{{e.branch}} · 时刻 {{e.time}}</small>
        </li>
      </ol>
      <p v-if="!episodes.length">还没有关联的已确认事件。</p>
      <footer v-if="episodes.length>4">
        <span>{{offset+1}}–{{Math.min(episodes.length,offset+4)}} / {{episodes.length}}</span>
        <button aria-label="上一组剧情" :disabled="!offset" @click="offset-=4">←</button>
        <button aria-label="下一组剧情" :disabled="offset+4>=episodes.length" @click="offset+=4">→</button>
      </footer>
    </section>
  </div>
</template>
<style scoped>
.story-window{display:grid;grid-template-columns:1.08fr 1fr;gap:16px}
.story-window section{display:flex;flex-direction:column;overflow:hidden;padding:18px 22px 12px;border:1px solid var(--kb-line);background:linear-gradient(125deg,#1d242f,#1a202a);border-radius:16px;min-width:0}
.story-window section:only-child{grid-column:1/-1}
header,footer,.types{display:flex;align-items:center;gap:8px}
header{justify-content:space-between}
header h3{letter-spacing:.03em}
.story-window button{display:inline-flex;align-items:center;gap:5px;text-align:left;background:transparent;border:0;color:var(--kb-muted);padding:5px 6px;font-size:13px}
.story-window button:not(:disabled):is(:hover,[aria-pressed=true]),header button{color:var(--kb-accent)}
.types{gap:12px;flex-wrap:wrap;margin:11px 0 4px;border-bottom:1px solid var(--kb-line)}
.types button{padding:0 1px 7px;border-radius:0}
.types button[aria-pressed=true]{box-shadow:0 2px var(--kb-accent)}
.types span{font-size:11px;opacity:.83}
.story-window .profile{width:100%;padding:10px 8px;gap:12px;border-radius:10px;color:inherit;display:flex}
.profile:is(:hover,[aria-pressed=true]){background:#80dfce0d}
.profile .crest{font:20px/1 "Noto Serif CJK SC","Songti SC",serif;color:var(--tone);width:42px;height:42px;border-radius:50%;display:grid;place-items:center;flex:none;background:linear-gradient(145deg,color-mix(in srgb,var(--tone) 23%,transparent),#171d27);border:1px solid color-mix(in srgb,var(--tone) 32%,transparent)}
.about{display:grid;gap:1px;flex:1;min-width:0}
.about strong{font-size:15px}
.about>*{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.appear{font-size:12px;color:var(--kb-muted)}
footer{justify-content:flex-end;gap:4px;font-size:12px;color:var(--kb-muted);margin-top:auto}
footer button{font-size:18px!important;line-height:24px;min-width:32px;justify-content:center}
.eyebrow{margin:12px 0 4px;padding-bottom:7px;border-bottom:1px solid var(--kb-line)}
ol{list-style:none;padding:0 0 0 6px;margin:10px 0 0}
li{position:relative;display:grid;justify-items:start;gap:2px;padding:0 0 15px 20px;min-height:60px}
li:not(:last-child):before{content:"";position:absolute;inset:14px auto -6px 0;border-left:1px solid #d8ae7050}
li:after{content:"";position:absolute;left:-3px;top:8px;width:7px;height:7px;border-radius:100%;background:#edbe80;box-shadow:0 0 0 4px #edbe8015}
.story-window .story{font-size:15px;color:#e7ecf3;line-height:1.55;padding:0}
.story-window .origin{padding:0;font-size:12px}
.follow{padding:12px 14px;margin:10px 0;background:#80dfce09;border-radius:9px}
.follow p{max-height:110px;overflow:auto;user-select:text}
.follow button{padding-left:0;margin:6px 12px 0 0;color:var(--kb-accent)}
@media(max-width:1190px){.story-window section{padding:14px}.types{gap:8px}.appear{display:none}}
@media(max-width:820px){.story-window{grid-template-columns:minmax(0,1fr)}.story-window .profile{padding:8px 4px}.profile .crest{width:36px;height:36px}.types{gap:8px 12px}.appear{display:block}}
</style>
