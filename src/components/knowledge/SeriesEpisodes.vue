<script setup lang="ts">
import {seedEpisode} from '@/services/knowledge/seedEpisode'
import {episodeImpact} from '@/services/knowledge/traceImpact'
import DraftHistory from './DraftHistory.vue'
import {useDraftHistory} from '@/services/knowledge/drafts'
import {ref,computed,nextTick,watch} from 'vue'
import {useRouter} from 'vue-router'
import {useProjectStore,useToastStore} from '@/stores'
import {copy,defaultCursor,newId,resolveState} from '@/services/knowledge/state'
import {chapterTitle,firstStoryChapter,suggestRange,matchingChapters} from '@/services/knowledge/guide'
import type {Work,Episode,SourceInfo} from '@/services/knowledge/types'
import {CONTEXT_LIMIT} from '@/services/knowledge/context'
import {episodeBudget} from '@/services/knowledge/episodeBudget'
import {episodeScope} from '@/services/knowledge/delivery'
import {insideEpisode,planNeedsReview} from '@/services/knowledge/revisions'
const emit=defineEmits<{plan:[];match:[id:string];busy:[value:boolean]}>()
const props=defineProps<{initialId?:string;work:Work;info:SourceInfo|null;persist:(w:Work)=>Promise<Work>}>()
const store=useProjectStore(),toast=useToastStore(),router=useRouter()
const items=computed(()=>[...props.work.episodes].sort((a,b)=>a.order-b.order))
const first=computed(()=>firstStoryChapter(props.info))
const title=(n:number)=>chapterTitle(props.info,n)
const chapters=computed(()=>props.info?.chapters||[])
const suggested=computed(()=>{
  const [start,end]=suggestRange(props.work,props.info)
  const from=Math.max(first.value,start)
  return [from,Math.max(from,end)] as const
})
function blank():Episode{
  const last=items.value.at(-1)
  const order=(last?.order||0)+1
  const e={...defaultCursor(),id:newId(),order,fromChapter:1,projectId:'',title:'第 '+order+' 集',time:order,reveal:order,brief:'',handoff:'',eventIds:[]}
  if(chapters.value.length){
    // Start with a single continuing chapter. The last chapter may span several episodes.
    const next=last && last.chapter>=first.value ? Math.min(chapters.value.length,last.chapter+(last.paragraph?0:1)) : 0
    e.fromChapter=next||suggested.value[0]
    e.chapter=next||suggested.value[1]
    e.time=e.reveal=e.chapter
  }
  return e
}
const draft=ref<Episode>(copy(items.value.find(e=>e.id===props.initialId)||items.value[0]||blank())),busy=ref(false)
watch(busy,v=>emit('busy',v),{flush:'sync'})
const oldPlan=computed(()=>planNeedsReview(draft.value,props.info))
function plan(){
  const e=draft.value
  e.plan??={goal:'',climax:'',conflict:'',hook:'',reason:'',season:'第 1 季',arc:'',seconds:120,shots:24,sourceVersion:props.info?.version||0}
}
const clean=ref(JSON.stringify(draft.value))
const changed=computed(()=>JSON.stringify(draft.value)!==clean.value)
const affected=computed(()=>changed.value&&items.value.some(e=>e.id===draft.value.id)?episodeImpact(props.work,draft.value):[])
const drafts=useDraftHistory(()=>({work:props.work,info:props.info,key:'episode'}),
  ()=>changed.value?draft.value:undefined, e=>{
    priorSelection.value=undefined
    clean.value=JSON.stringify(items.value.find(row=>row.id===e.id)||null)
    draft.value=e
  })
