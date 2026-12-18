<script setup lang="ts">
import { workspaceInfo } from '@/services/storage/web'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter, RouterLink } from 'vue-router'
import HomeIcon from '@/components/common/HomeIcon.vue'
import ToastContainer from '@/components/common/ToastContainer.vue'
import { useProjectStore, useSettingsStore, useAssetsStore, useToastStore, endpointReady } from '@/stores'
import StudioSettings from '@/components/canvas/StudioSettings.vue'
import SetupAgent from '@/components/settings/SetupAgent.vue'
import ZealmanSettings from '@/components/settings/ZealmanSettings.vue'
import AutodlSettings from '@/components/settings/AutodlSettings.vue'
import Tag from '@/components/common/Tag.vue'
import { estimateStorage } from '@/services/storage'
import { isFFmpegReady, getFFmpeg, resetFFmpeg } from '@/services/ffmpeg'
import { desktop, isDesktop } from '@/services/desktop'
import coreJsUrl from '@/assets/ffmpeg/ffmpeg-core.esm.js?url'
import coreWasmUrl from '@/assets/ffmpeg/ffmpeg-core.wasm?url'
import { codexStatusState, readCodexStatus } from '@/services/assistant/transport'

const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()
const panelContent = ref<HTMLElement>()
const router = useRouter()
const route = useRoute()
const project = useProjectStore()
const settings = useSettingsStore()
const assets = useAssetsStore()
const toast = useToastStore()

const storage = ref<{ usage: number; quota: number }>({ usage: 0, quota: 0 })
const ffmpegReady = ref(isFFmpegReady())
const ffmpegLoading = ref(false)
const grantingAccess = ref(false)
const storageRoot = ref('')
const changingStorageRoot = ref(false)
const appVersion = ref('0.1.5')

const diag = ref({
  crossOriginIsolated: false,
  sharedArrayBuffer: false,
  userAgent: '',
  localCore: false,
  jsDelivrReachable: false,
  unpkgReachable: false,
  npmmirrorReachable: false
})

const saving = ref(false)

const llmReady = computed(() => settings.config.assistantEngine === 'codex' ? Boolean(codexStatusState.value?.authenticated) : endpointReady(settings.config.llm))
const assistantTargetsReady = computed(() =>
  ['vision', 'image', 'video'].every((kind) =>
    endpointReady(settings.config[kind as 'vision' | 'image' | 'video'])
  )
)

onMounted(async () => {
  dialog.value?.showModal()
  await settings.ensureHydrated()
  if (settings.config.assistantEngine === 'codex') void readCodexStatus().catch(() => { codexStatusState.value = undefined })
  storage.value = await estimateStorage()
  await assets.refresh()
  if (isDesktop()) {
    try {
      storageRoot.value = await desktop().getRoot()
      appVersion.value = await desktop().getVersion()
    } catch {
      /* desktop info is non-critical */
    }
  }
  await runDiagnostics()
})

onBeforeUnmount(() => dialog.value?.close())

async function saveSettings() {
  if (saving.value) return
  saving.value = true
  try {
    await settings.flush()
    toast.success('配置已保存到本机')

  } catch (e: any) {
    toast.error(e?.message || '保存失败，请再试一次')
  } finally {
    saving.value = false
  }
}

async function openSettingsFolder() {
  if (!isDesktop()) return
  try {
    const root = await desktop().getRoot()
    await desktop().openPath(root)
  } catch {
    toast.error('打不开配置目录')
  }
}

async function chooseStorageFolder() {
  if (!isDesktop() || changingStorageRoot.value) return
  try {
    const selected = await desktop().pickDirectory()
    if (!selected || selected === storageRoot.value) return
    const ok = confirm(
      `要把项目、素材和配置迁移到这里吗？\n\n${selected}\n\n现有资料会复制到新目录，完成后应用将自动刷新。`
    )
    if (!ok) return
    changingStorageRoot.value = true
    toast.info('正在迁移项目与素材，请不要关闭应用…', 10000)
    storageRoot.value = await desktop().setRoot(selected)
    toast.success('保存位置已修改，正在重新载入…')
    setTimeout(() => window.location.reload(), 700)
  } catch (err: any) {
    toast.error(err?.message || '修改保存位置失败', 8000)
  } finally {
    changingStorageRoot.value = false
  }
}

async function grantFileAccess() {
  if (!isDesktop()) return
  grantingAccess.value = true
  try {
    await desktop().requestFileAccess()
    toast.success('已授权。请完全退出后重新打开「Mesa Studio」，再试上传参考图。')
  } catch (err: any) {
    toast.error(err?.message || '授权未完成。可用 360 / 火绒把本程序加到信任区。')
  } finally {
    grantingAccess.value = false
  }
}

