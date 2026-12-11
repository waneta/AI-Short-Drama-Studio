<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useAssetsStore, useProjectStore, useToastStore } from '@/stores'
import type { AspectRatio, CanvasNode } from '@/types'
import {
  defaultEnvironment, isPerformer, models, newCamera, newObject, newStage, newTimeline, poseJoints,
  type ActorPose, type ModelKind, type Placement, type PoseJoint, type PrevisStage, type StageCamera,
  type StageObject, type StageTrack, type StageView, type Vector
} from '@/types/previs'
import { frameNode, outputFor, roleNames } from '@/services/canvas/previs'
import { nextFreeformPosition } from '@/services/canvas/layout'
import DirectorChat from './DirectorChat.vue'
import StageTimeline from './StageTimeline.vue'
import { jointAngles, posePresets, sampleCamera, sampleObject } from './stageMotion'
import { createStageRenderer, type TransformMode } from './stageRenderer.mjs'
import { recordStage } from './stageVideo'

const props = defineProps<{ node: CanvasNode }>()
const emit = defineEmits<{ close: [outputId?: string] }>()
const store = useProjectStore(), assets = useAssetsStore(), toast = useToastStore()
const projectId = store.current!.id
const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value))
const stage = ref(copy(props.node.data.previsStage || newStage(store.current!.settings.aspectRatio)))
stage.value.environment = { ...defaultEnvironment, ...stage.value.environment }
const environment = computed(() => stage.value.environment!)
const camera = computed(() => stage.value.cameras.find((c) => c.id === stage.value.activeId) || stage.value.cameras[0])
const selected = ref(stage.value.objects[0]?.id || '')
const object = computed(() => stage.value.objects.find((o) => o.id === selected.value))
const kind = ref<ModelKind>('block')
const overview = ref(true)
const canvas = ref<HTMLCanvasElement>()
const viewport = ref<HTMLDivElement>()
const dialog = ref<HTMLDialogElement>()
const panel = ref<'properties' | 'pose' | 'screenshots' | 'chat'>('chat')
const catalog = ref<'scene' | 'models' | 'frame'>('scene')
const targetKind = ref<'object' | 'camera'>(selected.value ? 'object' : 'camera')
const query = ref('')
const matches = (name: string) => name.toLowerCase().includes(query.value.trim().toLowerCase())
const visibleObjects = computed(() => stage.value.objects.filter((o) => matches(o.name)))
const visibleCameras = computed(() => stage.value.cameras.filter((c) => matches(c.name)))
const ready = ref(false), busy = ref(false), error = ref('')
const transformMode = ref<TransformMode>('translate')
const transforms = [
  { mode: 'translate', name: '移动', shortcut: 'V' },
  { mode: 'rotate', name: '旋转', shortcut: 'R' },
  { mode: 'scale', name: '缩放', shortcut: 'F' }
] as const
const ratioChoices: AspectRatio[] = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16', '3:2', '2:3', '1:2', '2:1', '5:4', '4:5', '9:21']
const frameTiles = ['自适应', ...ratioChoices.slice(0, 6)] as const
const ratioValue = (ratio: string) => {
  const [width, height] = ratio.split(':').map(Number)
  return width / height
}
const chosenRatio = computed(() => camera.value.autoFrame ? '自适应' : camera.value.ratio)
const viewportRatio = ref(16 / 9)
const ratioNumber = computed(() => camera.value.autoFrame ? viewportRatio.value : ratioValue(camera.value.ratio))
const output = computed(() => store.current && outputFor(store.current, props.node.id, camera.value))
const timelineOpen = ref(false), time = ref(0), playing = ref(false)
const recording = ref<number>()
const objectDrafts = ref<Record<string, Placement>>({})
const cameraDrafts = ref<Record<string, StageView>>({})
const timeline = computed(() => stage.value.timeline ?? newTimeline())
const tracks = computed(() => timeline.value.tracks.flatMap((track) => {
  const target = (track.kind === 'object' ? stage.value.objects : stage.value.cameras).find((item) => item.id === track.targetId)
  return target ? [{ track, name: target.name }] : []
}))
const activeTarget = computed(() => targetKind.value === 'object' ? object.value?.id || '' : camera.value.id)
const canKey = computed(() => !!activeTarget.value)
const draftPending = computed(() => !!(objectDrafts.value[activeTarget.value] || cameraDrafts.value[activeTarget.value]))
const captureUrls = ref<Record<string, string>>({})
const visibleCaptures = computed(() => [...(stage.value.captures || [])].reverse())
const activeCapture = ref('')
const selectedCapture = computed(() => visibleCaptures.value.find((item) => item.assetId === activeCapture.value))
let renderer: ReturnType<typeof createStageRenderer> | undefined
let timer: ReturnType<typeof setTimeout> | undefined
let viewportObserver: ResizeObserver | undefined
let playFrame = 0

