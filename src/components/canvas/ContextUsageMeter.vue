<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { modelContextWindow, type ContextUsage } from '@/services/ai/contextUsage'

const props = defineProps<{ usage?:ContextUsage; model:string; endpointId?:string }>()
const root = ref<HTMLElement>()
const trigger = ref<HTMLButtonElement>()
const open = ref(false), pinned = ref(false)
const override = ref<number>()
const draft = ref('')
const invalid = ref(false)
const key = computed(() => props.endpointId ? 'juliu:context-window:' + props.endpointId : '')
watch(key, value => {
  override.value = undefined
  if (value) {
    try {
      const n = Number(localStorage.getItem(value))
      if (Number.isSafeInteger(n) && n > 0) override.value = n
    } catch { /* Local storage may be unavailable. */ }
  }
  draft.value = override.value?.toString() || ''
  invalid.value = false
}, {immediate:true})

const capacity = computed(() => override.value ?? modelContextWindow(props.usage?.model || '') ?? modelContextWindow(props.model))
const used = computed(() => {
  const u = props.usage
  return u?.total ?? (u?.input !== undefined && u.output !== undefined ? u.input + u.output : undefined)
})
const percent = computed(() => used.value !== undefined && capacity.value ? 100 * used.value / capacity.value : undefined)
const fill = computed(() => Math.min(100, percent.value ?? 0))
const percentLabel = computed(() => percent.value === undefined ? '' : percent.value > 0 && percent.value < 0.1 ? '<0.1%' : percent.value.toFixed(1) + '%')
const color = computed(() => fill.value >= 90 ? '#f56c6c' : fill.value >= 75 ? '#e6a23c' : '#409eff')
const format = (n: number) => n.toLocaleString('zh-CN')
function save() {
  const text = String(draft.value).trim()
  const n = Number(text)
  invalid.value = !!text && (!Number.isSafeInteger(n) || n <= 0)
  if (invalid.value) return
  override.value = text ? n : undefined
  if (key.value) {
    try {
      if (text) localStorage.setItem(key.value, String(n))
      else localStorage.removeItem(key.value)
    } catch { /* The override still applies while the panel is mounted. */ }
  }
}
function close() {open.value = false; pinned.value = false}
function outside(e: PointerEvent) { if (!root.value?.contains(e.target as Node)) close() }
function toggle() { if (pinned.value) close(); else {pinned.value = true; open.value = true} }
function escape() { trigger.value?.focus(); close() }
onMounted(() => document.addEventListener('pointerdown',outside,true))
onBeforeUnmount(() => document.removeEventListener('pointerdown',outside,true))
</script>

<template>
  <div ref="root" class="usage-pop" :style="{'--meter-color':color}"
    @mouseenter="open = true" @mouseleave="!pinned && open && !root?.querySelector(':focus-visible') && close()"
    @focusin="open = true" @focusout="!root?.contains($event.relatedTarget as Node) && close()"
    @keydown.esc.stop.prevent="escape">
    <button ref="trigger" type="button" class="meter-button" aria-label="上下文用量" :aria-expanded="open"
      :title="percentLabel ? '上下文用量 ' + percentLabel : '上下文用量'" @click="toggle">
      <svg viewBox="0 0 20 20" width="16" height="16" :role="percent === undefined ? 'img' : 'progressbar'"
        aria-label="上下文窗口占用" :aria-valuenow="percent === undefined ? undefined : fill"
        :aria-valuetext="percentLabel || '暂无占比'" :aria-valuemin="percent === undefined ? undefined : 0" :aria-valuemax="percent === undefined ? undefined : 100">
        <circle cx="10" cy="10" r="7.5" class="track" />
        <circle v-if="fill > 0" cx="10" cy="10" r="7.5" pathLength="100" class="arc" transform="rotate(-90 10 10)" :stroke-dasharray="fill + ' 100'" />
      </svg>
    </button>
    <section v-if="open" class="usage-panel" aria-label="上下文用量详情">
      <header><strong>上下文用量</strong><small v-if="usage">{{ usage.estimated ? '估算' : 'API 回报' }}</small></header>
      <div v-if="used !== undefined" class="numbers">
        <span>{{ format(used) }} / {{ capacity ? format(capacity) : '未知' }} tokens</span><b>{{ percentLabel }}</b>
      </div>
      <p v-else>尚无用量数据，发送消息后更新。</p>
      <div v-if="percent !== undefined" class="scale"><i :style="{width:fill+'%'}" /></div>
      <p v-if="usage?.input !== undefined && usage.output !== undefined">输入 {{ usage.input }} tokens · 输出 {{ usage.output }} tokens</p>
      <details v-if="endpointId" @toggle="($event.target as HTMLDetailsElement).open && (pinned = true)">
        <summary>{{ capacity ? '上下文窗口 · ' + format(capacity) : '设置此接入的上下文窗口' }}</summary>
        <label>窗口大小（tokens）<input v-model="draft" type="number" min="1" step="1" :placeholder="String(modelContextWindow(model) || '')" @keydown.enter.stop.prevent="save" /></label>
        <button type="button" @click="save">保存</button><small v-if="invalid" role="alert">请输入正整数</small>
      </details>
    </section>
  </div>
</template>

<style scoped>
.usage-pop {display:flex;align-items:center}
.meter-button {display:grid;place-items:center;width:26px;height:29px;padding:0;color:var(--color-text-3);border:none;border-radius:50%;background:transparent;cursor:pointer}
.meter-button:hover,.meter-button[aria-expanded=true] {background:var(--color-fill-hover)}
.meter-button:focus-visible {outline:2px solid var(--color-accent)}
svg {display:block;overflow:visible}
circle {fill:none;stroke-width:2.5}
.track {stroke:var(--color-border-strong,#56595e)}
.arc {stroke:var(--meter-color);stroke-linecap:round;transition:stroke-dasharray .18s ease}
.usage-panel {position:absolute;z-index:25;right:0;bottom:100%;width:min(280px,100%);box-sizing:border-box;max-height:40dvh;overflow:auto;padding:12px;border:1px solid var(--color-border);border-radius:10px;box-shadow:0 4px 18px #0005;background:var(--color-bg-2);color:var(--color-text-2);font-size:12px;line-height:1.55}
header,.numbers {display:flex;align-items:center;justify-content:space-between;gap:8px}
.numbers {margin-top:6px;font-variant-numeric:tabular-nums}
small,p,summary {color:var(--color-text-3)}
p {margin:6px 0}
.scale {height:4px;border-radius:4px;background:var(--color-fill-strong);overflow:hidden;margin:6px 0}
.scale i {display:block;height:100%;background:var(--meter-color)}
details {margin-top:8px} summary {cursor:pointer}
input {width:9em;margin:5px;color:inherit;background:var(--color-bg-1);border:1px solid var(--color-border)}
@media(prefers-reduced-motion:reduce){.arc{transition:none}}
</style>
