<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { useRouter } from 'vue-router'
import { endpointReady, useSettingsStore } from '@/stores'
import { chatEndpoint, chatEndpointId, getLlmConfig } from '@/services/ai/runtime'
import { callLLM } from '@/services/ai/client'
import { parseJsonRobust } from '@/utils/jsonRepair'
import { beginOperation } from '@/services/taskActivity'
import type { SourceInfo, Work } from '@/services/knowledge/types'
import { copy } from '@/services/knowledge/state'
import { listWorks, sourceInfo } from '@/services/knowledge/api'
import { seriesJob } from '@/services/knowledge/jobs'
import { chapterTitle, firstStoryChapter, matchingChapters } from '@/services/knowledge/guide'
import { adoptedWork, initialSettings, localPlan, prepareScope, planBatches, openClues, clueKey } from '@/services/knowledge/planning'
import type { Draft, Scope } from '@/services/knowledge/planning'
import { batches, completed, runPlanner } from '@/services/knowledge/planningAi'
import type { Job } from '@/services/knowledge/planningAi'
import { scratch } from '@/services/knowledge/planningCache'
import KnowledgeDialog from './KnowledgeDialog.vue'

const props=defineProps<{work:Work;info:SourceInfo|null;persist:(w:Work)=>Promise<Work>}>()
const emit=defineEmits<{episodes:[id?:string];book:[];busy:[boolean]}>()
const router=useRouter(),settings=useSettingsStore()
const form=ref(props.info?initialSettings(props.info,props.work):undefined)
type ChapterSlot='from'|'to'|'planted'|'paidOff'|'resolve'
const modal=ref<'start'|'apply'|ChapterSlot>()
const chapterPrompt:Record<ChapterSlot,string>={from:'从哪里开始？',to:'讲到哪里？',planted:'埋下伏笔',paidOff:'回收伏笔',resolve:'在本篇回收前篇伏笔'}
const clueIndex=ref(0),cluePage=ref(0),arcPage=ref(0),perPage=10
const term=ref(''),limit=ref(60),index=ref(0),filter=ref(''),firstNew=ref('')
const job=ref<Job>(),draft=ref<Draft>(),running=shallowRef<AbortController>()
const loading=ref(true),saving=ref(false),failure=ref(''),notice=ref(''),storageError=ref('')
const list=ref<HTMLElement>(),showSaved=ref(false),replacement=ref(false)
const selectedClue=computed(()=>draft.value?.clues[clueIndex.value])
const chooseList=computed(()=>{
  const found=matchingChapters(props.info?.chapters||[],term.value)
  if(!form.value||modal.value!=='planted'&&modal.value!=='paidOff'&&modal.value!=='resolve')return found
  const {from,to}=form.value
  const start=modal.value==='paidOff'?Math.max(from,selectedClue.value?.planted??from):from
  return found.filter(c=>c.number>=start&&c.number<=to)
})
const selectedChapter=computed(()=>{
  const k=modal.value
  if(k==='from'||k==='to')return form.value?.[k]
  if(k==='planted'||k==='paidOff')return selectedClue.value?.[k]
})
const name=(n:number)=>chapterTitle(props.info,n)
const branches=computed(()=>Array.from(new Set(['主线',...props.work.events.map(e=>e.branch)])))
const result=computed(()=>{
  if(!props.info||!form.value)return {}
  try{return {scope:prepareScope(props.work,props.info,form.value)}}
  catch(e){return {error:message(e)}}
})
const scope=computed(()=>result.value.scope)
const eligible=computed(()=>!!scope.value&&scope.value.ready===scope.value.count)
const estimates=computed(()=>scope.value?batches(scope.value):undefined)
const done=computed(()=>job.value?completed(job.value.progress):0)
const total=computed(()=>estimates.value?.total||1)
const codex=computed(()=>settings.config.assistantEngine==='codex')
const model=computed(()=>codex.value?settings.config.codexModel||'Codex':getLlmConfig().model)
const connected=computed(()=>codex.value||endpointReady(getLlmConfig()))
const card=computed(()=>draft.value?.cards[index.value])
const checked=computed(()=>draft.value?.cards.filter(c=>c.include)||[])
const combined=computed(()=>checked.value.reduce((x,c)=>({seconds:x.seconds+c.plan.seconds,shots:x.shots+c.plan.shots}),{seconds:0,shots:0}))
const filtered=computed(()=>draft.value?.cards.flatMap((c,i)=>[c.plan.season,c.plan.arc,c.title,name(c.fromChapter),name(c.chapter)]
  .some(s=>s.includes(filter.value.trim()))?[i]:[])||[])
