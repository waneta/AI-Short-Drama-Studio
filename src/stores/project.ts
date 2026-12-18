import { executorEnabled,executorWorker } from '@/services/executor/protocol'
import { extractionRuns } from '@/services/assistant/runRecovery'
import { finishWorkflowState } from '@/services/assistant/workflowState'
import { activeResourceRuns, assignResourceOutputs, ensureResourceHistory, nodeResourceTarget, resourceOutputs, resourceKey, resourcePinKey } from '@/services/canvas/resourceVersions'
import type { NodePromptHistory } from '@/types/promptHistory'
/**
 * 项目 store
 *
 * - 持有当前项目
 * - 自动持久化到 项目文件
 * - 提供新建/加载/保存/删除
 */

import { defineStore } from 'pinia'
import { ref, shallowRef, computed, watch, watchEffect, nextTick } from 'vue'
import { useSettingsStore } from './settings'
import { inferProjectAi } from '@/services/settings/projectAi'
import { syncProductionPlan } from '@/services/assistant/productionPlan'
import { normalizeProjectSkills } from '@/skills/projectSkills'
import { syncProjectReferencePrompts } from '@/services/canvas/assetBindings'
import { pinCanvasGenerationSettings } from '@/services/canvas/nodeGeneration'
import {
  saveProject,
  loadProject,
  loadProjectSnapshot,
  listProjects,
  deleteProject,
  setActiveProjectDir,
  loadProjectFromDir
} from '@/services/storage'
import { createProjectInFolder } from '@/services/storage/web'
import { isDesktop, desktop } from '@/services/desktop'
import { emptyCanvas, normalizeH3GenMode, normalizeVideoGenModel } from '@/types/canvas'
import { pushHistory } from '@/utils/shot'
import { rebuildCanvasGraph } from '@/services/canvas/layout'
import { removeCanvasNodeReference } from '@/services/canvas/references'
import { aspectToSize, isLandscapeAspect } from '@/utils/aspect'
import type {
  Project,
  Script,
  ScriptChapter,
  Shot,
  TimelineClip,
  ProjectSettings,
  AgentWorkspaceState,
  AspectRatio,
  ID,
  Subject,
  StoryProp,
  Scene,
  CanvasGraph,
  CanvasViewport,
  CanvasNode,
  ShotAudioMode
} from '@/types'

const STORAGE_KEY_LAST = 'ai-cut:last-project-id'

function defaultSettings(): ProjectSettings {
  return {
    aspectRatio: '16:9',
    width: 1280,
    height: 720,
    fps: 30,
    defaultShotDuration: 3,
    captionStyle: {
      fontFamily: 'Noto Sans CJK SC',
      fontSizeRatio: 0.03,
      color: '#ffffff',
      strokeColor: '#000000',
      strokeWidth: 3,
      bgColor: '#000000',
      bgOpacity: 0.4,
      position: 'bottom',
      bold: true
    },
    defaultTransition: 'fade',
    bgmVolume: 0.22,
    originalVolume: 0.55,
    keepAmbientAudio: true,
    captionBg: false,
    burnCaptions: true,
    captionHighlight: false,
    captionHighlightColor: '#ffd84d',
    captionHighlightScale: 1.2,
    ttsVoice: 'longanhuan_v3.6'
  }
}

function alignSettingsSize(settings: ProjectSettings): ProjectSettings {
  const ar = settings.aspectRatio || '16:9'
  const size = aspectToSize(ar)
  const w = Number(settings.width) || 0
  const h = Number(settings.height) || 0
  const mismatch =
    !w ||
    !h ||
    (ar === '9:16' && w >= h) ||
    (ar === '1:1' && Math.abs(w - h) > 32) ||
    (isLandscapeAspect(ar) && w <= h)
  if (!mismatch) return { ...settings, aspectRatio: ar }
  return { ...settings, aspectRatio: ar, width: size.width, height: size.height }
}

function newProject(): Project {
  const now = Date.now()
  return {
    id: 'p_' + now.toString(36),
    name: '未命名项目',
    aiConfiguration: useSettingsStore().newProjectAi(),
    script: null,
    shots: [],
    subjects: [],
    scenes: [],
    timeline: [],
    settings: defaultSettings(),
    canvas: emptyCanvas(),
    agentState: {
      autonomy: 'gated',
      messages: [],
      tasks: [],
      callBudget: 24
    },
    createdAt: now,
    updatedAt: now
  }
}

