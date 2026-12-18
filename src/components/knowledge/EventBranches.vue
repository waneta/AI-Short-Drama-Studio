<script setup lang="ts">
import {computed,ref,watch} from 'vue'
import {knowledgeRPC} from '@/services/knowledge/api'
import type {SourceInfo,Work} from '@/services/knowledge/types'
import type {BranchCell,BranchChange,BranchChoice} from '@/services/knowledge/eventBranchMerge'

const props=defineProps<{work:Work;info:SourceInfo|null}>()
const emit=defineEmits<{busy:[value:boolean];saved:[work:Work]}>()
type Change=BranchChange&{label:string}
type Preview={token:string;changes:Change[];affected:{id:string;order:number;title:string}[]}
const parent=ref(''),anchor=ref(''),name=ref(''),selected=ref('')
const busy=ref(false),error=ref(''),message=ref(''),preview=ref<Preview>()
const choices=ref<Record<string,'parent'|'child'|'manual'>>({})
const manual=ref<Record<string,string>>({})
const limit=ref(18)
const confirmed=computed(()=>props.work.events.filter(e=>!e.inferred&&!e.rejected))
const parents=computed(()=>[...new Set(confirmed.value.map(e=>e.branch))])
const anchors=computed(()=>confirmed.value.filter(e=>e.branch===parent.value).slice().sort((a,b)=>a.time-b.time))
const active=computed(()=>props.work.eventBranches?.find(branch=>branch.fork.id===selected.value))
const label:Record<string,string>={title:'标题',description:'描述',time:'故事时刻',reveal:'揭示位置',knownBy:'知情角色',
  entityIds:'参与者',causeIds:'起因',changes:'状态与有效期',source:'原文依据',boundary:'转折类型',timeline:'认知时序'}
const request=()=>({workId:props.work.id,revision:props.work.revision,expectedVersion:props.info?.version||0})
watch(()=>props.work.id,()=>{
  selected.value=props.work.eventBranches?.[0]?.fork.id||''
  name.value=''
  parent.value=parents.value[0]||''
},{immediate:true})
watch(parent,()=>{anchor.value=anchors.value[0]?.id||''},{immediate:true})
watch([selected,()=>props.work.revision,()=>props.info?.version],()=>{
  preview.value=undefined
  choices.value={}
  manual.value={}
  limit.value=18
})
function shown(cell:BranchCell){
  if(!cell.exists)return '无记录'
  return typeof cell.value==='string'?cell.value:(JSON.stringify(cell.value,null,2)??'无记录')
}
function selectChoice(change:Change,mode:string){
  if(mode==='parent'||mode==='child'||mode==='manual'){
    choices.value[change.id]=mode
    if(mode==='manual'&&!Object.hasOwn(manual.value,change.id)){
      const cell=change.child.exists?change.child:change.parent
      manual.value[change.id]=typeof (cell.exists&&cell.value)==='string'?shown(cell):JSON.stringify(cell.exists?cell.value:null,null,2)
    }
  }else delete choices.value[change.id]
}
async function operate(action:Record<string,unknown>){
  if(busy.value)return
  busy.value=true
  emit('busy',true)
  error.value=message.value=''
  try{
    const before=request()
    const saved=await knowledgeRPC<Work>({op:'eventBranch',...before,action})
    if(saved.id!==props.work.id)return
    emit('saved',saved)
    if(action.kind==='fork'){
      selected.value=saved.eventBranches?.at(-1)?.fork.id||''
      name.value=''
    }
    message.value=action.kind==='fork'?'已创建剧情分支，可在事件页编辑子线。':'已保存为新修订。'
  }catch(e){error.value=(e as Error).message}
  finally{busy.value=false;emit('busy',false)}
}
async function compare(){
  if(!selected.value||busy.value)return
  busy.value=true
  const before=request(),branchId=selected.value
  error.value=message.value=''
  try{
    const result=await knowledgeRPC<Preview>({op:'eventBranchPreview',...before,branchId})
    if(props.work.revision===before.revision&&props.work.id===before.workId&&selected.value===branchId){
      preview.value=result;choices.value={};manual.value={}
    }
  }catch(e){error.value=(e as Error).message}
  finally{busy.value=false}
}
function merge(){
  if(!preview.value)return
  error.value=''
  let decisions:Record<string,BranchChoice>
  try{
    const cells=new Map(preview.value.changes.map(change=>[change.id,change]))
    decisions=Object.fromEntries(Object.entries(choices.value).map(([id,side])=>{
      if(side!=='manual')return [id,{side}]
      const cell=cells.get(id)!
      const sample=cell.child.exists?cell.child:cell.parent
      const value=sample.exists&&typeof sample.value==='string'?manual.value[id]:JSON.parse(manual.value[id])
      return [id,{side,value:{exists:true,value}}]
    }))
  }catch{error.value='请为结构化字段输入有效 JSON。';return}
  void operate({kind:'merge',id:selected.value,preview:preview.value.token,choices:decisions})
}
</script>

