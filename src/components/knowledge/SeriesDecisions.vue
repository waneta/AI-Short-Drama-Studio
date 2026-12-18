<script setup lang="ts">
import DraftHistory from './DraftHistory.vue'
import {useDraftHistory} from '@/services/knowledge/drafts'
import {computed,ref} from 'vue'
import type {Work,SourceInfo} from '@/services/knowledge/types'
import {copy,entityName} from '@/services/knowledge/state'
import {type Decision,inPeriod} from '@/services/knowledge/design'
import {blankDecision,collisions,impacts,putDecision} from '@/services/knowledge/decisions'
import {currentFacts} from '@/services/knowledge/revisions'
import DesignPeriod from './DesignPeriod.vue'
const props=defineProps<{work:Work;info:SourceInfo|null;persist:(w:Work)=>Promise<Work>}>()
const emit=defineEmits<{busy:[boolean];review:[];episodes:[id:string]}>()
const draft=ref(blankDecision()),busy=ref(false),message=ref(''),error=ref('')
const original=ref(JSON.stringify(draft.value))
const drafts=useDraftHistory(()=>({work:props.work,info:props.info,key:'decision'}),
  ()=>JSON.stringify(draft.value)!==original.value?draft.value:undefined,
  d=>{original.value=JSON.stringify(props.work.decisions?.find(x=>x.id===d.id)||null);draft.value=d})
const issues=computed(()=>collisions(currentFacts(props.work,props.info)))
const affected=computed(()=>impacts(props.work,props.info))
const visible=computed(()=>currentFacts(props.work,props.info).entities.filter(e=>!e.inferred&&!e.rejected))
const entries=computed(()=>props.work.decisions||[])
const scope=computed(()=>props.work.episodes.filter(ep=>inPeriod(draft.value,ep)))
const title=(id:string)=>id?entityName(props.work,id):'全剧通用'
const notes=computed(()=>props.work.episodes.flatMap(ep=>Object.entries(props.work.bindings[ep.projectId]||{}).flatMap(([node,b])=>
  b.note?.trim()||b.exceptions?.length?[{ep,node,b}]:[])))
