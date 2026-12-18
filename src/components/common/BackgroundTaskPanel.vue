<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import AssistantQuestionCard from '@/components/canvas/AssistantQuestionCard.vue'
import { useProjectStore } from '@/stores'
import { backgroundTasks, taskConnectionError, cancelBackgroundTask, resumeBackgroundTask, answerBackgroundTask } from '@/services/executor/client'
import { executorEnabled, TERMINAL, type TaskRecord } from '@/services/executor/protocol'

const project = useProjectStore()
const root = ref<HTMLElement>(), panel = ref<HTMLElement>(), trigger = ref<HTMLButtonElement>()
const taskServiceEnabled = executorEnabled()
const panelTop = ref(50)
const open = ref(false), actionError = ref(''), pendingActions = ref<string[]>([]), expandedErrors = ref<string[]>([])
const filter = ref<'all' | 'active' | 'history'>('all'), limit = ref(20), now = ref(Date.now())
const active = computed(() => backgroundTasks.value.filter(task => !TERMINAL.includes(task.status)))
const triggerLabel = computed(() => taskConnectionError.value
  ? '任务中心：任务服务重连中'
  : active.value.length ? `任务中心：${active.value.length} 项任务进行中` : '任务中心：当前没有进行中的任务')
const history = computed(() => backgroundTasks.value.filter(task => TERMINAL.includes(task.status)))
const filtered = computed(() => {
  const tasks = filter.value === 'active' ? active.value : filter.value === 'history' ? history.value : backgroundTasks.value
  return [...tasks].sort((a, b) => Number(TERMINAL.includes(a.status)) - Number(TERMINAL.includes(b.status)) || b.createdAt - a.createdAt)
})
const visibleTasks = computed(() => filtered.value.slice(0, limit.value))
const labels: Record<string, string> = { queued: '排队中', starting: '启动中', running: '执行中', waiting: '等待回答', cancelling: '正在取消', succeeded: '已完成', failed: '执行失败', cancelled: '已取消', interrupted: '已中断', uncertain: '待核对' }
const tabs = computed(() => [
  { id: 'all' as const, label: '全部', count: backgroundTasks.value.length },
  { id: 'active' as const, label: '进行中', count: active.value.length },
  { id: 'history' as const, label: '已结束', count: history.value.length }
])

let ticker: ReturnType<typeof setInterval> | undefined
function stopTicker() { if (ticker !== undefined) clearInterval(ticker); ticker = undefined }
watch([open, () => active.value.length], () => {
  stopTicker(); now.value = Date.now()
  if (open.value && active.value.length) ticker = setInterval(() => { now.value = Date.now() }, 1000)
}, { immediate: true })
watch(filter, () => { limit.value = 20 })
function outside(event: PointerEvent) { if (open.value && event.target instanceof Node && !root.value?.contains(event.target)) open.value = false }
function placePanel() {
  if (open.value) panelTop.value = Math.max(8, Math.min((root.value?.getBoundingClientRect().bottom || 34) + 8, window.innerHeight - 120))
}
onMounted(() => { document.addEventListener('pointerdown', outside); window.addEventListener('resize', placePanel) })
onBeforeUnmount(() => { stopTicker(); document.removeEventListener('pointerdown', outside); window.removeEventListener('resize', placePanel) })
async function toggle() { open.value = !open.value; if (open.value) { await nextTick(); placePanel(); panel.value?.focus() } }
function close() { open.value = false; trigger.value?.focus() }

