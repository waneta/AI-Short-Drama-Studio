<script setup lang="ts">
import {computed,ref,shallowRef,watch,onMounted,nextTick} from 'vue'
import {queryGraph} from '@/services/knowledge/graphApi'
import {graphKinds,type GraphPage} from '@/services/knowledge/graphTypes'
import type {Work,SourceInfo} from '@/services/knowledge/types'
import KnowledgeDialog from './KnowledgeDialog.vue'
import HomeIcon from '@/components/common/HomeIcon.vue'

const props=defineProps<{work:Work;info:SourceInfo|null;tab:number;active:boolean;library:boolean;
  actions:{name:string;tab:number;detail:string;done?:boolean}[]}>()
const emit=defineEmits<{close:[];go:[tab:number];graph:[key:string]}>()
const keyword=ref(''),input=ref<HTMLInputElement>(),cursor=ref(0),library=ref(props.library)
const pending=ref(false),error=ref(''),page=shallowRef<GraphPage>()
const groups=[
  {label:'故事与灵感',tabs:[14,15,18,16,17,19,20,22,23]},
  {label:'从小说到分集',tabs:[0,2,5,3,6,1]},
  {label:'美术与制作',tabs:[7,8,9,4,11,12,10,21,24,13]}
]
const visible=computed(()=>{
  const q=keyword.value.trim().toLowerCase()
  return groups.map(group=>({...group,rows:group.tabs.map(id=>props.actions.find(a=>a.tab===id)!)
    .filter(a=>!q||(a.name+' '+a.detail).toLowerCase().includes(q))})).filter(group=>group.rows.length)
})
const choices=computed(()=>visible.value.flatMap(group=>group.rows))
const enabled=(tab:number)=>!props.active||[0,3,5].includes(tab)
const hits=computed(()=>[...page.value?.items||[],...page.value?.related?.map(r=>r.node)||[]])
const count=computed(()=>library.value?hits.value.length:choices.value.length)
const expanding=ref(false)
let request=0
async function expand(){
  const id=++request
  expanding.value=true
  try{
    const result=await queryGraph(props.work,props.info,{query:keyword.value.trim(),related:true})
    if(id===request){
      page.value=result;cursor.value=result.related?.length?result.items.length:0
      await nextTick()
      if(id===request)box.value?.querySelector('.current')?.scrollIntoView({block:'nearest'})
    }
  }catch(e){if(id===request)error.value=(e as Error).message}
  finally{if(id===request)expanding.value=false}
}
const box=ref<HTMLElement>()
onMounted(()=>input.value?.focus())
watch([keyword,library,()=>props.work.id,()=>props.work.revision,()=>props.info?.version,()=>props.active],(_,__,cleanup)=>{
  request++;expanding.value=false
  cursor.value=0
  if(box.value)box.value.scrollTop=0
  page.value=undefined;error.value='';pending.value=false
  if(!library.value||props.active)return
  pending.value=true
  let stale=false
  const timer=setTimeout(async()=>{
    try{
      const value=await queryGraph(props.work,props.info,{query:keyword.value.trim()})
      if(!stale)page.value=value
    }catch(e){if(!stale)error.value=e instanceof Error?e.message:'资料暂时无法读取。'}
    finally{if(!stale)pending.value=false}
  },keyword.value?140:0)
  cleanup(()=>{stale=true;clearTimeout(timer)})
},{immediate:true,flush:'sync'})
function move(e:KeyboardEvent){
  if(e.isComposing||e.altKey||e.metaKey||e.ctrlKey||!count.value)return
  if(e.key==='Enter'){
    e.preventDefault()
    if(library.value){
      const item=hits.value[cursor.value]
      if(item&&!props.active)emit('graph',item.key)
    }else{
      const a=choices.value[cursor.value]
      if(a&&enabled(a.tab))emit('go',a.tab)
    }
  }else if(e.key==='ArrowDown'||e.key==='ArrowUp'){
    e.preventDefault()
    cursor.value=(cursor.value+(e.key==='ArrowDown'?1:-1)+count.value)%count.value
    void nextTick(()=>box.value?.querySelector('.current')?.scrollIntoView({block:'nearest'}))
  }
}
</script>
<template>
  <KnowledgeDialog title="快速前往" @close="emit('close')">
    <section class="finder kb-stack">
      <div class="modes">
        <button :aria-pressed="!library" @click="library=false;input?.focus()">全部工具</button>
        <button :disabled="active" :aria-pressed="library" @click="library=true;input?.focus()">查作品资料 · 作者视角</button>
      </div>
      <label class="search"><HomeIcon name="search" :size="18"/>
        <input type="search" v-model="keyword" ref="input" aria-label="快速查找" maxlength="300"
          @keydown="move" :placeholder="library?'查人物、别名、事件或已采用的记忆':'想做什么？试试「造型」「排集」「查原文」'"/>
      </label>
      <div ref="box" class="options kb-scroll" id="kb-finder-results">
        <template v-if="library">
          <p v-if="pending" role="status">正在查找…</p>
          <p v-else-if="error" role="alert">{{error}}</p>
          <template v-else-if="page">
            <small role="status">{{work.title}} · {{page.total}} 项{{page.total>page.items.length?'，展示前 '+page.items.length+' 项，请缩小范围':''}}</small>
            <button class="hit" v-for="(item,i) in page.items" :key="item.key" :class="{current:i===cursor}"
              @click="emit('graph',item.key)" :disabled="active">
              <span>{{graphKinds[item.kind]}}</span><strong>{{item.title}}</strong>
              <small>{{item.detail}}</small>
            </button>
            <p v-if="!page.total">未找到直接匹配，可以换词或查找关联。</p>
            <button v-if="keyword.trim()&&!page.related" class="kb-flat expand" :disabled="expanding" @click="expand">
              {{expanding?'正在核对关联…':'再查两跳内的关联资料 →'}}
            </button>
            <template v-if="page.related">
              <small role="status">{{page.related.length?'以下是关联线索，需核对依据':'没有其他关联'}} {{page.indexHint}}</small>
              <button class="hit" v-for="(row,i) in page.related" :key="row.node.key" :class="{current:i+page.items.length===cursor}"
                @click="emit('graph',row.node.key)" :disabled="active">
                <span>{{graphKinds[row.node.kind]}}</span><strong>{{row.node.title}}</strong>
                <small :title="row.why">{{row.why}}</small>
              </button>
            </template>
          </template>
        </template>
        <template v-else>
          <div v-for="group in visible" :key="group.label" class="toolset">
            <h4>{{group.label}}</h4>
            <button v-for="a in group.rows" :key="a.tab" :aria-label="a.name" :aria-current="tab===a.tab?'page':undefined"
              :class="{current:choices[cursor]===a}" :disabled="!enabled(a.tab)" @click="emit('go',a.tab)">
              <strong>{{a.name}} <span v-if="a.done">✓</span></strong><small>{{a.detail}}</small>
            </button>
          </div>
          <p v-if="!count">没有这个工具。要找人物或剧情，请切到「查作品资料」。</p>
        </template>
      </div>
    </section>
  </KnowledgeDialog>