async function openWindowsSecurity() {
  if (!isDesktop()) return
  try {
    await desktop().openWindowsSecurity()
  } catch {
    toast.error('打不开 Windows 安全中心')
  }
}

async function runDiagnostics() {
  diag.value.userAgent = navigator.userAgent
  diag.value.crossOriginIsolated = self.crossOriginIsolated
  diag.value.sharedArrayBuffer = typeof SharedArrayBuffer !== 'undefined'
  try {
    const [js, wasm] = await Promise.all([
      fetch(coreJsUrl, { method: 'HEAD' }),
      fetch(coreWasmUrl, { method: 'HEAD' })
    ])
    diag.value.localCore = js.ok && wasm.ok &&
      Boolean(wasm.headers.get('content-type')?.includes('application/wasm'))
  } catch {
    diag.value.localCore = false
  }
  diag.value.jsDelivrReachable = await ping('https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/umd/ffmpeg-core.js')
  diag.value.unpkgReachable = await ping('https://unpkg.com/@ffmpeg/core@0.12.6/dist/umd/ffmpeg-core.js')
  diag.value.npmmirrorReachable = await ping('https://registry.npmmirror.com/@ffmpeg/core@0.12.6/files/dist/umd/ffmpeg-core.js')
}

async function ping(url: string): Promise<boolean> {
  try {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), 5000)
    const r = await fetch(url, { method: 'GET', headers: { Range: 'bytes=0-0' }, signal: ctl.signal })
    clearTimeout(timer)
    try { await r.body?.cancel() } catch {}
    return r.ok || r.status === 206
  } catch {
    return false
  }
}

async function warmupFFmpeg() {
  ffmpegLoading.value = true
  try {
    await getFFmpeg((msg) => toast.info(msg, 1500))
    ffmpegReady.value = true
    toast.success('FFmpeg 已就绪')
    await runDiagnostics()
  } catch (e: any) {
    toast.error('FFmpeg 加载失败：' + e.message, 8000)
  } finally {
    ffmpegLoading.value = false
  }
}

function resetAndRetry() {
  resetFFmpeg()
  ffmpegReady.value = false
  toast.info('已重置，请重新点击「预加载」')
  runDiagnostics()
}

async function exportProjectData() {
  const data = {
    version: '0.1.0',
    exportedAt: Date.now(),
    projects: project.allProjects,
    settings: settings.config
  }
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `ai-cut-export-${new Date().toISOString().slice(0, 10)}.json`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  toast.success('已导出项目数据')
}

function importProjectData() {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.json'
  input.onchange = async () => {
    const file = input.files?.[0]
    if (!file) return
    try {
      const text = await file.text()
      const data = JSON.parse(text)
      if (Array.isArray(data.projects)) {
        for (const p of data.projects) {
          await import('@/services/storage').then((m) => m.saveProject(p))
        }
        await project.refreshList()
        toast.success(`已导入 ${data.projects.length} 个项目`)
      } else {
        toast.error('文件格式不对')
      }
    } catch (e: any) {
      toast.error('导入失败：' + e.message)
    }
  }
  input.click()
}

async function clearAll() {
  if (!confirm('确定要清空所有项目数据吗？素材也会被一起删除，无法恢复！')) return
  for (const p of project.allProjects) {
    await project.remove(p.id)
  }
  toast.success('已清空')
}

function formatSize(bytes: number) {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let i = 0
  let b = bytes
  while (b >= 1024 && i < units.length - 1) {
    b /= 1024
    i++
  }
  return `${b.toFixed(1)} ${units[i]}`
}

const assetStats = computed(() => {
  const stats = { image: 0, video: 0, audio: 0, total: 0 }
  for (const a of assets.all) {
    if (a.kind === 'image') stats.image++
    if (a.kind === 'video') stats.video++
    if (a.kind === 'audio') stats.audio++
    stats.total++
  }
  return stats
})

const storagePct = computed(() => {
  if (!storage.value.quota) return 0
  return (storage.value.usage / storage.value.quota) * 100
})

type SettingsSection = 'agent' | 'llm' | 'vision' | 'image' | 'tts' | 'video' | 'autodl' | 'zealman' | 'system'

