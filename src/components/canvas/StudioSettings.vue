<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  useProjectStore,
  useSettingsStore,
  uniqueProfileName,
  endpointReady,
  type ServiceEndpoint
} from '@/stores'
import { compatibleVoice, voicesForModel } from '@/services/ai/tts'
import EndpointForm from '@/components/settings/EndpointForm.vue'
import AdapterFields from '@/components/settings/AdapterFields.vue'
import ComfyQuickAdd from '@/components/settings/ComfyQuickAdd.vue'
import ProfileLibrary from '@/components/settings/ProfileLibrary.vue'
import PiAgentSettings from '@/components/settings/PiAgentSettings.vue'
import CodexSettings from '@/components/settings/CodexSettings.vue'
import { type VideoStillMode } from '@/types/canvas'
import { syncH3ShotStillModes } from '@/services/canvas/videoModel'
import {
  IMAGE_PROVIDERS,
  LLM_PROVIDERS,
  TTS_PROVIDERS,
  VIDEO_PROVIDERS,
  VISION_PROVIDERS,
  applyProviderPreset,
  findProvider
} from '@/services/ai/providers'

const props = defineProps<{
  module: 'llm' | 'vision' | 'image' | 'tts' | 'video'
}>()

const presets = {
  llm: LLM_PROVIDERS,
  vision: VISION_PROVIDERS,
  image: IMAGE_PROVIDERS,
  tts: TTS_PROVIDERS,
  video: VIDEO_PROVIDERS
}

const customProfileNames = {
  llm: '自定义 LLM',
  vision: '自定义视觉',
  image: '自定义生图',
  tts: '自定义配音',
  video: '自定义视频'
}

const settings = useSettingsStore()
const project = useProjectStore()
const apiSaving = ref(false), apiNotice = ref(''), apiError = ref('')
watch(() => settings.config.llm, () => { apiNotice.value = ''; apiError.value = '' }, { deep: true, flush: 'sync' })
async function applyLlm() {
  if (apiSaving.value) return
  apiSaving.value = true; apiNotice.value = ''; apiError.value = ''
  try {
    if (!endpointReady(settings.config.llm)) throw new Error('请补全接口地址、API Key 和模型名称。')
    await settings.flush()
    apiNotice.value = '配置已保存，可以回到画布使用。尚未发送模型请求验证接口。'
  } catch (e: any) { apiError.value = e.message }
  finally { apiSaving.value = false }
}

const library = computed(() => {
  const config = settings.config
  return {
    llm: {
      profiles: config.llms, activeId: config.activeLlmId,
      select: settings.selectLlm, remove: settings.removeLlm, rename: settings.renameLlm
    },
    vision: {
      profiles: config.visions, activeId: config.activeVisionId,
      select: settings.selectVision, remove: settings.removeVision, rename: settings.renameVision
    },
    image: {
      profiles: config.images, activeId: config.activeImageId,
      select: settings.selectImage, remove: settings.removeImage, rename: settings.renameImage
    },
    tts: {
      profiles: config.ttsProfiles, activeId: config.activeTtsId,
      select: settings.selectTts, remove: settings.removeTts, rename: settings.renameTts
    },
    video: {
      profiles: config.videos, activeId: config.activeVideoId,
      select: settings.selectVideo, remove: settings.removeVideo, rename: settings.renameVideo
    }
  }[props.module]
})

const activeProfileName = computed(() => library.value.profiles.find((profile) => profile.id === library.value.activeId)?.name || '')

const profileRows = computed(() => library.value.profiles.map((profile) => ({
  id: profile.id,
  name: profile.name,
  subtitle: ('workflowId' in profile ? profile.workflowId : profile.model) || '未选模型'
})))

const endpoint = computed(() => {
  const config = settings.config
  if (props.module !== 'video') return config[props.module]
  return { ...config.video, model: config.video.workflowId, models: [] }
})