function selectObject(id: string) {
  selected.value = id
  targetKind.value = 'object'
  if (id && (panel.value !== 'pose' || object.value?.kind !== 'actor')) panel.value = 'properties'
}
function replaceStage(next: PrevisStage) {
  const valid = new Set(next.objects.map((item) => item.id))
  next.timeline = next.timeline && {
    ...next.timeline, tracks: next.timeline.tracks.filter((track) => track.kind === 'camera' || valid.has(track.targetId))
  }
  stage.value = next
  if (!valid.has(selected.value)) selectObject(next.objects[0]?.id || '')
  save()
}
function save() {
  clearTimeout(timer)
  if (store.current?.id === projectId) store.patchCanvasNode(props.node.id, { previsStage: copy(stage.value) })
}
watch(stage, () => {
  clearTimeout(timer)
  timer = setTimeout(save, 240)
}, { deep: true })

function basePlacement(item: StageObject, inOverview: boolean, shot: StageCamera): Placement {
  return {
    position: item.position, size: item.size, pitch: item.pitch, yaw: item.yaw, roll: item.roll, actorPose: item.actorPose,
    ...(!inOverview ? shot.poses[item.id] : undefined)
  }
}
function objectTrack(id: string, source = timeline.value) {
  return source.tracks.find((track) => track.kind === 'object' && track.targetId === id) as Extract<StageTrack, { kind: 'object' }> | undefined
}
function cameraTrack(id: string, source = timeline.value) {
  return source.tracks.find((track) => track.kind === 'camera' && track.targetId === id) as Extract<StageTrack, { kind: 'camera' }> | undefined
}
function frameAt(at: number, inOverview: boolean, shot: StageCamera, motion: boolean, drafts: boolean) {
  const poses: StageCamera['poses'] = {}
  const objects = stage.value.objects.map((item) => {
    const track = motion ? objectTrack(item.id) : undefined
    const animated = (drafts && objectDrafts.value[item.id]) || (track && sampleObject(track, at))
    const placement = animated || basePlacement(item, inOverview, shot)
    if (!inOverview) poses[item.id] = placement
    return { ...item, ...placement, size: placement.size ?? item.size }
  })
  const track = motion ? cameraTrack(shot.id) : undefined
  const animatedView = (drafts && cameraDrafts.value[shot.id]) || (track && sampleCamera(track, at))
  return { objects, camera: { ...shot, poses, view: animatedView || shot.view } }
}
const preview = computed(() => frameAt(time.value, overview.value, camera.value, timelineOpen.value, timelineOpen.value))
const currentView = computed(() => overview.value ? stage.value.overview : preview.value.camera.view)
const pose = computed(() => object.value && preview.value.objects.find((item) => item.id === object.value!.id))
const showPoseGuides = computed(() => panel.value === 'pose' && object.value?.kind === 'actor')
function writePlacement(id: string, change: Partial<Placement>) {
  const item = stage.value.objects.find((entry) => entry.id === id)
  if (!item || playing.value || recording.value !== undefined) return
  targetKind.value = 'object'
  const base = basePlacement(item, overview.value, camera.value)
  const track = timelineOpen.value ? objectTrack(id) : undefined
  if (track) {
    const sampled = objectDrafts.value[id] ?? sampleObject(track, time.value) ?? base
    objectDrafts.value[id] = { ...sampled, ...change }
  } else if (!overview.value && isPerformer(item.kind)) {
    camera.value.poses[item.id] = { ...(camera.value.poses[item.id] || { position: copy(item.position), yaw: item.yaw }), ...change }
  } else Object.assign(item, change)
}
function changeView(next: StageView) {
  if (playing.value || recording.value !== undefined) return
  if (overview.value) stage.value.overview = next
  else {
    if (timelineOpen.value && cameraTrack(camera.value.id)) cameraDrafts.value[camera.value.id] = next
    else camera.value.view = next
  }
}
function redraw() {
  if (!renderer) return
  renderer.setView(currentView.value, false)
  renderer.update(preview.value.objects, preview.value.camera, selected.value, overview.value, {
    editable: !playing.value && !busy.value, poseGuides: showPoseGuides.value
  })
}
watch(environment, (value) => renderer?.setEnvironment(value), { deep: true })
watch([preview, currentView, selected, overview, showPoseGuides, playing, busy], redraw, { deep: true })
watch([playing, busy], () => renderer?.setNavigationEnabled(!playing.value && !busy.value))
watch(transformMode, (mode) => renderer?.setTransformMode(mode))
watch(visibleCaptures, async (entries, _, onCleanup) => {
  let active = true
  onCleanup(() => { active = false })
  const urls = await Promise.all(entries.map(async (entry) =>
    [entry.assetId, await assets.getUrl(entry.assetId).catch(() => undefined)] as const))
  if (active) captureUrls.value = Object.fromEntries(urls.filter((item): item is readonly [string, string] => !!item[1]))
}, { immediate: true })

onMounted(() => {
  dialog.value?.showModal()
  try {
    renderer = createStageRenderer(canvas.value!, changeView, selectObject, writePlacement)
    renderer.setEnvironment(environment.value)
    viewportObserver = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      if (width > 0 && height > 0) viewportRatio.value = width / height
    })
    viewportObserver.observe(viewport.value!)
    redraw()
    ready.value = true
  } catch {
    error.value = '三维视窗无法启动，请启用浏览器硬件加速后重新打开导演台。'
  }
})
onBeforeUnmount(() => {
  cancelAnimationFrame(playFrame)
  viewportObserver?.disconnect()
  save()
  renderer?.dispose()
})

