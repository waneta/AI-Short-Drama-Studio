<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref } from 'vue'
defineProps<{ label: string; placement?: 'right' | 'above' }>()
const root = ref<HTMLDetailsElement>()
const trigger = ref<HTMLElement>()
const open = ref(false)
function close(restoreFocus = false) {
  if (root.value) root.value.open = false
  if (restoreFocus) trigger.value?.focus()
}
function outside(event: PointerEvent) {
  if (root.value?.open && !root.value.contains(event.target as Node)) close()
}
function escape(event: KeyboardEvent) {
  if (root.value?.open && event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    close(true)
  }
}
onMounted(() => {
  document.addEventListener('pointerdown', outside, true)
  document.addEventListener('keydown', escape, true)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', outside, true)
  document.removeEventListener('keydown', escape, true)
})
</script>
<template>
  <details ref="root" class="control-popover nokey" :class="placement || 'above'" @toggle="open = !!root?.open">
    <summary ref="trigger" :aria-label="label" :aria-expanded="open" :title="label"><slot name="trigger" :open="open" /></summary>
    <div class="control-popover-panel" role="group" :aria-label="label"><slot :close="close" /></div>
  </details>
</template>
<style scoped>
.control-popover { position:relative; }
summary { list-style:none; cursor:pointer; border-radius:8px; color:var(--color-text-2); }
summary::-webkit-details-marker { display:none; }
summary:hover, details[open] > summary { background:var(--color-fill-hover); color:var(--color-text-1); }
summary:focus-visible { outline:2px solid var(--color-accent); outline-offset:2px; }
.control-popover-panel { position:absolute; z-index:55; width:224px; max-width:calc(100vw - 92px); box-sizing:border-box; padding:7px; border:1px solid var(--color-border-strong); border-radius:12px; background:var(--color-bg-1); color:var(--color-text-1); box-shadow:0 10px 36px #0005; }
.above .control-popover-panel { bottom:calc(100% + 12px); right:0; }
.right .control-popover-panel { left:calc(100% + 12px); top:0; max-height:calc(100dvh - 370px); min-height:100px; overflow:auto; }
@media(max-height:640px) { .right .control-popover-panel { position:fixed; left:72px; top:60px; max-height:calc(100dvh - 76px); } }
</style>
