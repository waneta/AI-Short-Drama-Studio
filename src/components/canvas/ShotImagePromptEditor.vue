<script setup lang="ts">
import { computed } from 'vue'
import { useProjectStore } from '@/stores'
import type { Shot, ShotImagePromptField } from '@/types'
import { shotPromptSource, shotImagePromptDraft, shotImagePromptEdit } from '@/utils/nodePrompt'
import { bindLegacyVideoReferences, videoReferenceParts } from '@/services/ai/videoReferenceTokens'
import VideoReferenceEditor from './VideoReferenceEditor.vue'

const props = defineProps<{ shot: Shot; field: ShotImagePromptField; nodeId: string; disabled?: boolean }>()
const project = useProjectStore()
const draft = computed(() => {
  const source = shotPromptSource(project.current!, props.shot, props.field)
  return shotImagePromptDraft(source.shot, source.project, props.field)
})
const labels = { imagePrompt: '分镜配图提示词', boardPrompt: '故事看板提示词', startFramePrompt: '起始帧画面词', endFramePrompt: '结束帧画面词' }
const prompt = computed({
  get: () => bindLegacyVideoReferences(draft.value.text, draft.value.ids.map(id => ({ id, kind: 'image' }))),
  set(value: string) {
    const ids = draft.value.ids
    const text = videoReferenceParts(value).map(part => {
      if (!part.token) return part.text
      const index = part.kind === 'image' && part.id ? ids.indexOf(part.id) : -1
      return index >= 0 ? '@' + (index + 1) : '（已移除参考图）'
    }).join('')
    project.updateShot(props.shot.id, shotImagePromptEdit(props.shot, props.field, text, ids))
  }
})
</script>

<template>
  <VideoReferenceEditor v-model="prompt" :node-id="nodeId" :editor-label="labels[field]" :disabled="disabled"
    :image-asset-ids="draft.ids" :audio-asset-ids="[]" :allow-audio="false" hide-actions hide-references
    placeholder="描述要生成的画面，可输入 @ 引用参考图。" />
</template>
