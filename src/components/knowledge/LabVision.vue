<script setup lang="ts">
import {computed,onBeforeUnmount,ref,shallowRef,watch} from 'vue'
import type {Work} from '@/services/knowledge/types'
import {clock} from '@/services/knowledge/lab'
import {imageModel} from '@/services/knowledge/assets'
import {checkVisionScope,rankLabFrames,visionEntries,type VisionHit} from '@/services/knowledge/labVision'
const props=defineProps<{work:Work;disabled:boolean}>()
const emit=defineEmits<{select:[id:string];busy:[flag:boolean]}>()
const expanded=ref(false),checking=ref(false),model=ref(''),error=ref(''),mode=ref<'text'|'frame'>('text')
const query=ref(''),reference=ref(''),notice=ref(''),progress=ref('')
const choices=computed(()=>visionEntries(props.work))
const hits=shallowRef<VisionHit[]>([]),controller=shallowRef<AbortController>()
const cache=new Map<string,number[]>(),hasCache=ref(false),stopping=ref(false)
let token=0
function clear(){
  token++
  controller.value?.abort()
  hits.value=[];cache.clear();hasCache.value=false;notice.value=error.value='';checking.value=false
}
function reset(){
  clear()
  expanded.value=false
  reference.value=query.value=model.value=''
}
watch(()=>[props.work.id,props.work.revision],reset)
watch([query,reference,mode],()=>{hits.value=[];notice.value=''})
onBeforeUnmount(reset)
async function detect(){
  clear()
  checking.value=true;model.value=''
  const task=token
  try{
    const name=await imageModel()
    if(task===token)model.value=name
  }catch{if(task===token)error.value='本机图文模型不可用，请检查服务配置。'}
  finally{if(task===token)checking.value=false}
}
function toggle(){
  if(expanded.value)reset()
  else{expanded.value=true;void detect()}
}
async function search(){
  const input=mode.value==='text'?{text:query.value.trim()}:{sourceId:reference.value}
  const label='text' in input?'查询文字「'+input.text+'」':'所选参考画面'
  if(props.disabled||controller.value||!model.value||
    !confirm('使用本机模型 '+model.value+' 比对 '+choices.value.length+' 份授权画面？将处理'+label+'和已授权的裁剪图或视频参考帧，不发送原片和笔记。'))return
  const turn=++token,abort=new AbortController()
  hits.value=[];notice.value=error.value=''
  progress.value='核对素材用途…';controller.value=abort;emit('busy',true)
  try{
    const result=await rankLabFrames(props.work,model.value,input,cache,abort.signal,label=>progress.value=label)
    if(token!==turn)return
    hasCache.value=cache.size>0
    hits.value=result.hits
    notice.value='匹配 '+result.hits.length+' 项 · 按余弦相似度排列，分数仅供比较。'+
      (result.missed.length?'跳过 '+result.missed.length+' 份无法读取的原件。':'')
  }catch(e:any){
    if(turn===token){
      const message=abort.signal.aborted?'已停止查找。':e.message
      clear();error.value=message
    }
  }finally{stopping.value=false;controller.value=undefined;emit('busy',false)}
}
function stop(){
  stopping.value=true
  progress.value='当前本机请求结束后停止，不再处理后续画面。'
  controller.value?.abort()
}
async function choose(id:string){
  const turn=token
  try{
    await checkVisionScope(props.work)
    if(turn===token)emit('select',id)
  }catch(e:any){if(turn===token){clear();error.value=e.message}}
}
// Invalidate idle rankings if another tab changes usage permissions.
watch(hasCache,(active,_,cleanup)=>{
  if(!active)return
  let reading=false,closed=false
  async function recheck(){
    if(reading||document.hidden||controller.value)return
    reading=true
    try{
      await checkVisionScope(props.work)
    }catch(e:any){if(!closed){clear();error.value=e.message||'无法核对授权，已清除本次比对。'}}
    finally{reading=false}
  }
  const timer=window.setInterval(recheck,6000)
  window.addEventListener('focus',recheck)
  cleanup(()=>{closed=true;window.clearInterval(timer);window.removeEventListener('focus',recheck)})
})
</script>
<template>
  <section class="vision kb-stack" aria-label="按画面查找">
    <div class="kb-row">
      <button :disabled="disabled" class="kb-flat" :aria-expanded="expanded" @click="toggle">{{expanded?'收起并清除比对':'按画面查找'}}</button>
      <small v-if="!expanded">可用文字或参考帧找相似片段</small>
      <small v-else-if="checking">正在检查本机模型…</small>
      <small v-else-if="model">本机 · {{model}} · {{choices.length}} 份画面</small>
      <button class="kb-flat kb-push" v-if="expanded&&!checking" :disabled="disabled" @click="detect">重新检测</button>
    </div>
    <template v-if="expanded">
      <p v-if="error" class="kb-warn" role="alert">{{error}}</p>
      <small v-if="!checking&&!model&&!error">未配置本机图文模型，仍可使用关键词和时间码查找。</small>
      <small v-else-if="model&&!choices.length">请先在图片或视频的「编辑标注与用途」中允许发送给模型。</small>
      <template v-else-if="model">
        <small>只比对勾选「发送给模型」的图片和选定视频帧，有框选时只用框内画面。向量留在此面板，收起即清除。</small>
        <form class="kb-row" @submit.prevent="search">
          <select v-model="mode" aria-label="画面检索方式" :disabled="disabled">
            <option value="text">文字找画面</option><option value="frame">画面找相似</option>
          </select>
          <input v-if="mode==='text'" v-model="query" :disabled="disabled" class="kb-grow" aria-label="描述想找的画面" maxlength="500" required placeholder="例如，雨夜里一盏逆光的灯">
          <select v-else v-model="reference" class="kb-grow" :disabled="disabled" required aria-label="选择检索参考帧">
            <option value="">选择参考画面</option>
            <option v-for="s in choices" :key="s.id" :value="s.id">{{s.title}} · {{s.frame==null?'图片':clock(s.frame)}}</option>
          </select>
          <button class="kb-primary" :disabled="disabled||(mode==='text'?!query.trim():!reference||choices.length<2)">比对画面</button>
        </form>
        <small v-if="mode==='frame'&&choices.length<2">以图找图至少需要两份已授权画面。</small>
        <div v-if="controller" class="kb-row" role="status"><span>{{progress}}</span>
          <button @click="stop" :disabled="stopping">停止查找</button></div>
        <small role="status" v-if="notice">{{notice}}</small>
        <div v-if="hits.length" class="matches kb-scroll">
          <button v-for="hit in hits" :key="hit.source.id" @click="choose(hit.source.id)" :disabled="disabled">
            {{hit.source.title}} · {{hit.source.frame==null?'图片':clock(hit.source.frame)}} · {{hit.score.toFixed(3)}} ↗
          </button>
        </div>
      </template>
    </template>
  </section>
</template>
<style scoped>
.vision{gap:9px}
.vision .kb-flat{font-size:13px;padding:5px 0}
.vision[aria-label]:has(form){border:1px solid var(--kb-line);border-radius:13px;padding:12px}
.vision select,.vision input{max-width:100%;min-width:0}
.matches{display:flex;flex-wrap:wrap;gap:8px;max-height:165px}
.matches button{font-size:13px;overflow-wrap:anywhere;text-align:left;max-width:100%}
</style>
