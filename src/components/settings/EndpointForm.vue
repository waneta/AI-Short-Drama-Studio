<script setup lang="ts">
import { computed, nextTick, ref, useId } from 'vue'
import type { ProviderPreset } from '@/services/ai/providers'
import { applyProviderPreset, findProvider, matchProviderId } from '@/services/ai/providers'

const props = defineProps<{
  profileName?: string
  presets: ProviderPreset[]
  baseUrl: string
  apiKey: string
  model: string
  models: string[]
  provider?: string
  providerLabel?: string
  workflow?: boolean
}>()

const emit = defineEmits<{
  patch: [patch: {
    provider?: string
    baseUrl?: string
    apiKey?: string
    model?: string
    models?: string[]
  }]
  addModel: [name: string]
  removeModel: [name: string]
}>()

const id = useId()
const draft = ref('')
const adding = ref(false)
const modelInput = ref<HTMLInputElement>()
const showKey = ref(false)
const providerId = computed({
  get: () => props.provider || matchProviderId(props.baseUrl, props.presets),
  set(id: string) {
    const preset = findProvider(id, props.presets)
    const patch = applyProviderPreset(props, preset)
    emit('patch', patch.baseUrl !== props.baseUrl ? { ...patch, apiKey: '' } : patch)
    showKey.value = false
  }
})

const currentPreset = computed(() => findProvider(providerId.value, props.presets))
const unknownProvider = computed(() => !props.presets.some((item) => item.id === providerId.value))
const savedModels = computed(() => [...new Set([...props.models, props.model].filter(Boolean))])
const suggested = computed(() =>
  currentPreset.value.models.filter((model) => !savedModels.value.includes(model))
)
const modelLabel = computed(() => props.workflow ? '模型 / 工作流 ID' : '默认模型')

const baseUrlModel = computed({
  get: () => props.baseUrl,
  set: (baseUrl: string) => emit('patch', { baseUrl })
})
const apiKeyModel = computed({
  get: () => props.apiKey,
  set: (apiKey: string) => emit('patch', { apiKey })
})
const workflowModel = computed({
  get: () => props.model,
  set: (model: string) => emit('patch', { model })
})

function finishUrlEdit() {
  if (props.workflow || unknownProvider.value) return
  const provider = matchProviderId(props.baseUrl, props.presets)
  if (provider !== 'custom' && provider !== providerId.value) emit('patch', { provider })
}

function selectModel(event: Event) {
  const model = (event.target as HTMLSelectElement).value
  if (savedModels.value.includes(model)) emit('patch', { model })
  else emit('addModel', model)
}

function selectWorkflow(event: Event) {
  const select = event.target as HTMLSelectElement
  emit('patch', { model: select.value })
  select.value = ''
}

async function toggleAdd() {
  adding.value = !adding.value
  if (adding.value) {
    await nextTick()
    modelInput.value?.focus()
  }
}

function onAdd() {
  const name = draft.value.trim()
  if (!name) return
  emit('addModel', name)
  draft.value = ''
  adding.value = false
}
</script>