<template>
  <section class="kb-panel kb-stack event-branches" aria-label="剧情分支">
    <h2>剧情分支</h2>
    <p v-if="!parents.length">确认一个剧情事件后，即可从该事件派生。</p>
    <form v-else class="kb-stack" @submit.prevent="operate({kind:'fork',parent,eventId:anchor,name})">
      <div class="kb-row">
        <label>父线 <select v-model="parent"><option v-for="key in parents" :key="key">{{key}}</option></select></label>
        <label>分叉事件 <select v-model="anchor"><option v-for="event in anchors" :key="event.id" :value="event.id">{{event.title}}</option></select></label>
        <label>子线名称 <input v-model.trim="name" maxlength="80" required></label>
      </div>
      <div><button class="kb-primary" :disabled="busy||!anchor||!name">从事件分叉</button></div>
    </form>
    <div v-if="work.eventBranches?.length" class="kb-stack">
      <div class="kb-row">
        <label>子线 <select v-model="selected">
          <option v-for="branch in work.eventBranches" :key="branch.fork.id" :value="branch.fork.id">{{branch.name}}</option>
        </select></label>
        <button :disabled="busy||!active" @click="compare">预览父线变更</button>
        <button v-if="active?.lastMerge" :disabled="busy" @click="operate({kind:'undo',id:selected})">撤销上次合并</button>
      </div>
      <small v-if="active">{{active.fork.parent}} · 分叉时修订 {{active.fork.parentRevision}} · {{active.history.length}} 条操作记录</small>
      <template v-if="preview">
        <p v-if="!preview.changes.length">没有待采用的父线变更。</p>
        <template v-else>
          <p>{{preview.changes.length}} 项变更 · {{preview.changes.filter(row=>row.conflict).length}} 项冲突</p>
          <p v-if="preview.affected.length">涉及 {{preview.affected.map(ep=>'第 '+ep.order+' 集 '+ep.title).join('、')}}</p>
          <details v-for="change in preview.changes.slice(0,limit)" :key="change.id" class="branch-change">
            <summary>{{change.label}}{{change.field?' · '+(label[change.field]||change.field):''}}{{change.conflict?' · 冲突':''}}</summary>
            <dl><dt>分叉时</dt><dd><pre>{{shown(change.before)}}</pre></dd>
              <dt>父线</dt><dd><pre>{{shown(change.parent)}}</pre></dd><dt>子线</dt><dd><pre>{{shown(change.child)}}</pre></dd></dl>
            <label>处理方式 <select :value="choices[change.id]||''" @change="selectChoice(change,($event.target as HTMLSelectElement).value)">
              <option value="">留待下次</option><option value="parent">采用父线</option><option value="child">保留子线</option><option value="manual">人工改写</option>
            </select></label>
            <label v-if="choices[change.id]==='manual'">改写值 <textarea v-model="manual[change.id]" rows="3"></textarea></label>
          </details>
          <button v-if="preview.changes.length>limit" @click="limit+=18">再看 18 项</button>
          <div><button class="kb-primary" :disabled="busy||!Object.keys(choices).length" @click="merge">保存选中变更</button></div>
        </template>
      </template>
    </div>
    <p v-if="error" class="kb-warn" role="alert">{{error}}</p>
    <p v-if="message" role="status">{{message}}</p>
  </section>
</template>
<style scoped>
.event-branches label {display:grid;gap:4px;max-width:100%}
.event-branches select,.event-branches input,.event-branches textarea {max-width:100%;min-width:0}
.branch-change {border-block-end:1px solid var(--kb-line);padding-block:8px}
.branch-change pre {white-space:pre-wrap;overflow-wrap:anywhere;margin:0}
.branch-change dd {margin:0 0 6px}
</style>