function stamp(value?: number) { return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined }
function duration(milliseconds: number) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000)), minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60)
  if (hours) return `${hours}小时${String(minutes % 60).padStart(2, '0')}分${String(seconds % 60).padStart(2, '0')}秒`
  if (minutes) return `${minutes}分${String(seconds % 60).padStart(2, '0')}秒`
  return `${seconds}秒`
}
function elapsed(task: TaskRecord) {
  const start = stamp(task.startedAt) || stamp(task.createdAt)
  if (!start) return '—'
  // A completed timer must stay fixed, including old records without finishedAt.
  const end = TERMINAL.includes(task.status) ? stamp(task.finishedAt) || stamp(task.updatedAt) || start : now.value
  return duration(end - start)
}
function timeLabel(task: TaskRecord) { return !stamp(task.startedAt) ? (TERMINAL.includes(task.status) ? '排队用时' : '已排队') : TERMINAL.includes(task.status) ? '执行用时' : '已用时' }
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
const calendar = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
function dateText(value?: number, full = false) { return stamp(value) ? (full ? calendar : clock).format(value) : '—' }
function taskTitle(task: TaskRecord) {
  if (task.label && task.label !== '项目后台任务') return task.label
  return ({ 'runner.runGenerateGroup': '批量生成', 'runner.runExtractGroup': '提炼分组' } as Record<string, string>)[task.operation] || '项目任务'
}
function projectName(task: TaskRecord) { if(task.operation==='knowledge.analyze')return '全剧知识库'; return project.current?.id === task.projectId ? project.current.name : project.allProjects.find(item => item.id === task.projectId)?.name || '其他项目' }
function toggleError(id: string) { expandedErrors.value = expandedErrors.value.includes(id) ? expandedErrors.value.filter(item => item !== id) : [...expandedErrors.value, id] }
function progress(task: TaskRecord) {
  const message = task.progress?.trim(), error = task.error?.trim()
  if (message && error && (error.startsWith(message) || message.startsWith(error))) return ''
  if (task.status === 'succeeded' && (!task.progress || /^(正在|等待|排队|启动|执行中)/.test(task.progress))) return '任务已完成，结果已保存'
  if (task.status === 'cancelled') return '任务已取消，已完成的结果已保留'
  return task.progress || (task.status === 'queued' ? '等待开始执行，进度会自动更新' : task.status === 'starting' ? '正在准备执行环境…' : '')
}
function tone(task: TaskRecord) {
  if (task.status === 'succeeded') return 'success'
  if (task.status === 'waiting' || task.status === 'uncertain') return 'attention'
  if (task.status === 'failed' || task.status === 'interrupted') return 'failure'
  if (['running', 'starting', 'cancelling'].includes(task.status)) return 'live'
  return 'muted'
}
async function act(task: TaskRecord, run: () => Promise<unknown>) {
  if (pendingActions.value.includes(task.id)) return
  pendingActions.value = [...pendingActions.value, task.id]; actionError.value = ''
  try { await run() } catch (error) { actionError.value = error instanceof Error ? error.message : String(error) }
  finally { pendingActions.value = pendingActions.value.filter(id => id !== task.id) }
}
const questionTitle = (task: TaskRecord) => task.question?.path.endsWith('.approve') ? String(task.question.args[0] || '') : String(task.question?.args[0]?.question || task.question?.args[0]?.title || '请确认')
async function answer(task: TaskRecord, accepted: boolean) {
  const question = task.question
  if (question) await answerBackgroundTask(question.id, question.path.endsWith('.approve') ? accepted : accepted ? { supplement: '' } : { skipped: true })
}
</script>