<template>
  <section class="form" aria-label="连接配置">
    <header class="form-head">
      <span>当前档案</span>
      <h3>{{ profileName || providerLabel || currentPreset.name }}</h3>
    </header>

    <fieldset class="form-group">
      <legend><i aria-hidden="true">1</i>连接服务</legend>
      <div class="field">
        <template v-if="workflow">
          <span class="field-caption">服务商</span>
          <div class="provider-name">{{ providerLabel || (currentPreset.id === 'custom' ? '自定义' : currentPreset.name) }}</div>
        </template>
        <template v-else>
          <label :for="id + '-provider'">服务商<span class="editing-indicator" aria-hidden="true">正在编辑</span></label>
          <select :id="id + '-provider'" v-model="providerId" :aria-describedby="!providerLabel ? id + '-provider-hint' : undefined">
            <option v-if="unknownProvider" :value="providerId">{{ providerLabel || providerId }}</option>
            <option v-for="preset in presets" :key="preset.id" :value="preset.id">{{ preset.id === providerId && providerLabel ? providerLabel : preset.name }}</option>
          </select>
        </template>
        <p v-if="!providerLabel" :id="id + '-provider-hint'" class="hint">{{ currentPreset.hint }}</p>
      </div>
      <div class="field">
        <label :for="id + '-url'">接口地址<small>Base URL</small><span class="editing-indicator" aria-hidden="true">正在编辑</span></label>
        <input :id="id + '-url'" v-model="baseUrlModel" type="text" inputmode="url" autocomplete="off" spellcheck="false" :placeholder="currentPreset.baseUrl || 'https://…/v1'" @change="finishUrlEdit" />
      </div>
    </fieldset>

    <fieldset class="form-group">
      <legend><i aria-hidden="true">2</i>访问凭证</legend>
      <div class="field">
        <label :for="id + '-key'">{{ workflow ? 'API Key / Token' : 'API Key' }}<span class="editing-indicator" aria-hidden="true">正在编辑</span></label>
        <div class="field-row key-row">
          <input :id="id + '-key'" v-model="apiKeyModel" :type="showKey ? 'text' : 'password'" autocomplete="off" spellcheck="false" :placeholder="currentPreset.keyPlaceholder || '输入此服务商的 API Key'" />
          <button type="button" class="field-action" :aria-label="showKey ? '隐藏 API Key' : '显示 API Key'" :aria-pressed="showKey" @click="showKey = !showKey">{{ showKey ? '隐藏' : '显示' }}</button>
        </div>
      </div>
    </fieldset>

    <fieldset class="form-group">
      <legend><i aria-hidden="true">3</i>模型与输出</legend>
      <div class="field">
        <label :for="id + '-model'">{{ modelLabel }}<span class="editing-indicator" aria-hidden="true">正在编辑</span></label>
        <div v-if="workflow" class="field-row workflow-row">
          <input :id="id + '-model'" v-model="workflowModel" spellcheck="false" :placeholder="currentPreset.defaultModel || '填服务商提供的模型名或工作流 ID'" />
          <select v-if="currentPreset.models.length" class="workflow-presets" aria-label="选择常用视频模型或工作流" value="" @change="selectWorkflow">
            <option value="" disabled>选择常用模型</option>
            <option v-for="model in currentPreset.models" :key="model" :value="model">{{ model }}</option>
          </select>
        </div>
        <template v-else>
          <div class="field-row">
            <select :id="id + '-model'" :value="model" @change="selectModel">
              <option value="" disabled>选择模型</option>
              <optgroup v-if="savedModels.length" label="已保存的模型"><option v-for="name in savedModels" :key="name" :value="name">{{ name }}</option></optgroup>
              <optgroup v-if="suggested.length" label="推荐模型（选择后加入档案）"><option v-for="name in suggested" :key="name" :value="name">{{ name }}</option></optgroup>
            </select>
            <button type="button" class="field-action" :aria-expanded="adding" @click="toggleAdd">{{ adding ? '取消' : '添加模型' }}</button>
          </div>
          <div v-if="adding" class="field-row">
            <input ref="modelInput" v-model="draft" aria-label="自定义模型名称" placeholder="输入服务商提供的模型名称" spellcheck="false" @keydown.enter="!$event.isComposing && onAdd()" />
            <button type="button" class="field-action" :disabled="!draft.trim()" @click="onAdd">添加并使用</button>
          </div>
        </template>
      </div>
      <div class="output-options"><slot /></div>
      <details v-if="!workflow && models.length > 1" class="model-list">
        <summary>管理已保存模型（{{ models.length }}）</summary>
        <ul><li v-for="name in models" :key="name"><span>{{ name }}</span><button type="button" :aria-label="`移除模型 ${name}`" @click="emit('removeModel', name)">移除</button></li></ul>
      </details>
    </fieldset>
  </section>
</template>