const page=ref(0),pageSize=40
const eventTitles=computed(()=>new Map(props.work.events.map(e=>[e.id,e.title])))
const repeated=computed(()=>{
  const ids=new Set(props.work.episodes.flatMap(e=>e.eventIds))
  return checked.value.filter(c=>c.eventIds.some(id=>ids.has(id))).length
})
const first=computed(()=>firstStoryChapter(props.info))
const saved=computed(()=>props.work.planning)
const batchIndex=ref(0),resolveIndex=ref(0)
const history=computed(()=>planBatches(saved.value).reverse())
const selectedBatch=computed(()=>history.value[batchIndex.value])
const oldBatch=computed(()=>selectedBatch.value?.sourceVersion!==props.info?.version)
const named=(n:number)=>oldBatch.value?'目录第 '+n+' 项':name(n)
const pendingClues=computed(()=>{
  const d=draft.value
  if(!d)return []
  const branch=d.settings.branch
  const added=new Set(d.clues.map(c=>clueKey(c,branch)))
  return openClues(saved.value,d).filter(c=>!added.has(clueKey(c,branch)))
})
const overlap=computed(()=>{
  const d=draft.value
  if(!d)return 0
  const {from,to,branch}=d.settings
  return history.value.filter(a=>a.sourceVersion===d.sourceVersion&&a.settings.branch===branch&&
    a.settings.from<=to&&a.settings.to>=from).length
})
const stale=computed(()=>{
  const data=job.value||draft.value
  return data&&(data.workId!==props.work.id||data.sourceVersion!==props.info?.version||data.revision!==props.work.revision)
})
const settingKey=()=>codex.value?'codex:'+model.value:chatEndpoint()
const endpointId=async()=>codex.value?'codex:'+model.value:await chatEndpointId()||'api:'+model.value
const stamp=props.work.id
let mounted=true
let timer:ReturnType<typeof setTimeout>|undefined
let queued:Promise<void>=Promise.resolve()
const progressText=computed(()=>done.value<(estimates.value?.groups.length||0)?'归纳篇章和分集':'合并主线、世界观与伏笔')
const time=(seconds:number)=>[seconds>=60?Math.floor(seconds/60)+' 分':'',seconds%60?seconds%60+' 秒':''].filter(Boolean).join(' ')
function message(error:unknown) {return error instanceof Error?error.message:'操作未完成，请重试。'}
function memorize(){
  clearTimeout(timer)
  const entry=job.value?{job:job.value}:draft.value?{draft:draft.value}:null
  queued=queued.then(async()=>{
    try{await scratch(stamp,entry);storageError.value=''}
    catch{storageError.value='本机暂时无法保存草稿。请保留页面，刷新可能丢失进度。'}
  })
  return queued
}
function changed(){
  clearTimeout(timer)
  timer=setTimeout(()=>void memorize(),400)
}
onMounted(async()=>{
  if(!props.info){loading.value=false;return}
  try {
    const cached=await scratch(stamp)
    if(!mounted)return
    const prev=cached?.job||cached?.draft
    if(!prev)return
    if(prev.revision!==props.work.revision||prev.sourceVersion!==props.info?.version) {
      notice.value='原著或作品已更新，上次的本地草稿已过期，请按新资料重新规划。'
      return
    }
    form.value=copy(prev.settings);draft.value=cached?.draft;job.value=cached?.job
    notice.value=job.value?'上次规划尚未完成，继续后只处理剩余批次。':'已恢复本机草稿，尚未新增分集。'
  } catch {storageError.value='未能读取本机草稿，仍可试排。'}
  finally{loading.value=false}
})
onBeforeUnmount(()=>{
  mounted=false
  if(timer&&draft.value)void memorize()
  running.value?.abort()
  emit('busy',false)
})
function choose(which:ChapterSlot,i=0) {
  clueIndex.value=i
  term.value='';limit.value=60;modal.value=which
}
function selectChapter(n:number) {
  if(!form.value)return
  if(modal.value==='from')form.value.from=form.value.to=n
  else if(modal.value==='to')form.value.to=n
  else if(selectedClue.value&&modal.value==='planted'){
    const clue=selectedClue.value
    if(clue.paidOff&&clue.paidOff<n){
      if(!confirm('新位置晚于原定的回收位置。继续并把这条伏笔改为待回收吗？'))return
      delete clue.paidOff
    }
    clue.planted=n
    changed()
  }else if(modal.value==='resolve'&&draft.value){
    const pending=pendingClues.value[resolveIndex.value]
    if(!pending)return
    draft.value.clues.push({...pending,paidOff:n})
    resolveIndex.value=0
    focusClue()
    changed()
  }else if(selectedClue.value&&modal.value==='paidOff'){
    selectedClue.value.paidOff=n
    changed()
  }
  modal.value=undefined
}
function range(count?:number) {
  if(!form.value||!props.info)return
  if(!count)form.value.from=first.value
  form.value.to=Math.min(props.info.chapters.length,count?form.value.from+count-1:props.info.chapters.length)
}
function resetSelection() {
  index.value=0;page.value=0;filter.value='';replacement.value=false;firstNew.value=''
  cluePage.value=arcPage.value=resolveIndex.value=batchIndex.value=0
}
function preview() {
  if(!scope.value)return
  resetSelection()
  draft.value=localPlan(scope.value,props.work)
  notice.value='本机按事件、转折和字数估时。没有已确认事件的章节只占位，需补写剧情。'
  failure.value=''
  void memorize()
}
function discard() {
  if(!confirm(job.value?'放弃已完成的规划批次？原著分析和已有分集会保留。':'放弃这份本地草稿？已保存的分集会保留。'))return
  job.value=undefined;draft.value=undefined
  failure.value='';notice.value=''
  resetSelection()
  void memorize()
}
async function fresh(target:Pick<Scope,'workId'|'revision'|'version'>) {
  const [all,src]=await Promise.all([listWorks(),sourceInfo(target.workId)])
  if(!mounted||all.find(w=>w.id===target.workId)?.revision!==target.revision||src?.version!==target.version)
    throw Error('原著或作品资料已变更，请刷新作品后重新规划。')
}
async function locked(fn:()=>Promise<void>) {
  if(seriesJob.controller)throw Error('工作区正在处理其他任务，请先暂停或等待完成。')
  if(!navigator.locks)return fn()
  await navigator.locks.request('mesa-kb:'+stamp,{ifAvailable:true},async lock=>{
    if(!lock)throw Error('另一个窗口正在处理此作品，请先暂停或等待完成。')
    await fn()
  })
}
const confirmedModel=ref('')
function requestAI(){
  confirmedModel.value=settingKey()
  modal.value='start'
  failure.value=''
}
async function generate(){
  const input=scope.value
  if(!input||!eligible.value||running.value||!connected.value||stale.value)return
  modal.value=undefined
  notice.value='';failure.value=''
  const controller=new AbortController(),signal=controller.signal
  running.value=controller;emit('busy',true)
  let finish:(()=>void)|undefined
  try {
    finish=beginOperation('篇章和分集规划')
    await locked(async()=>{
      const endpoint=await endpointId()
      signal.throwIfAborted()
      if(confirmedModel.value!==settingKey())throw Error('文字模型已切换，请重新确认。')
      if(job.value&&job.value.endpoint!==endpoint)throw Error('文字模型与上次不同，请切回原模型，或放弃进度重新规划。')
      if(!job.value) {
        await fresh(input)
        resetSelection()
        job.value={workId:stamp,sourceVersion:input.version,revision:input.revision,settings:copy(input.settings),
          endpoint,progress:{arcs:[],upper:[]}}
        await memorize()
      }
      const output=await runPlanner(input,job.value.progress,signal,async prompt=>{
        await fresh(input)
        signal.throwIfAborted()
        if(confirmedModel.value!==settingKey())throw Error('文字模型已切换，本批未发送。')
        const reply=await callLLM({skipProjectContext:true,signal,jsonMode:true,temperature:.2,maxTokens:5200,
          timeoutMs:240000,messages:[{role:'system',content:prompt.system},{role:'user',content:prompt.input}]})
        signal.throwIfAborted()
        if(reply.finishReason==='length')throw Error('模型输出过长，本批未保存。请继续重试。')
        return parseJsonRobust(reply.content)
      },memorize)
      await fresh(input)
      signal.throwIfAborted()
      draft.value=output;job.value=undefined
      await memorize()
      notice.value='AI 已完成草稿。请对照原著，检查剧情取舍和悬念是否提前揭晓。'
    })
  } catch(e) {
    if(signal.aborted)notice.value='规划已暂停，已完成的批次可以复用。'
    else failure.value=message(e)
  } finally {finish?.();running.value=undefined;if(mounted)emit('busy',false)}
}
async function apply(){
  if(!draft.value||!props.info||saving.value||stale.value)return
  const d=draft.value,src=props.info
  modal.value=undefined;saving.value=true;emit('busy',true)
  failure.value='';notice.value=''
  try {
    await locked(async()=>{
      const next=adoptedWork(props.work,src,d)
      await fresh({workId:d.workId,revision:d.revision,version:d.sourceVersion})
      const firstId=next.episodes[props.work.episodes.length].id
      const n=checked.value.length
      await props.persist(next)
      batchIndex.value=0
      firstNew.value=firstId
      draft.value=undefined
      await memorize()
      notice.value='已追加 '+n+' 集。进入「分集与画布」即可为新集关联项目。'
      if(props.info)form.value=initialSettings(props.info,next)
    })
  } catch(e){failure.value=message(e)}
  finally{saving.value=false;if(mounted)emit('busy',false)}
}
function jump(n:number){
  index.value=n
  filter.value='';page.value=Math.floor(n/pageSize)
  void nextTick(()=>list.value?.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'}))
}
function move(delta:number) {
  if(!draft.value)return
  const items=draft.value.cards,i=index.value
  if(!items[i+delta])return
  items.splice(i+delta,0,items.splice(i,1)[0])
  jump(i+delta);changed()
}
function toggleAll(){
  if(!draft.value)return
  const all=checked.value.length===draft.value.cards.length
  for(const c of draft.value.cards)c.include=!all
  changed()
}
function addClue(){
  if(!draft.value)return
  draft.value.clues.push({text:'',planted:card.value?.fromChapter??draft.value.settings.from})
  focusClue()
  changed()
}
function focusClue(){
  if(!draft.value)return
  const n=draft.value.clues.length
  cluePage.value=Math.floor((n-1)/perPage)
  void nextTick(()=>clueList.value?.querySelector<HTMLInputElement>('[aria-label="伏笔 '+n+'"]')?.focus())
}
const clueList=ref<HTMLElement>()
function removeClue(i:number){
  if(!draft.value)return
  draft.value.clues.splice(i,1)
  if(cluePage.value&&cluePage.value*perPage>=draft.value.clues.length)cluePage.value--
  changed()
}
</script>
<template>
  <section class="planner kb-stack">
    <div v-if="!info||!form" class="kb-panel kb-stack">
      <h3>先准备小说</h3>
      <p>导入 TXT 后可以试排分集。已有剧本也可以直接手动安排。</p>
      <div class="kb-row"><button class="kb-primary" @click="emit('book')">去阅读与分析</button>
        <button @click="emit('episodes')">手动分集</button></div>
    </div>
    <small v-else-if="loading">正在查看上次的草稿…</small>
    <template v-else>
      <div v-if="notice||firstNew" class="kb-note kb-row" role="status">
        <span class="kb-grow">{{notice}}</span>
        <button v-if="firstNew" class="kb-primary" @click="emit('episodes',firstNew)">去分集与画布</button>
      </div>
      <small v-if="storageError" class="kb-warn">{{storageError}}</small>
      <div v-if="failure||stale" role="alert" class="kb-warn">{{failure||'资料已经更新，请重新规划。'}}</div>
      <section v-if="job" class="kb-panel kb-stack">
        <div class="kb-row"><h3>{{running?progressText:'规划已暂停'}}</h3>
          <span class="kb-push">已完成 {{done}} / {{total}} 批</span></div>
        <progress :value="done" :max="total"></progress>
        <p>{{name(form.from)}} 至 {{name(form.to)}} · 每集 {{time(form.seconds)}} · 每季 {{form.seasonSize}} 集</p>
        <small>本机暂存每批结果。恢复前请保持原著、作品资料和文字模型不变。</small>
        <div class="kb-row">
          <button v-if="running" @click="running.abort()" :disabled="running.signal.aborted">
            {{running.signal.aborted?'正在暂停…':'暂停规划'}}</button>
          <template v-else>
            <button class="kb-primary" @click="requestAI" :disabled="!!stale">继续规划</button>
            <button @click="discard">放弃进度</button>
          </template>
        </div>
      </section>
      <template v-else-if="!draft">
        <section class="kb-panel kb-stack">
          <div class="kb-row">
            <h3>改编规划</h3>
            <button v-if="saved" class="kb-push" :aria-expanded="showSaved" @click="showSaved=!showSaved">{{showSaved?'收起大纲':'查看已保存大纲'}}</button>
          </div>
          <section class="kb-note kb-stack" v-if="showSaved&&saved&&selectedBatch">
            <label>规划历史 · 共 {{history.length}} 次
              <select v-model.number="batchIndex" aria-label="规划历史">
                <option v-for="(b,i) in history" :key="i" :value="i">
                  第 {{history.length-i}} 次{{i===0?'（最近）':''}} · 原著 V{{b.sourceVersion}} · {{b.settings.branch}} · 目录 {{b.settings.from}} 至 {{b.settings.to}}
                </option>
              </select>
            </label>
            <small v-if="oldBatch" class="kb-warn">这份规划来自原著 V{{selectedBatch.sourceVersion}}，仅保留作历史参考。旧版伏笔不会并入新版审核。</small>
            <small v-else>{{named(selectedBatch.settings.from)}} 至 {{named(selectedBatch.settings.to)}}</small>
            <h4>故事主线</h4><p class="kb-prose">{{selectedBatch.story||'暂未填写'}}</p>
            <h4>世界观与规则</h4><p class="kb-prose">{{selectedBatch.world||'暂未填写'}}</p>
            <details :key="batchIndex"><summary>本次篇章与伏笔</summary>
              <div class="kb-scroll">
                <article v-for="(a,i) in selectedBatch.arcs" :key="i"><strong>{{a.title}}</strong><p>{{a.summary}}</p></article>
                <article v-for="(c,i) in selectedBatch.clues" :key="'clue'+i">{{c.text}} <small>{{named(c.planted)}} → {{c.paidOff?named(c.paidOff):'待回收'}}</small></article>
              </div>
            </details>
            <details v-if="saved.sourceVersion===info.version"><summary>当前原著的合并伏笔表 · {{saved.clues.length}} 条</summary>
              <div class="kb-scroll">
                <article v-for="(c,i) in saved.clues" :key="i">{{c.text}} <small>{{c.branch||saved.settings.branch}} · {{name(c.planted)}} → {{c.paidOff?name(c.paidOff):'待回收'}}</small></article>
              </div>
            </details>
            <div><button @click="emit('episodes',selectedBatch.episodeIds?.[0])">查看已保存分集 →</button></div>
          </section>
          <p>先用几章试试节奏。预览每一集的剧情和时长，采用后才会新增分集。</p>
          <div class="kb-row presets">
            <button @click="range(3)">从起点选 3 章</button>
            <button @click="range(10)">从起点选 10 章</button>
            <button @click="range()">从全书规划</button>
          </div>
          <div class="kb-form">
            <label>从哪里开始<button class="chapter" @click="choose('from')">{{name(form.from)}}<span>⌄</span></button></label>
            <label>讲到哪里<button class="chapter" @click="choose('to')">{{name(form.to)}}<span>⌄</span></button></label>
          </div>
          <small v-if="form.from<first" class="kb-warn">选区包含卷首或序章，请确认需要改编这里的内容。</small>
          <div class="kb-form">
            <label>单集目标时长（秒）<input v-model.number="form.seconds" min="15" max="3600" type="number"></label>
            <label>每季集数<input v-model.number="form.seasonSize" min="1" max="9999" type="number"></label>
            <label>单集镜头上限<input v-model.number="form.shots" min="1" max="600" type="number"></label>
            <label>改编尺度<select v-model="form.adaptation"><option>忠于原著</option><option>适度精简</option><option>大幅改编</option></select></label>
          </div>
          <details>
            <summary>更多要求 · 风格、画幅、预算和叙事</summary>
            <div class="kb-form">
              <label>从第几季开始<input type="number" min="1" max="9999" v-model.number="form.firstSeason"></label>
              <label>单镜预算（元）<input type="number" min="0" step="0.01" v-model.number="form.shotCost"></label>
              <label>故事线<select v-model="form.branch"><option v-for="branch in branches" :key="branch">{{branch}}</option></select></label>
              <label>画面风格<select v-model="form.format"><option>2D 动漫</option><option>3D 国漫</option><option>动态漫画</option><option>真人短剧</option></select></label>
              <label>画面比例<select v-model="form.ratio"><option>16:9</option><option>9:16</option><option>1:1</option><option>4:3</option></select></label>
              <label>叙事方式<select v-model="form.narrative"><option>原著顺序</option><option>倒叙开场</option><option>穿插回忆</option><option>多线交替</option></select></label>
            </div>
            <label>给 AI 的改编要求<textarea rows="2" v-model.trim="form.note" maxlength="600" placeholder="例如，第一集用一场意外开场，保留原著关键对白。"></textarea></label>
          </details>
          <div v-if="scope" class="kb-note kb-stack">
            <strong>{{scope.count}} 章有正文 · {{scope.ready}} 章可供 AI 规划 · {{scope.confirmed}} 个确认事件</strong>
            <p v-if="!eligible">还有 {{scope.count-scope.ready}} 章缺少章摘要或已确认事件。可先试排，也可以<button class="kb-flat" @click="emit('book')">去阅读与分析</button>。</p>
            <p v-else>AI 把章摘要和已确认的事件分批整理为篇章，再归纳主线、世界观和伏笔。</p>
            <small v-if="scope.skipped">本次跳过 {{scope.skipped}} 个待核对、未揭示或视角受限的事件。</small>
            <div class="kb-row">
              <button :class="{'kb-primary':!eligible}" @click="preview">本机试排</button>
              <button :class="{'kb-primary':eligible}" :disabled="!eligible" @click="requestAI">AI 规划</button>
              <small class="kb-grow">试排按字数、事件和转折估时，不调用模型。AI 规划需再次确认。</small>
            </div>
          </div>
          <p v-else role="alert" class="kb-warn">{{result.error}}</p>
        </section>
      </template>
      <template v-else>
        <section class="kb-panel kb-stack" @input="changed" @change="changed">
          <div class="kb-row">
            <h3>{{draft.mode==='ai'?'AI 规划草稿':'本机试排草稿'}}</h3>
            <button class="kb-flat kb-push" @click="discard" :disabled="saving">重新规划</button>
          </div>
          <div class="stats">
            <span><b>{{checked.length}}</b> / {{draft.cards.length}} 集</span>
            <span><b>{{new Set(checked.map(c=>c.plan.season)).size}}</b> 季</span>
            <span><b>{{time(combined.seconds)}}</b> 合计时长</span>
            <span><b>{{combined.shots}}</b> 镜</span>
            <span v-if="draft.settings.shotCost"><b>¥ {{(draft.settings.shotCost*combined.shots).toFixed(2)}}</b> 预计预算</span>
          </div>
          <details>
            <summary>故事大纲 · {{draft.arcs.length}} 个篇章 · {{draft.clues.length}} 条伏笔</summary>
            <small>仅供创作团队查阅，完整大纲不会直接传给单集画布。</small>
            <div class="kb-form">
              <label>主线与人物成长<textarea rows="5" v-model="draft.story" maxlength="6000"></textarea></label>
              <label>世界观与规则<textarea rows="5" v-model="draft.world" maxlength="6000"></textarea></label>
            </div>
            <div class="kb-row" v-if="draft.arcs.length>perPage">
              <h4>篇章摘要</h4>
              <button class="kb-push" :disabled="!arcPage" @click="arcPage--">上一页篇章</button>
              <small>{{arcPage+1}} / {{Math.ceil(draft.arcs.length/perPage)}}</small>
              <button :disabled="(arcPage+1)*perPage>=draft.arcs.length" @click="arcPage++">下一页篇章</button>
            </div>
            <div class="kb-scroll" :key="'arc'+arcPage">
              <article v-for="(a,i) in draft.arcs.slice(arcPage*perPage,(arcPage+1)*perPage)" :key="i">
                <strong>{{a.title}}</strong> <small>{{name(a.from)}} 至 {{name(a.to)}}</small>
                <textarea class="wide" :aria-label="'篇章摘要 '+(arcPage*perPage+i+1)" rows="2" v-model="a.summary" maxlength="2400"></textarea>
              </article>
            </div>
            <div class="kb-row">
              <h4>伏笔与回收</h4><button @click="addClue">＋ 添加伏笔</button>
              <template v-if="draft.clues.length>perPage">
                <button class="kb-push" :disabled="!cluePage" @click="cluePage--">上一页伏笔</button>
                <small>{{cluePage+1}} / {{Math.ceil(draft.clues.length/perPage)}}</small>
                <button :disabled="(cluePage+1)*perPage>=draft.clues.length" @click="cluePage++">下一页伏笔</button>
              </template>
            </div>
            <div v-if="pendingClues.length" class="kb-row">
              <label class="kb-grow">前篇待回收 · {{pendingClues.length}} 条
                <select v-model.number="resolveIndex">
                  <option v-for="(c,i) in pendingClues" :key="i" :value="i">{{name(c.planted)}} · {{c.text}}</option>
                </select>
              </label>
              <button @click="choose('resolve')" :disabled="!pendingClues[resolveIndex]">指定本篇回收章节</button>
            </div>
            <div class="kb-scroll" :key="'clues'+cluePage" ref="clueList">
              <article v-for="(c,i) in draft.clues.slice(cluePage*perPage,(cluePage+1)*perPage)" :key="i" class="kb-stack">
                <div class="kb-row"><input class="kb-grow" placeholder="线索或秘密" :aria-label="'伏笔 '+(cluePage*perPage+i+1)" v-model="c.text" :readonly="c.planted<form.from" maxlength="300">
                  <button @click="removeClue(cluePage*perPage+i)">移除</button></div>
                <div class="kb-form">
                  <label>埋下伏笔<button class="chapter" :disabled="c.planted<form.from" @click="choose('planted',cluePage*perPage+i)">{{name(c.planted)}}<span>⌄</span></button></label>
                  <label>回收伏笔<button class="chapter" @click="choose('paidOff',cluePage*perPage+i)">{{c.paidOff?name(c.paidOff):'待回收'}}<span>⌄</span></button></label>
                </div>
              </article>
            </div>
          </details>
          <small v-if="repeated" class="kb-warn">{{repeated}} 张草稿包含已有分集用过的事件。可以在卡片中取消采用。</small>
          <div class="kb-row">
            <small class="kb-grow">勾选要追加的分集。草稿暂存在本机，既有 {{work.episodes.length}} 集保持原样。</small>
            <button class="kb-primary" :disabled="!checked.length||saving||!!stale" @click="modal='apply'">采用分集草稿</button>
          </div>
        </section>
        <div v-if="card" class="kb-columns">
          <aside class="kb-panel kb-stack">
            <div class="kb-row"><strong>分集草稿</strong>
              <button class="kb-flat kb-push" @click="toggleAll">{{checked.length===draft.cards.length?'全不选':'全选'}}</button>
            </div>
            <input type="search" aria-label="查找分集草稿" placeholder="搜索季、篇章或集名" v-model="filter" @input="page=0">
            <div class="kb-scroll" ref="list">
              <button class="kb-item" :aria-pressed="i===index" v-for="i in filtered.slice(page*pageSize,(page+1)*pageSize)" :key="i" @click="index=i">
                <small>{{draft.cards[i].include?'✓':'暂缓'}} · {{draft.cards[i].plan.season}} · {{time(draft.cards[i].plan.seconds)}}</small>
                <span>{{i+1}}　{{draft.cards[i].title}}</span>
              </button>
              <small v-if="!filtered.length">没有找到分集</small>
            </div>
            <div v-if="filtered.length>pageSize" class="kb-row">
              <button :disabled="!page" @click="page--;if(list)list.scrollTop=0">上一页</button>
              <small>{{page+1}} / {{Math.ceil(filtered.length/pageSize)}}</small>
              <button :disabled="(page+1)*pageSize>=filtered.length" @click="page++;if(list)list.scrollTop=0">下一页</button>
            </div>
          </aside>
          <section class="kb-panel kb-stack" @input="changed" @change="changed">
            <div class="kb-row">
              <label class="kb-inline"><input type="checkbox" v-model="card.include">采用第 {{index+1}} 张卡</label>
              <button class="kb-push" :disabled="index===0" @click="move(-1)">前移</button>
              <button :disabled="index===draft.cards.length-1" @click="move(1)">后移</button>
            </div>
            <div class="kb-note">
              <strong>{{name(card.fromChapter)}}</strong>
              <span v-if="(card.plan.startParagraph??1)>1">第 {{card.plan.startParagraph}} 段起</span>
              <strong v-if="card.chapter!==card.fromChapter"> 至 {{name(card.chapter)}}</strong>
              <span v-if="card.paragraph&&card.paragraph<info.chapters[card.chapter-1].paragraphs"> · 截至第 {{card.paragraph}} 段</span>
              <p v-if="card.eventIds.length">{{card.eventIds.map(id=>eventTitles.get(id)).join(' → ')}}</p>
              <small v-else>本集没有关联已核实事件，请先对照原文补充剧情。</small>
            </div>
            <label>集名<input v-model="card.title" maxlength="150"></label>
            <div class="kb-form">
              <label>所属季<input v-model="card.plan.season" maxlength="60"></label>
              <label>剧情篇章<input v-model="card.plan.arc" maxlength="120"></label>
              <label>预计秒数<input type="number" min="1" max="3600" v-model.number="card.plan.seconds"></label>
              <label>镜头数量<input type="number" min="1" :max="form.shots" v-model.number="card.plan.shots"></label>
            </div>
            <small v-if="card.plan.seconds>form.seconds" class="kb-warn">本集超出目标 {{card.plan.seconds-form.seconds}} 秒，可以精简剧情或缩短镜头。</small>
            <label>本集梗概<textarea rows="3" maxlength="1500" placeholder="这一集发生了什么？" v-model="card.brief"></textarea></label>
            <div class="kb-form">
              <label>目标<textarea v-model="card.plan.goal" maxlength="300" rows="2"></textarea></label>
              <label>冲突<textarea v-model="card.plan.conflict" maxlength="300" rows="2"></textarea></label>
              <label>高潮<textarea v-model="card.plan.climax" maxlength="300" rows="2"></textarea></label>
              <label>结尾悬念<textarea v-model="card.plan.hook" maxlength="300" rows="2"></textarea></label>
            </div>
            <label>分集理由与改编取舍<textarea v-model="card.plan.reason" maxlength="600" rows="2"></textarea></label>
            <div class="kb-row">
              <button :disabled="index===0" @click="jump(index-1)">上一张</button>
              <button :disabled="index===draft.cards.length-1" @click="jump(index+1)">下一张</button>
              <button class="kb-push kb-primary" :disabled="!checked.length||saving||!!stale" @click="modal='apply'">采用 {{checked.length}} 集</button>
            </div>
          </section>
        </div>
      </template>
      <KnowledgeDialog v-if="modal&&modal!=='start'&&modal!=='apply'" :title="chapterPrompt[modal]" @close="modal=undefined">
        <button v-if="modal==='paidOff'&&selectedClue&&selectedClue.planted>=form.from" @click="selectedClue.paidOff=undefined;changed();modal=undefined">待回收</button>
        <input type="search" aria-label="查找章节" v-model="term" placeholder="输入章号或标题" @input="limit=60">
        <div class="kb-scroll">
          <button v-for="c in chooseList.slice(0,limit)" class="kb-item" :key="c.number"
            :disabled="modal==='to'&&c.number<form.from" :aria-pressed="c.number===selectedChapter" @click="selectChapter(c.number)">{{c.title}}</button>
          <small v-if="!chooseList.length">没有找到章节</small>
          <button v-if="chooseList.length>limit" @click="limit+=60">显示更多</button>
        </div>
      </KnowledgeDialog>
      <KnowledgeDialog v-if="modal==='start'" title="确认 AI 规划" @close="modal=undefined">
        <p>{{name(form.from)}} 至 {{name(form.to)}} · {{scope?.count}} 章</p>
        <div v-if="connected" class="kb-note kb-stack">
          <strong>预计还需 {{total-done}} 次文字模型请求</strong>
          <p>会把选定的章节标题、章摘要、已确认的事件、改编要求和篇章归纳结果分批发送给 {{model}}，可能产生费用。失败重试可能额外计费。</p>
          <small>可随时暂停。处理结果会暂存在当前浏览器，采用前不会新增分集。</small>
        </div>
        <p v-else>先选择并保存一个可用的文字模型，也可以用本机试排。</p>
        <div class="kb-row">
          <button @click="modal=undefined">取消</button>
          <button v-if="connected" class="kb-primary kb-push" @click="generate">确认开始规划</button>
          <button v-else class="kb-primary kb-push" @click="router.push('/settings/llm')">去设置文字模型</button>
        </div>
      </KnowledgeDialog>
      <KnowledgeDialog v-if="modal==='apply'&&draft" title="采用这些分集？" @close="modal=undefined">
        <p>在现有 {{work.episodes.length}} 集之后新增 {{checked.length}} 集，预计总时长 {{time(combined.seconds)}}。既有分集、画布与成片保持不变。</p>
        <p v-if="checked.length!==draft.cards.length" class="kb-warn">未采用的 {{draft.cards.length-checked.length}} 集将不再保留为草稿。大纲仍覆盖选定的原著范围。</p>
        <p v-if="repeated" class="kb-warn">有 {{repeated}} 集可能重复使用先前的剧情，请确认确实需要。</p>
        <p v-if="overlap" class="kb-warn">选区与此前 {{overlap}} 次规划重叠，仍会追加新集。请核对重排、回忆或补拍的范围。</p>
        <p v-if="saved">历次大纲和伏笔可在「查看已保存大纲」中回看。同一原著版本内，相同故事线、埋下章节和文字的伏笔只审核一次，采用最近填写的回收位置。新版会另建伏笔表。</p>
        <label v-if="saved" class="kb-inline"><input type="checkbox" v-model="replacement">更新原有的大纲、篇章和伏笔表，保留原有分集</label>
        <p v-else>同时保存这次整理的大纲、篇章和伏笔表。</p>
        <div class="kb-row">
          <button @click="modal=undefined">返回核对</button>
          <button class="kb-primary kb-push" :disabled="!!saved&&!replacement||saving||!!stale" @click="apply">确认追加</button>
        </div>
      </KnowledgeDialog>
    </template>
  </section>
</template>
<style scoped>
.planner .kb-note.kb-stack{gap:8px}
.planner progress,.planner .wide{width:100%;accent-color:var(--kb-accent)}
.planner .wide{margin-top:8px}
.planner a,.planner .stats b{color:var(--kb-accent)}
.planner details[open]>summary{margin-bottom:14px}
.planner details>*+*{margin-top:14px}
.planner .chapter{display:flex;justify-content:space-between;text-align:left;gap:10px}
.planner .stats{display:flex;align-items:center;flex-wrap:wrap;gap:12px 24px;padding:12px 16px;border-radius:10px;background:var(--kb-tint);color:#ced5df}
.planner .stats b{font-size:18px;font-variant-numeric:tabular-nums}
.planner aside button{font-size:13px;padding:7px}
.planner .presets{gap:6px}
.planner .presets button{font-size:13px}
@media(max-width:620px){
 .planner .stats{gap:8px 14px}
 .planner .stats b{font-size:16px}
 .planner .presets button{padding:6px 8px}
 .planner .kb-form{gap:10px}
}
</style>
