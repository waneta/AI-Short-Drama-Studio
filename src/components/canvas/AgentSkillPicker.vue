<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useProjectStore, useToastStore } from '@/stores'
import { appendProjectSkill, maxSkillBody, nextProjectSkillVersion, parseProjectSkill, skillOptions, validateProjectSkill, type ProjectSkill, type SkillOption } from '@/skills/projectSkills'
import DirectorIcon from './DirectorIcon.vue'

const props = defineProps<{ query?: string; selectedIds: string[] }>()
const emit = defineEmits<{ select: [id: string]; close: []; browse: []; highlighted: [id?: string] }>()
const project = useProjectStore()
const toast = useToastStore()
const scope = ref<'all' | 'project'>('all')
const search = ref('')
const activeIndex = ref(0)
const picker = ref<HTMLElement>()
const maxHeight = ref<number>()
let resizeObserver: ResizeObserver | undefined
const list = ref<HTMLElement>()
const searchInput = ref<HTMLInputElement>()
const fileInput = ref<HTMLInputElement>()
const nameInput = ref<HTMLInputElement>()
const editDraft = ref<ProjectSkill>()
const saving = ref(false)
const error = ref('')
const projectSkills = computed(() => project.current?.agentState?.skills || [])
const groupNames = { playbook: '工作手册', style: '分镜方式', genre: '题材', project: '项目技能' }
const filtered = computed(() => {
  const query = (props.query ?? search.value).trim().toLowerCase().replace(/^skill:/, '')
  return skillOptions(projectSkills.value).filter(skill =>
    (scope.value === 'all' || skill.group === 'project')
    && `${skill.id} ${skill.name} ${skill.version || ''} ${skill.description} ${groupNames[skill.group]}`.toLowerCase().includes(query)
  )
})
watch(filtered, () => { activeIndex.value = 0 })
watch([activeIndex, filtered, editDraft], async () => {
  const id = !editDraft.value && filtered.value[activeIndex.value] ? `agent-skill-option-${activeIndex.value}` : undefined
  emit('highlighted', id)
  await nextTick()
  if (id && list.value) {
    const option = document.getElementById(id)
    if (option && list.value.contains(option)) {
      const top = option.offsetTop
      if (top < list.value.scrollTop) list.value.scrollTop = top
      if (top + option.offsetHeight > list.value.scrollTop + list.value.clientHeight) {
        list.value.scrollTop = top + option.offsetHeight - list.value.clientHeight
      }
    }
  }
}, { immediate: true })

onMounted(() => {
  const composer = picker.value?.parentElement
  const chat = composer?.closest('.agent')
  if (!composer || !chat) return
  const fitPicker = () => {
    maxHeight.value = Math.max(80, composer.getBoundingClientRect().top - chat.getBoundingClientRect().top - 18)
  }
  resizeObserver = new ResizeObserver(fitPicker)
  resizeObserver.observe(composer)
  resizeObserver.observe(chat)
  fitPicker()
})
onBeforeUnmount(() => resizeObserver?.disconnect())

function preventImplicitSubmit(event: KeyboardEvent) {
  if (event.target instanceof HTMLInputElement && !event.isComposing) event.preventDefault()
}

function focusSearch() {
  searchInput.value?.focus({ preventScroll: true })
}

async function setScope(value: 'all' | 'project') {
  emit('browse')
  scope.value = value
  editDraft.value = undefined
  search.value = ''
  error.value = ''
  await nextTick()
  focusSearch()
}

function select(skill: SkillOption) {
  if (!saving.value) emit('select', skill.id)
}

function handleKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || editDraft.value) return false
  if (!['ArrowUp', 'ArrowDown', 'Enter', 'Tab'].includes(event.key)) return false
  if (event.key === 'Tab' && (props.query === undefined || !filtered.value.length)) return false
  event.preventDefault()
  event.stopPropagation()
  const count = filtered.value.length
  if (!count || saving.value) return true
  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    activeIndex.value = (activeIndex.value + (event.key === 'ArrowUp' ? -1 : 1) + count) % count
  } else select(filtered.value[activeIndex.value])
  return true
}

async function saveSkills(next: ProjectSkill[]) {
  const id = project.current?.id
  if (!id) return false
  const previous = projectSkills.value
  project.patchAgentState({ skills: next })
  const written = projectSkills.value
  try {
    await project.save()
    return true
  } catch (cause) {
    if (project.current?.id === id && projectSkills.value === written) project.patchAgentState({ skills: previous })
    throw cause
  }
}

