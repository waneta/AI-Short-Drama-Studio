<script setup lang="ts">
import { useVueFlow } from '@vue-flow/core'
import PrevisCover from './PrevisCover.vue'
import { newStage } from '@/types/previs'
import { outputFor } from '@/services/canvas/previs'
import { computed, defineAsyncComponent, nextTick, ref, watch } from 'vue'
import { useProjectStore, useAssetsStore } from '@/stores'
const StageEditor = defineAsyncComponent(() => import('./StageEditor.vue'))
const props = defineProps<{ id: string }>()
const project = useProjectStore(),
  assets = useAssetsStore(),
  open = ref(false),
  thumbnail = ref('')
const node = computed(() => project.current?.canvas?.nodes.find((n) => n.id === props.id))
const stage = computed(() => node.value?.data.previsStage)
const { fitView, findNode, addSelectedNodes } = useVueFlow()
async function close(outputId?: string) {
  open.value = false
  if (!outputId) return
  await nextTick()
  const item = findNode(outputId)
  if (item) {
    addSelectedNodes([item])
    void fitView({ nodes: [outputId], padding: 0.6, duration: 240 })
  }
}
const sceneCover = ref('')
const emptyStage = newStage(project.current?.settings.aspectRatio || '16:9')
watch(
  () => open.value ? undefined : stage.value || emptyStage,
  async (current, _, onCleanup) => {
    if (!current) return
    let active = true
    onCleanup(() => { active = false })
    try {
      const { renderStageCover } = await import('./stageRenderer.mjs')
      if (active) sceneCover.value = renderStageCover(current)
    } catch {
      if (active) sceneCover.value = ''
    }
  },
  { immediate: true }
)
const draft = computed(() => {
  const c = stage.value?.cameras.find((c) => c.id === stage.value?.activeId)
  return c && project.current && outputFor(project.current, props.id, c)?.data.previsSource?.draftId
})
watch(
  draft,
  async (id, _, cleanup) => {
    let active = true
    cleanup(() => {
      active = false
    })
    const url = id ? await assets.getUrl(id) : ''
    if (active) thumbnail.value = url || ''
  },
  { immediate: true }
)
</script>
<template>
  <PrevisCover kind="stage" :title="node?.data.label || '3D 导演台'" action-label="打开导演台"
    :thumbnail="sceneCover || thumbnail" @open="open = true" />
  <Teleport to="body"><StageEditor v-if="open && node" :key="id" :node="node" @close="close" /></Teleport>
</template>