<template>
  <div v-if="taskServiceEnabled || backgroundTasks.length || taskConnectionError" ref="root" class="background-tasks">
    <button ref="trigger" class="toggle" :class="{ busy: active.length || taskConnectionError }" :data-state="taskConnectionError ? 'reconnecting' : active.length ? 'busy' : 'idle'" type="button" :aria-label="triggerLabel" :title="triggerLabel" :aria-expanded="open" aria-haspopup="dialog" aria-controls="background-task-panel" @click="toggle">
      <svg class="task-bulb" viewBox="0 0 24 24" aria-hidden="true"><path class="bulb-glass" d="M8.5 15.5C8.5 13.5 6 12.7 6 9.5a6 6 0 0 1 12 0c0 3.2-2.5 4-2.5 6" /><path d="M8.5 16h7M9 19h6M10.5 21h3M12 1v1M3 9H1M23 9h-2M4.3 2.8l1.4 1.4M19.7 2.8l-1.4 1.4" /></svg>
    </button>
    <section v-if="open" id="background-task-panel" ref="panel" class="panel" :style="{ '--task-panel-top': `${panelTop}px` }" role="dialog" aria-label="任务中心" tabindex="-1" @keydown.esc.stop="close">
      <header class="panel-head">
        <div><h2>任务中心 <span v-if="active.length" class="head-count">{{ active.length }} 项进行中</span></h2><p>刷新或关闭页面，任务仍会继续</p></div>
        <button class="close-panel" type="button" aria-label="关闭任务面板" @click="close"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m6 6 8 8M14 6l-8 8" /></svg></button>
      </header>
      <div class="filters" role="group" aria-label="筛选任务">
        <button v-for="tab in tabs" :key="tab.id" type="button" :class="{ selected: filter === tab.id }" :aria-pressed="filter === tab.id" @click="filter = tab.id">{{ tab.label }} <span>{{ tab.count }}</span></button>
      </div>
      <p v-if="taskConnectionError" class="notice connection" role="status">{{ taskConnectionError }}</p>
      <p v-if="actionError" class="notice error" role="alert">操作失败：{{ actionError }}</p>
      <div class="task-list">
        <div v-if="!filtered.length" class="empty"><span aria-hidden="true">✓</span><strong>{{ filter === 'active' ? '当前没有进行中的任务' : filter === 'history' ? '还没有已结束的任务' : '暂无后台任务' }}</strong><p>新任务的状态和耗时会显示在这里</p></div>
        <article v-for="task in visibleTasks" :key="task.id" class="task-card" :class="`tone-${tone(task)}`" :data-task-id="task.id" :aria-busy="pendingActions.includes(task.id)">
          <div class="task-heading">
            <span class="task-icon" aria-hidden="true">
              <svg v-if="tone(task) === 'success'" viewBox="0 0 20 20"><path d="m5 10 3.2 3.2L15 6.5" /></svg>
              <svg v-else-if="tone(task) === 'live'" class="spinner" viewBox="0 0 20 20"><circle cx="10" cy="10" r="6.5" /></svg>
              <svg v-else-if="tone(task) === 'attention' || tone(task) === 'failure'" viewBox="0 0 20 20"><path d="M10 5.5v5M10 14h.01" /><circle cx="10" cy="10" r="7" /></svg>
              <svg v-else viewBox="0 0 20 20"><circle cx="10" cy="10" r="6.5" /><path d="M10 6v4l2.5 1.5" /></svg>
            </span>
            <div class="task-name"><h3 :title="taskTitle(task)">{{ taskTitle(task) }}</h3><span :title="projectName(task)">{{ projectName(task) }}</span></div>
            <span class="status-badge">{{ labels[task.status] || task.status }}</span>
          </div>
          <p v-if="progress(task)" class="task-progress">{{ progress(task) }}</p>
          <div v-if="task.error" class="task-error-block">
            <p :id="`task-error-${task.id}`" class="task-error" :class="{ expanded: expandedErrors.includes(task.id) }">{{ task.error }}</p>
            <button class="error-toggle" type="button" :aria-expanded="expandedErrors.includes(task.id)" :aria-controls="`task-error-${task.id}`" @click="toggleError(task.id)">
              {{ expandedErrors.includes(task.id) ? '收起详情' : '展开详情' }}<svg :class="{ expanded: expandedErrors.includes(task.id) }" viewBox="0 0 16 16" aria-hidden="true"><path d="m5 6 3 3 3-3" /></svg>
            </button>
          </div>
          <p v-if="task.conflicts?.length" class="task-note">已保留执行期间的修改，生成结果可在历史版本中查看。</p>
          <div class="task-timing">
            <span class="elapsed" title="从执行开始计时，包含等待回答的时间；未开始的任务显示排队时长"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.5" /><path d="M8 4.5V8l2.5 1.5" /></svg>{{ timeLabel(task) }} <strong>{{ elapsed(task) }}</strong></span>
            <span class="started-at" :title="dateText(task.startedAt || task.createdAt, true)">{{ stamp(task.startedAt) ? '开始于' : '提交于' }} {{ dateText(task.startedAt || task.createdAt) }}</span>
          </div>
          <AssistantQuestionCard v-if="task.question?.path.endsWith('.askUser')" :key="task.question.id" :question="task.question.args[0]" @answer="value => act(task, () => answerBackgroundTask(task.question!.id, value))" @stop="act(task, () => cancelBackgroundTask(task.id))" />
          <div v-else-if="task.question" class="question"><p>{{ questionTitle(task) }}</p><div class="question-actions">
            <button type="button" class="task-action primary" :disabled="pendingActions.includes(task.id)" @click="act(task, () => answer(task, true))">{{ task.question.path.endsWith('.approve') ? '同意执行' : '提交回答' }}</button>
            <button type="button" class="task-action" :disabled="pendingActions.includes(task.id)" @click="act(task, () => answer(task, false))">{{ task.question.path.endsWith('.approve') ? '拒绝' : '跳过' }}</button>
          </div></div>
          <p v-if="task.status === 'uncertain'" class="task-note">请先核对生成平台上的任务记录，系统不会自动重新提交。</p>
          <p v-if="task.operation==='knowledge.analyze' && TERMINAL.includes(task.status) && task.status!=='succeeded'" class="task-note">到全剧知识库「阅读与分析」核对范围和本轮预算，继续时已完成批次会自动跳过。</p>
          <div class="task-footer">
            <details class="task-details"><summary>任务详情<svg viewBox="0 0 12 12" aria-hidden="true"><path d="m4 3 3 3-3 3" /></svg></summary><div class="detail-content">
              <dl><dt>提交时间</dt><dd>{{ dateText(task.createdAt, true) }}</dd><dt>开始时间</dt><dd>{{ dateText(task.startedAt, true) }}</dd><dt v-if="TERMINAL.includes(task.status)">结束时间</dt><dd v-if="TERMINAL.includes(task.status)">{{ dateText(task.finishedAt || task.updatedAt, true) }}</dd><dt>执行版本</dt><dd>{{ task.release }}</dd><dt>任务编号</dt><dd>{{ task.id }}</dd></dl>
            </div></details>
            <button v-if="!TERMINAL.includes(task.status) && task.status !== 'cancelling'" type="button" class="task-action cancel" :disabled="pendingActions.includes(task.id)" @click="act(task, () => cancelBackgroundTask(task.id))">{{ pendingActions.includes(task.id) ? '处理中…' : '取消任务' }}</button>
            <button v-if="task.operation!=='knowledge.analyze' && ['failed', 'interrupted', 'cancelled'].includes(task.status)" type="button" class="task-action primary" :disabled="pendingActions.includes(task.id)" @click="act(task, () => resumeBackgroundTask(task.id))">{{ pendingActions.includes(task.id) ? '处理中…' : '继续原任务' }}</button>
          </div>
        </article>
        <button v-if="visibleTasks.length < filtered.length" type="button" class="load-more" @click="limit += 20">查看更多任务 · 还有 {{ filtered.length - visibleTasks.length }} 项</button>
      </div>
      <footer class="panel-foot"><span class="service-dot" :class="{ disconnected: taskConnectionError }" />{{ taskConnectionError ? '正在重新连接，已有任务会继续执行' : '任务状态自动同步' }}<span class="total-count">共 {{ backgroundTasks.length }} 项</span></footer>
    </section>
  </div>