</template>
<style scoped>
.finder{gap:12px}
.modes{display:flex;gap:16px;border-bottom:1px solid var(--kb-line)}
.modes button{background:none;padding:0 0 10px;border:0;border-radius:0;color:var(--kb-muted);font-size:14px}
.modes button[aria-pressed=true]{color:var(--kb-accent);box-shadow:0 2px var(--kb-accent)}
.finder .search{display:flex;align-items:center;padding:1px 12px;background:#141820;border-radius:10px;color:var(--kb-muted);border:1px solid var(--kb-line)}
.search:focus-within{border-color:var(--kb-accent)}
.search input{flex:1;background:transparent;padding:10px 2px;border:none;outline:none;color:#f1f6fb}
.finder .options{max-height:min(53dvh,535px);padding:2px 6px 3px 0}
.toolset{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px;margin:0 0 14px}
.toolset h4{grid-column:1/-1;color:var(--kb-accent);font-size:13px;margin:4px 8px}
.options button{display:grid;text-align:left;background:none;border:none;gap:3px;padding:8px 10px;min-width:0}
.options .expand{color:var(--kb-accent);margin-top:6px}
.options .current{background:#ffffff0c}
.options button:is(:hover,:focus-visible){background:var(--kb-tint);color:var(--kb-accent)}
.options .hit{width:100%;grid-template-columns:auto minmax(0,1fr);column-gap:12px;align-items:center;padding:12px}
.options button span{font-size:12px;color:var(--kb-accent)}
.hit small{grid-column:2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
@media(max-width:560px){.toolset{grid-template-columns:1fr}.modes{gap:9px}.modes button{font-size:13px}}
</style>
