<script setup lang="ts">
import {computed,ref,watch} from 'vue'
import type {SourceInfo,Work} from '@/services/knowledge/types'
import {memoryKinds,type MemoryKind,type WorkMemory} from '@/services/knowledge/memoryTypes'
import {appendMemory,latestMemories,memoryTargetAvailable} from '@/services/knowledge/workMemories'
import {graphKey} from '@/services/knowledge/graphTypes'
import {useDraftHistory} from '@/services/knowledge/drafts'
import {newId,copy} from '@/services/knowledge/state'
import AuthorEmpty from './AuthorEmpty.vue'
import DesignPeriod from './DesignPeriod.vue'
import ProductionTrace from './ProductionTrace.vue'
import DraftHistory from './DraftHistory.vue'

const props=defineProps<{work:Work;info:SourceInfo|null;persist:(w:Work)=>Promise<Work>;initialId?:string
  seed?:{text:string;evidence:string;kind:MemoryKind}}>()
const emit=defineEmits<{graph:[key?:string];busy:[v:boolean];go:[tab:number,id?:string]}>()
const states={draft:'待确认',confirmed:'已采用',archived:'已停用'}
const usage={
  idea:'仅供作者构思，不带入画布。',
  rule:'适用的画布会自动引用设定，可在「本次引用」里排除。',
  preference:'在画布「本次引用」里手动勾选偏好后使用。',
  experience:'在画布「本次引用」里手动勾选经验后使用。'
}
const blank=():WorkMemory=>({id:newId(),version:0,createdAt:0,status:'draft',kind:'rule',text:'',
  evidence:'作者手记',branch:'主线',start:1,reveal:1})
const editing=ref(false),filters=ref(false)
const busy=ref(false),message=ref(''),error=ref('')
const query=ref(''),status=ref(''),kind=ref(''),limit=ref(25)
watch([query,status,kind],()=>limit.value=25)
const entries=computed(()=>latestMemories(props.work).sort((a,b)=>b.createdAt-a.createdAt))
const targets=computed(()=>props.work.entities.filter(e=>memoryTargetAvailable(e,props.info)))
const names=computed(()=>new Map(targets.value.map(e=>[e.id,e.name])))
const target=(r:WorkMemory)=>r.entityId?names.value.get(r.entityId)||'档案待核对':'全作品'
const filtered=computed(()=>{
  const q=query.value.trim().toLowerCase()
  return entries.value.filter(r=>(!kind.value||kind.value===r.kind)&&(!status.value||status.value===r.status)&&
    (!q||[r.text,r.evidence,r.branch,target(r)].join(' ').toLowerCase().includes(q)))
})
const draft=ref<WorkMemory>(blank())
const original=ref(JSON.stringify(draft.value))
const current=computed(()=>entries.value.find(r=>r.id===draft.value.id))
const history=computed(()=>props.work.memories?.filter(r=>r.id===draft.value.id).reverse()||[])
const changed=computed(()=>JSON.stringify(draft.value)!==original.value)
const invalidEntity=computed(()=>draft.value.entityId&&!names.value.has(draft.value.entityId))
const drafts=useDraftHistory(()=>({key:'work-memory',work:props.work,info:props.info}),
  ()=>changed.value?draft.value:undefined,d=>{
    const base=entries.value.find(r=>r.id===d.id)
    original.value=JSON.stringify(base||{...blank(),id:d.id})
    editing.value=true;draft.value=d;message.value='';error.value=''
  })
function select(row?:WorkMemory){
  editing.value=false
  draft.value=row?copy(row):blank()
  original.value=JSON.stringify(draft.value)
  error.value='';message.value=''
}
function choose(row?:WorkMemory,edit=false){
  if(changed.value&&!confirm('切换编辑内容？未提交的修改可从本机草稿中查看。'))return
  select(row)
  editing.value=edit
}
watch([()=>props.work.id,()=>props.initialId],([,id])=>{
  query.value=kind.value=status.value=''
  filters.value=false
  select(entries.value.find(r=>r.id===id)||entries.value[0])
},{immediate:true})
watch(filtered,list=>{
  if(!editing.value&&!busy.value&&list.length&&!list.some(r=>r.id===draft.value.id))select(list[0])
})
watch(()=>props.seed,seed=>{
  if(!seed)return
  select()
  editing.value=true
  Object.assign(draft.value,seed)
  message.value='已把候选内容填入表单。请核对文字、来源和适用时段。'
},{immediate:true})