async function importFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || saving.value) return
  const projectId = project.current?.id
  saving.value = true
  error.value = ''
  try {
    if (!/\.(md|markdown|txt)$/i.test(file.name)) throw new Error('请选择 Markdown 或文本文件')
    if (file.size > 256 * 1024) throw new Error('文件过大，请缩短手册后导入')
    const raw = await file.text()
    if (project.current?.id !== projectId) return
    const skill = parseProjectSkill(raw, file.name, projectSkills.value)
    if (await saveSkills(appendProjectSkill(projectSkills.value, skill))) {
      await setScope('project')
      toast.success(`已导入「${skill.name}」`)
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '导入失败，请重试'
  } finally {
    saving.value = false
  }
}

async function edit(skill: SkillOption) {
  const skillId = skill.skillId || skill.id
  const highest = projectSkills.value.filter(item => (item.skillId || item.id) === skillId)
    .map(item => item.version || '').sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0]
  editDraft.value = {
    id: skill.id, skillId, overrides:skill.overrides,
    version: nextProjectSkillVersion(highest),
    name: skill.name, description: skill.description, body: skill.body
  }
  error.value = ''
  await nextTick()
  nameInput.value?.focus({ preventScroll: true })
}

async function cancelEdit() {
  editDraft.value = undefined
  error.value = ''
  await nextTick()
  focusSearch()
}

