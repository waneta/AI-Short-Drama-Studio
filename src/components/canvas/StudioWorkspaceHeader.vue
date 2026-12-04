<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { useProjectStore, useToastStore } from '@/stores'

const emit = defineEmits<{ home: [] }>()
const project = useProjectStore()
const toast = useToastStore()
const renamingProject = ref(false)
const savingProjectName = ref(false)
const projectNameDraft = ref('')
const renameProjectId = ref('')
const projectNameInput = ref<HTMLInputElement>()
const projectNameButton = ref<HTMLButtonElement>()

async function beginProjectRename() {
  if (!project.current || savingProjectName.value) return
  renameProjectId.value = project.current.id
  projectNameDraft.value = project.current.name
  renamingProject.value = true
  await nextTick()
  if (!renamingProject.value || renameProjectId.value !== project.current?.id) return
  projectNameInput.value?.focus()
  projectNameInput.value?.select()
}

function cancelProjectRename(restoreFocus = false) {
  renamingProject.value = false
  renameProjectId.value = ''
  projectNameDraft.value = ''
  if (restoreFocus) void nextTick(() => projectNameButton.value?.focus())
}

async function commitProjectRename(restoreFocus = false) {
  if (!renamingProject.value || savingProjectName.value) return
  const current = project.current
  if (!current || current.id !== renameProjectId.value) { cancelProjectRename(); return }
  const name = projectNameDraft.value.trim()
  if (!name) {
    toast.warn('项目名称不能为空，已保留原名称')
    cancelProjectRename(restoreFocus)
    return
  }
  if (name === current.name) { cancelProjectRename(restoreFocus); return }
  const oldName = current.name
  savingProjectName.value = true
  current.name = name
  current.updatedAt = Date.now()
  project.dirty = true
  try {
    await project.save()
    if (renameProjectId.value === current.id) cancelProjectRename(restoreFocus)
  } catch (error) {
    if (current.name === name) {
      current.name = oldName
      if (project.current?.id === current.id) { current.updatedAt = Date.now(); project.dirty = true }
    }
    toast.error(`项目名称保存失败：${error instanceof Error ? error.message : String(error)}`)
  } finally {
    savingProjectName.value = false
  }
}

function onProjectNameKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || savingProjectName.value) return
  if (event.key === 'Enter') { event.preventDefault(); void commitProjectRename(true) }
  if (event.key === 'Escape') { event.preventDefault(); cancelProjectRename(true) }
}

function onProjectTitleKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter' || event.key === 'F2') {
    event.preventDefault()
    event.stopPropagation()
    void beginProjectRename()
  }
}

watch(() => project.current?.id, () => cancelProjectRename())
</script>

<template>
  <header class="workspace-header" aria-label="工作区操作">
    <button
      class="workspace-home"
      type="button"
      :disabled="savingProjectName"
      title="返回项目列表"
      aria-label="返回项目列表"
      @click="emit('home')"
    >
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="m14 6-6 6 6 6" />
      </svg>
    </button>
    <input
      v-if="renamingProject"
      ref="projectNameInput"
      v-model="projectNameDraft"
      class="project-name-input"
      aria-label="项目名称"
      :readonly="savingProjectName"
      :aria-busy="savingProjectName"
      title="回车保存，Esc取消"
      autocomplete="off"
      @keydown.stop="onProjectNameKeydown"
      @blur="commitProjectRename()"
    />
    <button
      v-else
      ref="projectNameButton"
      class="project-name"
      type="button"
      :disabled="!project.current || savingProjectName"
      :title="`${project.current?.name || '未命名工作区'}\n双击修改项目名称`"
      aria-label="项目名称，双击重命名"
      @dblclick.stop="beginProjectRename"
      @keydown="onProjectTitleKeydown"
    >
      {{ project.current?.name || '未命名工作区' }}
    </button>
    <slot />
  </header>
</template>

<style scoped>
.workspace-header {
  display: flex;
  align-items: center;
  gap: 4px;
  width: max-content;
  padding: 3px;
}
.workspace-home {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--color-text-3);
}
.workspace-home:hover,
.project-name:hover {
  background: var(--color-fill-hover);
  color: var(--color-text-1);
}
.project-name,
.project-name-input {
  min-width: 0;
  height: 28px;
  padding: 0 4px;
  border: 1px solid transparent;
  border-radius: 5px;
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  color: var(--color-text-2);
}
.project-name {
  overflow: hidden;
  background: transparent;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: text;
}
.project-name-input {
  width: clamp(114px, 18vw, 230px);
  border-color: var(--color-accent);
  background: var(--color-bg-0);
  color: var(--color-text-1);
  outline: none;
}
.project-name-input[readonly] { opacity: .65; }
.workspace-home:disabled,
.project-name:disabled {
  opacity: .5;
  cursor: default;
}
button:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: -2px;
}
</style>
