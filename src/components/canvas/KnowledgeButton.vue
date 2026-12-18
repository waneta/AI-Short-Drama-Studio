<script setup lang="ts">
import { inject, type Ref } from 'vue'
defineProps<{nodeId:string; disabled?:boolean}>()
const linked=inject<Ref<boolean>>('knowledge-linked')
const open=inject<(id:string)=>void>('open-knowledge-panel')
</script>
<template>
  <button v-if="linked && open" :disabled="disabled" class="kb-link nodrag nopan" type="button"
    @pointerdown.stop @mousedown.stop @click.stop="open(nodeId)" title="查看本镜使用的全剧设定、依据和改稿预览">本次引用</button>
</template>
<style scoped>
.kb-link{flex:none;padding:4px 7px;border-radius:6px;border:1px solid var(--color-border);background:var(--color-bg-2);color:var(--color-text-2);font:inherit;font-size:11px;cursor:pointer}
.kb-link:hover{color:var(--color-accent)}.kb-link:disabled{opacity:.5}
</style>