function handleKeys(event: KeyboardEvent) {
  if (busy.value || event.repeat || event.ctrlKey || event.metaKey || event.altKey ||
      (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable]'))) return
  const mode = transforms.find((item) => item.shortcut.toLowerCase() === event.key.toLowerCase())
  if (mode) {
    event.preventDefault()
    panel.value = 'properties'
    transformMode.value = mode.mode
  }
}
function addObject(model = kind.value) {
  let suffix = 1
  while (stage.value.objects.some((entry) => entry.name === models[model] + ' ' + suffix)) suffix++
  const item = newObject(model, models[model] + ' ' + suffix)
  if (catalog.value === 'models' && stage.value.objects.length) {
    const [x, , z] = currentView.value.target
    let offset = 0
    const fits = () => !stage.value.objects.some((entry) => Math.hypot(entry.position[0] - x - offset, entry.position[2] - z) < 0.85)
    while (!fits()) offset += 1
    item.position = [x + offset, 0, z]
  }
  stage.value.objects.push(item)
  selectObject(item.id)
  overview.value = true
}
function removeObject() {
  const id = selected.value
  stage.value.objects = stage.value.objects.filter((o) => o.id !== id)
  for (const c of stage.value.cameras) delete c.poses[id]
  dropTrack(id)
  selectObject(stage.value.objects[0]?.id || '')
}
function addCamera() {
  const item = newCamera(camera.value.ratio)
  item.name = '机位 ' + (stage.value.cameras.length + 1)
  item.view = copy(currentView.value)
  item.role = camera.value.role
  item.entityId = camera.value.entityId
  item.autoFrame = camera.value.autoFrame
  item.poses = copy(camera.value.poses)
  stage.value.cameras.push(item)
  chooseCamera(item.id)
}
function chooseCamera(id: string) {
  targetKind.value = 'camera'
  panel.value = 'properties'
  stage.value.activeId = id
  overview.value = false
}
function topView() {
  const v = stage.value.overview
  const [x, y, z] = v.target
  const distance = Math.max(6, Math.hypot(v.eye[0] - x, v.eye[1] - y, v.eye[2] - z))
  stage.value.overview = { ...v, eye: [x, y + distance, z + 0.01] }
}
function takeView() {
  const next = copy(stage.value.overview)
  chooseCamera(camera.value.id)
  changeView(next)
}
function setRole(role: StageCamera['role']) {
  if ((camera.value.role === 'scene') !== (role === 'scene')) camera.value.entityId = ''
  camera.value.role = role
}
function setRatio(value: string) {
  camera.value.autoFrame = value === '自适应'
  if (!camera.value.autoFrame) camera.value.ratio = value as AspectRatio
}
function setPlacement(event: Event, field: 'position' | 'size' | 'pitch' | 'yaw' | 'roll', index = 0) {
  const value = (event.target as HTMLInputElement).valueAsNumber
  if (!pose.value || !Number.isFinite(value)) return
  if (field === 'position' || field === 'size') {
    const next = [...pose.value[field]] as Vector
    next[index] = field === 'size' ? Math.max(0.02, value) : value
    writePlacement(selected.value, { [field]: next })
  } else writePlacement(selected.value, { [field]: value })
}
function setUniform(event: Event) {
  const value = (event.target as HTMLInputElement).valueAsNumber
  if (!pose.value || !Number.isFinite(value)) return
  const size = pose.value.size
  const ratio = Math.max(0.02, value) / size[1]
  writePlacement(selected.value, { size: size.map((axis) => Math.max(0.02, axis * ratio)) as Vector })
}
function setJoint(joint: PoseJoint, axis: number, event: Event) {
  const value = (event.target as HTMLInputElement).valueAsNumber
  if (!Number.isFinite(value) || !pose.value) return
  const angles = [...jointAngles(pose.value.actorPose, joint)] as Vector
  angles[axis] = Math.max(-180, Math.min(180, value))
  setActorPose({ ...pose.value.actorPose, [joint]: angles })
}
function setActorPose(angles: ActorPose) {
  writePlacement(selected.value, { actorPose: copy(angles) })
}
function setCameraNumber(event: Event, field: keyof StageView, index = 0) {
  const value = (event.target as HTMLInputElement).valueAsNumber
  if (!Number.isFinite(value)) return
  if (!overview.value) targetKind.value = 'camera'
  if (field === 'fov') changeView({ ...currentView.value, fov: value })
  else {
    const next = [...currentView.value[field]] as Vector
    next[index] = value
    const view = { ...currentView.value, [field]: next }
    if (view.eye.some((position, axis) => position !== view.target[axis])) changeView(view)
  }
}

function editTimeline() {
  if (!stage.value.timeline) stage.value.timeline = newTimeline()
  return stage.value.timeline
}
function pause() {
  playing.value = false
  cancelAnimationFrame(playFrame)
}
function toggleTimeline() {
  if (timelineOpen.value) {
    pause()
    seek(0)
  }
  timelineOpen.value = !timelineOpen.value
  if (timelineOpen.value) editTimeline()
}
function seek(value: number, exact = false) {
  if (!Number.isFinite(value)) return
  pause()
  const at = exact ? value : Math.round(value * timeline.value.fps) / timeline.value.fps
  const next = Math.max(0, Math.min(timeline.value.duration, at))
  if (next !== time.value) {
    objectDrafts.value = {}
    cameraDrafts.value = {}
    time.value = next
  }
}
function play() {
  if (playing.value) return pause()
  seek(time.value < timeline.value.duration ? time.value : 0, true)
  objectDrafts.value = {}
  cameraDrafts.value = {}
  playing.value = true
  const start = performance.now() - time.value * 1000
  function tick(now: number) {
    const { duration, fps, loop } = timeline.value
    const elapsed = Math.max(0, (now - start) / 1000)
    if (!loop && elapsed >= duration) {
      time.value = duration
      pause()
      return
    }
    time.value = Math.floor((loop ? elapsed % duration : elapsed) * fps) / fps
    playFrame = requestAnimationFrame(tick)
  }
  playFrame = requestAnimationFrame(tick)
}
function setDuration(value: number) {
  if (!Number.isFinite(value)) return
  const last = Math.max(1, ...timeline.value.tracks.map((track) => track.keys.at(-1)?.time || 0))
  editTimeline().duration = Math.max(Math.ceil(last), Math.min(120, Math.round(value)))
  seek(Math.min(time.value, timeline.value.duration))
}
function storeKey<T>(keys: { time: number; value: T }[], value: T) {
  const at = time.value
  const index = keys.findIndex((key) => Math.abs(key.time - at) < 0.00001)
  const key = { time: at, value: copy(value) }
  if (index === -1) keys.push(key)
  else keys[index] = key
  keys.sort((a, b) => a.time - b.time)
}
function addKey() {
  if (playing.value || !canKey.value) return
  const data = editTimeline()
  if (targetKind.value === 'object' && object.value && pose.value) {
    const target = object.value.id
    const value = basePlacement(pose.value, true, camera.value)
    if (object.value.kind === 'actor') value.actorPose ??= {}
    const track = objectTrack(target, data)
    if (track) storeKey(track.keys, value)
    else data.tracks.push({ kind: 'object', targetId: target, keys: [{ time: time.value, value: copy(value) }] })
    delete objectDrafts.value[target]
  } else if (targetKind.value === 'camera') {
    const target = camera.value.id
    const value = preview.value.camera.view
    const track = cameraTrack(target, data)
    if (track) storeKey(track.keys, value)
    else data.tracks.push({ kind: 'camera', targetId: target, keys: [{ time: time.value, value: copy(value) }] })
    delete cameraDrafts.value[target]
  }
}
function dropTrack(id = activeTarget.value) {
  if (stage.value.timeline) stage.value.timeline.tracks = stage.value.timeline.tracks.filter((track) => track.targetId !== id)
  delete cameraDrafts.value[id]
  delete objectDrafts.value[id]
}
function removeKey() {
  const track = timeline.value.tracks.find((item) => item.targetId === activeTarget.value)
  if (!track) return
  const index = track.keys.findIndex((key) => Math.abs(key.time - time.value) < 0.00001)
  if (index === -1) return
  track.keys.splice(index, 1)
  if (!track.keys.length) dropTrack()
}
function chooseTrack(track: StageTrack, at?: number) {
  if (track.kind === 'camera') chooseCamera(track.targetId)
  else selectObject(track.targetId)
  if (at !== undefined) seek(at, true)
}

function captureView() {
  const engine = renderer
  if (!engine || !canvas.value) return undefined
  // An annotation uses the displayed frame and strips transform and pose overlays.
  engine.update(preview.value.objects, preview.value.camera, '', overview.value, { guides: false })
  try {
    return canvas.value.toDataURL('image/png')
  } finally {
    redraw()
  }
}
async function takeScreenshot() {
  if (!renderer || busy.value) return
  pause()
  busy.value = true
  error.value = ''
  try {
    const shot = preview.value.camera
    const target = overview.value ? undefined : shot
    const name = (target?.name || '导演视角') + '-截图-' + ((stage.value.captures?.length || 0) + 1) + '.png'
    renderer.update(preview.value.objects, shot, '', overview.value, { guides: false })
    const pending = renderer.capture(currentView.value, ratioNumber.value)
    redraw()
    const asset = await assets.add(await pending, 'image', 'extracted', { projectId, filename: name })
    if (store.current?.id !== projectId) return
    const entries = stage.value.captures ??= []
    entries.push({ assetId: asset.id, name, cameraId: target?.id })
    activeCapture.value = asset.id
    panel.value = 'screenshots'
    save()
    await store.save()
    toast.success('截图已保存到项目素材')
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}
function imageRatio() {
  if (!camera.value.autoFrame) return camera.value.ratio
  return ratioChoices.reduce((best, item) =>
    Math.abs(Math.log(ratioValue(item) / ratioNumber.value)) < Math.abs(Math.log(ratioValue(best) / ratioNumber.value)) ? item : best)
}
async function send() {
  if (!renderer || busy.value || !store.current) return
  pause()
  const c = copy(camera.value), engine = renderer
  c.ratio = imageRatio()
  busy.value = true
  error.value = ''
  try {
    const frame = frameAt(time.value, false, c, timelineOpen.value, timelineOpen.value)
    engine.update(frame.objects, frame.camera, '', false, { guides: false, hidePerformers: c.role === 'scene' })
    const pending = engine.capture(frame.camera.view, ratioValue(c.ratio))
    redraw()
    const existing = outputFor(store.current, props.node.id, c)
    if (existing?.status === 'running') throw Error('这个图片节点正在生成，请在完成后更新草图')
    const asset = await assets.add(await pending, 'image', 'extracted', {
      projectId, filename: c.name + '-' + roleNames[c.role] + '.png'
    })
    const project = store.current, director = project?.canvas?.nodes.find((n) => n.id === props.node.id)
    if (project?.id !== projectId || !director) throw Error('导演台已关闭或项目已切换')
    if (outputFor(project, director.id, c)?.status === 'running') throw Error('这个图片节点正在生成，请在完成后更新草图')
    const node = frameNode(project, director, c, asset.id)
    if (outputFor(project, director.id, c)) store.patchCanvasNode(node.id, node.data)
    else store.addCanvasNode(node)
    save()
    await store.save()
    toast.success('草图已送到「' + node.data.label + '」')
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}
async function exportAnimation() {
  if (!ready.value || busy.value || !tracks.value.length) return
  pause()
  const shot = copy(camera.value), ratio = ratioNumber.value
  const nodeRatio = imageRatio()
  const { duration, fps } = timeline.value
  busy.value = true
  recording.value = 0
  error.value = ''
  try {
    const clip = await recordStage(copy(environment.value), (at) => frameAt(at, false, shot, true, false),
      ratio, duration, fps, (progress) => { recording.value = progress })
    const label = shot.name + ' · 白模动画'
    const asset = await assets.add(clip.blob, 'video', 'extracted', { projectId, filename: label + '.' + clip.extension })
    const project = store.current, director = project?.canvas?.nodes.find((n) => n.id === props.node.id)
    if (project?.id !== projectId || !director) throw Error('导演台已关闭或项目已切换')
    const outputId = crypto.randomUUID()
    store.addCanvasNode({
      id: outputId, type: 'videoGen', status: 'success',
      position: nextFreeformPosition(project.canvas?.nodes || [], { source: director }),
      data: { label, outputAssetId: asset.id, aspectRatio: nodeRatio, duration, prompt: '' }
    })
    save()
    await store.save()
    toast.success('白模动画已导出到画布')
    emit('close', outputId)
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    recording.value = undefined
    busy.value = false
  }
}
function adopt() {
  const c = camera.value, id = output.value?.data.outputAssetId
  if (!id || !c.entityId) return
  if (c.role === 'scene') store.updateScene(c.entityId, { plateAssetId: id })
  else store.updateShot(c.entityId, c.role === 'start' ? { firstFrameAssetId: id } : { lastFrameAssetId: id })
  toast.success('已采用为' + roleNames[c.role])
}
async function close(outputId?: string) {
  if (busy.value) return
  busy.value = true
  pause()
  try {
    save()
    await store.save()
    emit('close', outputId)
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}
const roleList = Object.keys(roleNames) as StageCamera['role'][]
</script>
<template>
  <dialog
    ref="dialog"
    class="studio"
    aria-label="3D 导演台"
    @cancel.prevent="close()"
    @keydown.stop="handleKeys"
    @keyup.stop
  >
    <header>
      <strong>3D 导演台</strong><span>{{ node.data.label }}</span
      ><button :disabled="busy" @click="close()">保存并返回画布</button>
    </header>
    <main :inert="recording !== undefined">
      <aside>
        <div class="catalog-tabs">
          <button :aria-pressed="catalog === 'scene'" @click="catalog = 'scene'">场景</button>
          <button :aria-pressed="catalog === 'models'" @click="catalog = 'models'">资源</button>
          <button :aria-pressed="catalog === 'frame'" @click="catalog = 'frame'">画幅</button>
        </div>
        <template v-if="catalog === 'scene'">
        <h3>场景目录</h3>
        <input
          v-model="query"
          type="search"
          class="search"
          aria-label="搜索物件或机位"
          placeholder="搜索物件或机位"
        />
        <h3>布景物件</h3>
        <div class="row">
          <select v-model="kind" aria-label="物件类型">
            <option v-for="(label, k) in models" :key="k" :value="k">{{ label }}</option></select
          ><button @click="addObject()">添加物件</button>
        </div>
        <button
          v-for="o in visibleObjects"
          :key="o.id"
          class="list"
          :aria-pressed="targetKind === 'object' && selected === o.id"
          @click="selectObject(o.id)"
        >
          <i :style="{ background: o.color }" />{{ o.name }}
        </button>
        <h3>机位</h3>
        <button
          v-for="c in visibleCameras"
          :key="c.id"
          class="list"
          :aria-pressed="targetKind === 'camera' && camera.id === c.id"
          @click="chooseCamera(c.id)"
        >
          {{ c.name }} <small>{{ roleNames[c.role] }}</small></button
        ><button @click="addCamera">＋ 从当前视角新增机位</button>
        </template>
        <template v-else-if="catalog === 'models'">
          <h3>内置模型</h3>
          <div class="asset-grid">
            <button v-for="(label, model) in models" :key="model" @click="addObject(model)">＋ {{ label }}</button>
          </div>
        </template>
        <template v-else>
          <h3>选择画幅比例</h3>
          <div class="asset-grid ratio-grid">
            <button v-for="ratio in frameTiles" :key="ratio" :aria-pressed="chosenRatio === ratio" @click="setRatio(ratio)">
              <i :style="{ aspectRatio: ratio === '自适应' ? 1.6 : ratioValue(ratio) }" />{{ ratio }}
            </button>
          </div>
        </template>
      </aside>
      <section class="monitor">
        <nav>
          <button :aria-pressed="overview" @click="overview = true">导演视角</button
          ><button :aria-pressed="!overview" @click="overview = false">机位视角</button
          ><button v-if="overview" @click="topView">俯视布景</button
          ><button v-if="overview" @click="takeView">用当前视角设置机位</button>
        </nav>
        <div ref="viewport" class="viewport">
          <canvas
            ref="canvas"
            aria-label="三维预演视窗"
            :style="
              camera.autoFrame
                ? { width: '100%', height: '100%' }
                : { width: `min(100cqw, ${ratioNumber * 100}cqh)`, aspectRatio: String(ratioNumber) }
            "
          />
        </div>
        <footer>
          <div class="view-tools" role="group" aria-label="视窗工具">
            <button v-for="tool in transforms" :key="tool.mode" :aria-pressed="transformMode === tool.mode"
              :title="tool.name + ' (' + tool.shortcut + ')' + (tool.mode === 'translate' ? ' · Shift 拖动物件可沿地面移动' : '')"
              @click="transformMode = tool.mode; panel = 'properties'">{{ tool.name }} <kbd>{{ tool.shortcut }}</kbd></button>
            <button :disabled="!ready || busy" @click="takeScreenshot">截图</button>
            <button :aria-pressed="timelineOpen" :disabled="busy" @click="toggleTimeline">动画时间轴</button>
          </div>
          <span v-if="draftPending && timelineOpen" class="key-hint">点击「添加关键帧」或「更新关键帧」保存调整</span>
        </footer>
      </section>
      <aside class="inspector">
        <div class="panel-switch">
          <button :aria-pressed="panel === 'properties'" @click="panel = 'properties'">场景属性</button
          ><button v-if="object?.kind === 'actor'" :aria-pressed="panel === 'pose'" @click="panel = 'pose'">姿势</button>
          <button :aria-pressed="panel === 'screenshots'" @click="panel = 'screenshots'">截图</button>
          <button :aria-pressed="panel === 'chat'" @click="panel = 'chat'">导演对话</button>
        </div>
        <DirectorChat
          v-show="panel === 'chat'"
          :node="node"
          :stage="stage"
          :selected="selected"
          :overview="overview"
          :capture="captureView"
          :ratio="ratioNumber"
          :ready="ready"
          @stage="replaceStage"
        />
        <div v-show="panel === 'properties'" class="properties">
          <h3>场景环境</h3>
          <div class="row">
            <label>天空颜色<input type="color" v-model="environment.sky" /></label
            ><label>地面颜色<input type="color" v-model="environment.ground" /></label>
          </div>
          <label
            >主光强度 {{ environment.light
            }}<input type="range" min="0" max="5" step="0.1" v-model.number="environment.light"
          /></label>
          <label class="grid-toggle"><input type="checkbox" v-model="environment.grid" />显示地面网格</label>
          <h3>机位设置</h3>
          <label>机位名称<input v-model="camera.name" /></label>
          <div class="row">
            <label
              >画幅<select aria-label="画幅" :value="chosenRatio" @change="setRatio(($event.target as HTMLSelectElement).value)">
                <option value="自适应">自适应</option>
                <option v-for="r in ratioChoices" :key="r">{{ r }}</option>
              </select></label
            ><label
              >视角 {{ Math.round(currentView.fov) }}°<input
                type="range"
                min="15"
                max="90"
                step="1"
                :value="currentView.fov" @input="setCameraNumber($event, 'fov')"
            /></label>
          </div>
          <label
            >拍摄用途<select
              :value="camera.role"
              @change="setRole(($event.target as HTMLSelectElement).value as StageCamera['role'])"
            >
              <option v-for="r in roleList" :key="r" :value="r">{{ roleNames[r] }}</option>
            </select></label
          >
          <label
            >{{ camera.role === 'scene' ? '关联场景' : '关联分镜'
            }}<select v-model="camera.entityId">
              <option value="">独立图片节点</option>
              <template v-if="camera.role === 'scene'"
                ><option v-for="s in store.current?.scenes" :key="s.id" :value="s.id">
                  {{ s.name }}
                </option></template
              ><template v-else
                ><option v-for="s in store.current?.shots" :key="s.id" :value="s.id">
                  {{ s.index + 1 }} · {{ s.title }}
                </option></template
              >
            </select></label
          >
          <template v-if="!overview">
            <div v-for="field in (['eye', 'target'] as const)" :key="field" class="axes">
              <label v-for="(axis, i) in ['X', 'Y', 'Z']" :key="axis">
                {{ field === 'eye' ? '机位' : '注视点' }} {{ axis }}
                <input type="number" step="0.1" :value="Number(currentView[field][i].toFixed(3))"
                  @change="setCameraNumber($event, field, i)" />
              </label>
            </div>
          </template>
          <template v-if="object && pose">
            <h3>物件属性</h3>
            <label>物件名称<input v-model="object.name" /></label>
            <div class="axes">
              <label v-for="(axis, i) in ['X', 'Y 高度', 'Z']" :key="axis">{{ axis }}
                <input type="number" step="0.25" :value="Number(pose.position[i].toFixed(3))"
                  @change="setPlacement($event, 'position', i)" />
              </label>
            </div>
            <div class="axes">
              <label v-for="(field, i) in (['pitch', 'yaw', 'roll'] as const)" :key="field">
                旋转 {{ ['X', 'Y', 'Z'][i] }} °
                <input type="number" step="5" :value="Number((pose[field] ?? 0).toFixed(2))"
                  @change="setPlacement($event, field)" />
              </label>
            </div>
            <div class="axes">
              <label v-for="(axis, i) in ['宽', '高', '深']" :key="axis">缩放 {{ axis }}
                <input type="number" min="0.02" step="0.1" :value="Number(pose.size[i].toFixed(3))"
                  @change="setPlacement($event, 'size', i)" />
              </label>
            </div>
            <label>等比缩放（目标高度）
              <input type="number" min="0.02" step="0.1" :value="Number(pose.size[1].toFixed(3))" @change="setUniform" />
            </label>
            <div class="row">
              <input aria-label="物件颜色" type="color" v-model="object.color" />
              <button @click="removeObject">移除物件</button>
            </div>
            <button v-if="!overview && camera.poses[object.id]" @click="delete camera.poses[object.id]">恢复布景站位</button>
          </template>
          <h3>机位出图</h3>
          <button class="primary" :disabled="busy || !stage.objects.length || !ready" @click="send">
            {{ busy ? '正在保存…' : output ? '更新图片节点草图' : '发送草图到图片节点' }}
          </button>
          <button v-if="output" :disabled="busy" @click="close(output.id)">
            打开图片节点 · {{ output.data.label }}
          </button>
          <button v-if="output?.data.outputAssetId && camera.entityId" @click="adopt">
            采用当前成图为{{ roleNames[camera.role] }}
          </button>
        </div>
        <div v-if="panel === 'pose' && object?.kind === 'actor' && pose" class="properties">
          <h3>{{ object.name }} · 姿势预设</h3>
          <div class="pose-grid">
            <button v-for="(angles, name) in posePresets" :key="name" @click="setActorPose(angles)">{{ name }}</button>
          </div>
          <h3>关节调节</h3>
          <details v-for="(name, joint) in poseJoints" :key="joint" class="joint">
            <summary>{{ name }}</summary>
            <label v-for="(axis, i) in ['X', 'Y', 'Z']" :key="axis" class="joint-axis">
              {{ axis }}
              <input type="range" min="-180" max="180" step="1" :aria-label="name + ' ' + axis + ' 滑块'"
                :value="jointAngles(pose.actorPose, joint)[i]" @input="setJoint(joint, i, $event)" />
              <input type="number" min="-180" max="180" step="1" :aria-label="name + ' ' + axis + ' 角度'"
                :value="Number(jointAngles(pose.actorPose, joint)[i].toFixed(1))" @change="setJoint(joint, i, $event)" />
            </label>
          </details>
        </div>
        <div v-if="panel === 'screenshots'" class="properties screenshots">
          <h3>相机截图</h3>
          <p v-if="!visibleCaptures.length">点击视窗下方的「截图」保存当前画面。</p>
          <template v-if="selectedCapture && captureUrls[selectedCapture.assetId]">
            <img class="selected-capture" :src="captureUrls[selectedCapture.assetId]" :alt="selectedCapture.name" />
            <a :href="captureUrls[selectedCapture.assetId]" :download="selectedCapture.name">下载 PNG</a>
          </template>
          <div class="capture-grid">
            <button v-for="item in visibleCaptures" :key="item.assetId" :title="item.name"
              :aria-pressed="activeCapture === item.assetId" @click="activeCapture = item.assetId">
              <img v-if="captureUrls[item.assetId]" :src="captureUrls[item.assetId]" alt="" />
              <span>{{ item.name }}</span>
            </button>
          </div>
        </div>
        <p v-if="error" role="alert">{{ error }}</p>
      </aside>
    </main>
    <p v-if="recording !== undefined" class="recording" role="status">正在导出白模动画 {{ Math.round(recording * 100) }}%</p>
    <StageTimeline v-if="timelineOpen" :timeline="timeline" :tracks="tracks" :active-target="activeTarget"
      :time="time" :playing="playing" :disabled="busy || !ready" :can-key="canKey"
      @seek="seek" @play="play" @duration="setDuration" @fps="editTimeline().fps = $event"
      @loop="editTimeline().loop = $event" @keyframe="addKey" @remove-key="removeKey"
      @remove-track="dropTrack()" @track="chooseTrack" @export="exportAnimation" />
  </dialog>
</template>
<style scoped>
.studio {
  position: fixed;
  inset: 0;
  padding: 0;
  margin: auto;
  width: 100vw;
  height: 100dvh;
  max-width: none;
  max-height: none;
  color: #e5e9e7;
  background: #1b1c1e;
  border: 1px solid #52615d;
  border-radius: 0;
  overflow: hidden;
  font:
    14px/1.5 system-ui,
    sans-serif;
}
.studio[open] {
  display: flex;
  flex-direction: column;
}
.studio::backdrop {
  background: #111b19bb;
}
.studio header,
.studio nav,
.studio footer,
.row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.studio header {
  padding: 12px 18px;
  border-bottom: 1px solid #383b40;
}
.studio header strong {
  font-size: 18px;
}
.studio header span,
small,
.studio footer,
.studio p {
  color: #b6c4bf;
}
.studio header button {
  margin-left: auto;
}
.studio main {
  display: grid;
  grid-template-columns: clamp(155px, 15vw, 210px) minmax(0, 1fr) clamp(250px, 23vw, 360px);
  min-height: 0;
  flex: 1;
}
.studio aside {
  padding: 14px;
  overflow: auto;
  background: #202123;
}
.studio h3 {
  font-size: 14px;
  margin: 18px 0 9px;
}
.studio h3:first-child {
  margin-top: 0;
}
.studio button,
.studio input,
.studio select {
  font: inherit;
  color: inherit;
  border: 1px solid #484c51;
  border-radius: 5px;
  background: #303236;
  padding: 5px 7px;
  min-width: 0;
  box-sizing: border-box;
}
.studio button {
  cursor: pointer;
}
.studio button:disabled {
  opacity: 0.55;
  cursor: default;
}
.studio button[aria-pressed='true'],
.studio .primary {
  background: #285671;
  border-color: #467c96;
}
.studio .list {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  text-align: left;
  margin: 4px 0;
}
.list small {
  margin-left: auto;
}
.list i {
  width: 9px;
  height: 9px;
  border-radius: 50%;
}
.studio label {
  display: grid;
  gap: 3px;
  margin-bottom: 8px;
  font-size: 12px;
}
.studio .row > * {
  flex: 1;
  min-width: 0;
}
.axes {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}
.monitor {
  display: flex;
  min-height: 0;
  min-width: 0;
  flex-direction: column;
}
.studio nav,
.studio footer {
  padding: 9px 12px;
  flex-wrap: wrap;
}
.studio footer,
.studio p {
  font-size: 12px;
}
.viewport {
  container-type: size;
  min-height: 0;
  flex: 1;
  display: grid;
  place-items: center;
  background: #101614;
}
.viewport canvas {
  display: block;
  touch-action: none;
}
.studio [role='alert'] {
  color: #ffbaa9;
}
.studio .grid-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
}
.studio .search {
  width: 100%;
}
.studio .inspector {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  gap: 10px;
  min-height: 0;
  border-left: 1px solid #393b3f;
}
.panel-switch {
  display: flex;
  gap: 4px;
  flex-shrink: 0;
}
.panel-switch button {
  flex: 1;
  white-space: nowrap;
  font-size: 12px;
}
.properties {
  overflow: auto;
  min-height: 0;
}
.monitor {
  position: relative;
}
.monitor nav {
  position: absolute;
  z-index: 1;
  top: 10px;
  left: 50%;
  transform: translateX(-50%);
  width: max-content;
  max-width: 96%;
  justify-content: center;
  padding: 4px;
  border: 1px solid #525459;
  border-radius: 8px;
  background: #212327ee;
}
.monitor nav button {
  font-size: 12px;
}
.catalog-tabs, .view-tools { display: flex; gap: 5px; align-items: center; flex-wrap: wrap; }
.catalog-tabs { margin-bottom: 12px; }
.catalog-tabs button { flex: 1; }
.asset-grid, .pose-grid, .capture-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
.asset-grid button { min-height: 36px; }
.ratio-grid button { display: grid; justify-items: center; align-content: center; gap: 6px; min-height: 58px; }
.ratio-grid i { display: block; height: 11px; border: 1px solid #b5c8ce; border-radius: 2px; }
.pose-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.pose-grid button { padding-inline: 2px; font-size: 12px; }
.joint { border-top: 1px solid #3b4046; padding: 5px 0; }
.joint summary { cursor: pointer; margin-bottom: 4px; }
.joint .joint-axis { grid-template-columns: 16px minmax(0, 1fr) 62px; align-items: center; gap: 6px; }
.joint input[type=range] { padding: 0; accent-color: #71c5e4; }
.screenshots a { display: block; margin: 5px 0 12px; color: #98d9f7; }
.screenshots img { width: 100%; display: block; object-fit: contain; background: #13191d; border-radius: 3px; }
.selected-capture { max-height: 240px; }
.capture-grid button { display: grid; align-items: center; font-size: 11px; }
.capture-grid button img { height: 64px; }
.capture-grid span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.view-tools kbd { color: #b7c5cf; font-size: 10px; }
.studio footer { justify-content: center; }
.studio .recording, .key-hint { color: #9adaea; text-align: center; }
@media (max-width: 850px) {
  .studio main {
    grid-template-columns: 135px minmax(140px, 1fr) 230px;
  }
  .studio aside {
    padding: 7px;
  }
}
@media (max-width: 580px) {
  .studio main {
    display: flex;
    flex-wrap: wrap;
    overflow: auto;
  }
  .studio .inspector {
    min-height: 360px;
  }
  .monitor {
    order: -1;
    width: 100%;
    height: 50vh;
  }
  .studio aside {
    flex: 1;
    min-width: 130px;
    overflow: visible;
  }
}
</style>
