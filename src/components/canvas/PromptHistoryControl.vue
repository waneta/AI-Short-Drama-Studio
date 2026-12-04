<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useAssetsStore, useProjectStore } from '@/stores'
import { skillOptions } from '@/skills/projectSkills'
import {
  getPromptHistory, getPromptTarget, restorePromptVersion, selectPromptSkill
} from '@/services/canvas/promptHistory'
import type { GenerationRecord } from '@/types'
import type { PromptVersion } from '@/types/promptHistory'

const props = defineProps<{ nodeId: string; disabled?: boolean }>()
const project = useProjectStore()
const assets = useAssetsStore()
const dialog = ref<HTMLDialogElement>()
const visible = ref(false)
const saving = ref(false)
const error = ref('')
const currentId = ref('')
const compareId = ref('')
const urls = ref<Record<string, string>>({})

const history = computed(() => getPromptHistory(project.current, props.nodeId))
const draft = computed(() => getPromptTarget(project.current, props.nodeId)?.text)
const versions = computed(() => history.value?.versions ?? [])
const availableSkills = computed(() => skillOptions(project.current?.agentState?.skills).filter(skill => skill.group === 'project'))
const selectedSkill = computed(() => availableSkills.value.find(skill => skill.id === history.value?.selectedSkillId))
const activeId = computed(() => {
  const active = versions.value.find(version => version.id === history.value?.activeVersionId)
  return active?.text === draft.value ? active?.id : undefined
})
const displayed = computed(() => [currentId.value, compareId.value].flatMap(id => {
  const version = versions.value.find(item => item.id === id)
  return version ? [version] : []
}))
const statusLabel = { pending: '等待结果', success: '成功', failed: '失败', cancelled: '已取消' }
const eventLabel = { generate: '生成', optimize: '优化', restore: '恢复' }

function label(version: PromptVersion) {
  const index = versions.value.findIndex(item => item.id === version.id) + 1
  return `P${String(index).padStart(2, '0')} · ${version.source === 'optimize' ? '优化稿' : '输入快照'}`
}

function versionEvents(id: string) {
  return (history.value?.events ?? []).filter(item => item.versionId === id).slice().reverse()
}

function time(value: number) {
  return new Date(value).toLocaleString()
}

function details(record: GenerationRecord) {
  return [
    ['模型', record.model],
    ['接入', record.profileName || record.provider],
    ['规格', [record.generationWidth && record.generationHeight && `${record.generationWidth} × ${record.generationHeight}`, record.aspectRatio, record.resolution, record.quality].filter(Boolean).join(' / ')],
    ['时长／帧率', [record.duration && `${record.duration} 秒`, record.fps && `${record.fps} fps`].filter(Boolean).join(' / ')],
    ['模式', record.mode],
    ['随机种子', record.seed != null ? String(record.seed) : ''],
    ['素材顺序', record.promptReferences?.length
      ? record.promptReferences.map(ref => `${ref.kind === 'image' ? '图' : ref.kind === 'video' ? '视频末帧' : '音频'} @${ref.number} ${assets.getMeta(ref.assetId)?.filename || ref.assetId}`).join('\n')
      : record.promptReferences ? '无' : '未记录']
  ].filter(([, value]) => Boolean(value))
}

const comparedResults = computed(() => displayed.value.map(version =>
  versionEvents(version.id).flatMap(event => event.results || [])[0]?.generation
))
const differences = computed(() => {
  const [a, b] = comparedResults.value
  if (!a || !b || a.parametersUnknown || b.parametersUnknown) return []
  const left = new Map(details(a).map(([key, value]) => [key, value]))
  const right = new Map(details(b).map(([key, value]) => [key, value]))
  const keys = [...new Set([...left.keys(), ...right.keys()])]
  return keys.filter(key => key === '素材顺序'
    ? JSON.stringify(a.promptReferences) !== JSON.stringify(b.promptReferences)
    : left.get(key) !== right.get(key))
})

function diffParts(text: string, other?: string) {
  if (other === undefined || text === other) return [{ text, changed: false }]
  let start = 0
  while (start < text.length && start < other.length && text[start] === other[start]) start++
  let end = 0
  while (end < text.length - start && end < other.length - start && text[text.length - end - 1] === other[other.length - end - 1]) end++
  return [
    { text: text.slice(0, start), changed: false },
    { text: text.slice(start, text.length - end), changed: true },
    { text: text.slice(text.length - end), changed: false }
  ]
}

async function open() {
  currentId.value = activeId.value || versions.value.at(-1)?.id || ''
  compareId.value = ''
  error.value = ''
  visible.value = true
  await nextTick()
  if (visible.value && !dialog.value?.open) dialog.value?.showModal()
}

function close() {
  dialog.value?.close()
  visible.value = false
}

async function apply(operation: () => Promise<void>) {
  if (saving.value) return
  saving.value = true
  error.value = ''
  try {
    await operation()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '保存失败'
  } finally {
    saving.value = false
  }
}