const saved=computed(()=>items.value.find(e=>e.id===draft.value.id))
const projects=computed(()=>store.allProjects.filter(p=>!items.value.some(e=>e.projectId===p.id&&e.id!==draft.value.id)))
const duplicateNames=computed(()=>{
  const seen=new Set<string>(),duplicates=new Set<string>()
  for(const project of projects.value){
    if(seen.has(project.name))duplicates.add(project.name)
    seen.add(project.name)
  }
  return duplicates
})
const available=computed(()=>resolveState(props.work,draft.value))
const visibleIds=computed(()=>new Set(available.value.events.filter(ev=>insideEpisode(ev.source,draft.value)).map(e=>e.id)))
const frontOnly=computed(()=>chapters.value.length>0 && draft.value.chapter<first.value)
const outOfRange=computed(()=>chapters.value.length>0&&draft.value.chapter>chapters.value.length)
const invalidEvents=computed(()=>draft.value.eventIds.filter(id=>!visibleIds.value.has(id)))
const selectedIds=computed(()=>new Set(draft.value.eventIds))
const eventList=computed(()=>props.work.events.filter(e=>visibleIds.value.has(e.id)||selectedIds.value.has(e.id)))
const priorSelection=ref<string[]>()
const capacity=computed(()=>invalidEvents.value.length||oldPlan.value ? undefined : episodeBudget(props.work,props.info,draft.value))
const formatSize=(n:number)=>n.toLocaleString('zh-CN')
function toggleEvent(id:string){
  draft.value.eventIds=selectedIds.value.has(id)?draft.value.eventIds.filter(x=>x!==id):[...draft.value.eventIds,id]
}
function tryGroup(ids:string[]){
  priorSelection.value=[...draft.value.eventIds]
  draft.value.eventIds=[...ids]
}
function restoreSelection(){
  if(priorSelection.value)draft.value.eventIds=priorSelection.value
  priorSelection.value=undefined
}
const missingProject=computed(()=>draft.value.projectId&&!projects.value.some(p=>p.id===draft.value.projectId))
const canOpen=computed(()=>!!saved.value?.projectId && saved.value.projectId===draft.value.projectId)
const picker=ref<HTMLDialogElement>()
const choosing=ref(false)
const searchInput=ref<HTMLInputElement>()
const query=ref(''),side=ref<'start'|'end'>('start')
const options=computed(()=>matchingChapters(chapters.value,query.value))
function reset(e:Episode) {
  priorSelection.value=undefined
  draft.value=copy(e)
  clean.value=JSON.stringify(draft.value)
}
function choose(e?:Episode) {
  if(busy.value||e?.id===draft.value.id)return
  if(changed.value&&!confirm('放弃这集尚未保存的修改？'))return
  reset(e||blank())
}
function range(from:number,to:number) {
  const e=draft.value
  if(e.chapter!==to) {
    // Preserve manually assigned flashback and reveal positions.
    if(e.time===e.chapter)e.time=to
    if(e.reveal===e.chapter)e.reveal=to
    delete e.paragraph
  }
  if(e.plan&&e.fromChapter!==from)delete e.plan.startParagraph
  e.fromChapter=from
  e.chapter=to
}
async function pick(where:'start'|'end'){
  side.value=where
  query.value=''
  choosing.value=true
  await nextTick()
  picker.value?.showModal()
  searchInput.value?.focus()
  picker.value?.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'center'})
}
function setChapter(n:number){
  if(side.value==='start')range(n,Math.max(n,draft.value.chapter))
  else range(Math.min(n,draft.value.fromChapter),n)
  picker.value?.close()
}
async function commit(create=false){
  if(busy.value)return
  busy.value=true
  try{
    const w=copy(props.work),e=copy(draft.value)
    if(!e.title.trim())throw Error('请填写集名')
    if(!e.branch.trim()||![e.time,e.reveal].every(Number.isFinite)||e.time<0||e.reveal<0)throw Error('请展开高级设置，核对故事线和剧情时间')
    if(![e.order,e.fromChapter,e.chapter].every(Number.isInteger)||e.fromChapter<1||e.fromChapter>e.chapter||e.order<1||outOfRange.value)throw Error('请核对本集的原文范围和播出顺序')
    if(e.paragraph&&(!Number.isInteger(e.paragraph)||e.paragraph<1))throw Error('末章段落请填正整数，或留空使用全章')
    if(e.plan){
      const p=e.plan
      if(!Number.isInteger(p.seconds)||p.seconds<1||p.seconds>3600||!Number.isInteger(p.shots)||p.shots<1||p.shots>600)
        throw Error('请核对分集卡，时长应在 1～3600 秒，镜头数应在 1～600 之间。')
      if(!p.startParagraph)delete p.startParagraph
      if(p.startParagraph&&(!Number.isInteger(p.startParagraph)||p.startParagraph<1||
        p.startParagraph>(chapters.value[e.fromChapter-1]?.paragraphs??Infinity)||
        (e.fromChapter===e.chapter&&e.paragraph&&p.startParagraph>e.paragraph)))throw Error('请核对分集卡中的起始段落。')
    }
    if(e.paragraph&&e.paragraph>(chapters.value[e.chapter-1]?.paragraphs??Infinity))throw Error('末章段落已超出原文范围。')
    if(invalidEvents.value.length)throw Error('请展开「本集事件」，取消超出范围的事件，或调整章节和剧情时间')
    if(oldPlan.value&&!confirm('这集的原文范围发生过变化。已对照新版核对过章节、段落和内容，确认沿用这张分集卡吗？'))return
    e.sourceVersion=props.info?.version
    if(e.plan)e.plan.sourceVersion=props.info?.version||0
    const persisted=w.episodes.find(row=>row.id===e.id)
    if(persisted?.projectId&&(create||persisted.projectId!==e.projectId)){
      if(!confirm('切换关联将清除原项目在此作品中的节点范围设置，画布和已有成片会保留。继续吗？'))return
      delete w.bindings[persisted.projectId]
    }
    const record=w.delivery?.records[e.id]
    if(record&&(create||episodeScope(e)!==record.episodeScope||e.handoff!==record.summary)){
      if(!confirm('分集内容或关联发生变化，原交接会失效。请在「交接与审核」重新确认。继续保存吗？'))return
      // Keep the old record for comparison. A mismatched scope must never carry forward.
      if(create||e.projectId!==record.projectId)e.handoff=''
    }
    if(create) {
      if(store.dirty)await store.save()
      const p=await store.createNamed(w.title+' · '+e.title)
      e.projectId=p.id;draft.value.projectId=p.id
      await seedEpisode(store,w,e)
      await store.refreshList()
    }
    if(!e.paragraph)delete e.paragraph
    const arr=w.episodes.filter(x=>x.id!==e.id).sort((a,b)=>a.order-b.order)
    arr.splice(Math.max(0,e.order-1),0,e)
    w.episodes=arr.map((item,i)=>({...item,order:i+1}))
    const out=await props.persist(w)
    drafts.discard()
    reset(out.episodes.find(r=>r.id===e.id)!)
    toast.success(create?'项目已关联，可以打开画布写剧本了':'已保存分集，原剧本和成片保持不变')
  }catch(e:any){toast.error(e.message)}finally{busy.value=false}
}
async function open(){
  if(busy.value||!saved.value?.projectId||changed.value)return
  busy.value=true
  try{
    const id=saved.value.projectId
    if(store.dirty)await store.save()
    await store.load(id)
    if(store.current?.id!==id)throw Error('原项目已移动或无法打开，请重新关联')
    await router.push('/studio')
  }catch(e:any){toast.error(e.message)}finally{busy.value=false}
}
</script>
<template>
  <div class="kb-columns episodes">
    <aside class="kb-panel kb-stack">
      <div class="kb-row">
        <strong>分集目录 · {{items.length}}</strong>
        <button type="button" class="kb-push" :disabled="busy" @click="choose()">＋ 新增分集</button>
      </div>
      <button v-if="info" type="button" :disabled="busy||changed" @click="emit('plan')">按篇章和时长试排多集 →</button>
      <div class="kb-scroll" v-if="items.length">
        <button v-for="e in items" :key="e.id" class="kb-item" :aria-pressed="draft.id===e.id" :disabled="busy" @click="choose(e)">
          <small>{{e.order}} · {{e.projectId?'已关联画布':'尚未关联画布'}}</small>
          <strong>{{e.title}}</strong>
          <small v-if="info">{{title(e.fromChapter)}}<template v-if="e.chapter!==e.fromChapter"> → {{title(e.chapter)}}</template></small>
        </button>
      </div>
      <p v-else>先定下第一集讲什么。每集可以用一个独立的画布，共用本书的角色和剧情资料。</p>
    </aside>
    <form class="kb-panel" @submit.prevent="commit()">
      <fieldset class="kb-stack" :disabled="busy">
        <div class="kb-row">
          <h3>{{saved?'编辑分集':'新建分集'}}</h3>
          <small v-if="changed">有改动待保存</small>
          <button v-if="changed&&saved" type="button" class="kb-push" @click="reset(saved);drafts.discard()">撤销本次修改</button>
        </div>
        <DraftHistory :drafts="drafts"/>
        <details v-if="affected.length" class="kb-note">
          <summary>本次调整可能影响后续 {{affected.length}} 集 · 查看关联</summary>
          <small>仅列出需要核对的关联，保存不会自动修改后续剧本或镜头。</small>
          <div class="kb-scroll"><p v-for="r in affected" :key="r.episode.id">第 {{r.episode.order}} 集 · {{r.episode.title}}　{{r.reasons.join('、')}} {{r.nodes.join('、')}}</p></div>
        </details>
        <p v-if="oldPlan" class="kb-warn">这集对应的原文已变。核对新版起止章、段落和事件，保存分集后再使用画布引用。</p>
        <label>集名<input v-model.trim="draft.title" maxlength="150" required placeholder="如 第 1 集 · 意外相遇"></label>
        <template v-if="chapters.length">
          <div class="kb-form">
            <div class="chapter">
              <span>从哪章开始</span>
              <button type="button" :aria-label="'从哪章开始 · '+title(draft.fromChapter)" @click="pick('start')"><span>{{title(draft.fromChapter)}}</span><span aria-hidden="true">⌄</span></button>
            </div>
            <div class="chapter">
              <span>讲到哪章</span>
              <button type="button" :aria-label="'讲到哪章 · '+title(draft.chapter)" @click="pick('end')"><span>{{title(draft.chapter)}}</span><span aria-hidden="true">⌄</span></button>
            </div>
          </div>
          <div v-if="frontOnly||outOfRange" class="kb-note kb-row">
            <div class="kb-grow">
              <p>{{outOfRange?'原著更新后，本集范围已超出目录。':'目前只选了正文前的内容。'}}</p>
              <p>建议选用「{{title(suggested[0])}}」<template v-if="suggested[1]!==suggested[0]">至「{{title(suggested[1])}}」</template>。保存后生效。</p>
            </div>
            <button type="button" @click="range(suggested[0],suggested[1])">改用推荐正文</button>
          </div>
          <small v-else>本集可引用{{draft.chapter===draft.fromChapter?'这一章':'这 '+(draft.chapter-draft.fromChapter+1)+' 章'}}的原文。已确认的人物状态会按剧情时间沿用。</small>
        </template>
        <p v-else>还没导入小说，也可以先写本集梗概，之后再选取原文章节。</p>
        <label>这集讲什么（选填）<textarea rows="3" v-model="draft.brief" placeholder="例如，主角在陌生小镇醒来，试图找到回家的路。结尾，他发现有人认识自己。"></textarea></label>
        <details v-if="draft.plan">
          <summary>分集卡 · {{draft.plan.season}} {{draft.plan.arc}} · {{draft.plan.seconds}} 秒 / {{draft.plan.shots}} 镜</summary>
          <div class="kb-form">
            <label>季名<input v-model.trim="draft.plan.season" maxlength="60"></label>
            <label>篇章<input v-model.trim="draft.plan.arc" maxlength="120"></label>
            <label>预计秒数<input v-model.number="draft.plan.seconds" type="number" min="1" max="3600" required></label>
            <label>镜头数<input v-model.number="draft.plan.shots" type="number" min="1" max="600" required></label>
            <label>首章从第几段开始<input v-model.number="draft.plan.startParagraph" type="number" min="1" placeholder="默认开头"></label>
            <label>末章到第几段结束<input v-model.number="draft.paragraph" type="number" min="1" placeholder="默认章末"></label>
          </div>
          <div class="kb-form">
            <label>目标<textarea v-model="draft.plan.goal" rows="2"/></label>
            <label>冲突<textarea v-model="draft.plan.conflict" rows="2"/></label>
            <label>高潮<textarea v-model="draft.plan.climax" rows="2"/></label>
            <label>结尾悬念<textarea v-model="draft.plan.hook" rows="2"/></label>
          </div>
          <label>调整理由及影响（仅作者可见）<textarea rows="2" v-model="draft.plan.reason"/></label>
        </details>
        <button type="button" v-else @click="plan">＋ 补充分集卡、时长与起始段落</button>
        <section v-if="capacity&&(eventList.length||capacity.overflow||capacity.blocked)" class="capacity kb-stack" :class="{tight:capacity.overflow}">
          <div class="kb-row" aria-live="polite">
            <strong>剧本固定引用预估</strong>
            <span class="kb-push" v-if="!capacity.blocked">{{formatSize(capacity.fixedSize)}} / {{formatSize(CONTEXT_LIMIT)}} 字符</span>
          </div>
          <p v-if="capacity.blocked" class="kb-warn">{{capacity.blocked}}</p>
          <template v-else>
            <progress aria-label="剧本固定引用容量" :max="CONTEXT_LIMIT" :value="Math.min(capacity.fixedSize,CONTEXT_LIMIT)"/>
            <p v-if="capacity.overflow" role="alert" class="kb-warn">
              超出 {{formatSize(capacity.fixedSize-CONTEXT_LIMIT)}} 字符。事件仍可保存，直接改写剧本会被拦截。
              {{capacity.groups.length?'展开「本集事件」查看拆分建议。':'请精简分集卡、全剧美术或固定档案。'}}
            </p>
            <p v-else-if="capacity.fixedSize>=CONTEXT_LIMIT*.85" class="kb-warn">可用空间不多，建议按场选事件，给原文和其他档案留些空间。</p>
            <small>含已选事件、人物状态和固定要求，按本集默认视角估算。实际用量以画布「本次引用」为准。</small>
          </template>
        </section>
        <details>
          <summary>本集事件 · 已选 {{draft.eventIds.length}} 项<span v-if="invalidEvents.length" class="kb-warn"> · {{invalidEvents.length}} 项超出范围</span></summary>
          <div class="kb-row" v-if="eventList.length">
            <button type="button" :disabled="!!invalidEvents.length||selectedIds.size===visibleIds.size" @click="draft.eventIds=[...visibleIds]">勾选可见事件</button>
            <button type="button" :disabled="!draft.eventIds.length" @click="draft.eventIds=[]">取消全部勾选</button>
            <button v-if="priorSelection" type="button" @click="restoreSelection">恢复原勾选</button>
          </div>
          <div class="kb-note kb-stack batches" v-if="capacity?.groups.length">
            <strong>拆分建议 · {{capacity.groups.length}} 组</strong>
            <small>按剧情顺序分组，优先在转场或换章时拆开。点选一组只改变当前勾选，保存前可恢复。其余事件留在知识库，不会自动创建新分集。</small>
            <div class="kb-scroll">
              <div class="kb-row" v-for="(g,i) in capacity.groups" :key="g.ids[0]">
                <button type="button" :disabled="g.size>CONTEXT_LIMIT" @click="tryGroup(g.ids)">只选第 {{i+1}} 组</button>
                <small class="kb-grow">{{g.ids.length}} 项 · {{g.first}}<template v-if="g.ids.length>1"> → {{g.last}}</template></small>
                <small v-if="g.size>CONTEXT_LIMIT" class="kb-warn">单项仍超限，请精简事件或关联资料</small>
                <small v-else>约 {{formatSize(g.size)}} 字符</small>
              </div>
            </div>
          </div>
          <div class="kb-scroll event-list" v-if="eventList.length">
            <label v-for="e in eventList" :key="e.id" class="kb-inline">
              <input type="checkbox" :value="e.id" :checked="selectedIds.has(e.id)" @change="toggleEvent(e.id)">{{e.title}}<small>{{e.source?title(e.source.chapter):'时刻 '+e.time}}</small><span class="kb-warn" v-if="!visibleIds.has(e.id)">超出范围</span>
            </label>
          </div>
          <p v-else>当前范围还没有已确认的事件。可以先保存分集，核对 AI 整理的剧情后再回来选。</p>
          <label>留给下一集的提示<textarea rows="2" v-model="draft.handoff" placeholder="例如，片尾刚下过雨，下一集开场人物的外套还是湿的。"></textarea></label>
        </details>
        <details>
          <summary>高级设置 · 播出顺序、闪回和防剧透</summary>
          <p>按原著顺序制作时，可以保留默认值。故事时刻决定人物此时的状态，揭示位置限制观众能知道什么。</p>
          <div class="kb-form">
            <label>播出顺序<input v-model.number="draft.order" type="number" min="1" required></label>
            <label>故事线<input v-model.trim="draft.branch" required></label>
            <label>故事时刻<input v-model.number="draft.time" type="number" min="0" step="any" required></label>
            <label>观众揭示位置<input v-model.number="draft.reveal" type="number" min="0" step="any" required></label>
            <label v-if="!chapters.length">起始章序<input v-model.number="draft.fromChapter" type="number" min="1" required></label>
            <label v-if="!chapters.length">截至章序<input v-model.number="draft.chapter" type="number" min="1" required></label>
            <label v-if="!draft.plan">末章可见至第几段<input v-model.number="draft.paragraph" type="number" min="1" placeholder="留空使用全章"></label>
          </div>
          <small v-if="chapters.length">当前对应目录第 {{draft.fromChapter}} 至 {{draft.chapter}} 项，含卷首资料。时刻和揭示位置默认跟随末章目录序号。单个镜头的闪回可在画布「本次引用」中设置。</small>
        </details>
        <label>关联单集画布
          <select v-model="draft.projectId">
            <option value="">{{saved?.projectId?'取消关联，保留原画布':'未关联 · 可选择已有项目'}}</option>
            <option v-if="missingProject" :value="draft.projectId" disabled>原项目暂不可用，请检查或重新关联</option>
            <option v-for="p in projects" :key="p.id" :value="p.id">{{p.name}}{{duplicateNames.has(p.name)?' · '+p.id.slice(-6):''}}</option>
          </select>
        </label>
        <p v-if="!draft.projectId">新建项目会保存本集，带入梗概作为剧本初稿及预计时长。还没决定时可以只保存分集。</p>
        <p v-else-if="changed||!saved">保存分集后即可进入画布。已有剧本和成片会保留。</p>
        <p v-else>进入画布后，点击剧本或图片节点的「本次引用」，查看 AI 会参考哪些资料。</p>
        <div class="kb-row">
          <button :class="{'kb-primary':draft.projectId&&(!saved||changed)}">保存分集</button>
          <button type="button" class="kb-primary" v-if="!draft.projectId" @click="commit(true)">新建项目并关联</button>
          <button type="button" v-if="saved" :disabled="changed||oldPlan" @click="emit('match',saved.id)">准备本集资产</button>
          <button type="button" class="kb-primary" v-if="canOpen" :disabled="changed" @click="open">打开画布 ↗</button>
        </div>
      </fieldset>
    </form>
    <dialog ref="picker" aria-labelledby="chapter-pick-heading" @close="choosing=false">
      <div v-if="choosing" class="kb-stack">
        <div class="kb-row">
          <h3 id="chapter-pick-heading">{{side==='start'?'从哪章开始':'讲到哪章'}}</h3>
          <button type="button" class="kb-push" @click="picker?.close()">取消</button>
        </div>
        <input ref="searchInput" type="search" aria-label="查找章节" placeholder="输入章名或书中的章号，如 第10章" v-model="query">
        <div class="kb-scroll">
          <button type="button" v-for="c in options" :key="c.number" class="kb-item" :aria-pressed="c.number===(side==='start'?draft.fromChapter:draft.chapter)" @click="setChapter(c.number)">
            <span>{{c.title}}</span>
            <small>目录第 {{c.number}} 项 · {{c.chars}} 字</small>
          </button>
          <p v-if="!options.length">没有匹配的章节，请换个关键词。</p>
        </div>
      </div>
    </dialog>
  </div>