const providerLabel = computed(() => {
  if (endpoint.value.adapter?.type === 'comfyui-prompt') return '本地 ComfyUI'
  if (endpoint.value.provider === 'zealman') return 'Zealman 镜像'
  return undefined
})

const connectionPanel = ref<HTMLElement>()
watch(() => library.value.activeId, () => {
  const panel = connectionPanel.value
  const scrollArea = panel?.closest('.main')
  if (panel && scrollArea && panel.getBoundingClientRect().top < scrollArea.getBoundingClientRect().top) {
    panel.scrollIntoView({ block: 'start' })
  }
}, { flush: 'post' })

const ttsVoices = computed(() => voicesForModel(settings.config.tts.model))
const ttsVoice = computed({
  get: () => compatibleVoice(settings.config.tts.model, settings.config.tts.voice),
  set: (v: string) => onVoice(v)
})

function patchTtsEndpoint(patch: Parameters<typeof settings.patchTts>[0]) {
  const changingProvider = patch.provider && patch.provider !== settings.config.tts.provider
  settings.patchTts({ ...patch,
    ...(patch.model ? { voice: compatibleVoice(patch.model, settings.config.tts.voice) } : {}),
    ...(changingProvider ? { apiKey: '' } : {}) })
}

function onVoice(v: string) {
  settings.patchTts({ voice: v })
  if (project.current) project.setSettings({ ttsVoice: v })
}

function createProfile(providerId: string) {
  const kind = props.module
  const preset = findProvider(providerId, presets[kind])
  const name = uniqueProfileName(
    library.value.profiles.map((profile) => profile.name),
    preset.id === 'custom' ? customProfileNames[kind] : preset.name
  )
  if (kind === 'video') {
    settings.addVideo({
      name,
      baseUrl: preset.baseUrl,
      apiKey: '',
      workflowId: preset.defaultModel,
      promptStyle: 'scene-narrative',
      provider: preset.id,
      stillMode: preset.id === 'autodl' || preset.id === 'apimart' ? 'identity' : 'keyframe'
    })
    return
  }
  const seed = {
    ...applyProviderPreset({ baseUrl: '', model: '', models: [] }, preset),
    name,
    apiKey: ''
  }
  if (kind === 'llm') settings.addLlm(seed)
  else if (kind === 'vision') settings.addVision(seed)
  else if (kind === 'image') settings.addImage(seed)
  else settings.addTts({ ...seed, voice: compatibleVoice(seed.model) })
}

function patchEndpoint(patch: Partial<ServiceEndpoint>) {
  const kind = props.module
  if (kind === 'llm') settings.patchLlm(patch)
  else if (kind === 'vision') settings.patchVision(patch)
  else if (kind === 'image') settings.patchImage(patch)
  else if (kind === 'tts') patchTtsEndpoint(patch)
  else {
    const { model, ...connection } = patch
    settings.patchVideo({ ...connection, ...(model !== undefined ? { workflowId: model } : {}) })
  }
}

function addModel(name: string) {
  if (props.module !== 'video') settings.addModel(props.module, name)
}

function removeModel(name: string) {
  if (props.module !== 'video') settings.removeModel(props.module, name)
}

function patchVideoStillMode(mode: VideoStillMode) {
  settings.patchVideo({ stillMode: mode })
  syncH3ShotStillModes(mode)
}
</script>