function changeSkill(event: Event) {
  const id = (event.target as HTMLSelectElement).value
  void apply(() => selectPromptSkill(props.nodeId, id))
}

const mediaIds = computed(() => {
  if (!visible.value) return []
  return [...new Set(displayed.value.flatMap(version => versionEvents(version.id)
    .flatMap(event => event.results?.map(result => result.assetId) ?? [])))]
})

watch(mediaIds, async (ids, _, cleanup) => {
  let valid = true
  cleanup(() => { valid = false })
  const entries = await Promise.all(ids.map(async id => [id, await assets.getUrl(id).catch(() => undefined) || ''] as const))
  if (valid) urls.value = Object.fromEntries(entries)
})

watch(() => [project.current?.id, props.nodeId], close)
</script>

<template>
  <button type="button" class="history-trigger" aria-label="提示词历史" @pointerdown.stop @click.stop="open">
    提示词<span v-if="versions.length">{{ versions.length }}</span>
  </button>

  <Teleport to="body">
    <dialog ref="dialog" class="prompt-history-dialog" aria-label="提示词历史" @cancel.prevent="close" @keydown.stop>
      <template v-if="visible">
        <header class="history-head">
          <h2>提示词历史</h2>
          <button type="button" class="history-close" aria-label="关闭提示词历史" autofocus @click="close">×</button>
        </header>

        <div class="history-controls">
          <label>下次优化使用的技能
            <select :value="selectedSkill?.id || ''" :disabled="saving || disabled" @change="changeSkill">
              <option value="">节点默认优化</option>
              <option v-for="skill in availableSkills" :key="skill.id" :value="skill.id">
                {{ skill.name }} · {{ skill.version ? 'v' + skill.version : '未标版本' }}
              </option>
            </select>
          </label>
          <p v-if="!availableSkills.length">可在 AI 助手的「技能」菜单导入版本。</p>
        </div>

        <div v-if="versions.length" class="history-controls history-selectors">
          <label>查看版本
            <select v-model="currentId" @change="currentId === compareId && (compareId = '')">
              <option v-for="version in [...versions].reverse()" :key="version.id" :value="version.id">{{ label(version) }}</option>
            </select>
          </label>
          <label>对照版本
            <select v-model="compareId">
              <option value="">选择对照版本</option>
              <option v-for="version in [...versions].reverse()" :key="version.id" :value="version.id" :disabled="version.id === currentId">{{ label(version) }}</option>
            </select>
          </label>
          <span v-if="differences.length" class="parameter-diff">最近结果参数有差异 · {{ differences.join('、') }}</span>
        </div>

        <p v-if="error" class="history-error" role="alert">{{ error }}</p>
        <main class="history-body">
          <p v-if="!versions.length" class="hint">优化或生成后，这里会保存提示词版本和结果。</p>
          <div v-else class="history-compare" :class="{ comparing: displayed.length === 2 }">
            <section v-for="(version, index) in displayed" :key="version.id" class="history-card">
              <div class="history-version">
                <h3>{{ label(version) }}</h3>
                <span v-if="activeId === version.id" class="current-label">当前</span>
                <button v-else type="button" :disabled="saving || disabled" @click="apply(() => restorePromptVersion(nodeId, version.id))">恢复此版</button>
              </div>
              <p class="hint">
                {{ time(version.createdAt) }}
                <template v-if="version.parentId && versions.some(item => item.id === version.parentId)">
                  · 来源 {{ label(versions.find(item => item.id === version.parentId)!).split(' · ')[0] }}
                </template>
              </p>
              <p v-if="version.skills?.length" class="skill-versions">
                <span v-for="skill in version.skills" :key="skill.skillId" :title="skill.bodyHash">
                  {{ skill.name }} · {{ skill.version ? 'v' + skill.version : '未标版本' }}
                </span>
              </p>
              <pre class="draft-text"><template v-for="(part, i) in diffParts(version.text, displayed[1 - index]?.text)" :key="i"><mark v-if="part.changed">{{ part.text }}</mark><span v-else>{{ part.text }}</span></template><span v-if="!version.text">（空提示词）</span></pre>

              <section v-for="event in versionEvents(version.id)" :key="event.id" class="history-event">
                <h4>{{ eventLabel[event.kind] }} · {{ statusLabel[event.status] }} <time>{{ time(event.createdAt) }}</time></h4>
                <p v-if="event.error" class="history-event-error" role="alert">{{ event.error }}</p>
                <p v-else-if="event.status === 'failed'" class="hint">这条旧记录未保存失败原因。重新操作后，这里会显示具体错误。</p>
                <p v-if="event.status !== 'success' && event.skills?.length" class="hint">
                  {{ event.skills.map(skill => [skill.name, skill.version].filter(Boolean).join(' ')).join('、') }}
                </p>
                <div v-for="result in event.results" :key="result.assetId" class="history-result">
                  <template v-if="urls[result.assetId]">
                    <video v-if="(result.generation?.kind || assets.getMeta(result.assetId)?.kind) === 'video'" :src="urls[result.assetId]" controls preload="metadata" playsinline />
                    <img v-else :src="urls[result.assetId]" alt="此版本生成的图片" loading="lazy" />
                  </template>
                  <p v-else class="hint">素材暂不可预览</p>
                  <details v-if="result.generation">
                    <summary>当次提交与参数</summary>
                    <p v-if="result.generation.parametersUnknown" class="hint">续查旧任务，原始提交参数未记录。</p>
                    <template v-else>
                      <dl>
                        <template v-for="[key, value] in details(result.generation)" :key="key">
                          <dt>{{ key }}</dt><dd>{{ value }}</dd>
                        </template>
                      </dl>
                      <p v-if="result.generation.simulated" class="hint">模拟生成</p>
                      <pre v-if="result.generation.prompt">{{ result.generation.prompt }}</pre>
                    </template>
                  </details>
                </div>
              </section>
            </section>
          </div>
        </main>
      </template>
    </dialog>
  </Teleport>
