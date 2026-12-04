<script setup lang="ts">
import type { TraceRow } from '@/services/canvas/agentTrace'
import { revealCanvas } from '@/services/canvas/canvasBridge'
import { useProjectStore } from '@/stores'
import AgentRichText from './AgentRichText.vue'
import AgentTraceList from './AgentTraceList.vue'
import DirectorIcon from './DirectorIcon.vue'

defineProps<{rows: TraceRow[]}>()
const project = useProjectStore()
const node = (id?: string) => project.current?.canvas?.nodes.find(n => n.id === id)
</script>

<template>
  <div class="steps">
    <template v-for="row in rows" :key="row.key">
      <AgentRichText v-if="row.kind === 'text'" :content="row.label" />
      <AgentTraceList v-else-if="row.kind === 'plan'" :rows="[row]" />
      <template v-else>
        <button v-if="row.nodeId" type="button" class="node" :disabled="!node(row.nodeId)" :title="row.nodeId" @click="revealCanvas(row.nodeId)">
          <DirectorIcon name="reference" :size="13" />{{ node(row.nodeId)?.data.label || row.nodeId }}
        </button>
        <details class="entry" :class="row.status">
          <summary>
            <DirectorIcon class="arrow" name="chevron" :size="12" />
            <DirectorIcon :name="row.kind === 'think' ? 'thought' : 'tool'" :size="14" />
            <span>{{ row.kind === 'think' ? '思考' : row.label }}</span>
            <small v-if="row.status && (row.kind !== 'think' || row.status === 'running')">{{ row.status === 'done' ? '已完成' : row.status === 'fail' ? '未完成' : '进行中' }}</small>
          </summary>
          <pre>{{ row.detail || row.label }}</pre>
        </details>
      </template>
    </template>
  </div>
</template>
<style scoped>
.steps { display:grid; gap:3px; min-width:0; }
.entry summary,.node { display:flex; align-items:center; gap:6px; min-height:24px; font:inherit; font-size:12px; color:var(--color-text-3); cursor:pointer; }
.entry summary { list-style:none; width:fit-content; max-width:100%; }
.entry summary::-webkit-details-marker { display:none; }
.entry summary span,.node { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.entry small { font-size:11px; white-space:nowrap; }
.entry .arrow { transform:rotate(-90deg); }
.entry[open] .arrow { transform:none; }
.entry.fail small { color:var(--color-error); }
.entry summary:hover,.node:hover { color:var(--color-text-1); }
.entry pre { white-space:pre-wrap; overflow-wrap:anywhere; margin:2px 0 5px 17px; max-height:210px; overflow:auto; border-left:2px solid var(--color-border); padding:5px 9px; font:12px/1.6 ui-monospace,monospace; }
.node { width:fit-content; max-width:100%; border:0; border-radius:6px; padding:3px 8px; background:var(--color-fill); }
.node:disabled { cursor:default; opacity:.65; }
</style>
