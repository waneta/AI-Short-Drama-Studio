<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from 'vue'
import { recycleWork, listTrash, restoreTrash, purgeTrash } from '@/services/knowledge/api'
import type { TrashEntry, RecycleKind, Work, SourceInfo } from '@/services/knowledge/types'
import { beginOperation } from '@/services/taskActivity'
import { seriesJob } from '@/services/knowledge/jobs'
import KnowledgeDialog from './KnowledgeDialog.vue'

const props = defineProps<{ mode: RecycleKind | 'trash'; work?: Work; info: SourceInfo | null }>()
const emit = defineEmits<{ close: []; done: [action: RecycleKind | 'restore', workId: string] }>()

// Keep the displayed revision and source version fixed until the user closes the preview.
const { mode, work, info } = props
const labels = { clear: '清空知识库', source: '删除原著', work: '删除作品' }
const confirmLabels = { clear: '确认清空', source: '确认删除原著', work: '确认删除作品' }
const entries = shallowRef<TrashEntry[]>([])
const selection = shallowRef<{ entry: TrashEntry; action: 'restore' | 'purge' }>()
const confirmation = ref('')
const error = ref('')
const notice = ref('')
const busy = ref(false)
const loading = ref(false)
const heading = computed(() => mode !== 'trash' ? labels[mode]
  : !selection.value ? '回收站' : selection.value.action === 'restore' ? '恢复记录' : '永久删除')
const name = computed(() => selection.value?.entry.title ?? work?.title ?? '')
const restoring = computed(() => selection.value?.action === 'restore')
const canSubmit = computed(() => !busy.value && !!name.value && (restoring.value || confirmation.value === name.value))
const protectedIds = new Set(work?.assets.map(a => a.entityId).filter(Boolean))
const retained = work?.entities.filter(e => protectedIds.has(e.id)).length ?? 0
const date = (value: number) => new Date(value).toLocaleString('zh-CN', { hour12: false })
const number = (value: number) => value.toLocaleString('zh-CN')
function describe(entry: TrashEntry) {
  const details = []
  if (entry.kind !== 'clear') details.push(number(entry.chapters) + ' 章', number(entry.chunks) + ' 段')
  if (entry.kind !== 'source') details.push(number(entry.facts) + ' 项资料')
  if (entry.kind === 'work') details.push(entry.episodes + ' 集', entry.projects + ' 个画布关联', entry.assets + ' 份定稿')
  return details.join(' · ')
}
async function refresh() {
  if (loading.value) return
  loading.value = true
  error.value = ''
  try { entries.value = await listTrash() }
  catch (e) { error.value = e instanceof Error ? e.message : '回收站读取失败，请重试。' }
  finally { loading.value = false }
}
onMounted(() => { if (mode === 'trash') void refresh() })

