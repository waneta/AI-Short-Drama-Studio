<script setup lang="ts">
import {computed,onBeforeUnmount,onMounted,ref,shallowRef} from 'vue'
import {originalText} from '@/services/knowledge/api'
import {describeSource,scanSource,applyCleanup,type CleanupLine} from '@/services/knowledge/cleanup'
import type {SourceInfo} from '@/services/knowledge/types'

const props=defineProps<{workId:string;version:SourceInfo;latest:boolean;disabled:boolean}>()
const emit=defineEmits<{replace:[text:string,expectedVersion:number]}>()
const data=shallowRef<ReturnType<typeof describeSource>>()
const scan=shallowRef<Awaited<ReturnType<typeof scanSource>>>()
const selected=ref(new Set<number>())
const error=ref(''),show=ref(false),page=ref(0),filter=ref(''),scroll=ref<HTMLDivElement>()
const controller=new AbortController()
let raw=''
const rows=computed(()=>scan.value?.lines||[])
const filtered=computed(()=>filter.value?rows.value.filter(x=>x.kind===filter.value):rows.value)
const pageSize=12
const visible=computed(()=>filtered.value.slice(page.value*pageSize,(page.value+1)*pageSize))
const pages=computed(()=>Math.ceil(filtered.value.length/pageSize))
function go(n:number){page.value=n;if(scroll.value)scroll.value.scrollTop=0}
function context(row:CleanupLine){
  const before=raw.slice(Math.max(0,row.start-120),row.start).trim().split(/[\r\n]+/).at(-1)
  const after=raw.slice(row.end,row.end+120).trim().split(/[\r\n]+/)[0]
  return {before,after}
}
function save(){
  if(!props.latest||props.disabled||!selected.value.size||!scan.value)return
  error.value=''
  if(!confirm('从第 '+props.version.version+' 版移除勾选的 '+selected.value.size+' 行并保存为新版？原文仍可完整查看或导出，受影响的资料需重新核对。'))return
  try{emit('replace',applyCleanup(raw,scan.value.lines,selected.value),props.version.version)}
  catch(ex:any){error.value=ex.message}
}
onMounted(async()=>{
  const signal=controller.signal
  try{
    raw=await originalText(props.workId,props.version.version)
    signal.throwIfAborted()
    data.value=describeSource(props.version.name,raw)
    scan.value=await scanSource(raw,signal)
  }catch(ex:any){if(!signal.aborted)error.value=ex.message||'原文读取失败。'}
})
onBeforeUnmount(()=>controller.abort())
</script>
<template>
  <section class="kb-stack inspect">
    <p role="alert" v-if="error" class="kb-warn">{{error}}</p>
    <div v-if="data" class="kb-note">
      <h4>《{{data.title}}》 <small>{{data.fromFilename?'按文件名识别':'按卷首识别'}}</small></h4>
      <p>作者 · {{data.author||'未识别'}}　全书 {{data.chars.toLocaleString('zh-CN')}} 字</p>
      <small>含标题和标点，不计空白。识别结果仅供核对，作品名称保持不变。</small>
    </div>
    <small v-if="!scan&&!error" role="status">{{data?'正在本机检查广告和重复段落…':'正在读取本版原文…'}}</small>
    <template v-if="scan">
      <small v-if="scan.partial" class="kb-warn">原文行数较多，仅显示部分线索，请一并核对原文。</small>
      <div class="kb-row" v-if="rows.length">
        <button :aria-expanded="show" @click="show=!show">{{show?'收起清理建议':'预览清理建议'}}</button>
        <small>{{rows.length.toLocaleString('zh-CN')}} 行待核对</small>
      </div>
      <small v-else>未发现常见广告或整行重复的长段落。</small>
      <template v-if="show">
        <small>对照前后文，只勾选需要移除的行。重复段落仅标记第二次及以后的出现，可能是有意复述。</small>
        <div class="kb-row">
          <select v-model="filter" aria-label="筛选清理建议" @change="go(0)">
            <option value="">全部</option><option>疑似广告</option><option>重复段落</option>
          </select>
          <small>{{filtered.length}} 行</small>
          <button v-if="selected.size" class="kb-flat kb-push" @click="selected.clear()" :disabled="disabled">清空勾选</button>
        </div>
        <div ref="scroll" class="kb-scroll">
          <article v-for="row in visible" :key="row.line">
            <label class="kb-inline">
              <input type="checkbox" :disabled="disabled||!latest" v-model="selected" :value="row.line"
                :aria-label="'移除原文第 '+row.line+' 行'">
              <strong>第 {{row.line}} 行 · {{row.kind}}</strong>
              <small v-if="row.firstLine">首次在第 {{row.firstLine}} 行</small>
            </label>
            <small v-if="context(row).before">{{context(row).before}}</small>
            <p class="kb-prose" :class="{remove:selected.has(row.line)}">{{raw.slice(row.start,row.end).trim()}}</p>
            <small v-if="context(row).after">{{context(row).after}}</small>
          </article>
          <small v-if="!visible.length">没有此类建议。</small>
        </div>
        <div class="kb-row" v-if="pages>1">
          <button :disabled="page===0" @click="go(page-1)">上一页</button>
          <small>{{page+1}} / {{pages}}</small>
          <button :disabled="page+1>=pages" @click="go(page+1)">下一页</button>
        </div>
        <small v-if="!latest">旧版仅供查阅。请回到最新版再清理。</small>
        <small v-else-if="disabled">当前任务完成后，可以保存为新版。</small>
        <div v-if="latest" class="kb-row">
          <span>已勾选移除 {{selected.size}} 行</span>
          <button class="kb-primary kb-push" :disabled="disabled||!selected.size" @click="save">保存为新版本</button>
        </div>
      </template>
    </template>
  </section>
</template>
<style scoped>
.inspect.kb-stack {gap:10px}
.inspect .kb-scroll {max-height:34vh;overscroll-behavior:contain}
.inspect .kb-scroll article {padding:10px 6px}
.inspect .kb-scroll label {margin-bottom:6px}
.inspect .kb-scroll small {display:block;line-height:1.55}
.inspect .kb-scroll .kb-prose {margin:5px 0;line-height:1.7}
.inspect .kb-scroll .remove {color:#ffc399;text-decoration:line-through}
</style>
