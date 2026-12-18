<script setup lang="ts">
import {computed,ref} from 'vue'
import type {StoryEvent,SourceRef} from '@/services/knowledge/types'
import {causalIndex} from '@/services/knowledge/traceImpact'
const props=defineProps<{events:StoryEvent[];owners:Map<string,string[]>;start:string}>()
const emit=defineEmits<{source:[s:SourceRef]}>()
const index=computed(()=>causalIndex(props.events))
const selected=ref(props.start),filter=ref('')
const matches=computed(()=>props.events.filter(e=>e.title.includes(filter.value.trim())))
const focus=computed(()=>matches.value.find(e=>e.id===selected.value)||matches.value.find(e=>
  index.value.before.has(e.id)||index.value.after.has(e.id))||matches.value[0])
const candidates=computed(()=>{
  const top=matches.value.slice(0,60)
  if(focus.value&&!top.includes(focus.value))top.push(focus.value)
  return top
})
const previous=computed(()=>index.value.before.get(focus.value?.id)||[])
const next=computed(()=>index.value.after.get(focus.value?.id)||[])
const later=computed(()=>{
  const descendants=focus.value?index.value.descendants([focus.value.id]):new Set<string>()
  return [...new Set([...descendants].flatMap(id=>props.owners.get(id)||[]))]
})
function follow(e:StoryEvent){filter.value='';selected.value=e.id}
</script>
<template>
  <div class="kb-stack">
    <div class="kb-form">
      <label>搜索事件名称<input v-model="filter" type="search" placeholder="可输入部分标题"></label>
      <label>选中事件<select :value="focus?.id" @change="selected=($event.target as HTMLSelectElement).value">
        <option v-for="e in candidates" :key="e.id" :value="e.id">{{e.title}} · {{e.branch}} {{e.time}}</option>
      </select></label>
    </div>
    <small>只展示在「核对资料 → 事件 → 关联起因」中明确指定、当前视角可见的联系。点击前因或后果可沿链追踪。</small>
    <template v-if="focus">
      <div class="path">
        <div class="kb-stack">
          <h4>起因</h4><small v-if="!previous.length">暂无可见起因</small>
          <button v-for="e in previous" :key="e.id" @click="follow(e)">{{e.title}}</button>
        </div>
        <span aria-hidden="true">→</span>
        <div class="kb-note kb-stack">
          <h4>{{focus.title}}</h4>
          <small>{{owners.get(focus.id)?.join('、')||focus.branch}} · 时刻 {{focus.time}}</small>
          <p>{{focus.description}}</p>
          <button v-if="focus.source" @click="emit('source',focus.source)">查看出处</button>
        </div>
        <span aria-hidden="true">→</span>
        <div class="kb-stack">
          <h4>后果</h4><small v-if="!next.length">暂无可见后果</small>
          <button v-for="e in next" :key="e.id" @click="follow(e)">{{e.title}}</button>
        </div>
      </div>
      <p v-if="later.length">因果链涉及 {{later.join('、')}}</p>
    </template>
    <p v-else>没有匹配的可见事件。</p>
  </div>
</template>
<style scoped>
.path{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1.4fr) auto minmax(0,1fr);align-items:center;gap:10px}
.path .kb-stack{gap:8px}
.path span{color:var(--kb-accent);font-size:19px;text-align:center}
@media(max-width:1100px){.path{grid-template-columns:minmax(0,1fr)}.path span{transform:rotate(90deg);justify-self:center}}
</style>