async function saveEdit() {
  if (!editDraft.value || saving.value) return
  saving.value = true
  error.value = ''
  try {
    if (!editDraft.value.version?.trim()) throw new Error('请填写新版本号')
    const skill = validateProjectSkill(editDraft.value)
    if (await saveSkills(appendProjectSkill(projectSkills.value, skill))) {
      await cancelEdit()
      toast.success(`已保存技能 ${skill.version}`)
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '保存失败，请重试'
  } finally {
    saving.value = false
  }
}

defineExpose({ focusSearch, handleKeydown })
</script>

<template>
  <section ref="picker" class="skill-picker nodrag nowheel" :style="{ '--skill-picker-height': maxHeight ? `${maxHeight}px` : undefined }" aria-label="技能选择器" @keydown.enter="preventImplicitSubmit" @wheel.stop @pointerdown.stop>
    <header class="skill-picker-head">
      <div class="skill-tabs" aria-label="技能范围">
        <button type="button" :aria-pressed="scope === 'all' && !editDraft" :disabled="saving" @click="setScope('all')">全部技能</button>
        <button type="button" :aria-pressed="scope === 'project' || !!editDraft" :disabled="saving" @click="setScope('project')">我的技能</button>
      </div>
      <input ref="fileInput" type="file" accept=".md,.markdown,.txt" hidden aria-label="选择技能文件" @change="importFile" />
      <button type="button" class="skill-import" :disabled="saving" aria-label="导入技能" title="导入 SKILL.md 或文本手册" @click="fileInput?.click()"><DirectorIcon name="add" :size="14" />导入</button>
      <button type="button" class="skill-close" aria-label="关闭技能选择" @click="emit('close')"><DirectorIcon name="close" :size="15" /></button>
    </header>

    <div v-if="editDraft" class="skill-edit">
      <label>名称<input ref="nameInput" v-model="editDraft.name" maxlength="80" :disabled="saving" /></label>
      <label>新版本号<input v-model="editDraft.version" placeholder="0.1.0" maxlength="32" :disabled="saving" /></label>
      <label>简介<input v-model="editDraft.description" maxlength="240" :disabled="saving" /></label>
      <label>手册正文<textarea v-model="editDraft.body" :maxlength="maxSkillBody" rows="5" :disabled="saving" /></label>
      <footer>
        <code>/skill:{{ editDraft.skillId }}@{{ editDraft.version }}</code>
        <button type="button" :disabled="saving" @click="cancelEdit">取消</button>
        <button type="button" class="skill-save" :disabled="saving" @click="saveEdit">另存为新版本</button>
      </footer>
    </div>
    <template v-else>
      <input v-if="query === undefined" ref="searchInput" v-model="search" class="skill-search" aria-label="搜索技能" placeholder="搜索名称、指令或用途" @keydown="handleKeydown" />
      <div id="agent-skill-options" ref="list" class="skill-list" role="listbox" aria-label="可用技能">
        <div v-for="(skill, index) in filtered" :key="skill.id" class="skill-row" :class="{ highlighted: activeIndex === index }" role="presentation">
          <button :id="`agent-skill-option-${index}`" type="button" role="option" :aria-selected="activeIndex === index" :disabled="saving" @mouseenter="activeIndex = index" @focus="activeIndex = index" @mousedown.prevent @click="select(skill)">
            <DirectorIcon name="book" :size="17" />
            <span>
              <b>{{ skill.name }}</b><small v-if="skill.group === 'project'" class="skill-group">{{ skill.version ? 'v' + skill.version : '未标版本' }}</small><small class="skill-group">{{ groupNames[skill.group] }}</small>
              <code>/skill:{{ skill.id }}</code>
              <small v-if="skill.description" class="skill-description" :title="skill.description">{{ skill.description }}</small>
            </span>
            <span v-if="selectedIds.includes(skill.id)" class="skill-added">已选</span>
          </button>
          <button v-if="skill.group === 'project'" type="button" class="skill-edit-button" :disabled="saving" :aria-label="`编辑技能 ${skill.name}`" title="编辑技能" @click="edit(skill)"><DirectorIcon name="edit" :size="15" /></button>
        </div>
        <p v-if="!filtered.length" class="skill-empty" role="status">{{ scope === 'project' && !projectSkills.length ? '导入 Markdown 或文本手册后即可调用。' : '没有匹配的技能' }}</p>
      </div>
    </template>
    <p v-if="error" class="skill-error" role="alert">{{ error }}</p>
  </section>
</template>

<style scoped>
.skill-picker {
  position: absolute;
  z-index: 24;
  inset: auto 0 calc(100% + 8px);
  display: flex;
  flex-direction: column;
  max-height: min(340px, 41dvh, var(--skill-picker-height, 340px));
  padding: 7px;
  border: 1px solid var(--color-border-strong);
  border-radius: 14px;
  background: var(--color-bg-1);
  box-shadow: 0 12px 32px #0004;
  color: var(--color-text-1);
  font: inherit;
  font-size: 12px;
}
.skill-picker-head, .skill-tabs, .skill-edit footer { display: flex; align-items: center; gap: 4px; }
.skill-picker-head { margin-bottom: 6px; }
.skill-tabs { flex: 1; }
button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 26px;
  padding: 4px 7px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--color-text-2);
  font: inherit;
  cursor: pointer;
  white-space: nowrap;
}
button:hover:not(:disabled), button[aria-pressed="true"] { background: var(--color-fill-hover); color: var(--color-text-1); }
button:disabled { opacity: .5; cursor: default; }
button:focus-visible, input:focus-visible, textarea:focus-visible { outline: 2px solid var(--color-accent); outline-offset: -2px; }
.skill-close, .skill-edit-button { width: 26px; padding: 0; flex-shrink: 0; }
.skill-search, .skill-edit input, .skill-edit textarea {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--color-border);
  border-radius: 7px;
  padding: 7px 8px;
  color: var(--color-text-1);
  background: var(--color-bg-2);
  font: inherit;
}
.skill-search { margin-bottom: 4px; }
.skill-list, .skill-edit { position: relative; min-height: 0; overflow: auto; overscroll-behavior: contain; }
.skill-row { display: flex; align-items: flex-start; gap: 3px; border-radius: 8px; }
.skill-row.highlighted { background: var(--color-fill-hover); }
.skill-row > [role="option"] {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: flex-start;
  justify-content: flex-start;
  gap: 8px;
  text-align: left;
  white-space: normal;
  background: transparent;
  padding: 7px 6px;
}
.skill-row svg { flex-shrink: 0; color: var(--color-accent); }
.skill-row > [role="option"] > span:first-of-type { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.skill-row b { color: var(--color-text-1); font-weight: 600; }
.skill-group { margin-left: 6px; color: var(--color-text-3); }
code { display: block; color: var(--color-text-3); font-size: 10px; margin: 2px 0; overflow-wrap: anywhere; }
.skill-description { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; color: var(--color-text-2); font-size: 11px; line-height: 1.45; }
.skill-added { color: var(--color-accent); font-size: 10px; white-space: nowrap; }
.skill-edit { display: grid; gap: 7px; }
.skill-edit label { display: grid; gap: 3px; color: var(--color-text-2); }
.skill-edit textarea { display: block; resize: vertical; min-height: 60px; }
.skill-edit footer code { flex: 1; }
.skill-save { background: var(--color-fill-strong); color: var(--color-text-1); }
.skill-empty, .skill-error { padding: 7px; margin: 0; color: var(--color-text-3); line-height: 1.5; }
.skill-error { color: var(--color-error); }
</style>