export const useProjectStore = defineStore('project', () => {
  const current = ref<Project | null>(null)
  // Workers already receive frozen effective settings with the task payload.
  if (!executorWorker()) watch(current, p => {
    const settings = useSettingsStore()
    settings.bindProjectAi(p, selection => {
      if (current.value !== p || !p) return
      p.aiConfiguration = selection
      touch()
    }, flushForUpdate)
  }, { flush: 'sync' })
  // Bind all loaded/new nodes together before any per-node selector can change a default.
  watch(() => current.value?.canvas?.nodes, nodes => {
    if (nodes) pinCanvasGenerationSettings(nodes, useSettingsStore().config)
  }, { immediate: true, flush: 'sync' })
  const allProjects = ref<Project[]>([])
  const dirty = ref(false)
  let editVersion = 0, contentVersion = 0
  const editRevision = shallowRef(0), historyRevision = shallowRef(0)
  watchEffect(() => {
    const p = current.value
    if (!p) return
    const settings = useSettingsStore()
    if (syncProjectReferencePrompts(p, id => id ? settings.config.videos.find(v => v.id === id) : settings.config.video)) touch()
  })
  const lastSavedAt = ref<number | null>(null)
  /** 首次从 项目文件 恢复完成，视图据此避免「还没加载就当成空项目」 */
  const hydrated = ref(false)
  let hydratePromise: Promise<void> | null = null

  const isLoaded = computed(() => current.value !== null)
  const shotCount = computed(() => current.value?.shots.length ?? 0)
  const totalDuration = computed(() =>
    (current.value?.timeline ?? []).reduce((sum, c) => sum + c.duration, 0)
  )

  function rememberCurrent() {
    if (current.value) {
      localStorage.setItem(STORAGE_KEY_LAST, current.value.id)
    }
  }

  let listPromise: Promise<void> | undefined
  let listRefreshedAt = 0
  /** Share reads across startup and the home view; saves update their own row locally. */
  function refreshList(): Promise<void> {
    if (listPromise) return listPromise
    listPromise = listProjects().then(items => {
      allProjects.value = items
      listRefreshedAt = Date.now()
    }).finally(() => { listPromise = undefined })
    return listPromise
  }
  function ensureListLoaded(): Promise<void> {
    return listRefreshedAt && Date.now() - listRefreshedAt < 15_000 ? Promise.resolve() : refreshList()
  }
  function updateSavedProject(p: Project) {
    allProjects.value = [p, ...allProjects.value.filter(item => item.id !== p.id)].sort((a, b) => b.updatedAt - a.updatedAt)
  }

  /**
   * 路由进入工作流页之前调用：从 IDB 恢复上次项目，避免刷新后每一步都像没做过。
   * 不自动新建空项目（首页自己处理）。
   */
  async function ensureLoaded() {
    if (hydrated.value) return
    if (hydratePromise) return hydratePromise
    hydratePromise = (async () => {
      await refreshList()
      if (!current.value) {
        const lastId = localStorage.getItem(STORAGE_KEY_LAST)
        const target =
          (lastId && allProjects.value.find((p) => p.id === lastId)) ||
          allProjects.value[0]
        if (target) {
          await load(target.id)
        }
      }
      hydrated.value = true
    })().finally(() => {
      hydratePromise = null
    })
    return hydratePromise
  }

  /** 加载项目 */
  async function load(id: string) {
    if (current.value && dirty.value) await flushForUpdate()
    await useSettingsStore().ensureHydrated()
    const p = await loadProject(id)
    if (p) {
      // 兼容旧数据：缺字段补默认
      p.shots = (p.shots ?? []).map((s, i) => ({
        ...s,
        index: s.index ?? i,
        imageHistoryIds: s.imageHistoryIds ?? [],
        videoHistoryIds: s.videoHistoryIds ?? [],
        audioHistoryIds: s.audioHistoryIds ?? [],
        subjectIds: s.subjectIds ?? [],
      }))
      p.subjects = p.subjects ?? []
      p.scenes = p.scenes ?? []
      p.timeline = p.timeline ?? []
      p.chapters = (p.chapters ?? []).map((chapter, index) => ({
        ...chapter,
        order: chapter.order ?? index,
        status: chapter.status ?? (chapter.content?.trim() ? 'ready' : 'draft'),
        createdAt: chapter.createdAt ?? p.createdAt,
        updatedAt: chapter.updatedAt ?? p.updatedAt
      }))
      p.selectedChapterIds = (p.selectedChapterIds ?? []).filter((id) =>
        p.chapters?.some((chapter) => chapter.id === id)
      )
      p.productionChapterIds = (p.productionChapterIds ?? []).filter((id) =>
        p.chapters?.some((chapter) => chapter.id === id)
      )
      p.canvas = p.canvas ?? emptyCanvas()
      const recoveringNodes = new Set(extractionRuns().filter(run => run.projectId === p.id).map(run => run.nodeId))
      if (p.canvas.nodes?.length) {
        p.canvas = {
          ...p.canvas,
          nodes: p.canvas.nodes.map((n) =>
            n.status === 'running' || n.status === 'pending'
              ? (executorEnabled() || executorWorker() || recoveringNodes.has(n.id)) ? n : { ...n, status: 'failed', error: '上次执行因页面关闭或刷新而中断；已保存结果保留，请核对后重试。' }
              : n
          )
        }
      }
      for (const [key, history] of Object.entries(p.resourceHistories || {})) {
        if (executorEnabled() || executorWorker() || activeResourceRuns.has(`${p.id}/${key}`)) continue
        for (const attempt of history.attempts) if (attempt.status === 'pending') { attempt.status = 'cancelled'; attempt.finishedAt = Date.now(); attempt.error = '应用重新打开，任务已中断；已保存的结果仍保留，需要时手动重试。' }
      }
      p.agentState = {
        ...p.agentState,
        apiHistoryRevision:p.agentState?.apiHistoryRevision ?? 0,
        autonomy: p.agentState?.autonomy ?? 'gated',
        messages: p.agentState?.messages ?? [],
        activeConversationId: p.agentState?.activeConversationId,
        conversations: p.agentState?.conversations,
        skills: normalizeProjectSkills(p.agentState?.skills),
        tasks: (p.agentState?.tasks ?? []).map((t) =>
          t.status === 'running' && !executorEnabled() && !executorWorker() && !(t.engine === 'api' && t.resume) ? { ...t, status: 'cancelled' as const, error:'上次执行已中断，已保存结果保留。', finishedAt: Date.now() } : t
        ),
        callBudget: p.agentState?.callBudget ?? 24
      }
      if (!executorEnabled() && !executorWorker()) {
        const resumable = extractionRuns().filter(r=>r.projectId === p.id && !r.done)
        for (const run of p.agentState.workflows || []) {
          if (run.status !== 'running' || resumable.some(r=>run.id.startsWith('workflow-' + r.id + '-'))) continue
          p.agentState = finishWorkflowState(p.agentState,{...run,status:'cancelled',finishedAt:Date.now()},
            run.label + '因页面或应用重新打开而中断；已保存成果保留，请核对画布后重试。')
        }
      }
      if (p.folderPath) setActiveProjectDir(p.folderPath)
      p.settings = alignSettingsSize({
        ...defaultSettings(),
        ...(p.settings ?? {}),
        captionStyle: {
          ...defaultSettings().captionStyle,
          ...(p.settings?.captionStyle ?? {})
        }
      })
      const syncedPlan = syncProductionPlan(p)
      const migratedPlan = syncedPlan !== p.agentState
      if (syncedPlan) p.agentState = syncedPlan
      const migratedAi = !p.aiConfiguration
      if (migratedAi) p.aiConfiguration = await inferProjectAi(p, useSettingsStore().defaultSettings())
      current.value = p
      dirty.value = false
      if (migratedAi || migratedPlan) touch()
      rememberCurrent()
    }
  }

  /** 新建项目 */
  function create(name = '未命名项目'): Project {
    if (current.value && dirty.value) {
      saveProject(current.value).catch(() => {})
    }
    const p = newProject()
    p.name = name
    current.value = p
    dirty.value = true
    rememberCurrent()
    return p
  }

  async function createNamed(name: string): Promise<Project> {
    await useSettingsStore().ensureHydrated()
    const p = create(name)
    if (isDesktop()) {
      const dir = await desktop().ensureProjectDir(p.name, p.id)
      p.folderPath = dir
      setActiveProjectDir(dir)
    }
    await save()
    return p
  }

  /** Prepare a Web project without switching away from the current one until disk creation succeeds. */
  async function createInWorkspaceFolder(folderName: string, createFolder: boolean): Promise<Project> {
    await useSettingsStore().ensureHydrated()
    if (isDesktop()) throw Error('请使用桌面项目目录选择器')
    if (current.value && dirty.value) await save()
    const p = newProject()
    p.name = folderName
    p.pipelineMode = 'standard'
    p.script = { id: 's_' + Date.now().toString(36), topic: folderName, content: '', keywords: [], style: 'cinematic', aspectRatio: '16:9', shotDuration: 5, createdAt: Date.now() }
    const saved = await createProjectInFolder(folderName, createFolder, p)
    await refreshList()
    return saved
  }

  async function openFromFolder(dir: string) {
    if (current.value && dirty.value) await flushForUpdate()
    await useSettingsStore().ensureHydrated()
    const p = await loadProjectFromDir(dir)
    if (!p) return
    p.canvas = p.canvas ?? emptyCanvas()
    p.settings = alignSettingsSize({
      ...defaultSettings(),
      ...(p.settings ?? {}),
      captionStyle: {
        ...defaultSettings().captionStyle,
        ...(p.settings?.captionStyle ?? {})
      }
    })
    const migratedAi = !p.aiConfiguration
    if (migratedAi) p.aiConfiguration = await inferProjectAi(p, useSettingsStore().defaultSettings())
    const syncedPlan = syncProductionPlan(p)
    const migratedPlan = syncedPlan !== p.agentState
    if (syncedPlan) p.agentState = syncedPlan
    current.value = p
    dirty.value = false
    if (migratedAi || migratedPlan) touch()
    rememberCurrent()
    await refreshList()
  }

  /** 设置文案 */
  function setScript(script: Script) {
    if (!current.value) return
    current.value.script = script
    touch()
  }

  function setChapters(chapters: ScriptChapter[]) {
    if (!current.value) return
    current.value.chapters = chapters.map((chapter, index) => ({ ...chapter, order: index }))
    const ids = new Set(current.value.chapters.map((chapter) => chapter.id))
    current.value.selectedChapterIds = (current.value.selectedChapterIds ?? []).filter((id) => ids.has(id))
    current.value.productionChapterIds = (current.value.productionChapterIds ?? []).filter((id) => ids.has(id))
    touch()
  }

  function setSelectedChapterIds(ids: ID[]) {
    if (!current.value) return
    const existing = new Set((current.value.chapters ?? []).map((chapter) => chapter.id))
    current.value.selectedChapterIds = [...new Set(ids)].filter((id) => existing.has(id))
    touch()
  }

  function setProductionChapterIds(ids: ID[]) {
    if (!current.value) return
    current.value.productionChapterIds = [...new Set(ids)]
    touch()
  }

  /** 设置分镜 */
  function setShots(shots: Shot[]) {
    if (!current.value) return
    current.value.shots = shots
    touch()
  }

  function setSubjects(subjects: Subject[]) {
    if (!current.value) return
    current.value.subjects = subjects
    touch()
  }

  function updateSubject(id: ID, patch: Partial<Subject>) {
    if (!current.value) return
    const list = current.value.subjects ?? []
    const idx = list.findIndex((s) => s.id === id)
    if (idx === -1) return
    if (Object.hasOwn(patch, 'designSheetAssetId')) ensureResourceHistory(current.value, { type: 'subject', id })
    if (Object.hasOwn(patch, 'propSheetAssetId')) ensureResourceHistory(current.value, { type: 'subjectProps', id })
    const next = [...list]
    next[idx] = { ...next[idx], ...patch }
    current.value.subjects = next
    if (Object.hasOwn(patch, 'designSheetAssetId')) { const target = { type: 'subject' as const, id }; assignResourceOutputs(current.value, target, resourceOutputs(current.value, target)) }
    if (Object.hasOwn(patch, 'propSheetAssetId')) { const target = { type: 'subjectProps' as const, id }; assignResourceOutputs(current.value, target, resourceOutputs(current.value, target)) }
    touch()
  }

  function setProps(props: StoryProp[]) {
    if (!current.value) return
    current.value.props = props
    touch()
  }

  function updateProp(id: ID, patch: Partial<StoryProp>) {
    const list = current.value?.props
    if (!list?.some(item => item.id === id)) return
    if (current.value && Object.hasOwn(patch, 'designSheetAssetId')) ensureResourceHistory(current.value, { type: 'prop', id })
    setProps(list.map(item => item.id === id ? { ...item, ...patch } : item))
    if (current.value && Object.hasOwn(patch, 'designSheetAssetId')) assignResourceOutputs(current.value, { type: 'prop', id }, resourceOutputs(current.value, { type: 'prop', id }))
    const node = current.value?.canvas?.nodes.find(item => item.type === 'prop' && item.data.propId === id)
    if (node && patch.name) node.data.label = patch.name
  }

  function setScenes(scenes: Scene[]) {
    if (!current.value) return
    current.value.scenes = scenes
    touch()
  }

  function updateScene(id: ID, patch: Partial<Scene>) {
    if (!current.value) return
    const list = current.value.scenes ?? []
    const idx = list.findIndex((s) => s.id === id)
    if (idx === -1) return
    if (Object.hasOwn(patch, 'plateAssetId')) ensureResourceHistory(current.value, { type: 'scene', id })
    if (Object.hasOwn(patch, 'propSheetAssetId')) ensureResourceHistory(current.value, { type: 'sceneProps', id })
    const next = [...list]
    next[idx] = { ...next[idx], ...patch }
    current.value.scenes = next
    if (Object.hasOwn(patch, 'plateAssetId')) { const target = { type: 'scene' as const, id }; assignResourceOutputs(current.value, target, resourceOutputs(current.value, target)) }
    if (Object.hasOwn(patch, 'propSheetAssetId')) { const target = { type: 'sceneProps' as const, id }; assignResourceOutputs(current.value, target, resourceOutputs(current.value, target)) }
    touch()
  }

  /** 更新单个分镜 */
  function updateShot(id: ID, patch: Partial<Shot>) {
    if (!current.value) return
    const idx = current.value.shots.findIndex((s) => s.id === id)
    if (idx === -1) return
    if (Object.hasOwn(patch, 'boardAssetId')) ensureResourceHistory(current.value, { type: 'shotBoard', id })
    if (Object.hasOwn(patch, 'imageAssetId')) ensureResourceHistory(current.value, { type: 'shotImage', id })
    if (Object.hasOwn(patch, 'videoAssetId')) ensureResourceHistory(current.value, { type: 'shotVideo', id })
    if (Object.hasOwn(patch, 'audioAssetId')) ensureResourceHistory(current.value, { type: 'audio', id })
    if (Object.hasOwn(patch, 'firstFrameAssetId')) ensureResourceHistory(current.value, { type: 'shotFrames', id })
    if (Object.hasOwn(patch, 'lastFrameAssetId')) ensureResourceHistory(current.value, { type: 'shotFrames', id })
    current.value.shots[idx] = { ...current.value.shots[idx], ...patch }
    if (Object.hasOwn(patch, 'boardAssetId')) { const target = { type: 'shotBoard' as const, id }; assignResourceOutputs(current.value, target, resourceOutputs(current.value, target)) }
    if (Object.hasOwn(patch, 'imageAssetId')) { const target = { type: 'shotImage' as const, id }; assignResourceOutputs(current.value, target, resourceOutputs(current.value, target)) }
    if (Object.hasOwn(patch, 'videoAssetId')) { const target = { type: 'shotVideo' as const, id }; assignResourceOutputs(current.value, target, resourceOutputs(current.value, target)) }
    if (Object.hasOwn(patch, 'audioAssetId')) { const target = { type: 'audio' as const, id }; assignResourceOutputs(current.value, target, resourceOutputs(current.value, target)) }
    if (Object.hasOwn(patch, 'firstFrameAssetId') || Object.hasOwn(patch, 'lastFrameAssetId')) { const target = { type: 'shotFrames' as const, id }; assignResourceOutputs(current.value, target, resourceOutputs(current.value, target)) }
    touch()
  }

  /** 视频提示词的唯一写入口：改字即让旧视频任务失效，绝不续跑旧 prompt。 */
  function setShotVideoPrompt(id: ID, value: string) {
    if (!current.value) return
    const idx = current.value.shots.findIndex((s) => s.id === id)
    if (idx === -1) return
    const shot = current.value.shots[idx]
    if ((shot.compiledVideoPrompt ?? '') === value) return
    current.value.shots[idx] = {
      ...shot,
      compiledVideoPrompt: value,
      videoTaskId: undefined,
      status: shot.status
    }
    touch()
  }

  function assignShotBoard(shotId: ID, assetId: ID) {
    if (current.value) { assignResourceOutputs(current.value, { type: 'shotBoard', id: shotId }, { output: assetId }); touch() }
  }
  function assignShotImage(shotId: ID, assetId: ID) {
    if (current.value) { assignResourceOutputs(current.value, { type: 'shotImage', id: shotId }, { output: assetId }); touch() }
  }
  function assignShotVideo(shotId: ID, assetId: ID) {
    if (current.value) { assignResourceOutputs(current.value, { type: 'shotVideo', id: shotId }, { output: assetId }); touch() }
  }
  function assignShotAudio(shotId: ID, assetId: ID) {
    if (current.value) { assignResourceOutputs(current.value, { type: 'audio', id: shotId }, { output: assetId }); touch() }
  }

  /** 设置时间线 */
  function setTimeline(timeline: TimelineClip[]) {
    if (!current.value) return
    current.value.timeline = timeline
    touch()
  }

  function updateClip(id: ID, patch: Partial<TimelineClip>) {
    if (!current.value) return
    const idx = current.value.timeline.findIndex((c) => c.id === id)
    if (idx === -1) return
    current.value.timeline[idx] = { ...current.value.timeline[idx], ...patch }
    touch()
  }

  function addClip(clip: TimelineClip) {
    if (!current.value) return
    current.value.timeline.push(clip)
    touch()
  }

  function removeClip(id: ID) {
    if (!current.value) return
    current.value.timeline = current.value.timeline.filter((c) => c.id !== id)
    touch()
  }

  function setSettings(patch: Partial<ProjectSettings>) {
    if (!current.value) return
    current.value.settings = { ...current.value.settings, ...patch }
    touch()
  }

  function setCaptionSrt(srt: string) {
    if (!current.value) return
    current.value.captionSrt = srt
    touch()
  }

  function setBgm(assetId: string | undefined, prompt?: string) {
    if (!current.value) return
    current.value.bgmAssetId = assetId
    if (!assetId) current.value.bgmClip = undefined
    if (prompt !== undefined) current.value.bgmPrompt = prompt
    touch()
  }

  function setFinalVideo(assetId: string | undefined) {
    if (!current.value) return
    const target = { type: 'final' as const, id: current.value.id }
    ensureResourceHistory(current.value, target)
    current.value.finalVideoAssetId = assetId
    assignResourceOutputs(current.value, target, resourceOutputs(current.value, target))
    touch()
  }

  /** 切换人声方案保留已有视频；TTS在导出时替换音轨，后续生成按新方案执行。 */
  function setShotAudioMode(id: ID, audioMode: ShotAudioMode) {
    if (!current.value) return
    const idx = current.value.shots.findIndex((s) => s.id === id)
    if (idx < 0) return
    const shot = current.value.shots[idx]
    if (shot.audioMode === audioMode) return
    const keepTts = audioMode === 'tts'
    current.value.shots[idx] = {
      ...shot,
      audioMode,
      videoTaskId: undefined,
      audioHistoryIds: keepTts
        ? shot.audioHistoryIds
        : pushHistory(shot.audioAssetId, '', shot.audioHistoryIds).filter(Boolean),
      audioAssetId: keepTts ? shot.audioAssetId : undefined,
      status: shot.videoAssetId ? 'video-generated' : shot.imageAssetId ? 'image-generated' : 'draft'
    }
    touch()
  }

  /** 局部修改时只失效受影响的下游产物；旧素材仍留在历史和资源库中。 */
  function invalidateShotAssets(shotId: ID, from: 'image' | 'video' | 'audio') {
    if (!current.value) return
    const idx = current.value.shots.findIndex((s) => s.id === shotId)
    if (idx < 0) return
    const shot = current.value.shots[idx]
    // Draft edits invalidate resumable tasks, not the already adopted media.
    current.value.shots[idx] = { ...shot, videoTaskId: from === 'audio' ? shot.videoTaskId : undefined }
    touch()
  }

  function setAgentState(state: AgentWorkspaceState) {
    if (!current.value) return
    current.value.agentState = syncProductionPlan({...current.value,agentState:state})
    touch()
  }

  function patchAgentState(patch: Partial<AgentWorkspaceState>) {
    if (!current.value) return
    const currentState: AgentWorkspaceState = current.value.agentState ?? {
      autonomy: 'gated',
      messages: [],
      tasks: [],
      callBudget: 24
    }
    const state = { ...currentState, ...patch }
    current.value.agentState = syncProductionPlan({...current.value,agentState:state})
    touch()
  }

  function patchCanvasNode(
    id: string,
    data: Partial<NonNullable<Project['canvas']>['nodes'][number]['data']>
  ) {
    const node = current.value?.canvas?.nodes.find((n) => n.id === id)
    if (!node) return
    const target = current.value && nodeResourceTarget(current.value, node)
    if (current.value && target && Object.hasOwn(data, 'outputAssetId')) ensureResourceHistory(current.value, target)
    node.data = { ...node.data, ...data }
    if (current.value && target && Object.hasOwn(data, 'outputAssetId')) assignResourceOutputs(current.value, target, resourceOutputs(current.value, target))
    touch()
  }

  function setBgmClip(clip: Project['bgmClip']) {
    if (!current.value) return
    current.value.bgmClip = clip
    current.value.bgmAssetId = clip?.assetId
    touch()
  }

  function setTextOverlays(items: NonNullable<Project['textOverlays']>) {
    if (!current.value) return
    current.value.textOverlays = items
    touch()
  }

  /** 自由生成节点的 prompt 单一写入口；修改后禁止复用旧任务或旧输出。 */
  function setCanvasNodePrompt(id: string, prompt: string) {
    const node = current.value?.canvas?.nodes.find((n) => n.id === id)
    if (!node || (node.data.prompt ?? '') === prompt) return
    node.data = {
      ...node.data,
      prompt,
      videoTaskId: undefined
    }
    node.status = 'idle'
    node.error = undefined
    touch()
  }

  function removeCanvasNodeRef(nodeId: string, assetId: ID) {
    const p = current.value
    if (!p) return
    removeCanvasNodeReference(p, nodeId, assetId)
    touch()
  }

  /** 把已有素材绑到画布节点成片，跳过生成。公共库素材请先 adopt 进项目。 */
  function assignCanvasNodeAsset(nodeId: string, assetId: ID) {
    const p = current.value, node = p?.canvas?.nodes.find(n => n.id === nodeId)
    const target = p && node && nodeResourceTarget(p, node)
    if (!p || !target) return
    if (target.type === 'shotFrames') throw new Error('请分别选择首尾帧，再成组采用')
    assignResourceOutputs(p, target, { output: assetId })
    touch()
  }

  function addCanvasNode(node: NonNullable<Project['canvas']>['nodes'][number]) {
    if (!current.value) return
    if (!current.value.canvas) current.value.canvas = emptyCanvas()
    current.value.canvas.nodes = [...current.value.canvas.nodes, node]
    touch()
  }

  function duplicateCanvasNode(id: string): string | null {
    const p = current.value
    const canvas = p?.canvas
    if (!p || !canvas) return null
    const idx = canvas.nodes.findIndex((n) => n.id === id)
    if (idx < 0) return null
    const src = canvas.nodes[idx]
    if (src.type !== 'imageGen' && src.type !== 'videoGen' && src.type !== 'audioGen') return null
    const type = src.type
    const count = canvas.nodes.filter((n) => n.type === type).length + 1
    const copy: CanvasNode = {
      id: `${type}_${Date.now().toString(36)}`,
      type,
      position: {
        x: src.position.x + 280,
        y: src.position.y
      },
      data: {
        label: `${type === 'imageGen' ? '图片' : type === 'audioGen' ? '音频' : '视频'} ${count}`,
        prompt: src.data.prompt || '',
        referenceAssetIds: [...(src.data.referenceAssetIds ?? [])],
        referencePurposes: src.data.referencePurposes && { ...src.data.referencePurposes },
        referenceSourceNodeIds: [...(src.data.referenceSourceNodeIds ?? [])],
        referenceImageOrder: src.data.referenceImageOrder ? [...src.data.referenceImageOrder] : undefined,
        duration: src.data.duration ?? 8,
        aspectRatio: src.data.aspectRatio ?? p.settings.aspectRatio,
        imageProfileId: src.data.imageProfileId,
        imageModel: src.data.imageModel,
        imageQuality: src.data.imageQuality,
        imageCount: src.data.imageCount,
        generationSeed: src.data.generationSeed,
        imageResolution: src.data.imageResolution,
        imageWidth: src.data.imageWidth,
        imageHeight: src.data.imageHeight,
        ...(type === 'audioGen' ? {
          ttsModel: src.data.ttsModel,
          referenceAudioAssetId: src.data.referenceAudioAssetId,
          clonedVoiceId: src.data.clonedVoiceId,
          clonedVoiceModel: src.data.clonedVoiceModel
        } : {}),
        ...(type === 'videoGen'
          ? {
              videoModel: normalizeVideoGenModel(src.data.videoModel),
              videoGenerationMode: src.data.videoGenerationMode,
              videoCount: src.data.videoCount,
              h3GenMode: normalizeH3GenMode(src.data.h3GenMode),
              firstFrameAssetId: src.data.firstFrameAssetId,
              lastFrameAssetId: src.data.lastFrameAssetId,
              videoResolution: src.data.videoResolution,
              videoAudioEnabled: src.data.videoAudioEnabled,
              referenceAudioAssetId: src.data.referenceAudioAssetId,
              referenceAudioAssetIds: src.data.referenceAudioAssetIds ? [...src.data.referenceAudioAssetIds] : undefined,
              videoReferenceOrder: src.data.videoReferenceOrder ? [...src.data.videoReferenceOrder] : undefined,
              videoProfileId: src.data.videoProfileId
            }
          : {})
      },
      status: 'idle',
      parentGroupId: src.parentGroupId
    }
    const nodes = [...canvas.nodes]
    nodes.splice(idx + 1, 0, copy)
    canvas.nodes = nodes
    touch()
    return copy.id
  }

  /** Delete the visual edge and release its upstream reference binding together. */
  function removeCanvasEdges(ids: string[]) {
    const canvas = current.value?.canvas
    if (!canvas) return
    const drop = new Set(ids)
    const removed = canvas.edges.filter((edge) => drop.has(edge.id))
    if (!removed.length) return
    canvas.edges = canvas.edges.filter((edge) => !drop.has(edge.id))
    for (const edge of removed) {
      if (canvas.edges.some((other) => other.source === edge.source && other.target === edge.target)) continue
      const target = canvas.nodes.find((node) => node.id === edge.target)
      const source = canvas.nodes.find(node => node.id === edge.source)
      const consumer = current.value && target && nodeResourceTarget(current.value, target)
      const owner = current.value && source && nodeResourceTarget(current.value, source)
      if (current.value && consumer && owner) {
        const pins = current.value.resourcePins?.[resourceKey(consumer)]
        if (pins) { delete pins[resourcePinKey(resourceKey(owner), 'output')]; delete pins[resourcePinKey(resourceKey(owner), 'first')]; delete pins[resourcePinKey(resourceKey(owner), 'last')] }
      }
      if (target && (target.type === 'imageGen' || target.type === 'videoGen')) {
        target.data.referenceSourceNodeIds = (target.data.referenceSourceNodeIds ?? []).filter((id) => id !== edge.source)
      }
    }
    touch()
  }

  function removeCanvasNode(id: string) {
    const canvas = current.value?.canvas
    if (!canvas) return
    const removed = canvas.nodes.find(n => n.id === id)
    const target = current.value && removed && nodeResourceTarget(current.value, removed)
    if (current.value && target) ensureResourceHistory(current.value, target)
    removeCanvasEdges(canvas.edges.filter(edge => edge.source === id || edge.target === id).map(edge => edge.id))
    canvas.nodes = canvas.nodes.filter(node => node.id !== id)
    touch()
  }

  function setAssetOrganization(value: NonNullable<Project['assetOrganization']>) {
    if (!current.value) return
    current.value.assetOrganization = value
    touch()
  }

  function setCanvasViewport(viewport: CanvasViewport) {
    if (!current.value?.canvas) return
    current.value.canvas.viewport = viewport
    touch(false)
  }

  function setCanvas(canvas: CanvasGraph) {
    if (!current.value) return
    current.value.canvas = canvas
    touch()
  }

  function syncCanvasFromProject() {
    if (!current.value) return
    current.value.canvas = rebuildCanvasGraph(current.value, true)
    touch()
  }

  function setAspectRatio(ar: AspectRatio) {
    if (!current.value) return
    const { width, height } = aspectToSize(ar)
    current.value.settings.aspectRatio = ar
    current.value.settings.width = width
    current.value.settings.height = height
    if (current.value.script) current.value.script.aspectRatio = ar
    current.value.canvas = rebuildCanvasGraph(current.value, true)
    touch()
  }

  function setPlayApproved(ok: boolean) {
    if (!current.value) return
    current.value.playApproved = ok
    touch()
  }

  function touch(contentChanged = true) {
    if (!current.value) return
    current.value.updatedAt = Date.now()
    editVersion++
    dirty.value = true
    editRevision.value = editVersion
    if (contentChanged) historyRevision.value = ++contentVersion
  }

  /** 自动保存（watch） */
  let stopWatch: (() => void) | null = null
  let saveTimer: ReturnType<typeof setTimeout> | null = null
  function startAutoSave() {
    if (stopWatch) return
    stopWatch = watch(
      [editRevision, current],
      () => {
        if (!current.value || !dirty.value) return
        if (saveTimer) clearTimeout(saveTimer)
        saveTimer = setTimeout(() => {
          saveTimer = null
          if (dirty.value) flushForUpdate().catch((e) => console.warn('[project] autosave failed', e))
        }, 200)
      },
    )
  }

  function stopAutoSave() {
    stopWatch?.()
    stopWatch = null
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
  }

  /** 主动保存（串行，避免并行生成互相覆盖） */
  let saveChain: Promise<void> = Promise.resolve()
  function enqueueSave(operation: () => Promise<void>) {
    const next = saveChain.then(operation, operation)
    saveChain = next.catch(() => undefined)
    return next
  }

  async function persist(p: Project) {
    const version = editVersion
    await saveProject(p)
    if (current.value === p) {
      lastSavedAt.value = Date.now()
      if (editVersion === version) dirty.value = false
    }
    updateSavedProject(p)
  }

  async function save() {
    return enqueueSave(async () => {
      if (current.value) await persist(current.value)
    })
  }

  /** Flush queued writes without overwriting a newer revision from another idle tab. */
  let flushPromise: Promise<void> | undefined
  function flushForUpdate(): Promise<void> {
    if (flushPromise) return flushPromise
    flushPromise = (async () => {
      const target = current.value
      do {
        await nextTick()
        if (saveTimer) { clearTimeout(saveTimer); saveTimer = null }
        await saveChain
        if (current.value !== target || !dirty.value) break
        await save()
      } while (current.value === target && dirty.value)
      await saveChain
    })().finally(() => { flushPromise = undefined })
    return flushPromise
  }

  function editPromptHistory(p: Project, nodeId: string, edit: (history: NodePromptHistory) => void) {
    const previous = p.promptHistories
    const old = previous && Object.hasOwn(previous, nodeId) ? previous[nodeId] : undefined
    const history = old && Array.isArray(old.versions) && Array.isArray(old.events)
      ? old : { versions: [], events: [] }
    if (history !== previous?.[nodeId]) p.promptHistories = { ...previous, [nodeId]: history }
    edit(history)
    if (current.value === p) touch()
    else p.updatedAt = Date.now()
  }

  function savePromptHistory(projectId: string, nodeId: string, edit: (history: NodePromptHistory) => void) {
    return enqueueSave(async () => {
      const p = current.value?.id === projectId ? current.value : await loadProjectSnapshot(projectId)
      if (!p) return
      const latest = current.value?.id === projectId ? current.value : p
      editPromptHistory(latest, nodeId, edit)
      try { await persist(latest) }
      finally { setActiveProjectDir(current.value?.folderPath || null) }
    })
  }

  /** Serialize resource mutations against the latest project, including late/background results. */
  function mutateResourceProject(projectId: string, edit: (project: Project) => void | Promise<void>) {
    return enqueueSave(async () => {
      const p = current.value?.id === projectId ? current.value : await loadProjectSnapshot(projectId)
      if (!p) throw new Error('项目已删除，无法保存结果版本')
      try {
        await edit(p)
        p.updatedAt = Date.now()
        await persist(p)
      } finally { setActiveProjectDir(current.value?.folderPath || null) }
    })
  }

  /** 删除项目 */
  async function remove(id: string) {
    await deleteProject(id)
    if (current.value?.id === id) {
      current.value = null
    }
    await refreshList()
  }

  return {
    current,
    allProjects,
    dirty,
    lastSavedAt,
    hydrated,
    isLoaded,
    shotCount,
    totalDuration,
    refreshList,
    ensureListLoaded,
    ensureLoaded,
    load,
    create,
    createNamed,
    createInWorkspaceFolder,
    openFromFolder,
    setScript,
    setChapters,
    setSelectedChapterIds,
    setProductionChapterIds,
    setShots,
    setSubjects,
    updateSubject,
    setProps,
    updateProp,
    setScenes,
    updateScene,
    updateShot,
    setShotVideoPrompt,
    setShotAudioMode,
    assignShotBoard,
    assignShotImage,
    assignShotVideo,
    assignShotAudio,
    invalidateShotAssets,
    setTimeline,
    updateClip,
    addClip,
    removeClip,
    setSettings,
    setCaptionSrt,
    setBgm,
    setBgmClip,
    setTextOverlays,
    setFinalVideo,
    setAgentState,
    patchAgentState,
    setAssetOrganization,
    setCanvas,
    setCanvasViewport,
    patchCanvasNode,
    setCanvasNodePrompt,
    editPromptHistory,
    savePromptHistory,
    mutateResourceProject,
    removeCanvasNodeRef,
    assignCanvasNodeAsset,
    addCanvasNode,
    duplicateCanvasNode,
    removeCanvasNode,
    removeCanvasEdges,
    syncCanvasFromProject,
    setAspectRatio,
    setPlayApproved,
    save,
    flushForUpdate,
    markDirty: touch,
    historyRevision,
    remove,
    startAutoSave,
    stopAutoSave,
    rememberCurrent
  }
})
