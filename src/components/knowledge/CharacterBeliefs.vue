<script setup lang="ts">
import {computed,ref,watch} from 'vue'
import type {SourceInfo,Work} from '@/services/knowledge/types'
import {appendBelief,beliefContext,beliefKinds,beliefTarget,latestBeliefs,recordedBeliefs,
  type BeliefInput,type CharacterBelief} from '@/services/knowledge/beliefs'
import {useDraftHistory} from '@/services/knowledge/drafts'
import AuthorEmpty from './AuthorEmpty.vue'
import DraftHistory from './DraftHistory.vue'

const props=defineProps<{work:Work;info:SourceInfo|null;persist:(w:Work)=>Promise<Work>}>()
const emit=defineEmits<{busy:[value:boolean]}>()
const editing=ref(false),searching=ref(false)
const busy=ref(false),message=ref(''),error=ref(''),query=ref(''),limit=ref(20)
const entities=computed(()=>props.work.entities.filter(e=>beliefTarget(e,props.info)))
const holders=computed(()=>entities.value.filter(e=>e.kind==='角色'))
const names=computed(()=>new Map(entities.value.map(e=>[e.id,e.name])))
const holderName=(row:CharacterBelief)=>names.value.get(row.holderId)||'角色需核对'
const stale=(row:CharacterBelief)=>row.edition!==(props.info?.version||0)||!names.value.has(row.entityId)||
  !holders.value.some(e=>e.id===row.holderId)
const chains=computed(()=>latestBeliefs(props.work))
const results=computed(()=>chains.value.filter(r=>[holderName(r),r.subjectName,r.branch,r.field,r.value,r.evidence]
  .join(' ').toLowerCase().includes(query.value.trim().toLowerCase())))
watch(query,()=>limit.value=20)
const blank=():BeliefInput=>({holderId:'',entityId:'',field:'',kind:'belief',value:'',evidence:'',branch:'主线',start:1,reveal:1})
const draft=ref<BeliefInput>(blank())
const original=ref(JSON.stringify(draft.value))
const changed=computed(()=>original.value!==JSON.stringify(draft.value))
const current=computed(()=>chains.value.find(r=>r.id===draft.value.previousId))
const history=computed(()=>{
  const byId=new Map(recordedBeliefs(props.work).map(r=>[r.id,r]))
  const all:CharacterBelief[]=[]
  let row=current.value
  while(row&&byId.delete(row.id)){
    all.push(row)
    row=row.previousId?byId.get(row.previousId):undefined
  }
  return all
})
const drafts=useDraftHistory(()=>({key:'character-beliefs',work:props.work,info:props.info}),
  ()=>changed.value?draft.value:undefined,value=>{reset(chains.value.find(r=>r.id===value.previousId));editing.value=true;draft.value=value;error.value='';message.value=''})
function reset(row?:CharacterBelief){
  editing.value=false
  draft.value=row?{...blank(),holderId:row.holderId,entityId:row.entityId,field:row.field,
    branch:row.branch,start:row.start,reveal:row.reveal,previousId:row.id}:blank()
  original.value=JSON.stringify(draft.value)
  error.value='';message.value=''
}
watch(()=>props.work.id,()=>{reset(chains.value[0]);query.value='';searching.value=false},{immediate:true})
watch(results,list=>{
  if(!busy.value&&!editing.value&&list.length&&!list.some(r=>r.id===current.value?.id))reset(list[0])
})
function select(row?:CharacterBelief,edit=false){
  if(changed.value&&!confirm('切换认知记录？未提交的内容可从本机草稿中恢复。'))return
  reset(row)
  editing.value=edit
  selectedEpisode.value=''
}
const selectedEpisode=ref('')
const episode=computed(()=>props.work.episodes.find(e=>e.id===selectedEpisode.value))
const sample=computed(()=>episode.value&&draft.value.holderId?
  beliefContext(props.work,props.info,episode.value,draft.value.holderId).rows:[])