function choose(d?:Partial<Decision>){
  draft.value={...blankDecision(),...copy(d||{})}
  original.value=JSON.stringify(draft.value)
  error.value='';message.value=''
}
async function save(remove=false){
  if(busy.value)return
  if(remove&&!confirm('撤销这条制作决定？已有画布和成片会保留。'))return
  busy.value=true;emit('busy',true);message.value='';error.value=''
  try{
    const w=copy(props.work),d=draft.value
    const result=await props.persist(remove?{...w,decisions:entries.value.filter(x=>x.id!==d.id)}:putDecision(w,d))
    drafts.discard()
    choose(result.decisions?.find(x=>x.id===d.id))
    message.value=remove?'已撤销。':'已保存，后续画布引用会按剧情时间使用。'
  }catch(e:any){error.value=e.message}finally{busy.value=false;emit('busy',false)}
}
</script>
<template>
  <div class="kb-stack decisions">
    <DraftHistory :drafts="drafts"/>
    <section class="kb-panel kb-stack">
      <div class="kb-row">
        <div class="kb-grow"><h2>制作决定</h2><p>把导演确认的改编写在这里。理由仅供团队核对，画布只会读取当前生效的决定。</p></div>
        <button @click="emit('review')" :disabled="busy">核对原始资料 →</button>
      </div>
      <details v-if="affected.length" open>
        <summary class="kb-warn">原著换版可能影响 {{affected.length}} 集</summary>
        <div class="kb-scroll"><article v-for="a in affected" :key="a.ep.id" class="kb-row">
          <span class="kb-grow">{{a.ep.title}} · {{a.old?'分集内容需复核':'相关资料需复核'}}<small v-if="a.nodes.length"> · 已设置引用的节点 {{a.nodes.join('、')}}</small></span>
          <button @click="emit('episodes',a.ep.id)">查看分集</button>
        </article></div>
      </details>
      <details v-if="issues.changes.length||issues.names.length" open>
        <summary>同名与设定冲突 · {{issues.names.length+issues.changes.filter(x=>!x.resolved).length}} 项待核对</summary>
        <div class="kb-scroll">
          <p v-for="name in issues.names" :key="name">同名或共用别名 · {{name}}，请在核对资料中保留或合并。</p>
          <article v-for="(c,i) in issues.changes" :key="i" class="kb-row">
            <div class="kb-grow"><strong>{{title(c.entityId)}} · {{c.field}} · {{c.branch}} {{c.start}}</strong>
              <p v-for="[value,event] in c.values" :key="value">{{event}} → {{value||'移除'}}</p>
              <small v-if="c.resolved">已采用 {{c.resolved.text}}</small>
            </div>
            <button @click="choose(c.resolved||{entityId:c.entityId,field:c.field,branch:c.branch,start:c.start,reveal:c.reveal})">{{c.resolved?'编辑裁定':'裁定此项'}}</button>
          </article>
        </div>
      </details>
      <details v-if="notes.length">
        <summary>从已保存的单镜要求起草 · {{notes.length}}</summary>
        <div class="kb-scroll"><article v-for="{ep,node,b} in notes" :key="ep.id+node" class="kb-row">
          <div class="kb-grow"><strong>{{ep.title}} · {{node}}</strong><p>{{b.note||'本镜允许锁定版本例外，请另写清适用要求。'}}</p></div>
          <button @click="choose({text:b.note||'',origin:ep.title+' · '+node,entityId:b.entityIds?.[0]||'',start:b.time??ep.time,reveal:b.reveal??ep.reveal,branch:b.branch||ep.branch})">起草跨集决定</button>
        </article></div>
      </details>
    </section>
    <div class="kb-columns">
      <aside class="kb-panel kb-stack"><div class="kb-row"><strong>已确认 · {{entries.length}}</strong><button class="kb-push" @click="choose()" :disabled="busy">＋ 新决定</button></div>
        <p v-if="!entries.length">例如，栈桥从洪水后一直断到修复那天。在右侧设置开始和结束时刻。</p>
        <div class="kb-scroll"><button v-for="d in entries" :key="d.id" class="kb-item" :aria-pressed="d.id===draft.id" @click="choose(d)" :disabled="busy">
          <small>{{title(d.entityId)}} · {{d.branch}} {{d.start}}–{{d.end??'持续'}}</small>
          <strong>{{d.field?d.field+' · ':''}}{{d.text}}</strong>
        </button></div>
      </aside>
      <form class="kb-panel kb-stack" @submit.prevent="save()">
        <h3>{{entries.some(d=>d.id===draft.id)?'编辑决定':'起草制作决定'}}</h3>
        <p v-if="draft.origin">来自 {{draft.origin}}。确认适用时期后保存，单镜例外不会自动扩展。</p>
        <div class="kb-form">
          <label>作用对象<select v-model="draft.entityId" @change="draft.field=''"><option value="">全剧通用</option><option v-for="e in visible" :key="e.id" :value="e.id">{{e.kind}} · {{e.name}} · {{e.id.slice(-5)}}</option></select></label>
          <label v-if="draft.entityId">裁定属性（可选）<input v-model.trim="draft.field" maxlength="60" placeholder="如 服装，与事件属性同名"></label>
        </div>
        <label>采用的设定<textarea v-model.trim="draft.text" rows="2" required maxlength="600" placeholder="例如，东侧桥面断裂，保留西侧桥墩。"/></label>
        <label>决定理由（仅供核对）<input v-model.trim="draft.reason" required maxlength="400" placeholder="例如，沿用第二集已采用的实拍效果"></label>
        <DesignPeriod :value="draft" :work="work"/>
        <div class="kb-note">时段覆盖 {{scope.length}} 集{{scope.length?' · '+scope.slice(0,6).map(e=>e.title).join('、')+(scope.length>6?'…':''):''}}。指定档案时，只有引用该档案的节点才会读取。</div>
        <p v-if="error" role="alert" class="kb-warn">{{error}}</p><p v-if="message" role="status">{{message}}</p>
        <div class="kb-row"><button class="kb-primary" :disabled="busy">确认制作决定</button>
          <button v-if="entries.some(d=>d.id===draft.id)" type="button" :disabled="busy" @click="save(true)">撤销决定</button></div>
      </form>
    </div>
  </div>
</template>
<style scoped>.decisions details>*+*{margin-top:10px}.decisions .kb-scroll{max-height:38vh}.decisions input,.decisions select,.decisions textarea{box-sizing:border-box;width:100%}</style>