const nav = [
  {
    id: 'llm' as const,
    icon: 'script' as const,
    group: 'AI 能力',
    label: '语言模型',
    lead: '为剧本写作、对话理解和自动配置选择引擎：LLM API 或 Codex CLI，并配置对应连接。'
  },
  {
    id: 'agent' as const,
    icon: 'wand' as const,
    label: '接入助手',
    lead: '懒得手动填表就走这里：你把厂商给的地址和 Key 贴进去（或口述），助手会自动把视觉、生图、配音、视频都配好。'
  },
  {
    id: 'vision' as const,
    icon: 'search' as const,
    label: '视觉理解',
    lead: '第二步：让 AI 「看得懂图」。它负责看懂参考图、检查生成的图片视频是不是符合要求。'
  },
  {
    id: 'image' as const,
    icon: 'image' as const,
    label: '图像生成',
    lead: '第三步：负责画图的模型。人物设定图、场景底板、故事看板、分镜关键帧都用它生成。'
  },
  {
    id: 'tts' as const,
    icon: 'mic' as const,
    label: '配音',
    lead: '第四步：给片子配人声。这里选好音色，台词会按照你写的文案念出来，也可以在角色卡上为每个角色单独设声音。'
  },
  {
    id: 'video' as const,
    icon: 'video' as const,
    label: '视频',
    lead: '第五步：让静止的画面动起来。这里填图生视频的接口地址、凭证和模型（或工作流）名称。'
  },
  {
    id: 'autodl' as const,
    icon: 'canvas' as const,
    group: '接入服务',
    label: 'AutoDL 算力',
    lead: '填写一个 Token，接入 H3 图生视频、首尾帧与口播工作流。'
  },
  {
    id: 'zealman' as const,
    icon: 'remake' as const,
    label: 'Zealman 镜像',
    lead: '连接 Zealman 镜像服务，使用内置图片与视频工作流。'
  },
  {
    id: 'system' as const,
    icon: 'settings' as const,
    group: '应用',
    label: '系统',
    lead: '管理本机文件、项目备份与运行环境。'
  }
]

const section = computed<SettingsSection>(() => {
  const fallback: SettingsSection = llmReady.value ? 'agent' : 'llm'
  const raw = String(route.params.section || fallback)
  return nav.find((item) => item.id === raw)?.id ?? fallback
})

const currentNav = computed(() => nav.find((n) => n.id === section.value) || nav[0])

function go(id: SettingsSection) {
  router.replace(`/settings/${id}`)
}

watch(section, () => {
  if (panelContent.value) panelContent.value.scrollTop = 0
})

function navReady(id: SettingsSection) {
  const c = settings.config
  if (id === 'llm') return llmReady.value
  if (id === 'vision') return endpointReady(c.vision)
  if (id === 'image') return endpointReady(c.image)
  if (id === 'tts') return endpointReady(c.tts)
  if (id === 'video') return endpointReady(c.video)
  if (id === 'autodl') {
    return Boolean(c.autodlToken?.trim()) &&
      c.videos.some((item) => item.provider === 'autodl' && item.apiKey?.trim() === c.autodlToken.trim())
  }
  if (id === 'zealman') return c.videos.some((item) => item.provider === 'zealman' && Boolean(item.baseUrl))
  return false
}
</script>