<style scoped>
.form {
  display: grid;
  align-content: start;
  gap: 20px;
  min-width: 0;
  padding: 20px;
  border: 1px solid var(--color-border);
  border-radius: 12px;
  background: var(--color-bg-1);
}
.form-head { display: flex; align-items: baseline; gap: 10px; min-width: 0; }
.form-head > span { color: var(--color-text-3); font-size: 12px; white-space: nowrap; }
.form-head h3 { margin: 0; color: var(--color-text-1); font-size: 15px; font-weight: 600; overflow-wrap: anywhere; }
.form-group { display: grid; gap: 4px; min-width: 0; margin: 0; padding: 0; border: 0; }
.form-group + .form-group { padding-top: 16px; border-top: 1px solid var(--color-border); }
.form-group legend { float: left; display: flex; align-items: center; gap: 8px; width: 100%; padding: 0 12px 8px; color: var(--color-text-2); font-size: 12px; font-weight: 600; }
.form-group legend i { display: inline-flex; align-items: center; justify-content: center; width: 19px; height: 19px; border-radius: 50%; background: var(--color-fill); color: var(--color-text-3); font-size: 11px; font-style: normal; font-weight: 400; }
.field {
  position: relative;
  display: grid;
  grid-template-columns: 118px minmax(0, 1fr);
  align-items: start;
  gap: 6px 16px;
  min-width: 0;
  padding: 10px 12px;
  border-left: 3px solid transparent;
  border-radius: 4px 8px 8px 4px;
  transition: background-color .15s, border-color .15s;
}
.field:focus-within { border-left-color: var(--color-accent); background: rgba(126, 180, 255, .07); }
.field > label, .field-caption { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 6px; grid-column: 1; grid-row: 1 / span 2; padding-top: 8px; color: var(--color-text-2); font-size: 12px; font-weight: 500; }
.field > label small { color: var(--color-text-3); font-size: 10px; font-weight: 400; }
.field > :not(label):not(.field-caption) { grid-column: 2; min-width: 0; }
.field:focus-within > label { color: var(--color-accent); }
.editing-indicator { flex-basis: 100%; color: var(--color-accent); font-size: 10px; font-weight: 400; visibility: hidden; }
.field:focus-within .editing-indicator { visibility: visible; }
.hint { margin: 0; color: var(--color-text-3); font-size: 11px; line-height: 1.5; }
input, select, .provider-name { width: 100%; min-width: 0; min-height: 38px; padding: 8px 10px; border: 1px solid var(--color-border); border-radius: 7px; background: var(--color-bg-0); color: var(--color-text-1); font: inherit; font-size: 13px; }
.provider-name { display: flex; align-items: center; border-color: transparent; background: transparent; overflow-wrap: anywhere; }
.field-row { display: flex; align-items: stretch; gap: 8px; min-width: 0; }
.field-row > input, .field-row > select { flex: 1; }
.workflow-row .workflow-presets { flex: 0 1 185px; }
.field-action { flex-shrink: 0; padding: 0 8px; border: 1px solid transparent; border-radius: 6px; background: transparent; color: var(--color-text-3); font-size: 12px; white-space: nowrap; }
.field-action:disabled { opacity: .5; cursor: default; }
.field-action:not(:disabled):hover { color: var(--color-accent); background: var(--color-fill); }
.output-options:empty { display: none; }
.model-list { margin: 2px 12px 0 149px; }
.model-list summary { cursor: pointer; color: var(--color-text-3); font-size: 11px; }
.model-list summary:hover { color: var(--color-text-2); }
.model-list ul { display: grid; gap: 4px; max-height: 220px; overflow: auto; padding: 0; margin: 8px 0 0; list-style: none; }
.model-list li { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 5px 9px; border-radius: 6px; background: var(--color-bg-0); color: var(--color-text-2); font-size: 12px; overflow-wrap: anywhere; }
.model-list li button { flex-shrink: 0; padding: 4px; color: var(--color-error); font-size: 12px; }
@container (max-width: 880px) {
  .field { grid-template-columns: minmax(0, 1fr); gap: 8px; }
  .field > label, .field-caption { grid-column: 1; grid-row: auto; padding-top: 0; }
  .field > :not(label):not(.field-caption) { grid-column: 1; }
  .editing-indicator { flex-basis: auto; margin-left: auto; }
  .model-list { margin-left: 15px; }
}
@container (max-width: 460px) {
  .form { padding: 14px 8px; gap: 16px; }
  .field { padding: 10px; }
  .workflow-row { flex-direction: column; }
  .workflow-row .workflow-presets { flex-basis: auto; }
  .form-head { padding: 0 4px; }
}
</style>