<template>
  <div class="mods">
    <CodexSettings v-if="module === 'llm'" />
    <PiAgentSettings v-if="module === 'llm' && settings.config.assistantEngine !== 'codex'" />

    <div
      v-if="module !== 'llm' || settings.config.assistantEngine !== 'codex'"
      class="provider-layout"
      :class="{ 'llm-api-settings': module === 'llm' }"
    >
      <ProfileLibrary
        :key="module"
        :profiles="profileRows"
        :active-id="library.activeId"
        :providers="presets[module]"
        @select="library.select"
        @create="createProfile"
        @rename="library.rename"
        @remove="library.remove(library.activeId)"
      />

      <div ref="connectionPanel" class="connection">
        <EndpointForm
          :key="`${module}:${library.activeId}`"
          :presets="presets[module]"
          :profile-name="activeProfileName"
          :base-url="endpoint.baseUrl"
          :api-key="endpoint.apiKey"
          :model="endpoint.model"
          :models="endpoint.models"
          :provider="endpoint.provider"
          :provider-label="providerLabel"
          :workflow="module === 'video'"
          @patch="patchEndpoint"
          @add-model="addModel"
          @remove-model="removeModel"
        >
          <div v-if="module === 'tts'" class="voice-field">
            <label :for="`voice-${library.activeId}`">默认音色<span class="voice-editing" aria-hidden="true">正在编辑</span></label>
            <select :id="`voice-${library.activeId}`" v-model="ttsVoice">
              <option v-for="voice in ttsVoices" :key="voice.id" :value="voice.id">{{ voice.label }}</option>
            </select>
          </div>
        </EndpointForm>

        <div v-if="module === 'llm'" class="llm-api-actions">
          <button type="button" data-action="apply-api" :disabled="apiSaving" @click="applyLlm">
            {{ apiSaving ? '保存中…' : '保存 API 配置' }}
          </button>
          <p v-if="apiNotice" role="status" class="llm-api-notice">{{ apiNotice }}</p>
          <p v-if="apiError" role="alert" class="llm-api-error">{{ apiError }}</p>
        </div>

        <details v-if="module === 'llm'" class="llm-advanced">
          <summary>高级设置 · 请求适配</summary>
          <AdapterFields kind="llm" :adapter="endpoint.adapter" @patch="patchEndpoint" />
        </details>
        <AdapterFields
          v-else-if="!(['image', 'video'].includes(module) && endpoint.provider === 'apimart')"
          :key="`adapter:${module}:${library.activeId}`"
          :kind="module"
          :adapter="endpoint.adapter"
          :base-url="endpoint.baseUrl"
          :api-key="endpoint.apiKey"
          @patch="patchEndpoint"
        />

        <details v-if="module === 'video'" class="rule-details">
          <summary>自定义出片规则</summary>
          <label>参考图方式</label>
          <div class="style-cards">
            <button
              type="button"
              :class="{ on: (settings.config.video.stillMode || 'identity') === 'identity' }"
              @click="patchVideoStillMode('identity')"
            >
              <strong>人设 + 场景</strong>
              <span>H3 推荐。出视频只传角色设计图和场景图，不经过分镜关键帧或故事看板，减少多人物。</span>
            </button>
            <button
              type="button"
              :class="{ on: settings.config.video.stillMode === 'keyframe' }"
              @click="patchVideoStillMode('keyframe')"
            >
              <strong>人设 + 场景 + 关键帧</strong>
              <span>万相及其他模型。画布会铺「分镜关键帧」，出视频前先出四宫格。</span>
            </button>
            <button
              type="button"
              :class="{ on: settings.config.video.stillMode === 'storyboard' }"
              @click="patchVideoStillMode('storyboard')"
            >
              <strong>人设 + 场景 + 故事看板</strong>
              <span>短剧可选。画布铺看板，出视频带上六格动作计划。</span>
            </button>
          </div>
          <label>提示词写法</label>
          <div class="style-cards">
            <button
              type="button"
              :class="{ on: (settings.config.video.promptStyle || 'scene-narrative') === 'scene-narrative' }"
              @click="settings.patchVideo({ promptStyle: 'scene-narrative' })"
            >
              <strong>场景叙事</strong>
              <span>H3 使用 Toonflow 格式：人物、场景和看板参考用六字段，文生与首尾帧用三字段。[Shot 1] 不加时间戳。台词只进 &lt;d&gt; 标签。选万相不套这套格式。</span>
            </button>
            <button
              type="button"
              :class="{ on: settings.config.video.promptStyle === 'formatted' }"
              @click="settings.patchVideo({ promptStyle: 'formatted' })"
            >
              <strong>格式化</strong>
              <span>人物图 + 空镜底板直接出视频。按 Aesthetic / SHOT / Visual Prompt 结构组装。</span>
            </button>
          </div>
        </details>

        <details v-if="module === 'image' || module === 'video'" class="rule-details">
          <summary>接入本地 ComfyUI</summary>
          <ComfyQuickAdd />
        </details>
      </div>
    </div>
  </div>
