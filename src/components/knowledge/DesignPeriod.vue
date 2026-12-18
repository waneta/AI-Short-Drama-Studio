<script setup lang="ts">
import type {Period} from '@/services/knowledge/design'
import type {Work} from '@/services/knowledge/types'
const props=defineProps<{value:Period;work:Work;hideEvent?:boolean}>()
function align(id:string){
  const event=props.work.events.find(e=>e.id===id)
  if(event)Object.assign(props.value,{start:event.time,reveal:event.reveal,branch:event.branch})
}
</script>
<template>
  <div class="kb-stack">
    <label v-if="!hideEvent&&work.events.some(e=>!e.inferred)">从哪个事件起生效
      <select aria-label="按剧情事件设置时间" @change="align(($event.target as HTMLSelectElement).value)">
        <option value="">可选，或手动填下方时刻</option>
        <option v-for="e in work.events.filter(e=>!e.inferred&&!e.rejected)" :key="e.id" :value="e.id">{{e.title}} · {{e.time}}</option>
      </select>
    </label>
    <div class="kb-form period">
      <label>故事线<input v-model.trim="value.branch" required maxlength="80"></label>
      <label>开始时刻<input v-model.number="value.start" type="number" min="0" step="any" required></label>
      <label>结束时刻<input :value="value.end" type="number" min="0" step="any" placeholder="一直有效" @input="value.end=($event.target as HTMLInputElement).value ? Number(($event.target as HTMLInputElement).value) : undefined"></label>
      <label>何时可揭示<input v-model.number="value.reveal" type="number" min="0" step="any" required></label>
    </div>
    <small>按分集的剧情时间匹配。结束时刻一到就停止沿用，闪回按当时的设定取用。</small>
  </div>
</template>
<style scoped>.period.kb-form{grid-template-columns:repeat(auto-fit,minmax(min(100%,120px),1fr))}</style>
