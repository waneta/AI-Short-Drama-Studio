<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import PrevisCover from './PrevisCover.vue'
import { Handle, Position } from '@vue-flow/core'
import { useAssetsStore, useProjectStore } from '@/stores'
import { frameNode, outputFor } from '@/services/canvas/previs'
import { ASPECT_PRESETS } from '@/utils/aspect'
import { newCamera } from '@/types/previs'

const props = defineProps<{ id: string }>()
const store = useProjectStore(),
  assets = useAssetsStore()
const node = computed(() => store.current?.canvas?.nodes.find((n) => n.id === props.id))
const channel = 'juliu-truman-v1'
const iframe = ref<HTMLIFrameElement>(),
  open = ref(false),
  ready = ref(false),
  busy = ref(false)
const message = ref(''),
  script = ref(''),
  projectId = ref('')
let startupTimer: ReturnType<typeof setTimeout> | undefined
function close() {
  clearTimeout(startupTimer)
  message.value = ''
  open.value = ready.value = busy.value = false
}
async function launch() {
  if (!store.current || open.value) return
  projectId.value = store.current.id
  script.value = node.value?.data.prompt || store.current.script?.content || ''
  try { await store.save() } catch (error) { message.value = String(error); return }
  open.value = true
  message.value = '正在加载Mesa白模编辑器…'
  startupTimer = setTimeout(() => {
    if (!ready.value)
      message.value = '白模编辑器尚未就绪，请检查浏览器的 WebGL 支持或重新打开。'
  }, 25000)
}
function post(type: string, data: Record<string, unknown> = {}) {
  iframe.value?.contentWindow?.postMessage({ channel, type, ...data }, location.origin)
}
function action(type: string) {
  if (busy.value || !ready.value) return
  if (type === 'script' && (!script.value.trim() || script.value.length > 20000)) {
    message.value = '请输入 1 至 20000 字的本场剧本'
    return
  }
  busy.value = true
  message.value =
    type === 'saveClose' ? '正在保存片场…' : type === 'script' ? '正在按剧本搭景…' : '正在渲染草图…'
  post(type, type === 'script' ? { script: script.value } : {})
}
async function receive(event: MessageEvent) {
  if (
    !open.value ||
    event.origin !== location.origin ||
    event.source !== iframe.value?.contentWindow ||
    event.data?.channel !== channel
  )
    return
  const { type } = event.data
  try {
    if (type === 'hello') {
      const frame = iframe.value?.contentWindow
      if (!frame || !node.value || projectId.value !== store.current?.id) return
      Object.assign(frame, { juliuChat: async (request: import('@/services/ai/client').LLMRequest) => {
        const { callLLM } = await import('@/services/ai/client')
        return callLLM(request)
      } })
      post('open', { project: projectId.value, node: props.id, ratio: store.current.settings.aspectRatio })
    } else if (type === 'ready') {
      clearTimeout(startupTimer)
      ready.value = true
      message.value = ''
    } else if (type === 'closed') close()
    else if (type === 'done' || type === 'error') {
      clearTimeout(startupTimer)
      busy.value = false
      message.value = String(event.data.message)
    } else if (type === 'images' && busy.value) {
      const images = event.data.images as { shot: number; blob: Blob }[]
      for (const { shot, blob } of images) {
        const project = store.current,
          director = node.value
        if (!project || project.id !== projectId.value || !director) throw Error('项目已切换，请重新打开预演')
        if (!Number.isSafeInteger(shot) || shot < 0 || !(blob instanceof Blob) || blob.type !== 'image/jpeg')
          throw Error('预演返回了无效的草图')
        const camera = newCamera(project.settings.aspectRatio)
        camera.id = shot ? `shot-${shot}` : event.data.kind === 'view' ? 'view' : 'overview'
        camera.name = shot ? `第${shot}镜` : event.data.kind === 'view' ? '片场取景' : '片场俯瞰'
        camera.role = shot ? 'start' : 'scene'
        const existing = outputFor(project, director.id, camera)
        if (existing?.status === 'running') throw Error(`请在「${existing.data.label}」完成生成后重新导出`)
        const asset = await assets.add(blob, 'image', 'extracted', {
          projectId: project.id,
          filename: camera.name + '.jpg',
        })
        if (store.current?.id !== project.id || !node.value) throw Error('项目已切换，请重新打开预演')
        if (asset.kind === 'image' && asset.width && asset.height) {
          const difference = (ratio: string) => {
            const [w, h] = ratio.split(':').map(Number)
            return Math.abs(Math.log(w / h / (asset.width / asset.height)))
          }
          camera.ratio = ASPECT_PRESETS.reduce((best, option) =>
            difference(option.value) < difference(best.value) ? option : best,
          ).value
        }
        const output = frameNode(project, director, camera, asset.id, shot ? '分镜关键帧' : '场景锚点')
        if (existing) store.patchCanvasNode(output.id, output.data)
        else store.addCanvasNode(output)
      }
      await store.save()
      message.value = `已更新 ${images.length} 个图片节点的白模草图`
      busy.value = false
    }
  } catch (e) {
    busy.value = false
    message.value = e instanceof Error ? e.message : String(e)
  }
}
onMounted(() => window.addEventListener('message', receive))
onBeforeUnmount(() => {
  window.removeEventListener('message', receive)
  clearTimeout(startupTimer)
})
</script>
<template>
  <PrevisCover kind="whitebox" :title="node?.data.label || '白模预演 TrumanMap'" action-label="打开白模预演" @open="launch">
    <Handle type="target" id="in" :position="Position.Left" />
    <small v-if="!open && message" class="cover-status" role="status">{{ message }}</small>
  </PrevisCover>
  <Teleport to="body">
    <section
      v-if="open"
      class="previs-editor"
      role="dialog"
      aria-modal="true"
      aria-label="白模预演 TrumanMap"
    >
      <header>
        <b>TrumanMap</b>
        <details>
          <summary>本场剧本</summary>
          <div>
            <textarea
              v-model="script"
              aria-label="本场剧本"
              placeholder="输入本场人物、动作和对白"
              @change="store.patchCanvasNode(id, { prompt: script })"
            /><button :disabled="busy || !ready || !script.trim()" @click="action('script')">
              按剧本重新搭景
            </button>
          </div>
        </details>
        <button :disabled="!ready || busy" @click="action('view')">取当前视角为场景草图</button>
        <button :disabled="!ready || busy" @click="action('overview')">导出场景俯瞰图</button>
        <button :disabled="!ready || busy" @click="action('frames')">导出每镜单幅草图</button>
        <span role="status">{{ message }}</span>
        <button :disabled="busy" @click="ready ? action('saveClose') : close()">
          {{ ready ? '保存并返回画布' : '返回画布' }}
        </button>
      </header>
      <iframe ref="iframe" src="./juliu-previs/index.html" title="TrumanMap 片场" />
    </section>
  </Teleport>
</template>
<style scoped>
.cover-status { display: block; margin-top: 6px; color: var(--color-text-2); }
button,
summary {
  font: inherit;
  cursor: pointer;
  border: 0;
  border-radius: 6px;
  padding: 6px 10px;
}
button:disabled {
  opacity: 0.5;
  cursor: wait;
}
.previs-editor {
  position: fixed;
  inset: 0;
  z-index: 9000;
  display: flex;
  flex-direction: column;
  background: #171b21;
  color: #eef1f4;
}
header {
  position: relative;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 7px 12px;
  font-size: 13px;
}
header button,
summary {
  background: #303840;
  color: inherit;
}
header span {
  flex: 1;
  font-size: 12px;
}
details div {
  position: absolute;
  z-index: 1;
  top: 100%;
  padding: 12px;
  background: #242b33;
  box-shadow: 0 5px 15px #0005;
}
textarea {
  display: block;
  margin-bottom: 8px;
  width: min(440px, 80vw);
  height: 120px;
  color: inherit;
  background: #171b21;
}
iframe {
  width: 100%;
  flex: 1;
  min-height: 0;
  border: 0;
  background: white;
}
</style>
