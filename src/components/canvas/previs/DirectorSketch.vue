<script setup lang="ts">
import { onMounted, ref } from 'vue'
const props = defineProps<{ background?: string; ratio: number }>()
const emit = defineEmits<{ close: []; attach: [file: File] }>()
const dialog = ref<HTMLDialogElement>(),
  canvas = ref<HTMLCanvasElement>()
const color = ref('#ed493e'),
  width = ref(6),
  ready = ref(false),
  error = ref('')
type Stroke = { color: string; width: number; points: [number, number][] }
const strokes: Stroke[] = []
const count = ref(0)
let base: HTMLImageElement | undefined, pointer: number | undefined
function paint() {
  const c = canvas.value!,
    ctx = c.getContext('2d')!
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, c.width, c.height)
  if (base) ctx.drawImage(base, 0, 0, c.width, c.height)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  for (const s of strokes) {
    const [x, y] = s.points[0]
    ctx.fillStyle = s.color
    ctx.strokeStyle = s.color
    ctx.lineWidth = s.width
    ctx.beginPath()
    ctx.arc(x, y, s.width / 2, 0, Math.PI * 2)
    ctx.fill()
    ctx.beginPath()
    ctx.moveTo(x, y)
    for (const [a, b] of s.points.slice(1)) ctx.lineTo(a, b)
    ctx.stroke()
  }
}
onMounted(async () => {
  dialog.value?.showModal()
  try {
    let ratio = props.ratio
    if (props.background) {
      base = new Image()
      base.src = props.background
      await base.decode()
      ratio = base.width / base.height
    }
    const c = canvas.value
    if (!c) return
    c.width = Math.max(1, Math.round(1280 * Math.min(ratio, 1)))
    c.height = Math.max(1, Math.round(1280 * Math.min(1 / ratio, 1)))
    paint()
    ready.value = true
  } catch {
    error.value = '无法打开底图。'
  }
})
function point(e: PointerEvent): [number, number] {
  const c = canvas.value!,
    rect = c.getBoundingClientRect()
  return [((e.clientX - rect.left) * c.width) / rect.width, ((e.clientY - rect.top) * c.height) / rect.height]
}
function start(e: PointerEvent) {
  if (!ready.value || pointer !== undefined || e.button !== 0) return
  pointer = e.pointerId
  canvas.value!.setPointerCapture(pointer)
  strokes.push({ color: color.value, width: width.value, points: [point(e)] })
  count.value = strokes.length
  paint()
}
function move(e: PointerEvent) {
  if (e.pointerId !== pointer) return
  strokes[strokes.length - 1].points.push(point(e))
  paint()
}
function stop(e: PointerEvent) {
  if (e.pointerId === pointer) pointer = undefined
}
function undo() {
  strokes.pop()
  count.value = strokes.length
  paint()
}
function attach() {
  canvas.value!.toBlob((blob) => {
    if (blob)
      emit(
        'attach',
        new File([blob], props.background ? '取景标注.png' : '场景草图.png', { type: 'image/png' })
      )
    else error.value = '草图保存失败。'
  }, 'image/png')
}
</script>
<template>
  <dialog
    ref="dialog"
    class="sketch"
    aria-label="导演画板"
    @cancel.prevent.stop="emit('close')"
    @keydown.stop
  >
    <header>
      <strong>{{ background ? '标注当前视角' : '绘制场景草图' }}</strong
      ><button @click="emit('close')">取消</button>
    </header>
    <div class="sheet">
      <canvas
        ref="canvas"
        aria-label="场景绘图区"
        @pointerdown="start"
        @pointermove="move"
        @pointerup="stop"
        @pointercancel="stop"
        @lostpointercapture="stop"
      />
    </div>
    <footer>
      <label>画笔 <input type="color" aria-label="画笔颜色" v-model="color" /></label
      ><label>笔宽 <input type="range" min="2" max="24" v-model.number="width" /></label
      ><button :disabled="!count" @click="undo">撤销一笔</button
      ><button class="attach" :disabled="!ready || (!count && !background)" @click="attach">
        添加到对话
      </button>
    </footer>
    <p v-if="error" role="alert">{{ error }}</p>
  </dialog>
</template>
<style scoped>
.sketch {
  position: fixed;
  inset: 0;
  margin: auto;
  width: min(880px, 94vw);
  max-height: 94dvh;
  padding: 16px;
  color: #eee;
  background: #232426;
  border: 1px solid #54565a;
  border-radius: 12px;
}
.sketch::backdrop {
  background: #0009;
}
.sketch header,
.sketch footer,
.sketch label {
  display: flex;
  align-items: center;
  gap: 10px;
}
.sketch footer {
  flex-wrap: wrap;
}
.sketch header button,
.attach {
  margin-left: auto;
}
.sheet {
  height: min(60dvh, 620px);
  margin: 12px 0;
  background: #161719;
  display: grid;
  place-items: center;
}
.sheet canvas {
  display: block;
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  touch-action: none;
  cursor: crosshair;
}
.sketch button {
  background: #35373a;
  color: inherit;
  border: 1px solid #57595b;
  padding: 6px 12px;
  border-radius: 6px;
  cursor: pointer;
}
.sketch button:disabled {
  opacity: 0.45;
}
.sketch .attach {
  background: #255f77;
}
.sketch input[type='range'] {
  width: 72px;
}
</style>
