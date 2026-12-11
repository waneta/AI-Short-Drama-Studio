<script setup lang="ts">
import { computed, ref } from 'vue'
import { useAssetsStore, useLibraryStore, useProjectStore, useSettingsStore } from '@/stores'
import { shotVideoInputs, referenceAudioIds } from '@/services/canvas/videoReferences'
import { resolvedCanvasReferenceAssetIds } from '@/services/canvas/references'
import { videoNodeMode, videoNodeCapabilities, videoNodeReferenceIds } from '@/services/ai/videoNodeCapabilities'
import AutoDlVideoInputs from './AutoDlVideoInputs.vue'
import FramePairSlots from './FramePairSlots.vue'
import VideoReferenceEditor from './VideoReferenceEditor.vue'

const props = defineProps<{ nodeId: string; modelValue: string; disabled?: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [text: string] }>()
const project = useProjectStore(), settings = useSettingsStore(), assets = useAssetsStore(), library = useLibraryStore()
const node = computed(() => project.current?.canvas?.nodes.find(n => n.id === props.nodeId))
const shot = computed(() => node.value?.type === 'shotVideo' ? project.current?.shots.find(s => s.id === node.value?.data.shotId) : undefined)
const inputs = computed(() => {
  const p = project.current, n = node.value
  if (!p || !n) return
  const id = n.data.videoProfileId || shot.value?.videoProfileId
  const profile = id ? settings.config.videos.find(item => item.id === id) : settings.config.video
  if (shot.value) return shotVideoInputs(p, shot.value, n.data, profile)
  const caps = videoNodeCapabilities(n.data, profile), mode = videoNodeMode(n.data, caps)
  return { mode, caps, voices: [], ...videoNodeReferenceIds(n.data,caps,resolvedCanvasReferenceAssetIds(p,n),referenceAudioIds(n.data)) }
})
const frameMode = computed(() => inputs.value?.mode === 'first-last' || inputs.value?.mode === 'image')
function setFrame(field: 'firstFrameAssetId' | 'lastFrameAssetId', id?: string) {
  if (shot.value) project.updateShot(shot.value.id,{[field]:id,videoTaskId:undefined})
  else project.patchCanvasNode(props.nodeId,{[field]:id,videoTaskId:undefined})
}
const audition = ref('')
async function listen(id:string) { audition.value = await assets.getUrl(id) || await library.getUrl(id) || '' }
</script>
<template>
  <template v-if="inputs && node">
    <AutoDlVideoInputs v-if="inputs.mode === 'audio-sync'" :node-id="nodeId" :disabled="disabled" />
    <template v-else>
      <FramePairSlots v-if="frameMode" :single="inputs.mode === 'image'" :disabled="disabled"
        :first-id="shot ? shot.firstFrameAssetId || shot.imageAssetId : node.data.firstFrameAssetId"
        :last-id="shot ? shot.lastFrameAssetId : node.data.lastFrameAssetId"
        @update:first-id="id => setFrame('firstFrameAssetId',id)" @update:last-id="id => setFrame('lastFrameAssetId',id)" />
      <VideoReferenceEditor :node-id="nodeId" :model-value="modelValue" @update:model-value="value => emit('update:modelValue',value)"
        :disabled="disabled" :image-asset-ids="inputs.images" :audio-asset-ids="inputs.audios"
        :allow-audio="inputs.mode === 'omni'" :max-audios="inputs.caps.maxAudios" :max-images="inputs.caps.maxImages"
        :hide-references="frameMode || inputs.mode === 'text'" />
      <div v-if="inputs.voices.length && inputs.mode !== 'omni'" class="cast-voices">
        <span>{{ inputs.caps.modes.includes('omni') ? '本镜角色音色 · 切换到全能参考可用于生成' : '本镜角色音色 · 当前接入仅可试听' }}</span>
        <button v-for="s in inputs.voices" :key="s.id" type="button" @click="listen(s.voiceRefAssetId)">试听 {{ s.name }}</button>
        <audio v-if="audition" :key="audition" :src="audition" controls autoplay />
      </div>
    </template>
  </template>
</template>
<style scoped>
.cast-voices { display:flex; flex-wrap:wrap; align-items:center; gap:6px; font-size:11px; }
.cast-voices span { width:100%; color:var(--color-text-3); }
.cast-voices button { font:inherit; color:var(--color-text-2); cursor:pointer; }
.cast-voices audio { max-width:100%; height:30px; }
</style>