function choose(next?: typeof selection.value) {
  if (busy.value) return
  confirmation.value = error.value = notice.value = ''
  selection.value = next
}
function cancel() {
  if (busy.value) return
  if (selection.value) choose()
  else emit('close')
}
async function submit() {
  if (!canSubmit.value) return
  busy.value = true
  error.value = ''
  let finish: (() => void) | undefined
  try {
    const target = selection.value?.entry.workId ?? work?.id
    if (seriesJob.controller && target === seriesJob.workId && selection.value?.action !== 'purge') {
      throw Error('正在处理这部作品，请先暂停任务。')
    }
    finish = beginOperation('知识库 · ' + heading.value)
    if (mode !== 'trash' && work) {
      await recycleWork(work, info?.version ?? 0, mode, confirmation.value)
      emit('done', mode, work.id)
    } else if (selection.value) {
      const { entry, action } = selection.value
      if (action === 'restore') {
        await restoreTrash(entry)
        emit('done', 'restore', entry.workId)
      } else {
        await purgeTrash(entry, confirmation.value)
        selection.value = undefined
        confirmation.value = ''
        notice.value = '已永久删除这条回收记录。'
        entries.value = entries.value.filter(item => item.id !== entry.id)
        await refresh()
      }
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : '操作失败，请刷新后重试。'
  } finally { busy.value = false; finish?.() }
}
</script>

<template>
  <KnowledgeDialog :key="heading" :title="heading" @close="cancel">
    <template v-if="mode === 'trash' && !selection">
      <p v-if="notice" role="status" class="kb-note">{{ notice }}</p>
      <p v-if="loading" role="status">正在读取回收站…</p>
      <div v-else-if="error" class="kb-row">
        <p class="kb-warn kb-grow" role="alert">{{ error }}</p>
        <button @click="refresh">重试</button>
      </div>
      <div v-else-if="!entries.length" class="kb-note">
        <strong>回收站为空</strong>
        <p>清空知识库、删除原著或删除作品后，可以在这里找回。</p>
      </div>
      <div v-else>
        <small>同名作品请核对作品编号和操作时间。永久删除后无法找回。</small>
        <article v-for="item in entries" :key="item.id" class="recycle-record">
          <div class="kb-row">
            <h4 class="kb-grow">{{ item.title }} <small>· {{ item.workId.slice(0, 6) }}</small></h4>
            <span>{{ labels[item.kind] }}</span>
          </div>
          <small>{{ date(item.deletedAt) }} · {{ describe(item) }}</small>
          <div class="kb-row">
            <button class="kb-flat recycle-danger" :disabled="busy" @click="choose({ entry: item, action: 'purge' })">永久删除</button>
            <button class="kb-push" :disabled="busy" @click="choose({ entry: item, action: 'restore' })">恢复</button>
          </div>
        </article>
      </div>
    </template>

    <template v-else>
      <div class="recycle-preview">
        <h4>{{ name }} <small>· {{ (selection?.entry.workId ?? work?.id)?.slice(0, 6) }}</small></h4>
        <template v-if="selection">
          <small>{{ labels[selection.entry.kind] }} · {{ date(selection.entry.deletedAt) }}</small>
          <p>{{ describe(selection.entry) }}</p>
          <template v-if="!restoring">
            <p class="kb-warn">将永久删除这条记录及其中的备份，无法撤销。</p>
            <p v-if="selection.entry.kind==='work'&&entries.some(e=>e.workId===selection?.entry.workId&&e.kind!=='work')">同一作品还有单独回收的内容。永久删除作品后，这些记录将无法恢复。</p>
          </template>
          <p v-else-if="selection.entry.kind === 'work'">将找回作品、原著和制作资料，并重新关联原画布。若画布已关联其他作品，请先解除关联。</p>
          <p v-else>将恢复到这次操作之前的状态。若此后已修改作品或导入原著，恢复会停止，避免覆盖新内容。</p>
        </template>
        <template v-else-if="work">
          <template v-if="mode === 'clear'">
            <p>移入回收站的内容包括 {{ work.entities.length - retained }} 份档案（含手动录入）、{{ work.events.length }} 个事件、{{ work.relations.length }} 条关系，以及分析结果、造型、场景、招式、制作决定、规划、交接和节点绑定。</p>
            <p>保留作品设定、原著和索引、{{ work.episodes.length }} 集及画布关联、{{ work.assets.length }} 份定稿和直接关联的 {{ retained }} 份档案。</p>
          </template>
          <template v-else-if="mode === 'source'">
            <p>将所有版本的原文、索引和分析进度移入回收站。当前版本共 {{ number(info?.chapters.length ?? 0) }} 章、{{ number(info?.total ?? 0) }} 段。</p>
            <p>保留作品、分集、已整理的档案和制作资料。重新导入后，请核对旧引用。</p>
          </template>
          <template v-else>
            <p>整部作品将移入回收站，包括 {{ work.episodes.length }} 集、{{ work.entities.length + work.events.length + work.relations.length }} 项资料、{{ work.assets.length }} 份定稿及其他制作记录。</p>
            <p v-if="info">同时移入所有原著版本和索引。当前版本共 {{ number(info.chapters.length) }} 章、{{ number(info.total) }} 段。</p>
            <p>将解除 {{ work.projectIds.length }} 个画布关联，仍可从项目页打开画布。</p>
          </template>
          <p v-if="mode!=='source'&&work.memories?.length">作品记忆及其历史版本也会移入回收站，共 {{work.memories.length}} 条版本记录。</p>
          <p v-if="mode!=='source'&&(work.beliefs?.length||work.memoryBranches?.length)">角色认知、纠正记录和试验分支也将一起移入回收站。</p>
          <p class="kb-warn">{{ mode === 'work' ? '可在回收站恢复作品。' : '仅在后续修改作品或导入原著前，可从回收站恢复。' }}</p>
        </template>
      </div>
      <small>磁盘上的 TXT、独立画布和素材文件都会保留。</small>
      <label v-if="!restoring">
        <span>请输入作品名 <strong class="recycle-title">{{ name }}</strong> 确认</span>
        <input v-model="confirmation" aria-label="输入作品名确认" :disabled="busy" autocomplete="off" spellcheck="false" placeholder="完整输入上方作品名">
        <small v-if="confirmation && confirmation !== name" class="kb-warn">作品名不一致，请核对文字和空格。</small>
      </label>
      <p v-if="error" role="alert" class="kb-warn">{{ error }}</p>
      <div class="kb-row">
        <button class="kb-push" :disabled="busy" @click="cancel">取消</button>
        <button :class="restoring ? 'kb-primary' : 'recycle-danger'" :disabled="!canSubmit" @click="submit">
          {{ busy ? '正在处理…' : mode !== 'trash' ? confirmLabels[mode] : restoring ? '确认恢复' : '确认永久删除' }}
        </button>
      </div>
    </template>
  </KnowledgeDialog>
</template>

<style scoped>
.recycle-preview, .recycle-record {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
  overflow-wrap: anywhere;
}
.recycle-record span { color: var(--kb-accent); font-size: 13px; }
.recycle-title { white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
.series-kb button.recycle-danger { color: #ffaca6; }
.series-kb button.recycle-danger:not(.kb-flat) { border-color: #9a524f; background: #502d2e; }
.series-kb button.recycle-danger:not(:disabled):hover { color: #ffeae8; background: #7f3635; }
</style>