async function save(to:WorkMemory['status'],restore?:WorkMemory){
  if(busy.value)return
  const last=current.value
  if(to!=='draft'&&(!last||changed.value)||restore&&changed.value)return
  error.value='';message.value=''
  try{
    if(draft.value.version!==(last?.version||0))throw Error('记忆已更新，请重新选取记录。')
    const row=copy(restore||draft.value)
    row.status=to;row.version=draft.value.version+1;row.createdAt=Date.now()
    row.text=row.text.trim();row.evidence=row.evidence.trim();row.branch=row.branch.trim()
    if(!row.entityId)delete row.entityId
    const next=appendMemory(props.work,props.info,row)
    const prompt=to==='confirmed'?'确认采用这条作品记忆？'+usage[row.kind]:
      to==='archived'?'停用这条记忆？版本历史和已有成片会保留。':
      last?.status==='confirmed'?'保存为新草稿后，已采用的版本将立即停止引用，直至重新确认。继续吗？':
      restore?'将 V'+restore.version+' 恢复为新草稿？原有版本会保留。':''
    if(prompt&&!confirm(prompt))return
    busy.value=true;emit('busy',true)
    await props.persist(next)
    drafts.discard()
    filters.value=false
    select(row)
    query.value='';kind.value='';status.value=''
    message.value=to==='draft'?'草稿已保存到作品，确认采用后生效。':to==='confirmed'?'已采用。'+usage[row.kind]:'已停用，后续引用会跳过这条记忆。'
  }catch(e:any){error.value=e.message}
  finally{if(busy.value){busy.value=false;emit('busy',false)}}
}
</script>
<template>
  <section class="memories kb-stack">
    <header class="kb-row">
      <div class="kb-grow">
        <h2>作品记忆</h2>
        <p v-if="entries.length">{{entries.length}} 条记忆 · {{entries.filter(r=>r.status==='confirmed').length}} 条已采用</p>
      </div>
      <template v-if="entries.length&&!editing">
        <button class="kb-flat" :aria-expanded="filters" @click="filters=!filters">
          <svg width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
            <circle cx="7" cy="7" r="5"/><path d="m11 11 4.5 4.5"/>
          </svg>搜索与筛选{{query||kind||status?' · '+filtered.length:''}}
        </button>
        <button class="kb-primary" :disabled="busy" @click="choose(undefined,true)">新建记忆</button>
      </template>
    </header>
    <div v-if="filters&&!editing" class="kb-row filters">
      <input class="kb-grow" v-model="query" type="search" aria-label="搜索作品记忆" placeholder="搜内容、来源、档案或故事线">
      <select v-model="kind" aria-label="按类型筛选">
        <option value="">全部类型</option>
        <option v-for="(label,k) in memoryKinds" :key="k" :value="k">{{label}}</option>
      </select>
      <select v-model="status" aria-label="按状态筛选">
        <option value="">全部状态</option>
        <option v-for="(label,k) in states" :key="k" :value="k">{{label}}</option>
      </select>
    </div>
    <DraftHistory v-if="!editing" :drafts="drafts"/>
    <p v-if="message" role="status" class="kb-note">{{message}}</p>
    <p v-if="error" role="alert" class="kb-warn">{{error}}</p>
    <form v-if="editing" class="kb-panel kb-stack editor" @submit.prevent="save('draft')">
      <h3>{{current?'编辑记忆':'记录新想法'}}</h3>
      <fieldset class="kb-stack" :disabled="busy">
        <label>记忆内容<textarea aria-label="记忆内容" v-model="draft.text" placeholder="例如，豆包用耳朵和尾巴表达情绪。" required maxlength="600" rows="3"/></label>
        <div class="kb-form">
          <label>记忆类型<select v-model="draft.kind" aria-label="记忆类型">
            <option v-for="(label,k) in memoryKinds" :key="k" :value="k">{{label}}</option>
          </select></label>
          <label>关联档案<select v-model="draft.entityId" aria-label="关联档案">
            <option :value="undefined">全作品</option>
            <option v-if="invalidEntity" :value="draft.entityId" disabled>档案待核对</option>
            <option v-for="e in targets" :value="e.id" :key="e.id">{{e.kind}} · {{e.name}} · {{e.id.slice(-5)}}</option>
          </select></label>
        </div>
        <small>{{usage[draft.kind]}}角色视角不自动带入作品记忆。</small>
        <label>来源笔记 · 仅作者可见<textarea aria-label="来源笔记" v-model="draft.evidence" placeholder="例如，试拍讨论或参考视频 00:08–00:10" required maxlength="400" rows="2"/></label>
        <small v-if="draft.text.length>600||draft.evidence.length>400" class="kb-warn">记忆内容限 600 字，来源笔记限 400 字。</small>
        <details>
          <summary>适用范围 · {{draft.branch}} · 时刻 {{draft.start}} 起{{draft.end!=null?'至 '+draft.end+' 前':''}} · 揭示 {{draft.reveal}}</summary>
          <DesignPeriod :value="draft" :work="work" hide-event/>
        </details>
        <p v-if="invalidEntity" class="kb-warn">关联档案有变动。请先核实或重新选择。</p>
        <p v-if="current?.status==='confirmed'&&changed" class="kb-warn">保存草稿后会暂停引用，确认采用后重新生效。</p>
        <div class="kb-row">
          <button class="kb-primary" :disabled="!!invalidEntity||!changed">保存为草稿</button>
          <button type="button" class="kb-flat" @click="choose(current||filtered[0])">取消编辑</button>
        </div>
        <DraftHistory :drafts="drafts"/>
      </fieldset>
    </form>
    <AuthorEmpty v-else-if="!entries.length" kind="memory" title="记下第一条设定" description="从一句话开始。比如，豆包用耳朵和尾巴表达情绪。保存为草稿后，再确认是否让画布引用。">
      <button class="kb-primary" :disabled="busy" @click="choose(undefined,true)">新建记忆</button>
    </AuthorEmpty>
    <div v-else-if="!filtered.length" class="kb-panel kb-row">
      <p class="kb-grow">没有找到符合条件的记忆。</p>
      <button @click="query=kind=status=''">清除筛选</button>
    </div>
    <div v-else class="kb-stack" :class="{'kb-columns':entries.length>1}">
      <aside v-if="entries.length>1" class="kb-scroll">
        <button v-for="r in filtered.slice(0,limit)" :key="r.id" :disabled="busy" class="kb-item" :aria-pressed="current?.id===r.id" @click="choose(r)">
          <span class="kb-row"><small :class="r.status">{{memoryKinds[r.kind]}} · {{states[r.status]}}</small><small class="kb-push">V{{r.version}}</small></span>
          <strong>{{r.text.slice(0,56)}}{{r.text.length>56?'…':''}}</strong>
          <small>{{target(r)}} · {{r.branch}}</small>
        </button>
        <button v-if="filtered.length>limit" @click="limit+=25">显示更多</button>
      </aside>
      <div class="kb-stack" v-if="current">
        <section class="kb-panel kb-stack memory-card" :key="current.id+':'+current.version">
          <div class="kb-row">
            <span class="type">{{memoryKinds[current.kind]}}</span>
            <h3 :class="current.status">{{states[current.status]}} · V{{current.version}}</h3>
            <button class="kb-push kb-flat" :disabled="busy" @click="choose(current,true)">编辑记忆</button>
          </div>
          <p class="kb-prose sentence">{{current.text}}</p>
          <div class="scope kb-row">
            <b>{{target(current)}}</b>
            <span>{{current.branch}}</span>
            <span>时刻 {{current.start}} 起{{current.end!=null?'至 '+current.end+' 前':''}}</span>
            <span>揭示 {{current.reveal}}</span>
          </div>
          <p v-if="invalidEntity" class="kb-warn">关联档案需要核对，已暂停引用。</p>
          <small v-else>{{current.status==='draft'?'确认采用后生效。':current.status==='archived'?'已停止引用，现有成片会保留。':''}}{{current.status!=='archived'?usage[current.kind]:''}}</small>
          <div class="source"><small>来源 · 仅作者可见</small><p class="kb-prose">{{current.evidence}}</p></div>
          <div class="kb-row actions">
            <button v-if="current.status==='draft'" class="kb-primary" :disabled="!!invalidEntity||busy" @click="save('confirmed')">确认采用</button>
            <button v-if="current.status==='confirmed'&&!invalidEntity" :disabled="busy" @click="emit('graph',graphKey('memory',current.id))">查看图谱</button>
            <button v-if="current.status==='archived'" :disabled="busy" @click="save('draft',current)">恢复为草稿</button>
          </div>
          <details>
            <summary>版本历史 · {{history.length}}{{current.status!=='archived'?' ／ 停用':''}}</summary>
            <div class="kb-scroll">
              <button v-if="current.status!=='archived'" :disabled="busy" @click="save('archived')">停用记忆</button>
              <article v-for="r in history" :key="r.version">
                <div class="kb-row"><strong>V{{r.version}} · {{memoryKinds[r.kind]}} · {{states[r.status]}}</strong>
                  <small>{{new Date(r.createdAt).toLocaleString('zh-CN')}}</small>
                  <button v-if="r.version!==current.version" type="button" :disabled="busy" class="kb-push" @click="save('draft',r)">恢复为草稿</button>
                </div>
                <p class="kb-prose">{{r.text}}</p>
                <small>{{target(r)}} · {{r.branch}} {{r.start}} 至 {{r.end??'持续'}} · {{r.reveal}} 揭示</small>
                <p class="kb-prose">来源 · {{r.evidence}}</p>
              </article>
            </div>
          </details>
        </section>
        <ProductionTrace v-if="history.some(r=>r.status==='confirmed')" :work="work" :info="info"
          :focus="{kind:'memory',key:graphKey('memory',current.id),id:current.id,title:current.text,detail:''}"
          @go="(tab,id)=>emit('go',tab,id)"/>
      </div>
    </div>
  </section>