function useEpisode(id:string){
  selectedEpisode.value=id
  const ep=episode.value
  if(!ep)return
  if(!current.value)draft.value.branch=ep.branch
  draft.value.start=ep.time
  draft.value.reveal=ep.reveal
}
function when(row:CharacterBelief){
  const matches=props.work.episodes.filter(e=>e.branch===row.branch&&e.time===row.start&&e.reveal===row.reveal)
  return matches.length===1?'第 '+matches[0].order+' 集 · '+matches[0].title:'剧情时刻 '+row.start
}
function numberOrEmpty(e:Event){const value=(e.target as HTMLInputElement).value;return value?Number(value):undefined}
async function save(){
  if(busy.value)return
  error.value='';message.value=''
  try{
    const d=draft.value
    const next=appendBelief(props.work,props.info,{...d,field:d.field.trim(),branch:d.branch.trim(),
      value:d.kind==='unknown'?'':d.value.trim(),evidence:d.evidence.trim()})
    busy.value=true;emit('busy',true)
    const saved=await props.persist(next)
    drafts.discard()
    reset(saved.beliefs?.at(-1))
    query.value=''
    message.value=d.previousId?'认知已更新，先前的记录已保留。':'已记录这次认知。'
  }catch(e){error.value=e instanceof Error?e.message:'认知保存失败。'}
  finally{if(busy.value){busy.value=false;emit('busy',false)}}
}
</script>
<template>
  <section class="kb-stack beliefs">
    <header class="kb-row">
      <div class="kb-grow">
        <h2>角色认知</h2>
        <p v-if="chains.length">跟着角色的视角，回看想法是怎样改变的。</p>
      </div>
      <template v-if="chains.length&&!editing">
        <button class="kb-flat" @click="searching=!searching" :aria-expanded="searching">搜索认知{{query?' · '+results.length:''}}</button>
        <button :disabled="busy||!holders.length" @click="select(undefined,true)">新增认知</button>
      </template>
    </header>
    <input v-if="searching&&!editing" type="search" aria-label="搜索角色认知" v-model="query" placeholder="搜角色、事项或依据">
    <DraftHistory v-if="!editing" :drafts="drafts"/>
    <p v-if="error" class="kb-warn" role="alert">{{error}}</p>
    <p v-if="message" role="status">{{message}}</p>
    <form v-if="editing" class="kb-panel kb-stack" @submit.prevent="save">
      <h3>{{current?'记录认知变化':'记录角色相信的事'}}</h3>
      <div v-if="current" class="kb-note">
        {{holderName(current)}}原先对「{{current.subjectName}} · {{current.field}}」的判断
        <p>{{current.value||'不再确定'}}</p>
      </div>
      <p v-if="!holders.length" class="kb-warn">请先在档案中建立并确认一个角色。</p>
        <fieldset class="kb-stack" :disabled="busy||!holders.length">
          <DraftHistory :drafts="drafts"/>
          <div class="kb-form">
            <label v-if="!current">谁相信<select v-model="draft.holderId" aria-label="认知角色" :disabled="!!current" required>
              <option value="">选择视角角色</option>
              <option v-for="e in holders" :key="e.id" :value="e.id">{{e.name}} · {{e.id.slice(-5)}}</option>
            </select></label>
            <label v-if="!current">关于谁或什么<select v-model="draft.entityId" aria-label="认知对象" :disabled="!!current" required>
              <option value="">选择关联档案</option>
              <option v-for="e in entities" :key="e.id" :value="e.id">{{e.kind}} · {{e.name}} · {{e.id.slice(-5)}}</option>
            </select></label>
            <label v-if="!current">事项<input aria-label="认知事项" v-model="draft.field" placeholder="例如，生死" maxlength="60" :disabled="!!current" required></label>
            <label>作者判断<select v-model="draft.kind" aria-label="认知判断">
              <option value="belief">相信</option><option value="mistake">误信</option>
              <option v-if="current" value="unknown">不再确定，停止引用这条认知</option>
            </select></label>
          </div>
          <label v-if="draft.kind!=='unknown'">角色此时相信的内容
            <textarea v-model="draft.value" aria-label="认知内容" rows="2" maxlength="400" required placeholder="例如，已死。这里只写角色能说出的内容。"/>
          </label>
          <label>获知途径和依据 · 仅作者可见
            <textarea v-model="draft.evidence" aria-label="认知依据" rows="2" maxlength="400" required placeholder="例如，甲听到守卫误报，后来亲眼看到乙回家。"/>
          </label>
          <label v-if="work.episodes.length">从分集填写时刻，也可手填
            <select aria-label="从分集填写认知时刻" :value="selectedEpisode" @change="useEpisode(($event.target as HTMLSelectElement).value)">
              <option value="">选择分集</option>
              <option v-for="e in work.episodes.filter(e=>!current||current.branch===e.branch)" :key="e.id" :value="e.id">{{e.branch}} · 第 {{e.order}} 集 {{e.title}}</option>
            </select>
          </label>
          <details>
            <summary>故事线与时刻 · {{draft.branch}} · 时刻 {{draft.start}} 起 · 揭示 {{draft.reveal}}</summary>
          <div class="kb-form times" @input="selectedEpisode=''">
            <label>故事线<input v-model="draft.branch" aria-label="认知故事线" required maxlength="80" :disabled="!!current"></label>
            <label>角色获知时刻<input type="number" aria-label="角色获知时刻" v-model.number="draft.start" :min="current?.start??0" step="any" required></label>
            <label>观众可见位置<input type="number" aria-label="认知揭示位置" v-model.number="draft.reveal" min="0" step="any" required></label>
          </div>
          <div class="kb-form" v-if="info">
            <label>原著目录号（可选）<input type="number" min="1" :max="info.chapters.length" :value="draft.chapter" @input="draft.chapter=numberOrEmpty($event)"></label>
            <label>原著段落号（可选）<input type="number" min="1" :value="draft.paragraph" @input="draft.paragraph=numberOrEmpty($event)"></label>
          </div>
          </details>
          <small v-if="current">纠正时刻一到，旧认知停止引用。若要保留纠正前的表现，请填写更晚的时刻，或同一时刻下更晚的原著段落。</small>
          <div class="kb-row">
          <button type="submit" class="kb-primary">{{current?'保存认知变化':'保存角色认知'}}</button>
          <button type="button" class="kb-flat" @click="select(current||results[0])">取消编辑</button>
          </div>
        </fieldset>
      <button v-if="!holders.length" type="button" @click="select(current||results[0])">返回</button>
    </form>
    <AuthorEmpty v-else-if="!chains.length" kind="belief" title="角色此刻相信什么？"
      :description="holders.length?'例如，邮差已经回家，豆包却以为他还在海上。记录这次误信，再补上豆包得知真相的时刻。':'请先在档案里确认一个角色，再记录他相信什么，以及何时改变了看法。'">
      <button v-if="holders.length" class="kb-primary" :disabled="busy" @click="select(undefined,true)">新增认知</button>
    </AuthorEmpty>
    <div v-else-if="!results.length" class="kb-panel kb-row">
      <p class="kb-grow">没有找到相关认知。</p><button @click="query=''">清除搜索</button>
    </div>
    <div v-else class="kb-stack" :class="{'kb-columns':chains.length>1}">
      <aside v-if="chains.length>1" class="kb-scroll">
        <button v-for="r in results.slice(0,limit)" :key="r.id" type="button" :disabled="busy"
          class="kb-item" :aria-pressed="current?.id===r.id" @click="select(r)">
          <strong>{{holderName(r)}} · {{beliefKinds[r.kind]}}</strong>
          <span>{{r.subjectName}} · {{r.field}} {{r.value.slice(0,52)}}</span>
          <small :class="{'kb-warn':stale(r)}">{{stale(r)?'需复核，已暂停引用':r.branch+' · '+when(r)}}</small>
        </button>
        <button v-if="results.length>limit" type="button" @click="limit+=20">显示更多</button>
      </aside>
      <section v-if="current" class="kb-panel kb-stack reading">
        <div class="kb-row">
          <div class="kb-grow">
            <small>{{current.branch}} · {{holderName(current)}}的视角</small>
            <h3>{{current.subjectName}}的{{current.field}}</h3>
          </div>
          <button class="kb-primary" :disabled="busy||!holders.length" @click="select(current,true)">记录变化</button>
        </div>
        <small v-if="stale(current)" class="kb-warn">当前依据或档案需复核，已暂停引用。核对后请记录变化。</small>
        <ol class="timeline kb-scroll" aria-label="认知变化时间线">
          <li v-for="(r,i) in history" :key="r.id" :class="r.kind">
            <div class="kb-row">
              <strong>{{when(r)}}</strong>
              <span class="mark">{{beliefKinds[r.kind]}}</span>
              <small v-if="!i">最近记录</small>
            </div>
            <p class="kb-prose thought">{{r.value||'停止引用这条认知'}}</p>
            <p class="kb-prose clue">依据 · {{r.evidence}}</p>
            <details>
              <summary>时间与来源</summary>
              <small>时刻 {{r.start}} 起{{i?'，至时刻 '+history[i-1].start+' 的更新前':''}} · 揭示 {{r.reveal}} · 作品修订 {{r.revision}} · {{r.edition?'原著 V'+r.edition:'无原著'}}{{r.chapter?' · 目录 '+r.chapter+' 第 '+r.paragraph+' 段':''}}</small>
            </details>
          </li>
        </ol>
        <div v-if="work.episodes.length" class="preview kb-stack">
          <label class="kb-inline">按分集预览 · {{holderName(current)}}
            <select v-model="selectedEpisode" aria-label="预览角色认知">
              <option value="">选择分集</option>
              <option v-for="e in work.episodes" :key="e.id" :value="e.id">{{e.branch}} · 第 {{e.order}} 集 {{e.title}}</option>
            </select>
          </label>
          <template v-if="episode">
            <small>剧情时刻 {{episode.time}} · 揭示至 {{episode.reveal}}</small>
            <p v-for="r in sample" :key="r.id">{{r.title}} · {{r.text}}</p>
            <small v-if="!sample.length">这个位置没有可供角色使用的认知。</small>
          </template>
        </div>
        <small>角色视角只会引用当时已知、可揭示的内容。依据与误信标记仅供作者核对。</small>
      </section>
    </div>
  </section>
