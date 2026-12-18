<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { useProjectStore } from '@/stores'
import { listProjectFolders } from '@/services/storage/web'
import { projectFolderNameError } from '@/services/storage/projectFolderName'
import type { WorkspaceProjectFolder } from '@/services/storage/workspaceProtocol'
import HomeIcon from './HomeIcon.vue'

const emit = defineEmits<{ selected: [id: string] }>()
const project = useProjectStore()
const dialog = ref<HTMLDialogElement>()
const nameInput = ref<HTMLInputElement>()
const root = ref('')
const folders = ref<WorkspaceProjectFolder[]>([])
const selectedName = ref('')
const newFolder = ref(false)
const folderName = ref('')
const loading = ref(false)
const submitting = ref(false)
const error = ref('')
const nameTouched = ref(false)
const selectedFolder = computed(() => folders.value.find(folder => folder.name === selectedName.value))
const nameError = computed(() => newFolder.value ? projectFolderNameError(folderName.value) || (folders.value.some(folder => folder.name === folderName.value) ? '文件夹已存在，请从列表选择或更换名称' : '') : '')
const canConfirm = computed(() => !loading.value && !submitting.value && !!root.value && (newFolder.value ? !nameError.value : !!selectedFolder.value && !selectedFolder.value.unavailableReason))
const selectedPath = computed(() => newFolder.value ? `${root.value.replace(/[\\/]$/, '')}/${folderName.value}` : selectedFolder.value?.path || '')
const confirmLabel = computed(() => submitting.value ? '正在打开…' : newFolder.value ? '创建并打开' : selectedFolder.value?.projectId ? '打开项目' : '选择此目录')
let loadVersion = 0

async function refresh() {
  const version = ++loadVersion
  loading.value = true; error.value = ''
  try {
    const result = await listProjectFolders()
    if (version !== loadVersion) return
    root.value = result.root; folders.value = result.folders
    if (!folders.value.some(folder => folder.name === selectedName.value)) selectedName.value = ''
  } catch (reason: any) {
    if (version === loadVersion) error.value = reason?.message || '无法读取项目工作区，请重试'
  } finally { if (version === loadVersion) loading.value = false }
}
async function open() {
  if (dialog.value?.open) return
  selectedName.value = ''; newFolder.value = false; folderName.value = ''; error.value = ''; nameTouched.value = false
  dialog.value?.showModal()
  await refresh()
}
function close() {
  if (submitting.value) return
  ++loadVersion; loading.value = false; dialog.value?.close()
}
async function startNewFolder() {
  newFolder.value = true; selectedName.value = ''; error.value = ''; nameTouched.value = false
  await nextTick(); nameInput.value?.focus()
}
function selectFolder(folder: WorkspaceProjectFolder) {
  if (folder.unavailableReason || submitting.value) return
  selectedName.value = folder.name; newFolder.value = false; error.value = ''
}
async function confirmSelection() {
  nameTouched.value = true
  if (!canConfirm.value) return
  submitting.value = true; error.value = ''
  try {
    const existingId = !newFolder.value && selectedFolder.value?.projectId
    const id = existingId || (await project.createInWorkspaceFolder(newFolder.value ? folderName.value : selectedName.value, newFolder.value)).id
    dialog.value?.close()
    emit('selected', id)
  } catch (reason: any) {
    error.value = reason?.message || '创建失败，请重试'
  } finally { submitting.value = false }
}
defineExpose({ open })
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="project-folder-dialog" aria-labelledby="project-folder-title" aria-describedby="project-folder-description" @cancel.prevent="close" @keydown.stop @pointerdown.stop>
      <header>
        <h2 id="project-folder-title">选择项目文件夹</h2>
        <button type="button" class="icon-button" aria-label="关闭项目目录选择" :disabled="submitting" @click="close"><HomeIcon name="close" :size="18" /></button>
      </header>
      <p id="project-folder-description" class="description">新建文件夹开始创作，或选择已有项目继续。</p>
      <div class="workspace-root">
        <HomeIcon name="folder" :size="18" />
        <div><span>Mesa工作区</span><p :title="root">{{ root || (loading ? '正在读取…' : '未能读取工作区') }}</p></div>
      </div>
      <div class="folder-toolbar">
        <span>项目文件夹</span>
        <div>
          <button type="button" class="icon-button" aria-label="刷新项目目录" :disabled="loading || submitting" @click="refresh"><HomeIcon name="history" :size="16" /></button>
          <button type="button" :disabled="loading || submitting || !root" @click="startNewFolder"><HomeIcon name="plus" :size="16" />新建文件夹</button>
        </div>
      </div>
      <form v-if="newFolder" class="new-folder-form" @submit.prevent="confirmSelection">
        <label for="project-folder-name">文件夹名称</label>
        <input id="project-folder-name" ref="nameInput" v-model="folderName" placeholder="例如：半把伞" autocomplete="off" :disabled="submitting" :aria-invalid="nameTouched && !!nameError" aria-describedby="project-folder-name-hint" @blur="nameTouched = true" />
        <p id="project-folder-name-hint" :class="{ invalid: nameTouched && nameError }">{{ nameTouched && nameError ? nameError : '项目名称与文件夹名称一致，确认后创建。' }}</p>
      </form>
      <div class="folder-list" role="group" aria-label="工作区项目文件夹" :aria-busy="loading">
        <p v-if="loading" class="list-message" role="status">正在读取项目文件夹…</p>
        <p v-else-if="!folders.length" class="list-message">{{ error ? '暂时无法读取目录，请点击刷新重试。' : '还没有项目文件夹，点击“新建文件夹”开始。' }}</p>
        <template v-else>
          <button v-for="folder in folders" :key="folder.name" type="button" class="folder-row" :class="{ selected: !newFolder && selectedName === folder.name }" :disabled="!!folder.unavailableReason || submitting" :aria-pressed="!newFolder && selectedName === folder.name" :aria-label="`选择文件夹：${folder.name}`" :title="folder.unavailableReason || folder.path" @click="selectFolder(folder)" @dblclick="!submitting && confirmSelection()">
            <HomeIcon name="folder" :size="20" />
            <span class="folder-text"><span class="folder-name">{{ folder.name }}</span><span v-if="folder.projectName && folder.projectName !== folder.name" class="folder-project-name">{{ folder.projectName }}</span></span>
            <span class="folder-status">{{ folder.unavailableReason || (folder.projectId ? '已有项目' : '空文件夹') }}</span>
            <HomeIcon v-if="!newFolder && selectedName === folder.name" class="selection-check" name="check" :size="17" />
          </button>
        </template>
      </div>
      <div v-if="selectedPath" class="selected-path"><span>{{ newFolder ? '新项目目录' : '已选目录' }}</span><p>{{ selectedPath }}</p></div>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <footer>
        <button type="button" :disabled="submitting" @click="close">取消</button>
        <button type="button" class="primary" :disabled="!canConfirm" @click="confirmSelection">{{ confirmLabel }}</button>
      </footer>
    </dialog>
  </Teleport>
