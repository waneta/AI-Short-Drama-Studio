<script setup lang="ts">
import { computed } from 'vue'
import type { StageTimelineData, StageTrack } from '@/types/previs'

const props = defineProps<{
  timeline: StageTimelineData
  tracks: { track: StageTrack; name: string }[]
  activeTarget: string
  time: number
  playing: boolean
  disabled: boolean
  canKey: boolean
}>()
const emit = defineEmits<{
  seek: [number]
  play: []
  duration: [number]
  fps: [number]
  loop: [boolean]
  keyframe: []
  removeKey: []
  removeTrack: []
  track: [StageTrack, number?]
  export: []
}>()
const currentTrack = computed(() => props.tracks.find(({ track }) => track.targetId === props.activeTarget)?.track)
const hasKey = computed(() => currentTrack.value?.keys.some((key) => Math.abs(key.time - props.time) < 0.00001))
const divisions = computed(() => {
  const step = Math.max(1, Math.ceil(props.timeline.duration / 10))
  return Array.from({ length: Math.ceil(props.timeline.duration / step) }, (_, i) => i * step)
})
const percent = (time: number) => (100 * time / props.timeline.duration) + '%'
</script>

<template>
  <section class="timeline" aria-label="动画时间轴">
    <div class="controls">
      <strong>动画时间轴</strong>
      <button type="button" :disabled="disabled" @click="emit('play')">{{ playing ? '暂停' : '播放' }}</button>
      <button type="button" :disabled="disabled" title="回到起点" @click="emit('seek', 0)">回到起点</button>
      <label>时间（秒）<input type="number" min="0" :max="timeline.duration" step="any"
        :value="Number(time.toFixed(3))" :disabled="disabled"
        @change="emit('seek', ($event.target as HTMLInputElement).valueAsNumber)" /></label>
      <label>时长（秒）<input type="number" min="1" max="120" step="1"
        :value="timeline.duration" :disabled="disabled || playing"
        @change="emit('duration', ($event.target as HTMLInputElement).valueAsNumber)" /></label>
      <label>帧率<select :value="timeline.fps" :disabled="disabled || playing"
        @change="emit('fps', Number(($event.target as HTMLSelectElement).value))">
        <option v-for="fps in [24, 25, 30, 60]" :key="fps" :value="fps">{{ fps }} 帧/秒</option>
      </select></label>
      <label class="loop"><input type="checkbox" :checked="timeline.loop" :disabled="disabled"
        @change="emit('loop', ($event.target as HTMLInputElement).checked)" />循环</label>
      <button type="button" :disabled="disabled || !canKey || playing" @click="emit('keyframe')">{{ hasKey ? '更新关键帧' : '添加关键帧' }}</button>
      <button v-if="hasKey" type="button" :disabled="disabled || playing" @click="emit('removeKey')">删除关键帧</button>
      <button v-if="currentTrack" type="button" :disabled="disabled || playing" @click="emit('removeTrack')">移除轨道</button>
      <button type="button" class="export" :disabled="disabled || !tracks.length" @click="emit('export')">导出视频到画布</button>
    </div>
    <div class="lanes">
      <div class="lane ruler">
        <span>轨道</span>
        <div class="rail">
          <span v-for="tick in divisions" :key="tick" class="tick" :style="{ left: percent(tick) }">{{ tick }}s</span>
          <input aria-label="时间轴播放头" type="range" min="0" :max="timeline.duration"
            :step="1 / timeline.fps" :value="time" :disabled="disabled"
            @input="emit('seek', ($event.target as HTMLInputElement).valueAsNumber)" />
        </div>
      </div>
      <div v-for="{ track, name } in tracks" :key="track.targetId" class="lane">
        <button type="button" class="name" :aria-pressed="track.targetId === activeTarget" :disabled="disabled"
          @click="emit('track', track)">{{ track.kind === 'camera' ? '机位' : '物件' }} · {{ name }}</button>
        <div class="rail key-rail">
          <i class="playhead" :style="{ left: 'calc(' + percent(time) + ' - 1px)' }" />
          <button v-for="key in track.keys" :key="key.time" type="button" class="key"
            :style="{ left: percent(key.time) }" :disabled="disabled"
            :title="name + ' · ' + key.time.toFixed(2) + ' 秒'" :aria-label="name + ' · ' + key.time.toFixed(2) + ' 秒'"
            :aria-pressed="track.targetId === activeTarget && Math.abs(key.time - time) < 0.00001"
            @click="emit('track', track, key.time)" />
        </div>
      </div>
      <p v-if="!tracks.length">选中人物、物件或机位，在不同时间添加关键帧。</p>
    </div>
  </section>
</template>

<style scoped>
.timeline { border-top: 1px solid #3d4147; background: #1d2024; flex: 0 0 auto; max-height: 32dvh; overflow: auto; }
.controls { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; padding: 7px 12px; }
.controls strong { margin-right: 4px; font-size: 13px; }
.controls button, .controls input, .controls select { color: #e5e9e7; font: inherit; font-size: 12px; background: #2c3035; border: 1px solid #494f57; border-radius: 5px; padding: 4px 7px; }
.controls input[type=number] { width: 65px; }
.controls input[type=checkbox] { accent-color: #66bdd9; }
.controls label { display: flex; align-items: center; gap: 4px; color: #b6c4bf; font-size: 12px; }
.controls button { cursor: pointer; }
.controls button:disabled, .name:disabled { opacity: .5; cursor: default; }
.controls .export { margin-left: auto; background: #285671; }
.lanes { padding: 0 21px 6px 12px; }
.lanes p { color: #b6c4bf; margin: 5px 0; font-size: 12px; }
.lane { display: grid; grid-template-columns: minmax(114px, 17%) minmax(0, 1fr); gap: 12px; min-height: 25px; border-top: 1px solid #35393e; align-items: center; }
.ruler { font-size: 11px; color: #b6c4bf; }
.rail { position: relative; margin: 0 8px; }
.ruler .rail { height: 30px; }
.tick { position: absolute; top: 1px; }
.ruler input { position: absolute; width: calc(100% + 14px); margin: 0 -7px; bottom: 1px; height: 12px; accent-color: #78c7eb; cursor: ew-resize; }
.name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; background: none; border: 0; color: #c7d3d9; cursor: pointer; font: inherit; font-size: 12px; }
.name[aria-pressed=true] { color: #8bdaeb; }
.key-rail { background: #24363e; height: 20px; border-radius: 3px; }
.key { position: absolute; top: 5px; width: 10px; height: 10px; transform: translateX(-50%) rotate(45deg); padding: 0; border: 1px solid #dcecde; background: #5ca9c4; border-radius: 1px; cursor: pointer; }
.key[aria-pressed=true] { background: #ffd273; border-color: #fff3cf; }
.playhead { position: absolute; inset-block: 0; width: 1px; background: #9cdeff; pointer-events: none; }
</style>
