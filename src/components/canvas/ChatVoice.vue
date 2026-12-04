<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import DirectorIcon from './DirectorIcon.vue'

const props = defineProps<{disabled:boolean}>()
const emit = defineEmits<{insert:[text:string]; error:[text:string]}>()
interface SpeechInput {
  lang:string
  onresult: ((event:{results:ArrayLike<ArrayLike<{transcript:string}>>}) => void) | null
  onerror: ((event:{error:string}) => void) | null
  onend: (() => void) | null
  start():void
  stop():void
  abort():void
}
const host = window as Window & {SpeechRecognition?:new()=>SpeechInput; webkitSpeechRecognition?:new()=>SpeechInput}
const Speech = host.SpeechRecognition || host.webkitSpeechRecognition
const listening = ref(false)
let session:SpeechInput | undefined
let hold:ReturnType<typeof setTimeout> | undefined
function reset() {
  if (hold) clearTimeout(hold)
  hold = undefined
  if (session) {
    session.onresult = session.onend = session.onerror = null
    session.abort()
    session = undefined
  }
  listening.value = false
}
function start() {
  if (!Speech || props.disabled || session) return
  const input = new Speech()
  session = input
  input.lang = navigator.language || 'zh-CN'
  input.onresult = event => {
    const text = Array.from(event.results, result => result[0]?.transcript || '').join('')
    if (text && !props.disabled) emit('insert',text)
  }
  input.onend = () => {session = undefined; listening.value = false}
  input.onerror = event => { if (event.error !== 'aborted') emit('error', '语音输入失败：' + event.error) }
  try {input.start(); listening.value = true} catch {reset(); emit('error','无法启动浏览器语音识别')}
}
function arm() { if (Speech && !props.disabled) hold = setTimeout(start,500) }
function release() { if (hold) clearTimeout(hold); hold = undefined; if (listening.value) session?.stop() }
defineExpose({arm,release,reset,supported:!!Speech})
watch(() => props.disabled, locked => { if (locked) reset() })
onBeforeUnmount(reset)
</script>
<template>
  <button type="button" class="bar-btn voice" :disabled="disabled || !Speech" aria-label="语音输入" :aria-pressed="listening" :title="!Speech ? '当前浏览器不支持语音识别' : listening ? '结束语音输入' : '语音输入'" @click="listening ? session?.stop() : start()"><DirectorIcon name="mic" :size="16" /></button>
</template>
<style scoped>.voice[aria-pressed=true]{color:#439fff;background:#439fff22}.voice:disabled{opacity:.45}</style>
