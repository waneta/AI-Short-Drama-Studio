<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useAssetsStore, useProjectStore } from '@/stores'
import type { CanvasNode } from '@/types'
import type { DirectorChat, DirectorMessage } from '@/types/directorChat'
import type { PrevisStage } from '@/types/previs'
import { applyDirectorEdits, directorReply } from '@/services/canvas/directorChat'
import DirectorSketch from './DirectorSketch.vue'
const props = defineProps<{
  node: CanvasNode
  stage: PrevisStage
  selected: string
  overview: boolean
  capture: () => string | undefined
  ratio: number
  ready: boolean
}>()
const emit = defineEmits<{ stage: [stage: PrevisStage] }>()
const store = useProjectStore(),
  assets = useAssetsStore(),
  projectId = store.current!.id
const empty: DirectorChat = { draft: '', images: [], messages: [] }
const chat = computed(() => props.node.data.directorChat || empty)
const urls = ref<Record<string, string>>({}),
  error = ref(''),
  sending = ref(false),
  uploading = ref(false),
  sketch = ref<{ background?: string }>(),
  picker = ref<HTMLInputElement>(),
  thread = ref<HTMLElement>()
let active = true,
  controller: AbortController | undefined
const live = () => active && store.current?.id === projectId
function patch(change: Partial<DirectorChat>) {
  if (live()) store.patchCanvasNode(props.node.id, { directorChat: { ...chat.value, ...change } })
}
const attached = computed(() => [...chat.value.images, ...chat.value.messages.flatMap((m) => m.images || [])])
watch(
  () => attached.value.map((i) => i.id).join(','),
  async () => {
    for (const id of new Set(attached.value.map((i) => i.id)))
      if (!urls.value[id]) {
        const url = await assets.getUrl(id).catch(() => undefined)
        if (active && url) urls.value[id] = url
      }
  },
  { immediate: true }
)
function scroll() {
  void nextTick(() => {
    if (thread.value) thread.value.scrollTop = thread.value.scrollHeight
  })
}
watch(() => [chat.value.messages.length, sending.value], scroll, { immediate: true })
function report(e: unknown) {
  error.value = e instanceof Error ? e.message : String(e)
}
async function addImages(files: File[]) {
  if (uploading.value || sending.value || !files.length) return
  error.value = ''
  if (chat.value.images.length + files.length > 4) {
    error.value = '每条消息最多可附 4 张图片。'
    return
  }
  uploading.value = true
  try {
    for (const file of files) {
      const img = await createImageBitmap(file).catch(() => {
        throw new Error(`无法打开图片「${file.name}」。`)
      })
      const scale = Math.min(1, 1440 / Math.max(img.width, img.height)),
        c = document.createElement('canvas')
      c.width = Math.max(1, Math.round(img.width * scale))
      c.height = Math.max(1, Math.round(img.height * scale))
      try {
        const ctx = c.getContext('2d')!
        ctx.fillStyle = '#fff'
        ctx.fillRect(0, 0, c.width, c.height)
        ctx.drawImage(img, 0, 0, c.width, c.height)
      } finally {
        img.close()
      }
      const blob = await new Promise<Blob>((resolve, reject) =>
        c.toBlob((b) => (b ? resolve(b) : reject(new Error('图片编码失败。'))), 'image/jpeg', 0.9)
      )
      if (!live()) return
      const asset = await assets.add(blob, 'image', 'uploaded', {
        projectId,
        filename: file.name.replace(/\.[^.]+$/, '') + '.jpg'
      })
      if (!live()) return
      patch({ images: [...chat.value.images, { id: asset.id, name: file.name }] })
    }
  } catch (e) {
    report(e)
  } finally {
    uploading.value = false
  }
}
function chooseFiles(e: Event) {
  const input = e.target as HTMLInputElement
  void addImages(Array.from(input.files || []))
  input.value = ''
}
function paste(e: ClipboardEvent) {
  const files = Array.from(e.clipboardData?.files || []).filter((f) => f.type.startsWith('image/'))
  if (files.length) {
    e.preventDefault()
    void addImages(files)
  }
}
function draw(current = false) {
  error.value = ''
  try {
    const background = current ? props.capture() : undefined
    if (current && !background) throw new Error('当前取景还未就绪。')
    sketch.value = { background }
  } catch (e) {
    report(e)
  }
}
function attachSketch(file: File) {
  sketch.value = undefined
  void addImages([file])
}
async function send() {
  const text = chat.value.draft.trim(),
    images = chat.value.images.slice()
  if (sending.value || uploading.value || (!text && !images.length)) return
  const user: DirectorMessage = {
    role: 'user',
    id: crypto.randomUUID(),
    text: text || '请根据附件给出布景方案。',
    images
  }
  const history = [...chat.value.messages, user],
    stage: PrevisStage = JSON.parse(JSON.stringify(props.stage)),
    camera = stage.cameras.find((c) => c.id === stage.activeId)!,
    p = store.current!
  const scene = camera.role === 'scene' && p.scenes?.find((s) => s.id === camera.entityId),
    shot = camera.role !== 'scene' && p.shots.find((s) => s.id === camera.entityId)
  const context = {
    node: props.node.data.label,
    prompt: props.node.data.prompt,
    selectedObject: props.selected,
    view: props.overview ? '导演视角' : '机位视角',
    brief: scene
      ? { name: scene.name, description: scene.description }
      : shot
        ? { title: shot.title, description: shot.visualPrompt }
        : undefined
  }
  const run = new AbortController()
  controller = run
  error.value = ''
  sending.value = true
  try {
    const answer = await directorReply(stage, context, history, assets.getBlob, run.signal)
    if (live() && !run.signal.aborted) patch({ messages: [...history, answer], images: [], draft: '' })
  } catch (e) {
    if (live() && !run.signal.aborted) report(e)
  } finally {
    if (controller === run) {
      sending.value = false
      controller = undefined
    }
  }
}
function apply(m: DirectorMessage) {
  if (!m.edits?.length || m.applied) return
  error.value = ''
  try {
    emit('stage', applyDirectorEdits(props.stage, m.edits))
    patch({ messages: chat.value.messages.map((msg) => (msg.id === m.id ? { ...msg, applied: true } : msg)) })
  } catch (e) {
    report(e)
  }
}
onBeforeUnmount(() => {
  active = false
  controller?.abort()
})
</script>
<template>
  <section class="chat" aria-label="导演对话">
    <div class="thread" ref="thread" role="log" aria-live="polite">
      <p v-if="!chat.messages.length" class="intro">画出场景布局，或标注当前取景，让导演助手给出布景方案。</p>
      <article v-for="m in chat.messages" :key="m.id" :class="m.role">
        <b>{{ m.role === 'user' ? '你' : '导演助手' }}</b>
        <p>{{ m.text }}</p>
        <div v-if="m.images?.length" class="photos">
          <img v-for="i in m.images" :key="i.id" :src="urls[i.id]" :alt="i.name" />
        </div>
        <details v-if="m.edits?.length">
          <summary>布景方案 · {{ m.edits.length }} 项</summary>
          <ul>
            <li v-for="edit in m.edits" :key="(edit.after || edit.before)!.id">
              {{ !edit.before ? '添加' : !edit.after ? '移除' : '调整' }} ·
              {{ (edit.after || edit.before)!.name }}
            </li>
          </ul>
        </details>
        <button v-if="m.edits?.length" class="action" :disabled="m.applied || sending" @click="apply(m)">
          {{ m.applied ? '已应用' : '应用到场景' }}
        </button>
      </article>
      <p v-if="sending" role="status">正在根据当前布景生成回复…</p>
    </div>
    <div class="compose" @paste="paste">
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <div v-if="chat.images.length" class="photos">
        <span v-for="i in chat.images" :key="i.id"
          ><img :src="urls[i.id]" :alt="i.name" /><button
            :aria-label="'移除附件 ' + i.name"
            :disabled="sending"
            @click="patch({ images: chat.images.filter((a) => a.id !== i.id) })"
          >
            ×
          </button></span
        >
      </div>
      <textarea
        aria-label="导演台消息"
        :value="chat.draft"
        @input="patch({ draft: ($event.target as HTMLTextAreaElement).value })"
        :disabled="sending"
        @keydown.ctrl.enter.prevent="send"
        @keydown.meta.enter.prevent="send"
        placeholder="描述场景布局，或说明希望怎样修改…"
      />
      <div class="tools">
        <input ref="picker" type="file" hidden multiple accept="image/*" @change="chooseFiles" /><button
          :disabled="uploading || sending"
          @click="picker?.click()"
        >
          上传图片</button
        ><button :disabled="uploading || sending" @click="draw()">空白画板</button
        ><button :disabled="uploading || sending || !ready" @click="draw(true)">标注当前视角</button>
      </div>
      <div class="send">
        <small>{{
          uploading
            ? '正在保存附件…'
            : chat.images.length || chat.messages.slice(-15).some((m) => m.images?.length)
              ? '项目视觉模型'
              : '项目文本模型'
        }}</small
        ><button v-if="sending" @click="controller?.abort()">停止生成</button
        ><button
          v-else
          class="action"
          :disabled="uploading || (!chat.images.length && !chat.draft.trim())"
          @click="send"
        >
          发送
        </button>
      </div>
    </div>
    <DirectorSketch
      v-if="sketch"
      :background="sketch.background"
      :ratio="ratio"
      @close="sketch = undefined"
      @attach="attachSketch"
    />
  </section>