</template>
<style scoped>
.episodes fieldset{border:0;padding:0;margin:0;min-width:0}
.episodes input,.episodes textarea,.episodes select,.chapter button{min-width:0;width:100%;box-sizing:border-box}
.episodes input[type=checkbox]{width:auto}
.episodes label.kb-inline{padding:7px 0}
.episodes details{border-top:1px solid var(--kb-line);padding-top:14px}
.episodes details>*+*{margin-top:12px}
.episodes details p,.episodes p{font-size:13px}
.episodes .capacity,.episodes .batches{gap:8px}
.capacity{border-top:1px solid var(--kb-line);padding-top:14px}
.capacity progress{width:100%;height:8px;accent-color:var(--kb-accent)}
.capacity.tight progress{accent-color:#ffc399}
.batches .kb-scroll{max-height:240px}
.batches .kb-row+.kb-row{margin-top:8px}
.batches button{padding:5px 9px}
.episodes .event-list{max-height:min(36dvh,360px)}
.episodes .chapter{display:grid;gap:8px}
.chapter button{display:flex;align-items:center;justify-content:space-between;gap:12px;text-align:left}
.episodes dialog{width:min(480px,94vw);max-width:94vw;box-sizing:border-box;padding:18px;color:var(--color-text-1);background:var(--color-bg-2);border:1px solid var(--kb-line);border-radius:14px;margin:auto}
.episodes dialog::backdrop{background:#06080cb8}
.episodes dialog .kb-scroll{max-height:min(52dvh,440px)}
</style>
