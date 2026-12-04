<script setup lang="ts">
import CanvasToolbarIcon from './CanvasToolbarIcon.vue'
import CanvasControlPopover from './CanvasControlPopover.vue'
defineProps<{ activePanel: 'nodes' | 'assets' | null; shortcutsOpen: boolean; adding: boolean }>()
const emit = defineEmits<{ panel: [tab: 'nodes' | 'assets']; scripts: []; add: [event: MouseEvent]; shortcuts: []; help: [] }>()
</script>
<template>
  <nav class="canvas-activity-rail nokey" aria-label="画布导航">
    <div class="rail-main">
      <button type="button" class="rail-item" :aria-pressed="activePanel === 'nodes'" :aria-expanded="activePanel === 'nodes'" aria-controls="studio-project-sidebar" title="节点列表" @click="emit('panel', 'nodes')"><svg viewBox="0 0 24 24"><path d="m12 3 9 5-9 5-9-5 9-5Zm-8 9 8 5 8-5M4 16l8 5 8-5"/></svg><span>节点列表</span></button>
      <button type="button" class="rail-item" title="剧本库" @click="emit('scripts')"><CanvasToolbarIcon name="script" /><span>剧本库</span></button>
      <button type="button" class="rail-item" :aria-pressed="activePanel === 'assets'" :aria-expanded="activePanel === 'assets'" aria-controls="studio-project-sidebar" title="资产库" @click="emit('panel', 'assets')"><CanvasToolbarIcon name="folder" /><span>资产库</span></button>
      <span class="rail-divider" />
      <button type="button" class="rail-item" :aria-expanded="adding" title="添加节点" @click="emit('add', $event)"><svg viewBox="0 0 24 24"><rect x="3" y="3" width="6" height="6" rx="1.5"/><rect x="15" y="15" width="6" height="6" rx="1.5"/><path d="M6 9v9h9M16 5h6M19 2v6"/></svg><span>添加节点</span></button>
      <CanvasControlPopover label="全部功能" placement="right">
        <template #trigger><span class="rail-item"><CanvasToolbarIcon name="layout" /><span>全部功能</span></span></template>
        <template #default="{ close }"><div class="rail-functions" @click="close()"><p>工作区功能</p><slot name="functions" /></div></template>
      </CanvasControlPopover>
    </div>
    <div class="rail-footer">
      <button type="button" class="rail-item rail-utility" :aria-expanded="shortcutsOpen" title="画布快捷键" aria-label="画布快捷键" @click="emit('shortcuts')"><svg viewBox="0 0 24 24"><rect x="2" y="5" width="20" height="14" rx="3"/><path d="M6 9h1m4 0h1m4 0h1M6 12h1m4 0h1m4 0h1M7 16h10"/></svg></button>
      <button type="button" class="rail-item rail-utility" title="画布使用帮助" aria-label="画布使用帮助" @click="emit('help')"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M9.5 8.8a2.5 2.5 0 1 1 4.2 1.8c-1 .7-1.7 1.1-1.7 2.4M12 16.5h.01"/></svg></button>
    </div>
  </nav>
</template>
<style scoped>
.canvas-activity-rail { position:relative; z-index:35; display:flex; flex-direction:column; align-items:center; min-height:0; padding:58px 6px 10px; box-sizing:border-box; border-right:1px solid var(--color-border); background:var(--color-bg-1); }
.rail-main,.rail-footer { display:flex; flex-direction:column; align-items:center; gap:6px; }
.rail-footer { margin-top:auto; padding-top:16px; }
.rail-item { width:50px; min-height:58px; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:8px; padding:8px 0; border:0; border-radius:9px; background:transparent; color:var(--color-text-3); font:inherit; font-size:10px; line-height:14px; white-space:nowrap; cursor:pointer; box-sizing:border-box; }
.rail-item svg { width:19px; height:19px; flex-shrink:0; fill:none; stroke:currentColor; stroke-width:1.55; stroke-linecap:round; stroke-linejoin:round; }
.rail-item:hover,.rail-item[aria-pressed=true],.rail-item[aria-expanded=true] { background:var(--color-fill-hover); color:var(--color-text-1); }
.rail-item[aria-pressed=true] { box-shadow:inset 2px 0 var(--color-accent); }
.rail-item:focus-visible { outline:2px solid var(--color-accent); outline-offset:1px; }
.rail-divider { height:1px; width:26px; margin:5px 0; background:var(--color-border); }
.rail-utility { min-height:32px; height:32px; }
.rail-functions p { margin:4px 8px 8px; color:var(--color-text-4); font-size:11px; }
.rail-functions :deep(button) { width:100%; display:flex; align-items:center; gap:10px; padding:10px; border:0; border-radius:7px; background:transparent; color:var(--color-text-2); font:inherit; font-size:12px; text-align:left; cursor:pointer; }
.rail-functions :deep(button:hover) { background:var(--color-fill-hover); color:var(--color-text-1); }
.rail-functions :deep(button:focus-visible) { outline:2px solid var(--color-accent); outline-offset:-2px; }
@media(max-height:640px) { .canvas-activity-rail { padding-top:48px; } .rail-main { gap:2px; } .rail-item { min-height:46px; gap:4px; } .rail-footer { padding-top:8px; gap:2px; } .rail-utility { min-height:28px; } }
</style>
