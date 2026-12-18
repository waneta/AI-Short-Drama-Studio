<script setup lang="ts">
import {ref,computed,watch} from 'vue'
import type {Entity,Relation,StoryEvent,Work,SourceInfo,SourceRef} from '@/services/knowledge/types'
import {copy,newId,mergeEntities,entityName} from '@/services/knowledge/state'
import {currentFacts, needsReview} from '@/services/knowledge/revisions'
import {readChapter} from '@/services/knowledge/api'
import {kinds} from '@/services/knowledge/analysis'
import {useToastStore} from '@/stores'
import RelationMap from './RelationMap.vue'
import ReviewBatch from './ReviewBatch.vue'
import DraftHistory from './DraftHistory.vue'
import {useDraftHistory} from '@/services/knowledge/drafts'
import {eligibleCauses,factImpact,validateCauses} from '@/services/knowledge/traceImpact'
import {identities,factKind as category,type Fact} from '@/services/knowledge/review'
const props=defineProps<{work:Work;graph:boolean;info:SourceInfo|null;persist:(w:Work)=>Promise<Work>}>()
const emit=defineEmits<{source:[SourceRef];book:[];episodes:[]}>()
const toast=useToastStore()
const remap=ref(false),sourceChapter=ref(1),sourceParagraph=ref(1)
type Category='档案'|'事件'|'关系'
const categories:Category[]=['档案','事件','关系']
const isPending=(x:Fact)=>!x.rejected&&(x.inferred||needsReview(x.source,props.info))
const reviewedWork=computed(()=>currentFacts(props.work,props.info))
const all=computed<Fact[]>(()=>[...props.work.entities,...props.work.events,...props.work.relations])
const queue=computed(()=>all.value.filter(isPending))
const mode=ref<Category>(queue.value.length?category(queue.value[0]):'档案'),search=ref(''),pending=ref(false),busy=ref(false)
const editing=ref(false)
const person=ref<Entity>(),event=ref<StoryEvent>(),relation=ref<Relation>()
const viewing=computed(()=>person.value??event.value??relation.value)
const clean=ref(''),causeSearch=ref(''),editCauses=ref(false)
const snapshot=()=>({row:viewing.value,remap:remap.value,chapter:sourceChapter.value,paragraph:sourceParagraph.value})
const changed=computed(()=>!!viewing.value&&JSON.stringify(snapshot())!==clean.value)
const drafts=useDraftHistory(()=>({work:props.work,info:props.info,key:'facts'}),
  ()=>changed.value?snapshot():undefined,saved=>{
    if(!saved.row)return
    const original=all.value.find(r=>r.id===saved.row!.id&&category(r)===category(saved.row!))
    goTo(saved.row);editing.value=true
    // Keep recovered edits dirty until explicitly saved to the work.
    clean.value=original?JSON.stringify({row:original,remap:false,chapter:original.source?.chapter||1,paragraph:original.source?.paragraph||1}):''
    remap.value=saved.remap;sourceChapter.value=saved.chapter;sourceParagraph.value=saved.paragraph
  })
