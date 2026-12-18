<script setup lang="ts">
import {computed,onBeforeUnmount,ref,shallowRef,watch} from 'vue'
import {clock,type Box,type LabMedia,type LabSource} from '@/services/knowledge/lab'
import {cropFrame,readLabMedia} from '@/services/knowledge/labMedia'
import type {Work} from '@/services/knowledge/types'
const props=defineProps<{work:Work;media:LabMedia;file?:Blob;source?:LabSource;edit?:boolean}>()
const emit=defineEmits<{select:[fields:Partial<LabSource>]}>()
const data=shallowRef<Blob>(),url=ref(''),preview=ref(''),error=ref('')
const player=ref<HTMLMediaElement>(),mark=ref(false),drawing=ref<Box>()
const from=computed(()=>props.source?.range?.[0]||0),to=computed(()=>props.source?.range?.[1]??props.media.duration??0)
const selection=computed(()=>drawing.value||props.source?.box)
const overlay=computed(()=>{
  const b=selection.value
  return b?{left:b[0]*100+'%',top:b[1]*100+'%',width:b[2]*100+'%',height:b[3]*100+'%'}:undefined
})
let timer:number|undefined,version=0
function clearPreview(){version++;if(preview.value)URL.revokeObjectURL(preview.value);preview.value=''}
function pause(){
  if(timer!==undefined)window.clearInterval(timer)
  timer=undefined
  player.value?.pause()
}
onBeforeUnmount(()=>{pause();clearPreview()})
watch([()=>props.media.key,()=>props.work.id,()=>props.file],async(_,__,cleanup)=>{
  let canceled=false
  pause();clearPreview()
  cleanup(()=>{canceled=true;if(url.value)URL.revokeObjectURL(url.value)})
  error.value='';data.value=undefined;url.value='';mark.value=false
  try{
    const blob=props.file||await readLabMedia(props.work,props.media)
    if(canceled)return
    data.value=blob;url.value=URL.createObjectURL(blob)
  }catch(e:any){if(!canceled)error.value=e.message}
},{immediate:true})
watch([()=>props.source?.box,()=>props.source?.range,()=>props.source?.frame],clearPreview)
function seek(ms:number){if(player.value){pause();player.value.currentTime=ms/1000}}
async function play(){
  const media=player.value
  if(!media)return
  mark.value=false;error.value=''
  seek(from.value)
  try{
    await media.play()
    if(media!==player.value||media.paused)return
    timer=window.setInterval(()=>{if(media.currentTime*1000>=to.value||media.paused)pause()},20)
  }catch{error.value='播放失败，请检查文件格式。'}
}
function locate(pos:0|1|2,value?:string){
  if(!props.edit||!props.media.duration)return
  const ms=value==null?Math.round((player.value?.currentTime||0)*1000):Math.round(Number(value)*1000)
  const lo=pos===0?ms:from.value,hi=pos===1?ms:to.value
  const frame=pos===2?ms:Math.max(lo,Math.min(hi-1,props.source?.frame||0))
  if(!Number.isFinite(ms)||hi>props.media.duration||lo<0||hi<=lo||frame<lo||frame>=hi){error.value='起点要早于终点，参考帧须在片段内。';return}
  error.value=''
  emit('select',{range:[lo,hi],...(props.media.kind==='video'?{frame}:{})})
  seek(ms)
}
let start:number[]=[]
function point(e:PointerEvent){
  const rect=(e.currentTarget as HTMLElement).getBoundingClientRect()
  const norm=(n:number)=>Math.max(0,Math.min(1,n))
  return [norm((e.clientX-rect.left)/rect.width),norm((e.clientY-rect.top)/rect.height)]
}
function down(e:PointerEvent){
  if(e.button!==0||!e.isPrimary)return
  start=point(e)
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}
function move(e:PointerEvent){
  if(!start.length||!(e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId))return
  const [x,y]=point(e),[ax,ay]=start
  drawing.value=[Math.min(ax,x),Math.min(ay,y),Math.abs(ax-x),Math.abs(ay-y)]
}
function finish(){
  const box=drawing.value
  if(box&&box[2]>.01&&box[3]>.01){emit('select',{box});mark.value=false}
  start=[];drawing.value=undefined
}
async function display(){
  if(!data.value||props.media.kind==='audio')return
  clearPreview()
  const token=version
  try{
    const frame=await cropFrame(data.value,props.media.kind,props.source?.frame||0,props.source?.box)
    if(token===version)preview.value=URL.createObjectURL(frame)
  }catch(e:any){if(token===version)error.value=e.message}
}
</script>
<template>
  <div class="lab-media kb-stack">
    <small v-if="error" role="alert" class="kb-warn">{{error}}</small>
    <small v-else-if="!url">正在核对原件…</small>
    <template v-if="url">
      <div class="stage">
        <div class="surface">
          <img v-if="media.kind==='image'" :src="url" :alt="media.file" draggable="false">
          <video v-else-if="media.kind==='video'" ref="player" :src="url" controls playsinline @loadedmetadata="seek(source?.frame??from)"/>
          <audio v-else ref="player" :src="url" controls @loadedmetadata="seek(from)"/>
          <div v-if="overlay" class="region" :style="overlay"/>
          <div v-if="mark" class="draw" @pointerdown="down" @pointermove="move" @pointerup="finish" @pointercancel="start=[];drawing=undefined"/>
        </div>
      </div>
      <div v-if="source?.range" class="kb-row">
        <button type="button" @click="play">播放片段</button>
        <small>{{clock(from)}} — {{clock(to)}}</small>
        <button type="button" class="kb-flat" v-if="source.frame!=null" @click="seek(source.frame)">参考帧 {{clock(source.frame)}}</button>
      </div>
      <div v-if="source?.range&&edit" class="kb-form">
        <div v-for="(label,i) in ['起点','终点','参考帧'].slice(0,media.kind==='video'?3:2)" :key="label" class="locator">
          <button type="button" @click="locate(i as 0|1|2)">此处设为{{label}}</button>
          <label class="kb-inline"><input type="number" min="0" :max="(media.duration||0)/1000" step=".001"
            :aria-label="label+'秒数'" :value="[from,to,source.frame||0][i]/1000"
            @change="locate(i as 0|1|2,($event.target as HTMLInputElement).value)">秒</label>
        </div>
      </div>
      <div v-if="source&&media.kind!=='audio'" class="kb-row">
        <button v-if="edit" type="button" :aria-pressed="mark" @click="seek(source.frame||0);mark=!mark">{{mark?'拖动框选，点此退出':'框选画面'}}</button>
        <button v-if="edit&&source.box" type="button" @click="emit('select',{box:undefined})">恢复全图</button>
        <button type="button" class="kb-flat" @click="display">预览试拍参考图</button>
      </div>
      <img v-if="preview" :src="preview" alt="本机截取的参考图" class="preview">
    </template>
  </div>
</template>
<style scoped>
.lab-media{gap:10px}
.stage{display:flex;justify-content:center;align-items:center;padding:8px;background:#10151d;border-radius:12px;overflow:hidden}
.surface{position:relative;max-width:100%;overflow:hidden;line-height:0}
video,img,audio{display:block;max-width:100%;max-height:340px}
.preview{max-height:170px;border-radius:8px}
.draw,.region{position:absolute}
.draw{inset:0;background:#121b2a12;cursor:crosshair;touch-action:none}
.region{border:2px solid var(--kb-accent);box-shadow:0 0 0 2000px #0007;pointer-events:none}
.locator{display:grid;gap:5px}
.lab-media .kb-form{grid-template-columns:repeat(auto-fit,minmax(120px,1fr))}
.lab-media input{min-width:0;width:76%;padding:5px 7px}
.lab-media button{font-size:13px;padding:6px 9px}
</style>