</template>

<style scoped>
.mods {
  display: grid;
  gap: 4px;
  min-width: 0;
  container-type: inline-size;
}
.provider-layout {
  display: grid;
  grid-template-columns: clamp(192px, 24%, 250px) minmax(0, 1fr);
  align-items: start;
  gap: 22px;
  min-width: 0;
}
.provider-layout > .lib {
  position: sticky;
  top: 0;
  background: var(--color-bg-0);
}
.connection {
  display: grid;
  gap: 12px;
  min-width: 0;
}
.connection > .adapter {
  max-width: none;
  margin-top: 0;
}
.voice-field { display: grid; grid-template-columns: 118px minmax(0, 1fr); align-items: start; gap: 6px 16px; padding: 10px 12px; border-left: 3px solid transparent; border-radius: 4px 8px 8px 4px; }
.voice-field label { display: grid; gap: 4px; padding-top: 8px; color: var(--color-text-2); font-size: 12px; font-weight: 500; }
.voice-editing { visibility: hidden; color: var(--color-accent); font-size: 10px; font-weight: 400; }
.voice-field:focus-within { border-left-color: var(--color-accent); background: rgba(126, 180, 255, .07); }
.voice-field:focus-within label { color: var(--color-accent); }
.voice-field:focus-within .voice-editing { visibility: visible; }
.voice-field select { width: 100%; min-width: 0; min-height: 38px; padding: 8px 10px; border: 1px solid var(--color-border); border-radius: 7px; background: var(--color-bg-0); color: var(--color-text-1); font-size: 13px; }
.llm-api-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 12px;
}
.llm-api-actions button {
  padding: 9px 14px;
  border-radius: 7px;
  background: var(--color-accent);
  color: var(--color-on-accent);
  font-size: 12px;
  font-weight: 600;
}
.llm-api-notice,
.llm-api-error {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
}
.llm-api-notice { color: var(--color-text-3); }
.llm-api-error { color: var(--color-error); }
.llm-advanced,
.rule-details {
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-bg-1);
}
.llm-advanced summary,
.rule-details summary {
  cursor: pointer;
  color: var(--color-text-2);
  font-size: 12px;
  font-weight: 600;
}
.llm-advanced[open] > summary,
.rule-details[open] > summary {
  margin-bottom: 10px;
}
.rule-details label {
  color: var(--color-text-3);
  font-size: 12px;
}
.style-cards {
  display: grid;
  gap: 8px;
  margin: 5px 0 12px;
}
.style-cards button {
  display: grid;
  gap: 4px;
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: var(--color-bg-2);
  color: var(--color-text-2);
  text-align: left;
}
.style-cards button.on {
  border-color: var(--color-accent);
  color: var(--color-text-1);
  background: var(--grad-primary-soft);
}
.style-cards strong { font-size: 13px; }
.style-cards span {
  color: var(--color-text-3);
  font-size: 12px;
  line-height: 1.5;
}
@container (max-width: 880px) {
  .voice-field { grid-template-columns: minmax(0, 1fr); gap: 8px; }
  .voice-field label { display: flex; justify-content: space-between; align-items: center; padding-top: 0; }
}
@container (max-width: 649px) {
  .provider-layout { grid-template-columns: minmax(0, 1fr); gap: 14px; }
  .provider-layout > .lib { position: static; }
}
</style>