const possible=computed(()=>person.value?identities(person.value,props.work.entities):[])
const eventNames=computed(()=>new Map(reviewedWork.value.events.map(e=>[e.id,e.title])))
const causes=computed(()=>{
  const e=event.value
  return e&&editCauses.value?eligibleCauses(reviewedWork.value.events,e)
    .filter(x=>!e.causeIds?.includes(x.id)&&x.title.includes(causeSearch.value.trim())).reverse().slice(0,25):[]
})
function afterBatch(saved:Work,count:number){
  const next=[...saved.entities,...saved.events,...saved.relations].find(isPending)
  if(next)goTo(next)
  else reset()
  toast.success('已核实 '+count+' 项，关联事件和关系已重新检查。')
}
const nextItem=computed(()=>queue.value.find(x=>x.id!==viewing.value?.id))
const oldSource=computed(()=>needsReview(viewing.value?.source,props.info))
const sourceName=computed(()=>viewing.value?.source&&!oldSource.value?props.info?.chapters[viewing.value.source.chapter-1]?.title:'')
const sourceText=ref(''),sourceLoading=ref(false)
const peopleOpen=ref(false),timingOpen=ref(false),mergeOpen=ref(false)
const appearance=computed(()=>{
  const v=viewing.value
  if(!v)return ''
  if(v.source&&v.time===v.source.chapter&&v.reveal===v.source.chapter)return '沿用原著顺序'
  return '生效 '+(v.time??0)+' · 揭示 '+v.reveal
})
let request=0
async function previewSource(e:Event){
  const at=viewing.value?.source
  if(!at||!(e.currentTarget as HTMLDetailsElement).open||sourceText.value||sourceLoading.value)return
  const token=++request
  sourceLoading.value=true
  try{
    const chunks=await readChapter(props.work.id,at.chapter,at.version)
    const data=chunks.find(c=>at.chunkId?c.chunkId===at.chunkId:c.paragraph<=at.paragraph&&c.endParagraph>=at.paragraph)
    if(token===request)sourceText.value=data?.text||'未能定位这段文字，请打开整章核对。'
  }catch{if(token===request)sourceText.value='原文暂时无法加载，请打开整章核对。'}
  finally{if(token===request)sourceLoading.value=false}
}
const mergeId=ref(''),confirmed=ref(false),staged=ref<Work>(),previous=ref<Work>()
const recordName=(row:Entity|StoryEvent|Relation)=>'name'in row?row.name:'title'in row?row.title:entityName(props.work,row.from)+' · '+row.label+' · '+entityName(props.work,row.to)
const list=computed(()=>(mode.value==='档案'?props.work.entities:mode.value==='事件'?props.work.events:props.work.relations)
  .filter(r=>(!pending.value||isPending(r))&&(!search.value||recordName(r).includes(search.value)||('aliases'in r&&r.aliases.join(' ').includes(search.value)))))
