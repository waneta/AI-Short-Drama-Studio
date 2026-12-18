<script setup lang="ts">
import { computed } from 'vue'
import { useProjectStore } from '@/stores'
import { productionPlanItems } from '@/services/assistant/productionPlan'
const project = useProjectStore()
const items = computed(() => project.current ? productionPlanItems(project.current,undefined,true) : [])
const global = computed(() => items.value.filter(item=>item.scope === 'project'))
const local = computed(() => items.value.filter(item=>item.scope === 'node'))
</script>

<template>
  <details class="project-constraints production-plan">
    <summary>制作方案 <small>{{ items.length ? `${items.length} 项 · 自动同步` : '随创作自动形成' }}</small></summary>
    <p>从已确认的对话、创作问答，以及当前剧本和节点中自动整理。正常聊天和修改作品即可更新，无需另填。</p>
    <div v-if="!items.length" class="empty">开始聊创作方向，或导入剧本后，这里会逐步显示制作要求。</div>
    <section v-if="global.length" aria-label="项目制作方案"><h4>全片要求与当前设定</h4><dl><div v-for="item in global" :key="item.id"><dt>{{ item.label }}<small>{{ item.confirmed ? '用户已确定' : '当前设定' }}</small></dt><dd>{{ item.value }}</dd><small class="source" :title="item.source">{{ item.source }}</small></div></dl></section>
    <section v-if="local.length" aria-label="节点制作方案"><h4>局部设定 <small>只用于对应节点</small></h4><dl><div v-for="item in local" :key="item.id"><dt>{{ item.label }}</dt><dd>{{ item.value }}</dd><small class="source" :title="item.source">{{ item.source }}</small></div></dl></section>
  </details>
</template>

<style scoped>
.production-plan{margin:6px 12px;padding:8px 10px;border:1px solid #ffffff20;border-radius:10px;font-size:12px;flex-shrink:0;background:#ffffff05;max-height:38vh;overflow:auto}
summary{cursor:pointer;user-select:none}summary small,dt small,h4 small{margin-left:8px;opacity:.6;font-weight:normal}p,.empty{line-height:1.6;opacity:.7;margin:8px 0}h4{font-size:12px;margin:12px 0 6px}dl{margin:0}dl>div{border-top:1px solid #ffffff12;padding:7px 0}dt{font-weight:600}dd{margin:4px 0;white-space:pre-wrap;overflow-wrap:anywhere;max-height:110px;overflow:auto;line-height:1.6}.source{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;opacity:.6}small{font-size:11px}
</style>