<template>
  <dialog
    ref="dialog"
    class="settings-dialog"
    role="dialog"
    aria-labelledby="settings-title"
    @cancel.prevent="emit('close')"
    @click.self="emit('close')"
    @keydown.stop
  >
    <div class="settings">
      <header class="top">
        <h1 id="settings-title">设置</h1>
        <button type="button" class="close" aria-label="关闭设置" autofocus @click="emit('close')">
          <HomeIcon name="close" :size="20" />
        </button>
      </header>

      <div class="body">
        <nav class="side" aria-label="设置分区">
          <template v-for="item in nav" :key="item.id">
            <p v-if="item.group" class="group">{{ item.group }}</p>
            <RouterLink :to="`/settings/${item.id}`" replace :class="{ on: section === item.id }">
              <HomeIcon :name="item.icon" :size="18" />
              <span>{{ item.label }}</span>
              <span
                v-if="item.id !== 'agent' && item.id !== 'system'"
                class="state"
                :class="{ ok: navReady(item.id) }"
                role="img"
                :aria-label="navReady(item.id) ? '已配置' : '待配置'"
                :title="navReady(item.id) ? '已配置' : '待配置'"
              />
            </RouterLink>
          </template>
        </nav>

        <section class="content" aria-labelledby="settings-panel-title">
          <h2 id="settings-panel-title">{{ currentNav.label }}</h2>
          <p v-if="['agent', 'llm'].includes(section)" class="ai-scope-note" role="note">{{ settings.projectAiActive ? '当前项目的对话引擎与模型选择会随项目保存。' : '此处的对话引擎与模型选择用于新项目，已有项目保留各自配置。' }} 接入地址与凭证由本机共用。</p>
          <div ref="panelContent" class="main" :class="{ 'agent-main': section === 'agent', 'service-main': ['autodl', 'zealman', 'system'].includes(section) }">
            <p v-if="section === 'agent' && !isDesktop() && !llmReady" class="local-mode-note">
              本地练习可以暂不配置语言模型：<RouterLink to="/" replace>进入项目</RouterLink>，或在「图像生成」接入 ComfyUI。
              AI 写剧本和接入助手仍需要语言模型。
            </p>
            <p v-if="['agent', 'autodl', 'zealman', 'system'].includes(section)" class="page-lead">
              {{ currentNav.lead }}
            </p>
            <section
              v-if="section === 'agent' && !assistantTargetsReady"
              class="onboarding"
            >
              <div class="onboarding-head">
                <div>
                  <b>第一次用？两步就能配好 AI</b>
                  <p>先填语言模型（写剧本、聊天、理解需求都靠它），剩下的交给第 2 步的接入助手。</p>
                </div>
                <span v-if="assistantTargetsReady" class="onboarding-done">基础能力已就绪</span>
              </div>
              <div class="onboarding-steps">
                <button
                  type="button"
                  class="onboarding-step"
                  :class="{ done: llmReady }"
                  @click="go('llm')"
                >
                  <i>{{ llmReady ? '✓' : '1' }}</i>
                  <span>
                    <b>填语言模型</b>
                    <small>选择 LLM API 或 Codex，并完成对应连接配置</small>
                  </span>
                </button>
                <div class="onboarding-arrow">→</div>
                <button
                  type="button"
                  class="onboarding-step"
                  :class="{ active: section === 'agent', locked: !llmReady, done: assistantTargetsReady }"
                  :disabled="!llmReady"
                  @click="go('agent')"
                >
                  <i>{{ assistantTargetsReady ? '✓' : '2' }}</i>
                  <span>
                    <b>让助手接管剩下的配置</b>
                    <small>{{ llmReady ? '把厂商给的信息贴给它，自动配好其他模型' : '完成第 1 步后解锁' }}</small>
                  </span>
                </button>
              </div>
            </section>

            <SetupAgent v-show="section === 'agent'" @open="go($event as SettingsSection)" />
            <AutodlSettings v-if="settings.diskReady && section === 'autodl'" />
            <ZealmanSettings v-if="settings.diskReady && section === 'zealman'" />
            <StudioSettings
              v-if="settings.diskReady && section !== 'agent' && section !== 'zealman' && section !== 'autodl' && section !== 'system'"
              :module="section"
            />
            <p v-else-if="!settings.diskReady && section !== 'agent' && section !== 'system'" class="loading">
              正在读取本机配置…
            </p>

            <div v-else-if="section === 'system'" class="sys">
              <section class="system-group" aria-labelledby="system-files-title">
                <header class="system-group-heading"><h2 id="system-files-title">文件与数据</h2><p>保存位置与项目备份</p></header>
                <div class="system-group-body">
                  <section class="panel">
                    <h3>保存位置</h3>
                    <p class="card-desc">项目、聊天和素材保存在本机工作区。</p>
                    <p class="workspace-path">{{ isDesktop() ? storageRoot || '正在读取…' : workspaceInfo?.root || '正在连接本机工作区…' }}</p>
                    <div v-if="isDesktop()" class="acts storage-actions">
                      <button type="button" class="mini" @click="openSettingsFolder">打开文件夹</button>
                      <button type="button" class="mini" :disabled="changingStorageRoot" @click="chooseStorageFolder">{{ changingStorageRoot ? '正在搬家…' : '更改位置' }}</button>
                    </div>
                    <div v-if="storage.quota" class="storage-bar"><div class="storage-bar-fill" :style="{ width: storagePct + '%' }" /></div>
                    <div class="storage-info">
                      <span v-if="storage.quota">已用 {{ formatSize(storage.usage) }} / 总配额 {{ formatSize(storage.quota) }}</span>
                      <span v-else>已保存素材 {{ formatSize(storage.usage) }}</span>
                      <span v-if="storage.quota">{{ storagePct.toFixed(1) }}%</span>
                    </div>
                    <details class="inline-system-details asset-statistics">
                      <summary>素材统计</summary>
                      <div class="ss"><div><b>{{ assetStats.image }}</b><span>图片</span></div><div><b>{{ assetStats.video }}</b><span>视频</span></div><div><b>{{ assetStats.audio }}</b><span>音频</span></div><div><b>{{ assetStats.total }}</b><span>合计</span></div></div>
                    </details>
                  </section>

                  <section class="panel">
                    <h3>项目备份</h3>
                    <p class="card-desc">导出项目结构与设置，可能包含 API Key。素材文件需另行备份，分享前请移除密钥。</p>
                    <div class="acts"><button type="button" class="mini" @click="exportProjectData">导出所有项目</button><button type="button" class="mini" @click="importProjectData">从文件导入</button></div>
                  </section>

                  <details class="panel system-disclosure settings-location">
                    <summary>模型配置位置<span class="system-disclosure-cue" aria-hidden="true"></span></summary>
                    <div class="system-detail-body">
                      <p v-if="settings.persistPath" class="workspace-path">{{ settings.persistPath }}</p>
                      <p v-else class="card-desc">模型配置和密钥保存在当前浏览器。</p>
                      <p class="card-desc">配置保存在本机；调用模型时，密钥会用于对应服务的身份验证。</p>
                    </div>
                  </details>

                  <details class="panel system-disclosure data-cleanup">
                    <summary>清理数据<span class="system-disclosure-cue" aria-hidden="true"></span></summary>
                    <div class="system-detail-body"><p class="card-desc">清空会删除项目及关联素材。</p><button type="button" class="danger" @click="clearAll">清空所有数据</button></div>
                  </details>
                </div>
              </section>

              <section class="system-group" aria-labelledby="system-runtime-title">
                <header class="system-group-heading"><h2 id="system-runtime-title">运行与诊断</h2><p>剪辑引擎与本机权限</p></header>
                <div class="system-group-body">
                  <section class="panel">
                    <h3>剪辑引擎</h3>
                    <p class="card-desc">用于拼接素材、添加字幕和导出成片。</p>
                    <div class="engine-row">
                      <div><span class="engine-name">FFmpeg</span><span class="engine-status">{{ ffmpegReady ? '可以开始剪辑' : '还没加载' }}</span></div>
                      <button v-if="!ffmpegReady" type="button" class="mini" :disabled="ffmpegLoading" @click="warmupFFmpeg">{{ ffmpegLoading ? '加载中…' : '现在加载' }}</button>
                      <button v-else type="button" class="link" @click="resetAndRetry">重置</button>
                    </div>
                    <details class="diag">
                  <summary>检测结果（加载不出来时看这里）</summary>
                  <div class="diag-row">
                    <span>浏览器多线程模式<i>加载失败通常是这项没开启</i></span>
                    <Tag :type="diag.crossOriginIsolated ? 'success' : 'error'" size="sm">{{ diag.crossOriginIsolated ? '已开启' : '未开启' }}</Tag>
                  </div>
                  <div class="diag-row">
                    <span>共享内存<i>多线程依赖它</i></span>
                    <Tag :type="diag.sharedArrayBuffer ? 'success' : 'error'" size="sm">{{ diag.sharedArrayBuffer ? '支持' : '不支持' }}</Tag>
                  </div>
                  <div class="diag-row">
                    <span>本机组件<i>有它可以离线加载</i></span>
                    <Tag :type="diag.localCore ? 'success' : 'warning'" size="sm">{{ diag.localCore ? '已有' : '没有，会从网络下载' }}</Tag>
                  </div>
                  <div class="diag-row">
                    <span>CDN 线路一<i>jsDelivr</i></span>
                    <Tag :type="diag.jsDelivrReachable ? 'success' : 'error'" size="sm">{{ diag.jsDelivrReachable ? '通畅' : '连不上' }}</Tag>
                  </div>
                  <div class="diag-row">
                    <span>CDN 线路二<i>unpkg</i></span>
                    <Tag :type="diag.unpkgReachable ? 'success' : 'error'" size="sm">{{ diag.unpkgReachable ? '通畅' : '连不上' }}</Tag>
                  </div>
                  <div class="diag-row">
                    <span>国内镜像<i>npmmirror</i></span>
                    <Tag :type="diag.npmmirrorReachable ? 'success' : 'error'" size="sm">{{ diag.npmmirrorReachable ? '通畅' : '连不上' }}</Tag>
                  </div>
                  <button type="button" class="link" @click="runDiagnostics">重新检测</button>
                </details>
                  </section>
                  <details v-if="isDesktop()" class="panel system-disclosure file-permissions">
                    <summary>本机文件权限<span class="system-disclosure-cue" aria-hidden="true"></span></summary>
                    <div class="system-detail-body">
                      <p class="card-desc">选择素材时使用系统文件框。若被系统拦截，可授权后重新打开应用。</p>
                      <p class="card-desc">如使用安全软件，请将应用和素材文件夹加入信任列表。</p>
                      <div class="acts"><button type="button" class="mini" :disabled="grantingAccess" @click="grantFileAccess">{{ grantingAccess ? '等待系统授权…' : '授权访问本机文件' }}</button><button type="button" class="mini" @click="openWindowsSecurity">打开 Windows 安全中心</button></div>
                    </div>
                  </details>
                </div>
              </section>

              <section class="system-group" aria-labelledby="system-about-title">
                <header class="system-group-heading"><h2 id="system-about-title">应用信息</h2></header>
                <div class="system-group-body"><section class="panel about-panel"><div class="about-row"><span>版本</span><b>v{{ appVersion }}</b></div><div class="about-row"><span>官方 QQ 交流群</span><b>983034140</b></div></section></div>
              </section>
            </div>
          </div>
          <footer v-if="section !== 'system' && section !== 'llm'" class="save-bar">
            <span>配置保存在本机</span>
            <button type="button" class="save" :disabled="saving || !settings.diskReady" @click="saveSettings">
              {{ saving ? '保存中…' : '保存改动' }}
            </button>
          </footer>
        </section>
      </div>
    </div>
    <ToastContainer class="settings-toasts" />
  </dialog>
