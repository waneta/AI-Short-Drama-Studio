<script setup lang="ts">
import {computed,ref,shallowRef,watch} from 'vue'
import type {Chunk,Work,SourceInfo} from '@/services/knowledge/types'
import {readChapter} from '@/services/knowledge/api'
import {acceptReview,factKey,factKind,reviewChapter,type Fact} from '@/services/knowledge/review'
const props=defineProps<{work:Work;info:SourceInfo;queue:Fact[];disabled:boolean;persist:(w:Work)=>Promise<Work>}>()
const emit=defineEmits<{go:[row:Fact];saved:[saved:Work,count:number];busy:[value:boolean]}>()
const opened=ref(false),chapter=ref(0),chunks=shallowRef<Chunk[]>(),err=ref(''),loading=ref(false)
const keys=ref<string[]>([]),page=ref(0),issues=ref(false)
const chapters=computed(()=>{
  const counts=new Map<number,number>()
  for(const row of props.queue){
    const n=row.source?.chapter
    if(n&&props.info.chapters[n-1])counts.set(n,1+(counts.get(n)||0))
  }
  return [...counts.entries()].sort((a,b)=>a[0]-b[0])
})
watch(chapters,rows=>{
  if(!rows.some(([n])=>n===chapter.value))chapter.value=rows[0]?.[0]||0
},{immediate:true})
watch([opened,chapter,()=>props.work.id,()=>props.work.revision,()=>props.info.version],async(_,__,cleanup)=>{
  let cancelled=false
  cleanup(()=>{cancelled=true})
  page.value=0;keys.value=[];chunks.value=undefined;err.value='';loading.value=false
  if(!opened.value||!chapter.value)return
  loading.value=true
  try{
    const result=await readChapter(props.work.id,chapter.value,props.info.version)
    if(!cancelled)chunks.value=result
  }catch{if(!cancelled)err.value='无法读取本章原文，请重新打开或逐条核对。'}
  finally{if(!cancelled)loading.value=false}
})
const rows=computed(()=>chunks.value?reviewChapter(props.work,props.info,chapter.value,chunks.value):[])
const eligible=computed(()=>rows.value.filter(r=>!r.issue))
const blocked=computed(()=>rows.value.filter(r=>r.issue))
const size=25
const list=computed(()=>issues.value?blocked.value:eligible.value)
const visible=computed(()=>list.value.slice(page.value*size,page.value*size+size))
watch([issues,page],()=>{keys.value=[]})
watch(issues,()=>page.value=0)
async function accept(){
  if(props.disabled||!keys.value.length||!chunks.value||issues.value)return
  const rev=props.work.revision,ver=props.info.version,n=chapter.value,count=keys.value.length
  if(!confirm('确认已读原段和设定，采用本页选中的 '+count+' 项？其余资料仍待核对。'))return
  emit('busy',true)
  err.value=''
  try{
    const next=acceptReview(props.work,props.info,n,chunks.value,keys.value,rev,ver)
    emit('saved',await props.persist(next),count)
  }catch(e:any){err.value=e.message}
  finally{emit('busy',false)}
}
</script>
<template>
  <details v-if="chapters.length" class="kb-panel batch" @toggle="opened=($event.currentTarget as HTMLDetailsElement).open">
    <summary>分组核对 · {{chapters.length}} 章有待核资料</summary>
    <div class="kb-stack" v-if="opened">
      <p>按原文段落筛选。名称或关系能在原段找到，且未发现同名、状态冲突等疑点，才可成组采用。请逐条看过内容再勾选。</p>
      <div class="kb-row">
        <select v-model="chapter" aria-label="选择核对章节" class="kb-grow">
          <option v-for="[n,count] in chapters" :key="n" :value="n">{{info.chapters[n-1].title}} · {{count}} 项</option>
        </select>
        <button :aria-pressed="!issues" @click="issues=false">可成组核对 {{eligible.length}}</button>
        <button :aria-pressed="issues" @click="issues=true">需单独核对 {{blocked.length}}</button>
      </div>
      <small class="kb-warn" v-if="disabled">请先保存当前编辑或等待保存完成。</small>
      <p role="alert" class="kb-warn" v-if="err">{{err}}</p>
      <p v-if="loading">正在核对原段…</p>
      <template v-else-if="chunks">
        <p v-if="!visible.length">{{issues?'本章没有需要单独核对的资料。':'本章暂时没有可成组采用的资料。可先单独核对姓名、别名和关联档案。'}}</p>
        <div class="kb-scroll" v-else>
          <article v-for="item in visible" :key="factKey(item.row)">
            <div class="kb-row">
              <label class="kb-inline">
                <input v-if="!item.issue" type="checkbox" v-model="keys" :value="factKey(item.row)" :disabled="disabled">
                <small>{{factKind(item.row)}} · 第 {{item.row.source?.paragraph}} 段</small>
                <strong>{{item.label}}</strong>
              </label>
              <span class="kb-warn" v-if="item.issue">{{item.issue}}</span>
              <button class="kb-push" @click="emit('go',item.row)" :disabled="disabled">查看详情 ↓</button>
            </div>
            <p v-if="item.detail">{{item.detail}}</p>
            <small v-if="item.passage" class="kb-prose">{{item.passage}}</small>
          </article>
        </div>
        <div class="kb-row" v-if="list.length">
          <template v-if="!issues">
            <button :disabled="disabled" @click="keys=keys.length===visible.length?[]:visible.map(i=>factKey(i.row))">{{keys.length===visible.length?'取消本页勾选':'勾选本页'}}</button>
            <button class="kb-primary" :disabled="disabled||!keys.length" @click="accept">核实并采用 {{keys.length}} 项</button>
          </template>
          <template v-if="list.length>size">
            <button class="kb-push" :disabled="!page" @click="page--">上一组</button>
            <small>{{page+1}} / {{Math.ceil(list.length/size)}}</small>
            <button :disabled="(page+1)*size>=list.length" @click="page++">下一组</button>
          </template>
        </div>
      </template>
    </div>
  </details>
</template>
<style scoped>
.batch summary{color:var(--kb-accent);font-weight:600}
.batch .kb-stack{margin-top:12px}
.batch .kb-scroll{max-height:42vh}
.batch .kb-prose{display:block;margin-top:6px;padding-left:12px;border-left:2px solid var(--kb-line)}
.batch button{font-size:13px;padding:6px 10px}
</style>