const page=ref(1)
const repeated=computed(()=>{
  const seen=new Set<string>(),dup=new Set<string>()
  for(const e of props.work.entities){if(seen.has(e.name))dup.add(e.name);seen.add(e.name)}
  return dup
})
const entityLabel=(e:Entity)=>e.name+' · '+e.kind+(e.rejected?' · 已搁置':e.inferred?' · 待核实':'')+(repeated.value.has(e.name)?' / '+e.id.slice(0,5):'')
const duplicate=computed(()=>{
  const p=person.value
  return p&&props.work.entities.some(x=>x.id!==p.id&&[x.name,...x.aliases].some(t=>t&&[p.name,...p.aliases].includes(t)))
})
const availableIds=computed(()=>new Set(reviewedWork.value.entities.filter(e=>!e.inferred&&!e.rejected).map(e=>e.id)))
const involved=computed(()=>{
  const v=event.value,r=relation.value
  const ids=new Set(v?[...v.entityIds,...v.changes.map(c=>c.entityId)]:r?[r.from,r.to]:[])
  return props.work.entities.filter(e=>ids.has(e.id)&&!availableIds.value.has(e.id))
})
const same=computed(()=>props.work.entities.filter(e=>e.id!==person.value?.id&&e.kind===person.value?.kind))
const aliases=computed({get:()=>person.value?.aliases.join('，')||'',set:(v:string)=>{if(person.value)person.value.aliases=v.split(/[，,、]/).map(x=>x.trim()).filter(Boolean)}})
function cancelEdit(){
  const row=all.value.find(r=>r.id===viewing.value?.id&&category(r)===mode.value)
  if(changed.value&&!confirm('放弃本次编辑？已保存的作品不会改变。'))return
  if(changed.value)drafts.discard()
  if(row)select(row)
  else reset()
}
function select(row?:Fact){
  editing.value=!row||!!row.inferred||!!needsReview(row.source,props.info)
  if(viewing.value?.id!==row?.id){
    request++;sourceText.value='';sourceLoading.value=false
    peopleOpen.value=false;timingOpen.value=false;mergeOpen.value=false
  }
  remap.value=false;sourceChapter.value=row?.source?.chapter||1;sourceParagraph.value=row?.source?.paragraph||1
  person.value=undefined;event.value=undefined;relation.value=undefined
  const defaults={id:newId(),reveal:1,time:1,branch:'主线'}
  if(row){
    if('kind'in row)person.value={time:0,...copy(row)}
    if('changes'in row)event.value={knownBy:[],...copy(row)}
    if('from'in row)relation.value=copy(row)
  }else if(mode.value==='档案')person.value={id:newId(),name:'',description:'',kind:'角色',aliases:[],reveal:1,time:1}
  else if(mode.value==='事件')event.value={...defaults,title:'',description:'',entityIds:[],knownBy:[],changes:[]}
  else relation.value={...defaults,from:'',to:'',label:''}
  mergeId.value='';confirmed.value=false;causeSearch.value='';editCauses.value=false
  clean.value=JSON.stringify(snapshot())
}
function choose(row:Fact){
  mode.value=category(row)
  select(row)
  page.value=Math.max(1,Math.floor(list.value.findIndex(x=>x.id===row.id)/50)+1)
}
function reset(){
  const row=list.value.find(isPending)||list.value[0]
  if(row)choose(row)
  else {person.value=undefined;event.value=undefined;relation.value=undefined}
}
function switchMode(m:Category){
  if(mode.value===m)return
  search.value='';mode.value=m;reset()
}
function goTo(row:Fact){
  search.value='';pending.value=false;choose(row)
}
watch([search,pending,mode],()=>page.value=1,{flush:'sync'})
watch(()=>props.graph,graph=>{if(!graph&&queue.value[0])goTo(queue.value[0])})
reset()
async function submit(){
  if(busy.value||!editing.value||!viewing.value)return
  busy.value=true
  try{
    const w=copy(props.work),v=copy(viewing.value)
    delete v.rejected
    if(!(Number.isFinite(v.time??0)&&Number.isFinite(v.reveal)))throw Error('请填写时刻和揭示位置')
    const upsert=<T extends {id:string}>(arr:T[],item:T)=>{const i=arr.findIndex(x=>x.id===item.id);if(i===-1)arr.push(item);else arr[i]=item}
    if(remap.value&&props.info){
      const chapter=props.info.chapters[sourceChapter.value-1],paragraph=sourceParagraph.value
      if(!chapter||!Number.isInteger(paragraph)||paragraph<1||paragraph>chapter.paragraphs)throw Error('请核对新版章节和段号。')
      const rows=await readChapter(w.id,chapter.number,props.info.version)
      const chunk=rows.find(c=>c.paragraph<=paragraph&&c.endParagraph>=paragraph)
      if(!chunk)throw Error('未找到指定段落，请重新选择。')
      if(!confirm('将出处改为「'+chapter.title+'」第 '+paragraph+' 段？故事时刻和揭示位置保留当前设置。\n\n'+chunk.text.split('\n')[paragraph-chunk.paragraph].slice(0,300)))return
      v.source={chapter:chapter.number,paragraph,hashAtSource:chapter.hash,version:props.info.version,chunkId:chunk.chunkId}
    }else if(v.source&&props.info&&needsReview(v.source,props.info)){
      if(!confirmed.value)throw Error('请核查历史版出处，再勾选保留旧版依据')
      v.source.reviewedThrough=props.info.version
    }
    if('kind'in v){
      if(!v.name.trim())throw Error('请输入名称')
      if(!confirmed.value&&w.entities.some(x=>x.id!==v.id&&[x.name,...x.aliases].some(t=>[v.name,...v.aliases].includes(t))))throw Error('已有同名或别名档案。请合并或勾选保留同名档案')
      upsert(w.entities,{...v,edited:true,inferred:false})
    }else if('changes'in v){
      if(!v.title.trim()||!v.branch.trim())throw Error('请输入事件和故事线')
      for(const c of v.changes){
        if(!c.key.trim()||!c.entityId)throw Error('请指定变化对象和属性')
        if(!c.end)delete c.end
        if(c.end!=null&&c.end<=v.time)throw Error('终止时刻需晚于事件')
        if(!v.entityIds.includes(c.entityId))v.entityIds.push(c.entityId)
      }
      if(v.entityIds.some(id=>!availableIds.value.has(id)))throw Error('请先核实本事件涉及的档案')
      validateCauses(reviewedWork.value.events,v)
      upsert(w.events,{...v,edited:true,inferred:false})
    }else{
      if(!v.from||!v.to||v.from===v.to||!v.label.trim()||!v.branch.trim())throw Error('请填完整关系并选择两个不同的对象')
      if(!availableIds.value.has(v.from)||!availableIds.value.has(v.to))throw Error('请先核实关系涉及的档案')
      if(!v.end)delete v.end
      if(v.end!=null&&v.end<=v.time)throw Error('终止时刻需晚于开始时刻')
      upsert(w.relations,{...v,edited:true,inferred:false})
    }
    const out=await props.persist(w)
    if(changed.value)drafts.discard()
    const saved=[...out.entities,...out.events,...out.relations].find(x=>x.id===v.id)
    if(saved)goTo(saved)
    toast.success('已保存 · 关联镜头将在下次检索时复核')
  }catch(e:any){toast.error(e.message)}finally{busy.value=false}
}
async function toggleProposal(){
  if(busy.value||!viewing.value||(!viewing.value.inferred&&!oldSource.value))return
  const w=copy(props.work),id=viewing.value.id
  const proposal=[...w.entities,...w.events,...w.relations].find(x=>x.id===id)
  if(!proposal)return
  if(!proposal.inferred){
    if(!confirm('暂停使用这份旧版资料？原有记录会保留，涉及它的事件、关系和定稿需要复核。'))return
    proposal.inferred=true
  }
  proposal.rejected=!proposal.rejected
  busy.value=true
  try {
    const saved=await props.persist(w)
    const updated=[...saved.entities,...saved.events,...saved.relations].find(x=>x.id===id)
    if(updated)goTo(updated)
    toast.success(proposal.rejected?'已搁置，可从完整列表重新核实':'已回到待核实列表')
  }catch(e:any){toast.error(e.message)}finally{busy.value=false}
}
function split(){
  if(!person.value)return
  select({...copy(person.value),id:newId(),aliases:[],description:'',source:undefined,inferred:false,rejected:false})
  editing.value=true;confirmed.value=true;toast.info('已新建独立身份，保存后可在事件和关系中重新指定人物。')
}
async function merge(){
  if(!person.value||!mergeId.value||!confirm('保留目标档案，当前身份的事件和关联移入目标。后续身份不会写入早期别名。继续？'))return
  busy.value=true
  try{
    const old=copy(props.work),w=copy(props.work)
    mergeEntities(w,person.value.id,mergeId.value)
    const saved=await props.persist(w);previous.value=old;staged.value=saved
    select(saved.entities.find(e=>e.id===mergeId.value))
  }catch(e:any){toast.error(e.message)}finally{busy.value=false}
}
async function undo(){
  if(!previous.value||staged.value?.revision!==props.work.revision)return
  try{await props.persist({...previous.value,revision:props.work.revision});previous.value=undefined;reset()}
  catch(e:any){toast.error(e.message)}
}
const impacted=computed(()=>viewing.value&&props.work.episodes.length?factImpact(reviewedWork.value,viewing.value):[])
</script>
<template>
  <RelationMap v-if="graph" :work="reviewedWork" :info="info" @source="emit('source',$event)"/>
  <template v-else>
  <DraftHistory :drafts="drafts"/>
  <ReviewBatch v-if="info" :queue="queue" :info="info" :work="work" :disabled="busy||changed"
    :persist="persist" @busy="busy=$event" @go="goTo" @saved="afterBatch"/>
  <div class="kb-columns kb-facts">
    <aside class="kb-panel kb-stack">
      <div class="fact-types">
        <button v-for="m in categories" :key="m" :disabled="busy" @click="switchMode(m)" :aria-pressed="mode===m">{{m}}</button>
      </div>
      <input v-model="search" :placeholder="mode==='档案'?'搜索名称或别名':'搜索'+mode" :aria-label="'搜索'+mode">
      <div class="kb-row"><label class="kb-inline"><input type="checkbox" v-model="pending">只看待核实</label><small>{{list.length}} 项</small></div>
      <button :disabled="busy" @click="select()">＋ 新建{{mode}}</button>
      <p v-if="!list.length">{{search?'没有匹配的资料':pending?'这一类没有待核实的资料':'暂无'+mode}}</p>
      <div v-else class="kb-scroll">
        <button type="button" v-for="r in list.slice((page-1)*50,page*50)" :key="r.id" class="kb-item" :disabled="busy" :aria-pressed="r.id===viewing?.id" @click="select(r)">
          <strong>{{recordName(r)}}</strong>
          <small :class="{'awaiting':isPending(r)}">{{r.rejected?'已搁置':r.inferred?'待核实':isPending(r)?'原著已变':'已确认'}}<template v-if="'kind' in r"> · {{r.kind}}<template v-if="repeated.has(r.name)"> · {{r.id.slice(0,5)}}</template></template></small>
        </button>
      </div>
      <div class="kb-row" v-if="list.length>50"><button @click="page--" :disabled="page===1">上页</button>{{page}}<button @click="page++" :disabled="page*50>=list.length">下页</button></div>
    </aside>
    <form v-if="viewing" :key="viewing.id" class="kb-panel kb-stack" @submit.prevent="submit">
      <div>
        <div class="kb-row">
          <h3>{{viewing.rejected?'已搁置的'+mode:viewing.inferred?'核对'+mode:mode+'详情'}}</h3>
          <span v-if="queue.length" class="kb-push awaiting" aria-live="polite">还剩 {{queue.length}} 项待核实</span>
        </div>
        <p v-if="viewing.rejected">这项资料不会用于画布。你可以恢复待核实，或修改后直接采用。</p>
        <p v-else-if="viewing.inferred">核对 AI 整理的内容，有误可以直接修改。采用后，画布就能按剧情进度引用这项资料。</p>
      </div>
      <div v-if="oldSource&&viewing.source&&info" class="kb-note">
        <p>原著有变化，画布已暂停引用这条资料。请对照两版内容，修正后勾选确认。</p>
        <button v-if="info.chapters[viewing.source.chapter-1]" type="button" @click="emit('source',{chapter:viewing.source.chapter,paragraph:1,version:info.version})">查看新版对应位置 ↗</button>
        <small v-else>新版已无这个目录位置，请回到原著查找。</small>
      </div>
      <small v-if="viewing.source&&(!info||viewing.source.version<(info.firstVersion??1))">原著 V{{viewing.source.version}} 已移除，暂时无法对照原文。</small>
      <details v-else-if="viewing.source" class="source-box" @toggle="previewSource">
        <summary>对照原文 <span>{{sourceName||'原文 V'+viewing.source.version+' · 目录第 '+viewing.source.chapter+' 项'}}</span></summary>
        <p class="kb-prose" aria-live="polite">{{sourceLoading?'读取中…':sourceText}}</p>
        <button type="button" @click="emit('source',viewing.source)">查看整章 · 原文 V{{viewing.source.version}} · 目录第 {{viewing.source.chapter}} 项 ↗</button>
      </details>
      <div class="fact-reader" v-if="!editing">
        <small>{{person?.kind||mode}} · {{appearance}}</small>
        <h3>{{recordName(viewing)}}</h3>
        <p v-if="person?.aliases.length">又名 {{person.aliases.join('、')}}</p>
        <p class="kb-prose" v-if="person||event">{{person?.description||event?.description||'尚未添加描述。'}}</p>
        <p v-if="relation">{{relation.branch}} · {{relation.end==null?'持续有效':'截至时刻 '+relation.end+' 前'}}</p>
        <template v-if="event">
          <p>{{event.branch}} · {{event.knownBy?.length?'仅 '+event.knownBy.map(id=>entityName(work,id)).join('、')+' 知情':'公开事件'}}</p>
          <p v-if="event.causeIds?.length">起因 · {{event.causeIds.map(id=>eventNames.get(id)||'待核对').join('、')}}</p>
          <p v-if="event.entityIds.length">参与 · {{event.entityIds.map(id=>entityName(work,id)).join('、')}}</p>
          <div class="change" v-for="(c,i) in event.changes" :key="i">
            <small>{{entityName(work,c.entityId)}} · {{c.key}}</small>
            <strong>{{c.value||'已解除'}}</strong>
          </div>
        </template>
        <div class="kb-row">
          <button type="button" :disabled="busy" @click="editing=true">编辑{{mode}}</button>
          <button v-if="nextItem" type="button" class="kb-push next" @click="goTo(nextItem)">核对下一项 · {{recordName(nextItem)}} →</button>
          <button v-else type="button" class="kb-flat" @click="emit('episodes')">去安排分集 →</button>
        </div>
      </div>
      <template v-else>
      <details v-if="info" class="fact-fold">
        <summary>{{viewing.source?'更正原著出处':'指定原著出处'}} <span v-if="viewing.source">第 {{viewing.source.paragraph}} 段</span></summary>
        <label class="kb-inline"><input type="checkbox" v-model="remap">保存时改用当前版本的指定段落</label>
        <div class="kb-form" v-if="remap">
          <label>新版对应章节<select v-model.number="sourceChapter"><option v-for="c in info.chapters" :key="c.number" :value="c.number">{{c.title}}</option></select></label>
          <label>对应段号<input v-model.number="sourceParagraph" required type="number" min="1" :max="info.chapters[sourceChapter-1]?.paragraphs"></label>
        </div>
        <p v-if="remap">保存时会展示段落供核对。换章时请一并核对「何时可以引用」。</p>
      </details>
      <div v-if="involved.length" class="kb-row kb-note">
        <span>请先核实相关档案</span>
        <button v-for="x in involved" :key="x.id" type="button" @click="goTo(x)">{{x.name}} ↗</button>
      </div>
      <template v-if="person">
        <div class="kb-form">
          <label>名称<input v-model.trim="person.name" required></label>
          <label>类型<select v-model="person.kind"><option v-for="k in kinds" :key="k">{{k}}</option></select></label>
        </div>
        <label>别名（选填）<input v-model.lazy="aliases" placeholder="只填此时已公开的称呼，用逗号分隔"></label>
        <label>基础设定<textarea rows="4" v-model="person.description" placeholder="保持不变的辨识点。后续变化请放到事件中"></textarea></label>
        <div v-if="possible.length" class="kb-stack kb-note">
          <strong>可能是同一角色 · {{possible.length}} 份</strong>
          <p>以下仅为线索。请核对原文，隐瞒身份或不同年龄的造型可保留为独立档案。</p>
          <div class="kb-row" v-for="x in possible.slice(0,8)" :key="x.entity.id">
            <span>{{x.entity.name}} · {{x.reason}}</span><small>揭示于 {{x.entity.reveal}}</small>
            <button type="button" :disabled="busy||changed" @click="goTo(x.entity)">查看档案</button>
            <button type="button" v-if="!x.entity.inferred&&!needsReview(x.entity.source,info)"
              @click="mergeId=x.entity.id;mergeOpen=true">选作合并目标</button>
          </div>
        </div>
      </template>
      <template v-if="event">
        <div class="kb-form"><label>事件名称<input v-model.trim="event.title" required></label>
          <label>剧情断点<select v-model="event.boundary"><option :value="undefined">常规事件</option><option>转场</option><option>时间变化</option><option>因果转折</option><option>揭示秘密</option></select></label></div>
        <label>起因、人物选择和后果<textarea rows="3" v-model="event.description"></textarea></label>
        <details class="fact-fold" :open="editCauses" @toggle="editCauses=($event.currentTarget as HTMLDetailsElement).open">
          <summary>关联起因 · {{event.causeIds?.length||0}} 项</summary>
          <template v-if="editCauses">
            <p>选择确实导致本事件的起因。保存后可在「关系与状态」追踪，画布不会自动引用起因内容。</p>
            <div v-for="id in event.causeIds" :key="id" class="kb-row">
              <strong>{{eventNames.get(id)||'原记录已失效'}}</strong>
              <button type="button" @click="event.causeIds=event.causeIds?.filter(x=>x!==id)">移除起因</button>
            </div>
            <label>查找已核实的起因<input v-model="causeSearch" type="search" placeholder="按标题找同一故事线的事件"></label>
            <div class="participant-list">
              <button type="button" v-for="e in causes" :key="e.id" @click="event.causeIds=[...(event.causeIds||[]),e.id]">
                ＋ {{e.title}} · 时刻 {{e.time}}</button>
              <small v-if="!causes.length">没有符合条件的起因。</small>
            </div>
          </template>
        </details>
        <details class="fact-fold" @toggle="peopleOpen=($event.currentTarget as HTMLDetailsElement).open">
          <summary>涉及的档案 <span>{{event.entityIds.length?event.entityIds.map(id=>entityName(work,id)).join('、'):'选择档案'}}</span></summary>
          <div v-if="peopleOpen" class="participant-list">
            <label class="kb-inline" v-for="x in work.entities" :key="x.id"><input type="checkbox" v-model="event.entityIds" :value="x.id">{{entityLabel(x)}}</label>
          </div>
        </details>
        <div v-for="(c,i) in event.changes" :key="i" class="kb-row">
          <select aria-label="变化对象" v-model="c.entityId" required><option value="">变化对象</option><option v-for="x in work.entities" :key="x.id" :value="x.id">{{entityLabel(x)}}</option></select>
          <input aria-label="变化属性" v-model.trim="c.key" required placeholder="如衣着、招式等级">
          <input aria-label="状态结果" v-model.trim="c.value" placeholder="结果 · 留空解除">
          <label class="kb-inline">持续到<input v-model.number="c.end" type="number" step="any" placeholder="持续"></label>
          <button type="button" @click="event.changes.splice(i,1)">移除</button>
        </div>
        <button type="button" @click="event.changes.push({entityId:event.entityIds[0]||'',key:'',value:''})">＋ 添加状态变化</button>
      </template>
      <template v-if="relation">
        <div class="kb-form">
          <label>来源<select v-model="relation.from" required><option v-for="x in work.entities" :key="x.id" :value="x.id">{{entityLabel(x)}}</option></select></label>
          <label>关系名称<input v-model.trim="relation.label" placeholder="如居住、持有、掌握" required></label>
          <label>指向<select v-model="relation.to" required><option v-for="x in work.entities" :key="x.id" :value="x.id">{{entityLabel(x)}}</option></select></label>
          <label>结束时刻 · 可留空<input type="number" step="any" v-model.number="relation.end"></label>
        </div>
      </template>
      <details class="fact-fold" @toggle="timingOpen=($event.currentTarget as HTMLDetailsElement).open">
        <summary>何时可以引用{{event?'、谁能知道':''}} <span>{{appearance}}{{event?.knownBy?.length?' · 限指定角色':''}}</span></summary>
        <p>按原著顺序改编时可沿用默认值。遇到倒叙或隐藏身份，再单独调整。</p>
        <div class="kb-form">
          <label v-if="'branch' in viewing">故事线<input v-model.trim="viewing.branch" required></label>
          <label>故事里何时发生<input v-model.number="viewing.time" type="number" step="any" min="0" required></label>
          <label>观众何时才知道<input type="number" step="any" min="0" v-model.number="viewing.reveal" required></label>
        </div>
        <small>可与分集中的时刻和揭示位置对照。到达结束时刻后，这项变化就不再生效。</small>
        <template v-if="event&&timingOpen">
          <p>仅以下角色知情（不勾选则公开）</p>
          <div class="participant-list">
            <label class="kb-inline" v-for="x in work.entities.filter(x=>x.kind==='角色')" :key="x.id"><input type="checkbox" :value="x.id" v-model="event.knownBy">{{entityLabel(x)}}</label>
          </div>
        </template>
      </details>
      <details v-if="impacted.length" class="fact-fold">
        <summary>改动影响 · 建议核对 {{impacted.length}} 集</summary>
        <p>按已选事件、因果链和手动绑定排查。共用档案只提示可能关联，镜头保持原样。</p>
        <div class="kb-scroll">
          <article v-for="item in impacted" :key="item.episode.id">
            <strong>第 {{item.episode.order}} 集 · {{item.episode.title}}</strong>
            <p>{{item.reasons.join(' · ')}}</p>
            <small v-if="item.nodes.length">节点 {{item.nodes.join('、')}}</small>
          </article>
        </div>
      </details>
      <label class="kb-inline kb-warn" v-if="oldSource&&!remap||duplicate"><input type="checkbox" v-model="confirmed">{{[duplicate?'同名时保留独立档案':'',oldSource&&!remap?'已核对出处，继续引用旧版':''].filter(Boolean).join('，')}}</label>
      <div class="kb-row actions">
        <button class="kb-primary" :disabled="busy">{{viewing.inferred?'核实并采用':'保存'+mode}}</button>
        <button type="button" v-if="!viewing.inferred&&!oldSource" :disabled="busy" @click="cancelEdit">取消编辑</button>
        <button v-if="viewing.inferred||oldSource" type="button" :disabled="busy" @click="toggleProposal">{{viewing.rejected?'恢复待核实':'暂不采用'}}</button>
        <button v-if="nextItem&&!isPending(viewing)" type="button" class="kb-push next" :disabled="busy" @click="goTo(nextItem)">核对下一项 · {{recordName(nextItem)}} →</button>
        <button v-else-if="!queue.length&&all.length" type="button" class="kb-push next" :disabled="busy" @click="emit('episodes')">去安排分集 →</button>
      </div>
      <details v-if="person" class="fact-fold" :open="mergeOpen" @toggle="mergeOpen=($event.currentTarget as HTMLDetailsElement).open">
        <summary>同名档案的拆分与合并</summary>
        <p>同名的不同人物可以分开记录。若有重复档案，选择要保留的那份再合并。</p>
        <div class="kb-row">
          <button type="button" :disabled="busy" @click="split">拆分为同名档案</button>
          <template v-if="mergeOpen&&same.length&&work.entities.some(e=>e.id===person?.id)">
            <select v-model="mergeId" aria-label="选择保留的档案"><option value="">选择保留的档案</option><option v-for="e in same" :key="e.id" :value="e.id">{{entityLabel(e)}}</option></select>
            <button type="button" :disabled="!mergeId||busy" @click="merge">合并到目标</button>
          </template>
        </div>
      </details>
      </template>
      <button v-if="previous&&staged?.revision===work.revision" type="button" @click="undo">撤销上次合并</button>
    </form>
    <div v-else class="kb-panel kb-stack">
      <h3>还没有{{mode}}</h3>
      <p>让 AI 从原文整理人物、地点和剧情，再逐项核对。你也可以直接手动填写。</p>
      <div class="kb-row">
        <button class="kb-primary" @click="emit('book')">{{info?'去选择章节':'去导入小说'}} →</button>
        <button v-if="queue.length" @click="goTo(queue[0])">核对其他资料</button>
      </div>
    </div>
  </div>
  </template>
