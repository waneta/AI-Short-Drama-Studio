<script setup lang="ts">
import {computed,onBeforeUnmount,ref,shallowRef,watch} from 'vue'
import {useProjectStore} from '@/stores'
import {assetFileUrl,isDesktop} from '@/services/desktop'
import {listProjectAssetMetadata,loadAssetBlob} from '@/services/storage'
import {assetAbsPathInDir} from '@/services/storage/fs'
import {findImages,historicalImages} from '@/services/knowledge/generationHistory'
import {getWork} from '@/services/knowledge/api'
import type {Work} from '@/services/knowledge/types'

const props=defineProps<{work:Work}>()
const store=useProjectStore()
const entries=shallowRef<ReturnType<typeof historicalImages>>([])
const episodes=computed(()=>props.work.episodes.filter(e=>e.projectId).sort((a,b)=>a.order-b.order))
const model=ref(''),episode=ref(''),query=ref(''),busy=ref(false),error=ref(''),note=ref('')
const models=computed(()=>[...new Set(entries.value.map(r=>r.model))])
const matches=computed(()=>findImages(entries.value,query.value,episode.value,model.value))
const page=ref(0),size=8
const pages=computed(()=>Math.max(1,Math.ceil(matches.value.length/size)))
const visible=computed(()=>matches.value.slice(page.value*size,(page.value+1)*size))
const urls=ref<Record<string,string>>({})
const failed=ref<Record<string,boolean>>({})
let request=0
async function load(){
  const marker=++request
  error.value='';note.value='';busy.value=true;entries.value=[]
  const work=props.work
  try{
    const ids=new Set(episodes.value.map(e=>e.projectId))
    const projects=store.allProjects.filter(p=>ids.has(p.id))
    if(!projects.length)return
    const assets=await listProjectAssetMetadata(projects)
    if(marker!==request)return
    const current=await getWork(work.id)
    if(current.revision!==work.revision)throw Error('作品关联已更新，请重新打开本作品后查看。')
    if(marker===request)entries.value=historicalImages(current.episodes,projects,assets)
  }catch(e){
    if(marker===request)error.value=e instanceof Error?e.message:'读取出图记录失败，请刷新。'
  }finally{if(marker===request)busy.value=false}
}
watch([()=>props.work.id,()=>props.work.revision,()=>store.allProjects.map(p=>p.id).join('/')],()=>{
  model.value='';episode.value='';query.value=''
  void load()
},{immediate:true})
watch(matches,()=>{page.value=0;note.value=''})
watch(visible,async(rows,_,cleanup)=>{
  const allocated:string[]=[]
  let alive=true
  cleanup(()=>{alive=false;allocated.forEach(url=>URL.revokeObjectURL(url))})
  urls.value={};failed.value={}
  // Limit decoded originals to the current page and never switch project.
  for(const {asset,folder} of rows){
    if(!alive)return
    let src=''
    try{
      if(isDesktop()){
        const path=folder&&await assetAbsPathInDir(folder,asset.id)
        if(path)src=assetFileUrl(path)
      }else{
        const blob=await loadAssetBlob(asset.id)
        if(!alive)return
        if(blob?.size){src=URL.createObjectURL(blob);allocated.push(src)}
      }
    }catch{ /* Preserve the text log when the original is missing. */ }
    if(!alive)return
    if(src)urls.value[asset.id]=src
    else failed.value[asset.id]=true
  }
})
async function copyPrompt(text:string){
  try{await navigator.clipboard.writeText(text);note.value='已复制提示词。使用前请核对新镜头的素材编号。'}
  catch{note.value='浏览器没有开放剪贴板，请展开提示词手动复制。'}
}
onBeforeUnmount(()=>{request++})
</script>
<template>
  <section class="history kb-panel kb-stack" aria-label="历史出图检索">
    <div class="kb-row">
      <strong>本剧历史出图 · {{matches.length}} 张</strong>
      <button class="kb-push" :disabled="busy" @click="load">刷新记录</button>
    </div>
    <small>仅作者查看，包含本剧关联画布中仍保留的生成图片。复制提示词或下载原图后，可自行选用。</small>
    <div class="kb-row">
      <input class="kb-grow" type="search" v-model="query" aria-label="检索历史出图" placeholder="提示词、文件名、镜头或模型">
      <select v-model="episode" aria-label="历史出图分集"><option value="">全部关联分集</option>
        <option v-for="e in episodes" :key="e.id" :value="e.projectId">第 {{e.order}} 集 · {{e.title}}</option>
      </select>
      <select v-model="model" aria-label="历史出图模型"><option value="">全部模型</option>
        <option v-for="m in models" :key="m" :value="m">{{m}}</option>
      </select>
    </div>
    <p v-if="error" role="alert" class="kb-warn">{{error}}</p>
    <p v-else-if="busy">正在读取关联分集…</p>
    <p v-else-if="!entries.length">暂无出图记录。先在「分集与画布」关联已有项目。</p>
    <p v-else-if="!matches.length">没有匹配图片，可更换关键词或清除筛选。</p>
    <small v-if="note" role="status">{{note}}</small>
    <div class="grid">
      <article v-for="r in visible" :key="r.asset.id" class="kb-stack">
        <small v-if="failed[r.asset.id]">原图不可用，仍可查看记录。</small>
        <img v-else-if="urls[r.asset.id]" loading="lazy" :src="urls[r.asset.id]" :alt="r.asset.filename" @error="failed[r.asset.id]=true">
        <strong>{{r.label}}</strong>
        <small>{{r.model}} · {{r.asset.width}} × {{r.asset.height}} · {{new Date(r.asset.createdAt).toLocaleDateString()}}</small>
        <details v-if="r.prompt"><summary>查看提示词</summary><p>{{r.prompt}}</p></details>
        <small v-else>这张图未记录提示词</small>
        <div class="kb-row">
          <button v-if="r.prompt" @click="copyPrompt(r.prompt)">复制提示词</button>
          <a v-if="urls[r.asset.id]&&!failed[r.asset.id]" :download="r.asset.filename" :href="urls[r.asset.id]">下载原图</a>
        </div>
      </article>
    </div>
    <div v-if="pages>1" class="kb-row">
      <button :disabled="!page" @click="page--">上一页</button>
      <small>{{page+1}} / {{pages}}</small>
      <button :disabled="page+1>=pages" @click="page++">下一页</button>
    </div>
  </section>
</template>
<style scoped>
.history,.grid article{min-width:0;overflow-wrap:anywhere}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(210px,100%),1fr));gap:12px;align-items:start}
.grid article{padding:10px;border:1px solid var(--color-border);border-radius:10px;gap:7px}
.grid img{width:100%;aspect-ratio:4/3;object-fit:contain;border-radius:6px;background:var(--color-bg-0)}
.grid a{color:var(--color-accent)}
.grid p{max-height:200px;overflow:auto;white-space:pre-wrap}
.history input,.history select,.history button{max-width:100%;box-sizing:border-box;min-width:0;font:inherit;padding:7px 10px;background:var(--color-bg-2);color:var(--color-text-1);border-radius:8px;border:1px solid var(--color-border)}
.history button,.history summary{cursor:pointer}
.history small{color:var(--color-text-2)}
</style>