</template>

<style scoped>
.history-trigger { display: inline-flex; align-items: center; gap: 4px; padding: 4px 6px; border: 1px solid var(--color-border); border-radius: 6px; color: var(--color-text-2); font-size: 11px; white-space: nowrap; }
.history-trigger:hover { color: var(--color-accent); border-color: var(--color-accent); }
.history-trigger span { color: var(--color-accent); font-variant-numeric: tabular-nums; }
.prompt-history-dialog {
  width: min(1050px, calc(100vw - 28px));
  height: min(820px, calc(100dvh - 28px));
  margin: auto;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--color-border-strong);
  border-radius: 14px;
  color: var(--color-text-1);
  background: var(--color-bg-0);
  box-shadow: var(--shadow-lg);
}
.prompt-history-dialog[open] { display: flex; flex-direction: column; }
.prompt-history-dialog::backdrop { background: #0009; }
.history-head,
.history-controls { display: flex; align-items: center; gap: 10px; padding: 10px 16px; border-bottom: 1px solid var(--color-border); }
.history-head { justify-content: space-between; }
.history-head h2, .history-card h3, .history-card h4 { margin: 0; font-size: 15px; }
.history-close { width: 30px; height: 30px; border-radius: 7px; color: var(--color-text-2); font-size: 22px; }
.history-close:hover { background: var(--color-fill); }
.history-controls { flex-wrap: wrap; }
.history-controls label { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; font-size: 12px; color: var(--color-text-2); }
.history-controls select { min-width: 0; max-width: 100%; padding: 6px; color: var(--color-text-1); background: var(--color-bg-2); border: 1px solid var(--color-border-strong); border-radius: 6px; }
.history-controls p, .hint, .history-event time { margin: 0; font-size: 11px; line-height: 1.5; color: var(--color-text-3); }
.parameter-diff, .history-error { color: var(--color-warning); font-size: 12px; }
.history-error { margin: 8px 16px; }
.history-body { flex: 1; min-height: 0; overflow: auto; padding: 14px 16px; }
.history-compare { display: grid; gap: 12px; align-items: start; }
.history-compare.comparing { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.history-card { display: grid; gap: 8px; min-width: 0; border: 1px solid var(--color-border); border-radius: 10px; padding: 12px; background: var(--color-bg-1); }
.history-version { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.history-version button { margin-left: auto; padding: 4px 8px; border: 1px solid var(--color-border-strong); border-radius: 6px; color: var(--color-accent); font-size: 12px; }
.history-version button:disabled { opacity: .5; }
.current-label, .skill-versions { color: var(--color-accent); font-size: 11px; }
.skill-versions { display: flex; flex-wrap: wrap; gap: 8px; margin: 0; }
.history-card pre { margin: 0; padding: 9px; background: var(--color-bg-2); border-radius: 6px; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; font-size: 13px; line-height: 1.6; }
.history-card mark { color: inherit; background: color-mix(in srgb,var(--color-accent) 24%,transparent); }
.history-event { display: grid; gap: 8px; border-top: 1px solid var(--color-border); padding-top: 8px; }
.history-event h4 { display: flex; align-items: baseline; justify-content: space-between; gap: 6px; flex-wrap: wrap; font-size: 12px; }
.history-event-error { margin: 0; color: var(--color-warning); white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; line-height: 1.6; }
.history-result { display: grid; gap: 6px; min-width: 0; }
.history-result img, .history-result video { width: 100%; max-height: 300px; object-fit: contain; border-radius: 7px; background: var(--color-bg-0); }
.history-result summary { color: var(--color-text-2); cursor: pointer; font-size: 12px; }
.history-result dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 4px 8px; font-size: 11px; }
.history-result dt { color: var(--color-text-3); }
.history-result dd { margin: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
@media (max-width: 700px) {
  .history-compare.comparing { grid-template-columns: minmax(0, 1fr); }
  .history-controls, .history-head { padding-inline: 10px; }
  .history-body { padding: 10px; }
}
</style>