</template>

<style scoped>
.background-tasks { position:absolute; top:8px; right:max(12px,env(safe-area-inset-right)); z-index:8000; width:34px; height:34px; color:var(--color-text-2); font-size:12px; -webkit-app-region:no-drag; app-region:no-drag; }
.service-dot { display:inline-block; width:5px; height:5px; flex-shrink:0; border-radius:50%; background:var(--color-success); opacity:.75; }
.service-dot.disconnected { background:var(--color-warning); }
.toggle { display:grid; place-items:center; width:34px; height:34px; padding:0; border:1px solid var(--color-border); border-radius:10px; background:var(--color-bg-1); color:var(--color-success); cursor:pointer; transition:background 150ms,border-color 150ms; }
.toggle.busy { color:var(--color-warning); }
.toggle:hover, .toggle[aria-expanded="true"] { background:var(--color-bg-3); border-color:currentColor; }
svg { width:16px; height:16px; fill:none; stroke:currentColor; stroke-width:1.5; stroke-linecap:round; stroke-linejoin:round; flex-shrink:0; }
.task-bulb { width:20px; height:20px; }
.bulb-glass { fill:currentColor; fill-opacity:.18; }
.panel { position:fixed; top:var(--task-panel-top); right:12px; display:flex; flex-direction:column; width:min(520px,calc(100vw - 24px)); max-height:min(760px,calc(100dvh - var(--task-panel-top) - 12px)); overflow:hidden; border:1px solid var(--color-border-strong); border-radius:14px; background:var(--color-bg-1); box-shadow:0 16px 60px #0008,0 2px 8px #0004; outline:none; color:var(--color-text-1); }
.panel-head { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; padding:18px 18px 14px; }
h2,h3,p { margin:0; }
h2 { display:flex; align-items:center; flex-wrap:wrap; gap:10px; font-size:15px; line-height:1.5; font-weight:650; letter-spacing:.01em; }
.head-count { color:var(--color-accent); font-size:11px; font-weight:500; }
.panel-head p { margin-top:4px; color:var(--color-text-3); font-size:11px; line-height:1.6; }
.close-panel { display:grid; place-items:center; width:26px; height:26px; flex-shrink:0; border:0; border-radius:6px; background:transparent; color:var(--color-text-3); cursor:pointer; }
.close-panel:hover { background:var(--color-fill-hover); color:var(--color-text-1); }
.filters { display:flex; gap:4px; margin:0 16px 12px; padding:3px; border:1px solid var(--color-border); border-radius:8px; background:var(--color-bg-0); }
.filters button { display:flex; align-items:center; justify-content:center; gap:7px; flex:1; padding:6px 8px; border:0; border-radius:5px; background:transparent; color:var(--color-text-3); font:inherit; cursor:pointer; }
.filters button span { font-size:10px; font-variant-numeric:tabular-nums; opacity:.8; }
.filters button.selected { background:var(--color-bg-3); color:var(--color-text-1); box-shadow:0 1px 3px #0003; }
.task-list { min-height:0; overflow-y:auto; overscroll-behavior:contain; padding:0 12px 12px; scrollbar-width:thin; scrollbar-color:var(--color-bg-3) transparent; }
.task-card { --task-color:var(--color-text-3); position:relative; margin-top:8px; padding:13px 14px 10px; border:1px solid var(--color-border); border-radius:10px; background:var(--color-bg-card); }
.task-card:first-child { margin-top:0; }
.tone-live { --task-color:var(--color-accent); border-color:color-mix(in srgb,var(--color-accent) 23%,var(--color-border)); }
.tone-attention { --task-color:var(--color-warning); }
.tone-success { --task-color:var(--color-success); }
.tone-failure { --task-color:var(--color-error); }
.task-heading { display:flex; align-items:center; gap:10px; min-width:0; }
.task-icon { display:grid; place-items:center; width:30px; height:30px; flex-shrink:0; border-radius:8px; background:color-mix(in srgb,var(--task-color) 9%,transparent); color:var(--task-color); }
.task-icon svg { width:18px; height:18px; }
.spinner { animation:task-spin 1.2s linear infinite; stroke-dasharray:29 12; }
.task-name { flex:1; min-width:0; }
.task-name h3 { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:12px; line-height:1.55; font-weight:600; }
.task-name > span { display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; margin-top:1px; color:var(--color-text-3); font-size:10px; line-height:1.4; }
.status-badge { padding:3px 7px; flex-shrink:0; border-radius:5px; background:color-mix(in srgb,var(--task-color) 10%,transparent); color:var(--task-color); font-size:10px; font-weight:550; line-height:1.3; }
.task-progress { margin-top:10px; color:var(--color-text-2); font-size:11px; line-height:1.75; overflow-wrap:anywhere; }
.task-error-block { margin-top:8px; min-width:0; }
.task-error { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; color:var(--color-error); font-size:11px; line-height:1.75; white-space:pre-wrap; overflow-wrap:anywhere; }
.task-error.expanded { display:block; -webkit-line-clamp:unset; overflow:visible; }
.error-toggle { display:inline-flex; align-items:center; gap:3px; margin-top:5px; padding:3px 0; border:0; border-radius:3px; background:transparent; color:var(--color-accent); font:inherit; font-size:11px; line-height:1.5; cursor:pointer; }
.error-toggle:hover { text-decoration:underline; text-underline-offset:3px; }
.error-toggle svg { width:12px; height:12px; }
.error-toggle svg.expanded { transform:rotate(180deg); }
.task-note { margin-top:8px; color:var(--color-text-3); font-size:11px; line-height:1.7; overflow-wrap:anywhere; }
.task-timing { display:flex; align-items:center; justify-content:space-between; gap:8px 14px; flex-wrap:wrap; margin-top:10px; color:var(--color-text-3); font-size:10px; line-height:1.7; }
.elapsed { display:inline-flex; align-items:center; gap:5px; }
.elapsed svg { width:12px; height:12px; }
.elapsed strong { margin-left:2px; color:var(--color-text-2); font-size:11px; font-weight:550; font-variant-numeric:tabular-nums; }
.tone-live .elapsed strong { color:var(--color-accent); }
.started-at { font-variant-numeric:tabular-nums; }
.task-footer { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; margin-top:9px; padding-top:8px; border-top:1px solid var(--color-border); }
.task-details { flex:1; min-width:0; }
.task-details summary { display:inline-flex; align-items:center; gap:3px; padding:3px 0; list-style:none; color:var(--color-text-3); font-size:10px; cursor:pointer; }
.task-details summary::-webkit-details-marker { display:none; }
.task-details summary svg { width:11px; height:11px; }
.task-details[open] summary svg { transform:rotate(90deg); }
.task-details summary:hover { color:var(--color-text-1); }
.detail-content { margin-top:8px; padding:10px; border:1px solid var(--color-border); border-radius:6px; background:var(--color-bg-0); }
dl { display:grid; grid-template-columns:52px minmax(0,1fr); gap:7px 10px; margin:0; font-size:10px; line-height:1.6; }
dt { color:var(--color-text-3); }
dd { min-width:0; margin:0; overflow-wrap:anywhere; color:var(--color-text-2); font-variant-numeric:tabular-nums; }
.task-action { flex-shrink:0; padding:4px 8px; border:1px solid var(--color-border-strong); border-radius:5px; background:transparent; color:var(--color-text-2); font:inherit; font-size:10px; line-height:1.5; cursor:pointer; }
.task-action:hover:not(:disabled) { background:var(--color-fill-hover); color:var(--color-text-1); }
.task-action.primary { border-color:color-mix(in srgb,var(--color-accent) 30%,transparent); background:color-mix(in srgb,var(--color-accent) 7%,transparent); color:var(--color-accent); }
.task-action.cancel { border-color:transparent; }
.task-action.cancel:hover:not(:disabled) { color:var(--color-error); background:color-mix(in srgb,var(--color-error) 7%,transparent); }
button:disabled { cursor:default; opacity:.5; }
button:focus-visible, summary:focus-visible { outline:2px solid var(--color-accent); outline-offset:2px; }
.notice { margin:0 16px 12px; padding:9px 11px; border:1px solid color-mix(in srgb,var(--color-warning) 20%,transparent); border-radius:7px; background:color-mix(in srgb,var(--color-warning) 6%,transparent); color:var(--color-warning); font-size:11px; line-height:1.7; overflow-wrap:anywhere; }
.notice.error { color:var(--color-error); border-color:color-mix(in srgb,var(--color-error) 20%,transparent); background:color-mix(in srgb,var(--color-error) 6%,transparent); }
.panel-foot { display:flex; align-items:center; gap:6px; padding:10px 18px; border-top:1px solid var(--color-border); color:var(--color-text-3); font-size:10px; line-height:1.5; }
.total-count { margin-left:auto; flex-shrink:0; color:var(--color-text-4); }
.load-more { display:block; width:100%; padding:12px; margin-top:8px; border:0; border-radius:7px; background:var(--color-fill); color:var(--color-text-2); font:inherit; font-size:11px; cursor:pointer; }
.empty { display:flex; flex-direction:column; align-items:center; gap:9px; padding:40px 12px; text-align:center; }
.empty > span { display:grid; place-items:center; width:32px; height:32px; margin-bottom:3px; border:1px solid var(--color-border-strong); border-radius:50%; color:var(--color-text-3); }
.empty strong { font-size:12px; font-weight:550; }
.empty p { color:var(--color-text-3); font-size:11px; }
.question { margin-top:12px; padding:10px; border-radius:7px; background:var(--color-fill); }
.question > p { font-size:12px; line-height:1.6; overflow-wrap:anywhere; }
.question-actions { display:flex; flex-wrap:wrap; gap:8px; margin-top:10px; }
:deep(.assistant-question) { max-height:none; padding:12px 0 0; margin-top:12px; border-top:1px solid var(--color-border); font-size:12px; }
:deep(.assistant-question footer) { flex-wrap:wrap; }
:deep(.assistant-question footer button) { border:1px solid var(--color-border-strong); border-radius:5px; background:var(--color-fill); color:var(--color-text-2); font:inherit; font-size:11px; }
@keyframes task-spin { to { transform:rotate(360deg); } }
@media (prefers-reduced-motion:reduce) { .spinner { animation:none; } .toggle { transition:none; } }
@media (max-width:480px) { .panel { right:8px; width:calc(100vw - 16px); max-height:calc(100dvh - var(--task-panel-top) - 12px); } .panel-head { padding:15px 14px 12px; } .filters { margin-right:12px; margin-left:12px; } .task-list { padding-right:9px; padding-left:9px; } .task-card { padding:12px 11px 9px; } .head-count { font-size:10px; } }
</style>