</template>
<style scoped>
.chat {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  gap: 10px;
}
.thread {
  min-height: 0;
  flex: 1;
  overflow: auto;
  scrollbar-width: thin;
}
.intro {
  margin: 6px 3px;
  color: #a9afb8;
  font-size: 13px;
}
.chat article {
  padding: 10px 12px;
  margin: 8px 0 12px;
  background: #2b2d30;
  border-radius: 8px;
  overflow-wrap: anywhere;
}
.chat article.user {
  background: #25323a;
  margin-left: 16px;
}
.chat article p {
  white-space: pre-wrap;
  font-size: 13px;
  margin: 5px 0;
  color: #edeff1;
}
.chat b,
.chat summary,
.chat small {
  font-size: 12px;
}
.chat summary {
  cursor: pointer;
  margin: 7px 0;
}
.chat ul {
  padding-left: 18px;
}
.compose {
  border: 1px solid #4b4e53;
  border-radius: 10px;
  padding: 9px;
  background: #202225;
}
.compose textarea {
  box-sizing: border-box;
  width: 100%;
  min-height: 78px;
  resize: vertical;
  max-height: 30vh;
  color: #f2f4f6;
  background: transparent;
  border: 0;
  font: inherit;
}
.tools,
.send,
.photos {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}
.send {
  justify-content: space-between;
  margin-top: 9px;
}
.chat button {
  border: 1px solid #4b4e54;
  background: #333539;
  color: #e8edf1;
  border-radius: 6px;
  cursor: pointer;
  padding: 4px 7px;
  font: inherit;
  font-size: 12px;
}
.chat button:disabled {
  opacity: 0.5;
  cursor: default;
}
.chat .action {
  background: #245c78;
  border-color: #467c96;
  color: #fff;
}
.photos span {
  position: relative;
}
.photos img {
  width: 53px;
  height: 47px;
  background: #41454c;
  object-fit: contain;
  border-radius: 4px;
}
.photos span button {
  position: absolute;
  right: -2px;
  top: -2px;
  padding: 0;
  width: 16px;
  height: 16px;
  line-height: 12px;
}
.error {
  color: #ffbcb0;
  font-size: 12px;
}
.compose small {
  color: #afb6be;
}
</style>