</template>
<style scoped>
.memories fieldset{padding:0;margin:0;border:0;min-width:0}
.memories input,.memories textarea,.memories select{box-sizing:border-box}
.memories .filters select{flex:0 1 140px}
.memories .kb-item{padding:14px;margin-bottom:9px;border:1px solid var(--kb-line);background:#181d26;overflow-wrap:anywhere}
.memories .kb-item strong{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;color:#edf0f6}
.memories .kb-item[aria-pressed=true]{background:#1c3034;border-color:#4e857e}
.memories .memory-card,.memories .editor{padding:clamp(16px,2.5vw,30px);background:linear-gradient(120deg,#1c2c33,#171c25 62%)}
.memories .editor{width:100%;max-width:850px;box-sizing:border-box}
.memories aside{max-height:60vh}
.memories .type{color:#c9bcff;background:#302c48;padding:3px 10px;border-radius:6px;font-size:13px}
.memories .confirmed{color:#80dfce}
.memories .draft{color:#ffcf92}
.memories .archived{color:var(--kb-muted)}
.memories .memory-card h3{font-size:14px;font-weight:500}
.memories .memory-card .sentence{color:#f4f6fb;line-height:1.65;font-weight:600;font-size:clamp(18px,1.7vw,23px);max-height:38vh;overflow:auto}
.memories .scope{font-size:13px;color:#c5cfda;gap:8px 16px}
.memories .scope b{color:#80dfce}
.memories .source{padding:12px 16px;border-radius:9px;background:#141820}
.memories .source p{margin-top:3px}
.memories summary{font-size:13px;color:#b6c6d9}
.memories details[open]>summary{color:#80dfce;margin-bottom:12px}
.memories .actions:empty{display:none}
@media(max-width:800px){.memories aside{max-height:24vh}.memories .kb-item{padding:10px}}
@media(max-width:550px){.memories header .kb-grow{flex-basis:106px}.memories header p{display:none}.memories header button{padding-inline:8px;font-size:13px}}
</style>
