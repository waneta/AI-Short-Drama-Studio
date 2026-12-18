<script setup lang="ts">
import {onMounted,shallowRef,ref} from 'vue'
import {useRouter} from 'vue-router'
import {listWorks} from '@/services/knowledge/api'
import type {WorkSummary} from '@/services/knowledge/types'
import HomeIcon from '@/components/common/HomeIcon.vue'
const router=useRouter()
const works=shallowRef<WorkSummary[]>([])
const loading=ref(true),error=ref('')
const tools=[
  ['graph','创作图谱','canvas'],['atlas','全剧脉络','script'],['memories','作品记忆','script'],['discuss','一起构思','edit'],
  ['plan','改编规划','script'],['episodes','分集与画布','canvas'],['match','本集备料','image'],
  ['looks','角色造型','star'],['stages','场景与片场','film'],['skills','招式与特效','wand'],
  ['decisions','制作决定','edit'],['delivery','交接与审核','download'],
  ['lab','灵感与试拍','wand'],['library','跨作品记忆','library'],
  ['releases','成片追溯','film'],['feedback','发布复盘','history']
] as const
async function load(){
  loading.value=true;error.value=''
  try{works.value=await listWorks()}catch(e:any){error.value=e.message}
  finally{loading.value=false}
}
function open(work:string,tab?:string){void router.push({path:'/knowledge',query:{work,tab}})}
onMounted(load)
</script>
<template>
  <div class="shelf">
    <p v-if="loading">正在读取本机作品…</p>
    <p v-else-if="error" role="alert">{{error}} <button @click="load">重试</button></p>
    <article v-else-if="!works.length"><h3>从灵感或小说开始</h3><p>原创 IP 可直接记录想法，也可以导入小说建立人物和剧情图谱。</p><button @click="open('')">创建第一部作品 →</button>
      <button @click="open('','trash')"><HomeIcon name="trash" :size="16"/>回收站</button>
    </article>
    <article v-for="w in works" :key="w.id">
      <div><h3>{{w.title}}<span v-if="works.some(x=>x.id!==w.id&&x.title===w.title)"> · {{w.id.slice(0,6)}}</span></h3><span>关联 {{w.projectIds.length}} 个画布 · {{new Date(w.updatedAt).toLocaleDateString('zh-CN')}} 更新</span></div>
      <button class="read" @click="open(w.id,'overview')">整剧制作总览</button>
      <button @click="open(w.id,'read')">阅读与分析 →</button>
      <button aria-label="作品设定" title="作品设定" @click="open(w.id,'settings')"><HomeIcon name="settings" :size="16"/></button>
      <nav :aria-label="w.title+'制作工具'">
        <button v-for="[tab,label,icon] in tools.slice(0,2)" :key="tab" @click="open(w.id,tab)"><HomeIcon :name="icon" :size="16"/>{{label}}</button>
        <details><summary>更多制作工具</summary>
          <div class="extras">
        <button v-for="[tab,label,icon] in tools.slice(2)" :key="tab" @click="open(w.id,tab)"><HomeIcon :name="icon" :size="16"/>{{label}}</button>
          </div>
        </details>
      </nav>
    </article>
  </div>
</template>
<style scoped>
.shelf{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,475px),1fr));gap:16px}
article{background:var(--color-bg-2);border:1px solid #ffffff14;display:flex;flex-wrap:wrap;align-items:center;align-content:start;gap:16px;border-radius:14px;padding:20px}
h3,p{margin:0;overflow-wrap:anywhere}
h3{margin-bottom:4px;font-size:21px}span,p{color:#aeb3c4;font-size:13px}
nav{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));width:100%;gap:8px}
details{grid-column:1/-1}
summary{cursor:pointer;font-size:13px;padding:6px 0;color:#abb6c5}
.extras{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,125px),1fr));gap:6px}
button[aria-label="作品设定"]{border:none}
nav button{background:transparent;border:0}
article{background:linear-gradient(120deg,#1e2b35,#1b212a)}
article>div:first-child{min-width:0;flex:1 1 170px}
button{font:inherit;font-size:14px;display:flex;align-items:center;justify-content:center;gap:7px;background:#ffffff08;border:1px solid #ffffff14;padding:10px 8px;cursor:pointer;color:#d6d9e4;border-radius:8px}
.read{margin-left:auto;color:#80dfce}
button:hover,button:focus-visible{color:#80dfce;background:#80dfce14;border-color:#80dfce55}
</style>
