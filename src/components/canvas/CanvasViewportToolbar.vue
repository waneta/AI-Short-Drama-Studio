<script setup lang="ts">
import CanvasToolbarIcon from './CanvasToolbarIcon.vue'
import CanvasControlPopover from './CanvasControlPopover.vue'
defineProps<{ tool: string; zoom: number }>()
const emit = defineEmits<{ tool: [tool: 'select' | 'hand']; fit: []; arrange: []; zoom: [percent: number]; zoomIn: []; zoomOut: [] }>()
</script>
<template>
  <div class="canvas-viewport-toolbar nodrag nopan nokey" role="toolbar" aria-label="画布工具" @pointerdown.stop @mousedown.stop @click.stop>
    <button type="button" :aria-pressed="tool === 'select'" title="选择 / 框选 V" aria-label="选择工具" @click="emit('tool', 'select')"><svg viewBox="0 0 24 24"><path d="m5 3 14 9-7 1-3 7Z"/></svg></button>
    <button type="button" :aria-pressed="tool === 'hand'" title="抓手 H / 按住 Space" aria-label="抓手工具" @click="emit('tool', 'hand')"><svg viewBox="0 0 24 24"><path d="M7 12V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-6a1.5 1.5 0 0 1 3 0v7-4a1.5 1.5 0 0 1 3 0v7c0 5-3 7-7 7-3 0-5-2-7-5l-2-3a1.5 1.5 0 0 1 2-2l2 2Z"/></svg></button>
    <span class="divider" />
    <button type="button" title="重整布局" aria-label="重整布局" @click="emit('arrange')"><CanvasToolbarIcon name="layout" /></button>
    <button type="button" title="适应全部节点" aria-label="适应全部节点" @click="emit('fit')"><CanvasToolbarIcon name="expand" /></button>
    <span class="divider" />
    <CanvasControlPopover label="画布缩放">
      <template #trigger><span class="zoom-trigger">{{ zoom }}%<svg viewBox="0 0 16 16"><path d="m5 6 3 3 3-3"/></svg></span></template>
      <template #default="{ close }">
        <div class="zoom-stepper"><button type="button" aria-label="缩小画布" :disabled="zoom <= 20" @click="emit('zoomOut')">−</button><strong>{{ zoom }}%</strong><button type="button" aria-label="放大画布" :disabled="zoom >= 200" @click="emit('zoomIn')">＋</button></div>
        <label class="zoom-slider"><span class="sr-only">缩放比例</span><input type="range" min="20" max="200" step="5" :value="zoom" @input="emit('zoom', Number(($event.target as HTMLInputElement).value))" /></label>
        <div class="zoom-presets"><button v-for="percent in [50, 100, 150, 200]" :key="percent" type="button" :aria-pressed="zoom === percent" @click="emit('zoom', percent); close(true)">{{ percent }}%</button></div>
        <button class="zoom-fit" type="button" @click="emit('fit'); close(true)"><CanvasToolbarIcon name="expand" :size="16" />适应全部节点</button>
      </template>
    </CanvasControlPopover>
  </div>
</template>
<style scoped>
.canvas-viewport-toolbar { position:absolute; left:12px; bottom:max(12px,env(safe-area-inset-bottom)); z-index:45; display:flex; align-items:center; gap:3px; padding:5px; border:1px solid var(--color-border); border-radius:10px; background:color-mix(in srgb,var(--color-bg-1) 96%,transparent); box-shadow:0 3px 16px #0002; backdrop-filter:blur(12px); }
.canvas-viewport-toolbar :deep(.control-popover) { position:static; }
.canvas-viewport-toolbar :deep(.control-popover-panel) { left:0; right:auto; }
button { display:inline-flex; align-items:center; justify-content:center; flex-shrink:0; width:30px; height:30px; padding:0; border:0; border-radius:6px; background:transparent; color:var(--color-text-3); font:inherit; cursor:pointer; }
button:hover,button[aria-pressed=true] { background:var(--color-fill-hover); color:var(--color-text-1); }
button[aria-pressed=true] { color:var(--color-accent); }
button:focus-visible,input:focus-visible { outline:2px solid var(--color-accent); outline-offset:2px; }
button:disabled { opacity:.3; cursor:default; }
svg { width:17px; height:17px; fill:none; stroke:currentColor; stroke-width:1.6; stroke-linecap:round; stroke-linejoin:round; }
.divider { width:1px; height:15px; margin:0 3px; background:var(--color-border); }
.zoom-trigger { display:flex; align-items:center; justify-content:center; gap:5px; min-width:68px; height:30px; font-size:11px; font-variant-numeric:tabular-nums; }
.zoom-trigger svg { width:12px; height:12px; }
.zoom-stepper { display:flex; align-items:center; justify-content:space-between; padding:4px; }
.zoom-stepper strong { font-size:12px; font-weight:500; font-variant-numeric:tabular-nums; }
.zoom-stepper button { background:var(--color-fill-hover); font-size:18px; }
.zoom-slider { display:block; padding:6px 6px 10px; }
.zoom-slider input { width:100%; margin:0; accent-color:var(--color-accent); cursor:pointer; }
.zoom-presets { display:flex; gap:3px; padding-bottom:8px; border-bottom:1px solid var(--color-border); }
.zoom-presets button { flex:1; font-size:11px; }
button.zoom-fit { justify-content:flex-start; gap:9px; width:100%; padding:0 8px; margin-top:6px; font-size:12px; }
.sr-only { position:absolute; width:1px; height:1px; padding:0; overflow:hidden; clip:rect(0,0,0,0); white-space:nowrap; }
@container(max-width:600px) { .canvas-viewport-toolbar { left:8px; gap:1px; padding:3px; } button { width:26px; } .divider { margin:0 2px; } .zoom-trigger { min-width:60px; } }
</style>