</template>

<style scoped>
.settings-dialog {
  width: min(1120px, calc(100vw - 40px));
  height: min(1060px, calc(100dvh - 48px));
  max-width: none;
  max-height: none;
  margin: auto;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--color-text-1);
  overflow: visible;
  -webkit-app-region: no-drag;
  app-region: no-drag;
}
.settings-dialog::backdrop {
  background: rgba(0, 0, 0, 0.58);
}
.settings-toasts {
  position: absolute;
  top: auto;
  right: 18px;
  bottom: 66px;
  max-width: min(480px, calc(100% - 36px));
}
.settings-toasts :deep(.toast) {
  min-width: min(240px, 100%);
  max-width: 100%;
}
.settings {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
  border: 1px solid var(--color-border-strong);
  border-radius: 14px;
  background: var(--color-bg-1);
  box-shadow: 0 24px 72px rgba(0, 0, 0, 0.55);
}
.top {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 18px 12px 22px;
  border-bottom: 1px solid var(--color-border);
}
.ai-scope-note { margin: 0; padding: 10px 24px; color: var(--color-text-3); font-size: 12px; line-height: 1.6; }
.top h1 {
  margin: 0;
  font-size: 19px;
  font-weight: 650;
}
.close {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--color-text-3);
}
.close:hover,
.side a:hover {
  background: var(--color-fill);
  color: var(--color-text-1);
}
.close:focus-visible,
.side a:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: -2px;
}
.body {
  display: grid;
  grid-template-columns: 164px minmax(0, 1fr);
  flex: 1;
  min-height: 0;
}
.side {
  padding: 8px;
  overflow-y: auto;
  border-right: 1px solid var(--color-border);
}
.group {
  margin: 12px 10px 5px;
  font-size: 11px;
  color: var(--color-text-3);
}
.group:first-child {
  margin-top: 4px;
}
.side a {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  margin-bottom: 2px;
  padding: 6px 9px;
  border-radius: 7px;
  color: var(--color-text-2);
  font-size: 13px;
  line-height: 1.3;
  text-decoration: none;
}
.side a > svg {
  flex-shrink: 0;
}
.side a.on {
  background: var(--grad-primary-soft);
  color: var(--color-accent);
  font-weight: 600;
}
.state {
  flex: 0 0 6px;
  width: 6px;
  height: 6px;
  margin-left: auto;
  border-radius: 50%;
  background: var(--color-text-4);
}
.state.ok {
  background: var(--color-success);
}
.content {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--color-bg-0);
}
.content > h2 {
  flex-shrink: 0;
  margin: 0;
  padding: 18px 22px 14px;
  font-size: 18px;
  font-weight: 650;
}
.main {
  flex: 1;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 0 22px 22px;
}
.main.service-main { container-type: inline-size; }
.service-main > .page-lead { max-width: none; }
.main.agent-main {
  display: flex;
  flex-direction: column;
}
.agent-main > .page-lead,
.agent-main > .local-mode-note,
.agent-main > .onboarding {
  flex-shrink: 0;
  max-width: none;
}
.local-mode-note,
.page-lead {
  max-width: 720px;
  margin: 0 0 14px;
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--color-text-3);
}
.diag-row span i {
  display: block;
  font-style: normal;
  font-size: 10px;
  color: var(--color-text-4);
  margin-top: 1px;
}
.onboarding {
  max-width: 900px;
  margin: 0 0 16px;
  padding: 16px 18px;
  border: 1px solid rgba(126, 180, 255, 0.28);
  border-radius: 12px;
  background: linear-gradient(135deg, rgba(126, 180, 255, 0.08), rgba(167, 139, 250, 0.05));
}
.onboarding-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
}
.onboarding-head > div > b { font-size: 15px; color: var(--color-text-1); }
.onboarding-head p { margin: 4px 0 0; color: var(--color-text-3); font-size: 12px; }
.onboarding-done { flex-shrink: 0; color: #34d399; font-size: 12px; }
.onboarding-steps {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: stretch;
  gap: 10px;
}
.onboarding-step {
  display: flex;
  align-items: center;
  gap: 11px;
  margin: 0;
  padding: 13px 14px;
  text-align: left;
  border: 1px solid var(--color-border);
  border-radius: 10px;
  background: var(--color-bg-1);
  color: var(--color-text-2);
  cursor: pointer;
}
.onboarding-step.active { border-color: rgba(126, 180, 255, 0.6); }
.onboarding-step.done i { background: rgba(16, 185, 129, 0.16); color: #34d399; }
.onboarding-step.locked { opacity: 0.5; cursor: not-allowed; }
.onboarding-step i {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  flex: 0 0 28px;
  border-radius: 50%;
  background: rgba(126, 180, 255, 0.16);
  color: #a8c4ff;
  font-style: normal;
  font-weight: 700;
}
.onboarding-step span { display: flex; min-width: 0; flex-direction: column; gap: 3px; }
.onboarding-step b { font-size: 13px; color: var(--color-text-1); }
.onboarding-step small { color: var(--color-text-4); line-height: 1.4; }
.onboarding-arrow { align-self: center; color: var(--color-text-4); }
@media (max-width: 760px) {
  .onboarding-steps { grid-template-columns: 1fr; }
  .onboarding-arrow { display: none; }
}
.loading {
  margin: 12px 0;
  font-size: 13px;
  color: var(--color-text-4);
}
.save-bar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 22px;
  border-top: 1px solid var(--color-border);
  background: var(--color-bg-1);
  -webkit-app-region: no-drag;
  app-region: no-drag;
}
.save-bar span {
  font-size: 12px;
  color: var(--color-text-4);
}
.save {
  margin: 0;
  flex-shrink: 0;
  padding: 9px 20px;
  border: 1px solid rgba(126, 180, 255, 0.5);
  border-radius: 9px;
  background: rgba(126, 180, 255, 0.16);
  color: #cfe0ff;
  font-size: 12.5px;
  font-weight: 650;
  cursor: pointer;
}
.save:hover:not(:disabled) {
  background: rgba(126, 180, 255, 0.26);
}
.save:disabled {
  opacity: 0.5;
  cursor: default;
}
.sys { display: grid; gap: 30px; width: 100%; min-width: 0; }
.system-group { display: grid; grid-template-columns: 154px minmax(0, 1fr); gap: 24px; min-width: 0; align-items: start; }
.system-group-heading { padding: 14px 0 0; }
.system-group-heading h2 { margin: 0; color: var(--color-text-2); font-size: 13px; font-weight: 600; }
.system-group-heading p { margin: 6px 0 0; color: var(--color-text-3); font-size: 12px; line-height: 1.6; }
.system-group-body { min-width: 0; border: 1px solid var(--color-border); border-radius: 10px; background: var(--color-bg-1); }
.panel { min-width: 0; padding: 20px; overflow-wrap: anywhere; }
.panel + .panel { border-top: 1px solid var(--color-border); }
.panel h3 { margin: 0 0 8px; color: var(--color-text-1); font-size: 13px; font-weight: 500; }
.card-desc, .muted { margin: 0 0 12px; color: var(--color-text-3); font-size: 12px; line-height: 1.7; }
.workspace-path { margin: 0 0 12px; color: var(--color-text-2); font-size: 12px; line-height: 1.7; overflow-wrap: anywhere; }
.system-disclosure { padding: 0; }
.system-disclosure > summary { display: flex; align-items: center; gap: 10px; padding: 17px 20px; list-style: none; cursor: pointer; color: var(--color-text-2); font-size: 12px; }
.system-disclosure > summary::before { content: '▸'; color: var(--color-text-3); font-size: 11px; }
.system-disclosure[open] > summary::before { content: '▾'; }
.system-disclosure > summary:hover { background: var(--color-fill); }
.system-disclosure-cue { margin-left: auto; color: var(--color-text-3); font-size: 11px; }
.system-disclosure-cue::after { content: '展开'; }
.system-disclosure[open] > summary .system-disclosure-cue::after { content: '收起'; }
.system-detail-body { padding: 0 20px 20px; }
.system-detail-body > :last-child { margin-bottom: 0; }
.engine-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
.engine-row > div { display: flex; flex-wrap: wrap; gap: 6px 12px; min-width: 0; }
.engine-name { color: var(--color-text-2); font-size: 12px; }
.engine-status { color: var(--color-text-3); font-size: 12px; }
.mini, .danger, .link { margin: 0; padding: 7px 11px; border-radius: 6px; font-size: 12px; font-weight: 400; cursor: pointer; }
.mini { border: 1px solid var(--color-border); background: transparent; color: var(--color-text-2); }
.mini:hover:not(:disabled) { border-color: var(--color-border-strong); background: var(--color-fill); color: var(--color-text-1); }
.mini:disabled { opacity: .5; cursor: default; }
.link { color: var(--color-accent); background: transparent; }
.danger { border: 1px solid rgba(248, 113, 113, .3); color: var(--color-error); background: transparent; }
.danger:hover { background: rgba(248, 113, 113, .08); }
.diag, .inline-system-details { margin-top: 10px; font-size: 12px; }
.diag summary, .inline-system-details summary { width: fit-content; padding: 3px 0; cursor: pointer; color: var(--color-text-3); font-size: 12px; }
.diag summary:hover, .inline-system-details summary:hover { color: var(--color-text-1); }
.diag-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; padding: 9px 0; border-bottom: 1px solid var(--color-border); color: var(--color-text-2); font-size: 12px; }
.diag-row > span { min-width: 0; }
.acts { display: flex; flex-wrap: wrap; gap: 8px; }
.acts > button { max-width: 100%; }
.storage-bar { height: 4px; background: var(--color-fill); border-radius: 9px; overflow: hidden; margin: 14px 0 6px; }
.storage-bar-fill { height: 100%; background: var(--color-text-3); }
.storage-info { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 12px; margin: 10px 0; color: var(--color-text-3); font-size: 12px; }
.ss { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-top: 12px; }
.ss > div { padding: 6px 0; }
.ss b { display: block; color: var(--color-text-2); font-size: 15px; font-weight: 500; }
.ss span { color: var(--color-text-3); font-size: 11px; }
.about-panel { padding-block: 8px; }
.about-row { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 6px 12px; padding: 12px 0; color: var(--color-text-3); font-size: 12px; }
.about-row + .about-row { border-top: 1px solid var(--color-border); }
.about-row b { color: var(--color-text-2); font-weight: 400; }
@container (max-width: 880px) {
  .system-group { grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .system-group-heading { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; padding: 0; }
  .system-group-heading p { margin: 0; }
}
@container (max-width: 460px) {
  .panel { padding: 16px; }
  .system-disclosure { padding: 0; }
  .system-disclosure > summary { padding: 16px; }
  .system-detail-body { padding: 0 16px 16px; }
  .about-panel { padding-block: 6px; }
  .sys { gap: 24px; }
}

@media (max-width: 760px) {
  .body { grid-template-columns: 144px minmax(0, 1fr); }
  .side a { gap: 6px; padding-inline: 6px; }
  .content > h2, .main, .save-bar { padding-inline: 14px; }
}
@media (max-width: 560px) {
  .settings-dialog {
    width: calc(100vw - 20px);
    height: calc(100dvh - 20px);
  }
  .top { padding: 8px 12px 8px 14px; }
  .body {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
  }
  .side {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(100px, 1fr));
    gap: 3px;
    max-height: 28dvh;
    border-right: 0;
    border-bottom: 1px solid var(--color-border);
  }
  .side .group { display: none; }
  .side a {
    min-height: 31px;
    margin: 0;
    font-size: 12px;
  }
  .side a > svg { width: 15px; height: 15px; }
  .side .state { display: none; }
  .content > h2 { padding-block: 12px 10px; }
  .main { padding-bottom: 14px; }
}
/* Shared settings controls stay quiet until the user starts editing. */
.settings-dialog :deep(:is(input:where(:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="file"]):not([type="color"])), select, textarea)) {
  background-color: var(--color-bg-0);
  border-color: var(--color-border);
  caret-color: var(--color-accent);
  transition: border-color .15s, background-color .15s, box-shadow .15s;
}
.settings-dialog :deep(:is(input, select, textarea):hover:enabled:not(:focus)) { border-color: var(--color-border-strong); }
.settings-dialog :deep(:is(input:where(:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="file"]):not([type="color"])), select, textarea):focus) {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
  border-color: var(--color-accent);
  background-color: var(--color-bg-2);
  box-shadow: 0 0 0 4px rgba(126, 180, 255, .07);
}
.settings-dialog :deep(label:has(:is(input, select, textarea):focus)),
.settings-dialog :deep(label:has(+ :is(input, select, textarea):focus)),
.settings-dialog :deep(label:has(+ :is(.url-row, .field-row):focus-within)) { color: var(--color-accent); }
.settings-dialog :deep(:is(input[type="checkbox"], input[type="radio"])) { accent-color: var(--color-accent); }
.settings-dialog :deep(:is(button, summary, a, input[type="checkbox"], input[type="radio"]):focus-visible) {
  outline: 2px solid var(--color-accent);
  outline-offset: 3px;
}
.settings-dialog :deep(:is(input, select, textarea)[aria-invalid="true"]) { border-color: var(--color-error); }
@media (prefers-reduced-motion: reduce) {
  .settings-dialog :deep(:is(input, select, textarea, .field)) { transition: none; }
}
</style>