</template>
<style scoped>
.beliefs{overflow-wrap:anywhere}
.beliefs fieldset{border:0;margin:0;padding:0;min-width:0}
.beliefs form{max-width:850px}
.beliefs .times{grid-template-columns:repeat(auto-fit,minmax(min(100%,145px),1fr))}
.beliefs details>.kb-form{margin-top:12px}
.beliefs aside .kb-item{border:1px solid var(--kb-line);padding:14px;margin-bottom:9px}
.beliefs .reading{background:linear-gradient(110deg,#1a2831,#171b24 62%);padding:clamp(16px,2.5vw,30px)}
.beliefs .reading h3{font-size:22px;margin-top:4px}
.beliefs .timeline{margin:0;list-style:none;padding:6px 0;max-height:50vh}
.beliefs .timeline li{--tone:#80dfce;position:relative;margin-left:8px;padding:0 0 22px 22px;border-left:1px solid #445366}
.beliefs .timeline li:last-child{border-color:transparent;padding-bottom:0}
.beliefs .timeline .mistake{--tone:#ffc88a}
.beliefs .timeline .unknown{--tone:#c2b3ff}
.beliefs .timeline li::before{content:'';position:absolute;left:-5px;top:7px;width:9px;height:9px;border-radius:100%;background:var(--tone);box-shadow:0 0 0 4px #23343e}
.beliefs .timeline .mark{color:var(--tone);font-size:13px;border-radius:5px;padding:2px 8px;background:color-mix(in srgb,var(--tone) 10%,transparent)}
.beliefs .thought{font-size:18px;color:#f4f6fb;margin-top:4px}
.beliefs .clue,.beliefs summary{color:#b2c0d3;font-size:13px;margin-top:3px}
.beliefs .preview{background:#141820;border-radius:10px;padding:14px;gap:7px}
.beliefs .preview p{color:#80dfce}
@media(max-width:800px){.beliefs aside{max-height:24vh}}
@media(max-width:550px){.beliefs header .kb-grow{flex-basis:106px}.beliefs header p{display:none}.beliefs header button{padding-inline:8px;font-size:13px}}
</style>