</template>

<style scoped>
.project-folder-dialog { box-sizing: border-box; width: min(680px, calc(100vw - 32px)); max-height: calc(100dvh - 32px); margin: auto; padding: 22px; overflow: auto; border: 1px solid #35373e; border-radius: 14px; background: #191b1f; color: #e6e8ed; box-shadow: 0 24px 80px #0008; font-size: 13px; }
.project-folder-dialog::backdrop { background: #0009; }
header { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
h2 { margin: 0; font-size: 17px; font-weight: 550; }
.description { margin: 10px 0 18px; color: #9ba1ad; line-height: 1.6; }
button { display: inline-flex; align-items: center; justify-content: center; gap: 7px; padding: 8px 12px; border: 1px solid #3a3d46; border-radius: 7px; background: transparent; color: #d4d8e0; font: inherit; cursor: pointer; }
button:hover:not(:disabled) { background: #ffffff08; border-color: #61697c; }
button:disabled { opacity: 0.45; cursor: default; }
.icon-button { padding: 7px; border-color: transparent; }
button:focus-visible, input:focus-visible { outline: 2px solid #a7baff; outline-offset: 2px; }
.workspace-root { display: flex; align-items: center; gap: 12px; padding: 14px; border: 1px solid #2f323a; border-radius: 9px; background: #14161a; }
.workspace-root > svg { flex-shrink: 0; color: #a0a6b3; }
.workspace-root > div { min-width: 0; }
.workspace-root span { color: #c4c8d2; }
.workspace-root p { margin: 5px 0 0; overflow-wrap: anywhere; color: #888f9d; font-size: 11px; line-height: 1.6; }
.folder-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin: 18px 0 10px; }
.folder-toolbar > span { color: #9ba1ad; font-size: 12px; }
.folder-toolbar > div { display: flex; gap: 4px; }
.new-folder-form { padding: 14px; margin-bottom: 10px; border: 1px solid #56648c; border-radius: 8px; background: #a7baff08; }
.new-folder-form label { display: block; margin-bottom: 8px; color: #cdd3e2; font-size: 12px; }
.new-folder-form input { box-sizing: border-box; width: 100%; min-width: 0; padding: 9px 11px; border: 1px solid #424958; border-radius: 6px; background: #14161a; color: #e6e8ed; font: inherit; }
.new-folder-form p { margin: 8px 0 0; font-size: 11px; color: #969eae; line-height: 1.6; }
.new-folder-form .invalid, .error { color: #efa1a1; }
.folder-list { min-height: 120px; max-height: 275px; overflow-y: auto; border-top: 1px solid #30333a; border-bottom: 1px solid #30333a; }
.list-message { margin: 36px 16px; color: #888f9d; line-height: 1.7; text-align: center; }
.folder-row { display: flex; width: 100%; min-height: 52px; justify-content: flex-start; gap: 11px; padding: 11px 12px; border: 0; border-bottom: 1px solid #ffffff07; border-radius: 0; text-align: left; }
.folder-row:hover:not(:disabled) { background: #ffffff05; }
.folder-row.selected { background: #a7baff12; }
.folder-row > svg { flex-shrink: 0; color: #969eae; }
.folder-text { flex: 1; min-width: 0; }
.folder-name { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.folder-project-name { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-top: 4px; color: #858e9e; font-size: 11px; }
.folder-status { flex-shrink: 0; color: #858e9e; font-size: 11px; }
.folder-row .selection-check { color: #a7baff; }
.selected-path { margin-top: 14px; }
.selected-path > span { color: #959dab; font-size: 11px; }
.selected-path p { margin: 5px 0 0; color: #b6bece; font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.error { margin: 14px 0 0; line-height: 1.7; }
footer { display: flex; justify-content: flex-end; gap: 10px; margin-top: 20px; }
footer .primary { border-color: #a7baff; background: #a7baff; color: #171e38; font-weight: 550; }
footer .primary:hover:not(:disabled) { border-color: #bdccff; background: #bdccff; }
@media (max-width: 480px) { .project-folder-dialog { padding: 18px 16px; } .folder-status { max-width: 76px; white-space: normal; text-align: right; line-height: 1.5; } }
</style>