</template>
<style scoped>
.fact-reader{display:grid;gap:12px;overflow-wrap:anywhere}
.fact-reader h3{font-size:24px}
.fact-reader>small{color:var(--kb-accent)}
.fact-reader .kb-prose{line-height:2.1;max-width:65ch;font-size:16px}
.change{display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:9px 12px;border-radius:8px;background:#ffffff08}
.fact-reader .kb-row{border-top:1px solid var(--kb-line);padding-top:16px;margin-top:10px}
.fact-types{display:grid;grid-template-columns:repeat(3,1fr);gap:5px}
.fact-types button{padding:8px 4px}
.kb-facts :is(.fact-fold,.source-box){padding:12px 14px;border:1px solid var(--kb-line);border-radius:10px}
.kb-facts :is(.fact-fold,.source-box)>:not(summary){margin-top:12px}
.kb-facts summary span{margin-left:6px;font-size:13px;color:var(--color-text-2)}
.kb-facts :is(.awaiting,.next,.source-box summary){color:var(--kb-accent)}
.kb-facts .source-box{background:rgba(106,213,192,.05)}
.source-box p{max-height:210px;overflow:auto}
.kb-facts .actions button{overflow-wrap:anywhere}
.kb-facts h3+p,.kb-facts .kb-row+p{margin-top:6px}
.participant-list{display:flex;flex-wrap:wrap;gap:10px;max-height:200px;overflow:auto}
.participant-list label{overflow-wrap:anywhere}
</style>
