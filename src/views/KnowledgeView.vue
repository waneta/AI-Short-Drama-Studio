<script setup lang="ts">
import {computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, shallowRef, watch} from 'vue'
import {useRoute,useRouter} from 'vue-router'
import {useProjectStore,useToastStore} from '@/stores'
import OfflineSettings from '@/components/knowledge/OfflineSettings.vue'
import {getPersonalLab,createWork,getWork,listWorks,saveWork,sourceInfo,decodeNovel,importBook} from '@/services/knowledge/api'
import {clearSnapshots,copy} from '@/services/knowledge/state'
import type {Work,WorkSummary,SourceInfo,SourceRef,RecycleKind} from '@/services/knowledge/types'
import {beginSeriesJob,forgetSeriesJob,reconnectSeriesJob,unfinished,seriesJob as job} from '@/services/knowledge/jobs'
import {analysisStatus,pendingItems} from '@/services/knowledge/guide'
import HomeIcon from '@/components/common/HomeIcon.vue'
import SeriesRecycle from '@/components/knowledge/SeriesRecycle.vue'
import KnowledgeDialog from '@/components/knowledge/KnowledgeDialog.vue'
import BookLandscape from '@/components/knowledge/BookLandscape.vue'
import SeriesOutline from '@/components/knowledge/SeriesOutline.vue'
import SeriesBook from '@/components/knowledge/SeriesBook.vue'
import SeriesEpisodes from '@/components/knowledge/SeriesEpisodes.vue'
import SeriesFacts from '@/components/knowledge/SeriesFacts.vue'
import SeriesAssets from '@/components/knowledge/SeriesAssets.vue'
import '@/components/knowledge/knowledge.css'
import '@/components/knowledge/workspace.css'
import KnowledgeFinder from '@/components/knowledge/KnowledgeFinder.vue'
import {overview} from '@/services/knowledge/overview'
import {clearWorkDrafts,useDraftHistory} from '@/services/knowledge/drafts'
import DraftHistory from '@/components/knowledge/DraftHistory.vue'
import type {Asset} from '@/types'
import {listProjectAssetMetadata} from '@/services/storage'
import {affectedFacts,currentFacts} from '@/services/knowledge/revisions'
import {describeSource} from '@/services/knowledge/cleanup'
import {designIssues} from '@/services/knowledge/design'
import {stageIssues} from '@/services/knowledge/stages'
import type {MemoryKind} from '@/services/knowledge/memoryTypes'
import type {AtlasSelection} from '@/services/knowledge/storyAtlas'
const ScreenReleases=defineAsyncComponent(()=>import('@/components/knowledge/ScreenReleases.vue'))
const InspirationLab=defineAsyncComponent(()=>import('@/components/knowledge/InspirationLab.vue'))
const MemoryLibrary=defineAsyncComponent(()=>import('@/components/knowledge/MemoryLibrary.vue'))
const ReleaseFeedback=defineAsyncComponent(()=>import('@/components/knowledge/ReleaseFeedback.vue'))
const StoryAtlas=defineAsyncComponent(()=>import('@/components/knowledge/StoryAtlas.vue'))
const CharacterBeliefs=defineAsyncComponent(()=>import('@/components/knowledge/CharacterBeliefs.vue'))
const EventBranches=defineAsyncComponent(()=>import('@/components/knowledge/EventBranches.vue'))
const MemoryBranches=defineAsyncComponent(()=>import('@/components/knowledge/MemoryBranches.vue'))
const GraphExplorer=defineAsyncComponent(()=>import('@/components/knowledge/GraphExplorer.vue'))
const WorkMemories=defineAsyncComponent(()=>import('@/components/knowledge/WorkMemories.vue'))
const StoryDiscussion=defineAsyncComponent(()=>import('@/components/knowledge/StoryDiscussion.vue'))
const SeriesOverview=defineAsyncComponent(()=>import('@/components/knowledge/SeriesOverview.vue'))
const SeriesSearchCheck=defineAsyncComponent(()=>import('@/components/knowledge/SeriesSearchCheck.vue'))
const SeriesPlanner=defineAsyncComponent(()=>import('@/components/knowledge/SeriesPlanner.vue'))
const SeriesStages=defineAsyncComponent(()=>import('@/components/knowledge/SeriesStages.vue'))
const SeriesLooks=defineAsyncComponent(()=>import('@/components/knowledge/SeriesLooks.vue'))
const SeriesSkills=defineAsyncComponent(()=>import('@/components/knowledge/SeriesSkills.vue'))
const SeriesDelivery=defineAsyncComponent(()=>import('@/components/knowledge/SeriesDelivery.vue'))
const SeriesMatching=defineAsyncComponent(()=>import('@/components/knowledge/SeriesMatching.vue'))
const SeriesDecisions=defineAsyncComponent(()=>import('@/components/knowledge/SeriesDecisions.vue'))
const project=useProjectStore(),toast=useToastStore(),router=useRouter(),route=useRoute()
const works=ref<WorkSummary[]>([]),work=shallowRef<Work>(),info=shallowRef<SourceInfo|null>(null)
const personal=shallowRef<Work>()
async function openPersonal(){
  if(busy.value)return
  busy.value=true
  try{personal.value=await getPersonalLab()}
  catch(e){toast.error((e as Error).message)}
  finally{busy.value=false}
}
async function persistPersonal(w:Work){
  if(w.id!==personal.value?.id||w.revision!==personal.value.revision)throw Error('请重新打开个人灵感夹。')
  return personal.value=await saveWork(copy(w),0)
}
const steps=[
  {tab:0,name:'阅读与分析',detail:'读小说、查原文，按章整理人物和剧情'},
  {tab:2,name:'核对资料',detail:'对照原文，确认画布能使用的资料'},
  {tab:6,name:'改编规划',detail:'按篇章和时长排集，先预览再采用'},
  {tab:1,name:'分集与画布',detail:'选择每集要讲的故事，打开画布'},
  {tab:11,name:'本集备料',detail:'检查角色、场景和道具，按需取用定稿'},
  {tab:10,name:'交接与审核',detail:'从制作记录整理前情，按季审核并导出'}
]
const tools=[
  {tab:14,name:'整剧制作总览',icon:'library',detail:'浏览作品与逐集进度'},
  {tab:15,name:'创作图谱',icon:'canvas',detail:'连接人物、事件与镜头，追溯出图'},
  {tab:18,name:'全剧脉络',icon:'history',detail:'看故事时间线、角色与因果'},
  {tab:16,name:'作品记忆',icon:'tag',detail:'记录设定、偏好和经验'},
  {tab:17,name:'一起构思',icon:'wand',detail:'记灵感，和 AI 讨论剧情'},
  {tab:19,name:'角色认知',icon:'star',detail:'谁知道真相，谁还在误会'},
  {tab:20,name:'试验分支',icon:'batch',detail:'在本镜试用另一版设定'},
  {tab:7,name:'角色造型',icon:'star',detail:'不同阶段的外貌与服饰'},
  {tab:8,name:'场景与片场',icon:'film',detail:'地点、天气和布景'},
  {tab:9,name:'招式与特效',icon:'wand',detail:'技能等级、表现与施展'},
  {tab:12,name:'制作决定',icon:'edit',detail:'裁定冲突，检查修改影响'},
  {tab:5,name:'全书提纲',icon:'script',detail:'阅读或导出原著提纲'},
  {tab:3,name:'关系与状态',icon:'canvas',detail:'按章节看人物经历与关系'},
  {tab:4,name:'资产定稿',icon:'image',detail:'管理已确认的美术版本'},
  {tab:13,name:'检索测试',icon:'search',detail:'对比全文和语义搜索'},
  {tab:21,name:'成片追溯',icon:'film',detail:'按时间码追溯分镜、视频、依据与发布版本'},
  {tab:22,name:'灵感与试拍',icon:'wand',detail:'导入笔记、参考图和视频，比较不同实验'},
  {tab:23,name:'跨作品记忆',icon:'library',detail:'管理个人偏好、IP 规则和经验的授权与撤回'},
  {tab:24,name:'发布复盘',icon:'history',detail:'搜索片段，核对分段留存、跳出与反馈'}
] as const
const guide=ref(false),root=ref<HTMLElement>(),picker=ref<HTMLInputElement>()
const finder=ref<'tools'|'library'>(),compact=ref(false),graphReturn=ref(''),graphVisit=ref(0)
const actions=computed(()=>[...tools,...steps.map((s,i)=>({...s,done:completed.value[i]}))])
const dock=[...tools.slice(0,7),
  {...steps[0],icon:'script' as const},{...steps[1],icon:'check' as const},{...steps[3],icon:'film' as const}]
const currentAction=computed(()=>actions.value.find(a=>a.tab===tab.value))
function find(library=false){
  if(!personal.value&&work.value&&!busy.value&&!loading.value&&!creating.value&&!editing.value&&!guide.value&&!recycleMode.value)
    finder.value=library&&!active.value?'library':'tools'
}
function shortcuts(e:KeyboardEvent){
  if(e.isComposing||e.defaultPrevented||document.querySelector('dialog[open]'))return
  if((e.metaKey||e.ctrlKey)&&!e.altKey&&e.key.toLowerCase()==='k'){
    find()
    if(finder.value)e.preventDefault()
  }
}
onBeforeUnmount(()=>window.removeEventListener('keydown',shortcuts))
const chosen=shallowRef<File>()
const pending=computed(()=>work.value?pendingItems(work.value)+affected.value.length:0)
const analyzed=computed(()=>info.value?.chapters.filter(c=>analysisStatus(work.value!,c)==='done').length||0)
const files=shallowRef<Asset[]>([]),reading=ref(false)
let epoch=0
async function refreshProgress(){
  const current=work.value,token=++epoch
  files.value=[]
  if(!current?.projectIds.length){reading.value=false;return}
  reading.value=true
  try{
    await project.refreshList()
    if(epoch!==token)return
    const ids=new Set(current.projectIds)
    const metadata=await listProjectAssetMetadata(project.allProjects.filter(p=>ids.has(p.id)))
    if(epoch===token)files.value=metadata.filter(a=>a.projectId&&ids.has(a.projectId)&&a.kind==='video'&&!a.library)
  }catch{if(epoch===token)toast.warn('暂时无法读取项目素材，进度可能不完整。请刷新进度。')}
  finally{if(epoch===token)reading.value=false}
}
watch(()=>[work.value?.id,work.value?.projectIds.join(',')] as const,([id,ids],old)=>{
  if(id!==old?.[0]||ids!==old?.[1])void refreshProgress()
})
const report=computed(()=>overview(work.value!,info.value,project.allProjects,files.value))
const confirmed=computed(()=>work.value?report.value.review.done:0)
const completed=computed(()=>{
  const r=report.value
  return [r.analysis.full,r.review.full,r.planning.full,r.assigned.full,r.materials.full,r.handoffs.full]
})
const current=computed(()=>work.value&&currentFacts(work.value,info.value))
const safeWork=computed(()=>current.value!)
const affected=computed(()=>work.value?affectedFacts(work.value,info.value):[])
const issues=computed(()=>{
  const w=work.value!
  return [...designIssues(w),...w.episodes.flatMap(e=>stageIssues(w,e).map(detail=>({title:'场景待核对',detail,episodeId:e.id})))]
})
const entry:Record<string,number>={overview:14,read:0,looks:7,stages:8,skills:9,plan:6,episodes:1,match:11,delivery:10,decisions:12,search:13,graph:15,memories:16,discuss:17,atlas:18,beliefs:19,branches:20,releases:21,lab:22,library:23,feedback:24}
type Seed={kind:MemoryKind;text:string;evidence:string}
const graphFocus=ref(''),memoryId=ref(''),seed=shallowRef<Seed>()
const discussFocus=ref('')
const selection=shallowRef<AtlasSelection>()
function discussAtlas(range:AtlasSelection){selection.value=range;navigate(17)}
function discuss(key:string){discussFocus.value=key;navigate(17)}
function openGraph(key=''){
  if(busy.value||active.value)return
  graphVisit.value++
  graphFocus.value=key;navigate(15)
}
function openMemory(id='',record?:Seed){memoryId.value=id;seed.value=record;navigate(16)}
function collect(record:Seed){openMemory('',record)}
const initialId=ref('')
function fromOverview(index:number,id=''){initialId.value=id;navigate(index)}
function episodes(id=''){initialId.value=id;navigate(1)}
function match(id:string){initialId.value=id;navigate(11)}
const showJob=computed(()=>job.workId && (job.controller || (work.value?.id===job.workId&&job.version===info.value?.version)))
function navigate(index:number,at?:SourceRef) {
  if(busy.value || (active.value&&![0,3,5].includes(index)))return
  if(index!==15)graphFocus.value=''
  if(index!==17){discussFocus.value='';selection.value=undefined}
  if(index!==16){memoryId.value='';seed.value=undefined}
  if(![1,10,11,21,24].includes(index))initialId.value=''
  guide.value=false;finder.value=undefined;graphReturn.value=''
  if(index===14&&tab.value!==14)void refreshProgress()
  tab.value=index;source.value=at
  root.value?.scrollTo({top:0})
}
let suggestion=''
async function pickFile(f?:File) {
  if(!f||busy.value)return
  if(!/\.txt$/i.test(f.name))return toast.warn('请选择 TXT 格式的小说')
  chosen.value=f
  if(title.value.trim() && title.value!==suggestion)return
  const fallback=f.name.slice(0,-4).slice(0,180)
  title.value=suggestion=fallback
  try{
    const raw=await decodeNovel(new File([f.slice(0,8192)],f.name))
    if(f===chosen.value&&!busy.value&&title.value===fallback)title.value=suggestion=describeSource(f.name,raw).title.slice(0,180)
  }catch{ /* a truncated character at the preview boundary does not affect import */ }
}
function toggleCreating(){
  if(busy.value)return
  chosen.value=undefined;title.value='';error.value='';creating.value=!creating.value
}
const tab=ref(0),title=ref(''),error=ref(''),loading=ref(false),creating=ref(false),busy=ref(false)
const source=ref<SourceRef>(),newName=ref(''),style=ref(''),editing=ref(false)
const recycleMode=ref<RecycleKind|'trash'>()
const offlineBusy=ref(false)
const settingsChanged=computed(()=>newName.value!==work.value?.title||style.value!==work.value?.style)
const active=computed(()=>!!job.controller && work.value?.id===job.workId)

async function load(id?:string,initialTab?:number){
  if(loading.value||busy.value)return
  loading.value=true;error.value=''
  try{
    works.value=await listWorks()
    const selected=works.value.find(x=>x.id===id)||works.value.find(x=>x.projectIds.includes(project.current?.id||''))||works.value[0]
    if(selected){
      const [w,s]=await Promise.all([getWork(selected.id),sourceInfo(selected.id)])
      if(work.value?.id!==w.id){
        graphFocus.value=memoryId.value=discussFocus.value='';seed.value=undefined;selection.value=undefined
        const action=String(route.query.tab||'')
        const started=w.episodes.length||w.entities.length||w.events.length||w.analysis
        tab.value=initialTab??(Object.hasOwn(entry,action)?entry[action]:started&&!(s&&unfinished(w.id,s,w))?14:!s&&w.memories?.length?16:0)
        initialId.value=String(([21,24].includes(tab.value)?route.query.release:route.query.episode)||'')
      }
      if(job.controller&&job.workId===w.id)tab.value=0
      work.value=w;info.value=s;graphReturn.value='';finder.value=undefined;creating.value=false;editing.value=false;source.value=undefined
      if(s)void reconnectSeriesJob(w,s)
      await router.replace({path:'/knowledge',query:{work:w.id}})
    } else {
      work.value=undefined;info.value=null;source.value=undefined;initialId.value=''
      creating.value=true;editing.value=false;tab.value=0;finder.value=undefined
      await router.replace({path:'/knowledge'})
    }
  }catch(e:any){error.value=e.message}
  finally{loading.value=false}
}
async function recycled(action:RecycleKind|'restore',id:string){
  recycleMode.value=undefined;editing.value=false
  forgetSeriesJob(id)
  clearWorkDrafts(id)
  clearSnapshots()
  if(work.value?.id===id){
    work.value=undefined;info.value=null;source.value=undefined
  }
  tab.value=0;initialId.value=''
  toast.success(action==='restore'?'已从回收站恢复':({
    work:'作品已移入回收站，独立画布已保留',source:'原著已移入回收站',clear:'知识库已清空，可在回收站恢复'
  })[action])
  await load(action==='work'?undefined:id)
  if(action==='clear'||action==='source')navigate(0)
}
async function create(original=false){
  if(!title.value.trim()||busy.value)return
  busy.value=true;error.value=''
  try {
    const f=chosen.value
    const raw=f?await decodeNovel(f):''
    if(f&&!raw.trim())throw Error('小说文件没有内容，请另选一个 TXT 文件。')
    const w=await createWork(title.value.trim())
    let issue=''
    if(f)try{await importBook(w.id,f.name,raw,0)}catch(e:any){issue='作品已创建，原著导入失败。'+e.message}
    title.value='';chosen.value=undefined;tab.value=0; busy.value=false; await load(w.id,original?17:0)
    if(issue)error.value=issue
  }catch(e:any){error.value=e.message}
  finally{busy.value=false}
}
// Production editors receive a filtered projection. Never persist its temporary
// inferred flags over the editor's original facts while saving another section.
async function persistProduction(updated:Work){
  const raw=work.value
  if(!raw)throw Error('请重新打开作品。')
  return persist({...updated,entities:raw.entities,relations:raw.relations,events:raw.events})
}
async function persist(updated:Work){
  if(updated.id!==work.value?.id||updated.revision!==work.value.revision)throw Error('资料已变更，请重新选取记录。')
  const w=await saveWork(copy(updated),info.value?.version||0)
  if(work.value?.id!==w.id)throw Error('作品已切换，请重新进入原作品查看保存结果。')
  install(w)
  return w
}
function install(w:Work){
  work.value=w; clearSnapshots()
  works.value=works.value.map(x=>x.id===w.id?{id:w.id,title:w.title,projectIds:w.projectIds,revision:w.revision,updatedAt:w.updatedAt}:x)
}
watch(()=>job.saved,w=>{
  if(w&&work.value?.id===w.id&&work.value.revision<w.revision)install(w)
},{flush:'sync'})
watch(()=>job.indexed,indexed=>{
  if(indexed!==undefined&&info.value?.version===job.version&&work.value?.id===job.workId)
    info.value={...info.value,indexed}
})
const settingsDraft=useDraftHistory(()=>({work:work.value!,info:info.value,key:'settings'}),
  ()=>editing.value&&settingsChanged.value?{title:newName.value,style:style.value}:undefined,
  d=>{newName.value=d.title;style.value=d.style})
function applyOfflineSettings(saved:Work){
  if(work.value?.id!==saved.id||work.value.revision>saved.revision)return
  settingsDraft.discard()
  install(saved)
  editing.value=false
  toast.success('离线设定已保存')
}
async function updateStyle(){
  if(!work.value||busy.value||active.value||offlineBusy.value)return
  busy.value=true
  try{await persist({...work.value,style:style.value,title:newName.value});settingsDraft.discard();editing.value=false;toast.success('作品设定已保存')}
  catch(e:any){toast.error(e.message)}
  finally{busy.value=false}
}
function resumeSearch(){
  if(!info.value||!work.value||job.controller)return
  navigate(0)
  void beginSeriesJob(work.value,info.value)
}
function showSource(s:SourceRef,key?:string){
  if(!info.value||s.version<(info.value.firstVersion??1))return toast.warn('这版原著已移除，无法打开原文。')
  navigate(0,s)
  graphReturn.value=key||''
}
function nameFor(w:WorkSummary){
  return works.value.filter(x=>x.title===w.title).length>1?w.title+' · '+w.id.slice(0,6):w.title
}
function editSettings(){
  if(!work.value)return
  style.value=work.value.style;newName.value=work.value.title;editing.value=true
}
onMounted(async()=>{
  window.addEventListener('keydown',shortcuts)
  const {work:id,tab:action}=route.query
  await load(String(id||''))
  if(action==='settings'&&id===work.value?.id)editSettings()
  if(action==='trash')recycleMode.value='trash'
})
</script>
<template>
  <div class="series-kb" :class="{compact}" ref="root">
    <header v-if="!personal" class="kb-top">
      <button class="kb-flat" @click="router.push('/')">← 项目</button>
      <h1>全剧知识库</h1>
      <select aria-label="切换作品" v-if="work" :disabled="busy||loading" :value="work.id" @change="load(($event.target as HTMLSelectElement).value)">
        <option v-for="w in works" :key="w.id" :value="w.id">{{nameFor(w)}}</option>
      </select>
      <button v-if="work&&!creating" class="launcher" aria-label="快速查找工具和资料" :disabled="busy||loading" @click="find(tab===14)">
        <HomeIcon name="search" :size="16"/><span>查找工具和资料</span><kbd>Ctrl K</kbd>
      </button>
      <button v-if="work" class="kb-flat" aria-label="新建作品" title="新建作品" :disabled="busy||loading" @click="toggleCreating"><HomeIcon name="plus" :size="16"/><span class="wide-only">新建作品</span></button>
      <button class="kb-flat kb-push" title="使用指南" aria-label="使用指南" @click="guide=true"><span class="kb-question">?</span><span class="wide-only">使用指南</span></button>
      <button class="kb-flat" title="回收站" aria-label="回收站" :disabled="busy||loading" @click="recycleMode='trash'"><HomeIcon name="trash" :size="16"/></button>
      <button v-if="work" class="kb-icon" title="刷新作品" aria-label="刷新作品" :disabled="busy||loading" @click="load(work.id)"><HomeIcon name="remake" :size="17"/></button>
      <button v-if="project.current" class="back-studio" aria-label="返回画布 ↗" title="返回画布" @click="router.push('/studio')">
        <HomeIcon name="canvas" :size="16"/><span>返回画布 ↗</span>
      </button>
    </header>
    <main v-if="personal" class="kb-shell">
      <InspirationLab :work="personal" :info="null" :persist="persistPersonal" personal @busy="busy=$event" @close="personal=undefined"/>
    </main>
    <main v-else class="kb-shell">
      <p v-if="error" role="alert" class="kb-warn">{{error}} <button v-if="!creating" @click="load(work?.id)">刷新</button></p>
      <form class="kb-panel kb-welcome" v-if="creating" @submit.prevent="create()">
        <div class="kb-intro">
          <BookLandscape class="kb-landscape"/>
          <h2>{{work?'新建作品':'从灵感或小说开始'}}</h2>
          <p>原创 IP 只需取个名字，就可以记录想法、和 AI 讨论。改编作品也可以导入小说，按章整理人物和剧情。</p>
          <button type="button" class="kb-flat" :disabled="busy" @click="openPersonal">还没定作品？打开个人灵感夹 →</button>
        </div>
        <div class="kb-stack">
          <input ref="picker" type="file" accept=".txt,text/plain" hidden @change="pickFile(picker?.files?.[0]);if(picker)picker.value=''">
          <button class="kb-drop" type="button" :disabled="busy" @click="picker?.click()" @dragover.prevent @drop.prevent="pickFile($event.dataTransfer?.files[0])">
            <HomeIcon name="upload" :size="28"/>
            <strong>{{chosen?.name||'选择或拖入小说 TXT'}}</strong>
            <small>{{chosen?'点击可更换文件':'最大 128 MB · 导入仅在本机进行，不会自动调用 AI'}}</small>
          </button>
          <label>作品名称<input aria-label="作品名称" v-model="title" placeholder="例如，渡灯" maxlength="180" required :disabled="busy"></label>
          <div class="kb-row">
            <small class="kb-grow">{{chosen?'将根据小说目录自动分章。':'创建时不调用 AI。'}}</small>
            <button v-if="!chosen" type="button" :disabled="busy||!title.trim()" @click="create(true)">从灵感开始原创</button>
            <button v-if="work" type="button" @click="toggleCreating" :disabled="busy">取消</button>
            <button class="kb-primary" :disabled="busy||!title.trim()">{{busy?'正在创建…':chosen?'创建并导入':'创建作品'}}</button>
          </div>
        </div>
      </form>
      <p v-if="loading">正在读取作品…</p>
      <div class="kb-layout" v-else-if="work&&!creating" :key="work.id">
        <nav class="work-dock" aria-label="全剧知识库导航">
          <div class="kb-heading">
            <div class="kb-row">
              <h2 class="kb-grow" :title="work.title">{{work.title}}</h2>
              <button class="kb-icon kb-settings" title="作品设定" aria-label="作品设定" :disabled="busy" @click="editSettings"><HomeIcon name="settings" :size="16"/></button>
            </div>
            <small>{{info?'已分析 '+analyzed+' 章 · ':''}}{{work.episodes.length}} 集</small>
          </div>
          <div class="dock-items">
            <template v-for="(item,i) in dock" :key="item.tab">
              <small v-if="i===3||i===7" class="dock-section">{{i===3?'构思与设定':'改编与制作'}}</small>
              <button class="dock-item" :class="{'dock-pin':[14,15,0,1].includes(item.tab)}"
                :aria-label="item.name" :title="item.name+' · '+item.detail" :aria-pressed="tab===item.tab"
                :disabled="busy||(active&&item.tab!==0)" @click="navigate(item.tab)">
                <HomeIcon :name="item.icon" :size="18"/>
                <span class="dock-label">{{i===0?'作品总览':item.name}}</span>
                <span class="dock-mini">{{i===0?'总览':i===1?'图谱':item.tab===0?'阅读':'分集'}}</span>
                <b v-if="item.tab===2&&pending" class="kb-dot">{{pending}}</b>
              </button>
            </template>
            <button class="dock-item kb-more" title="全部工具" aria-label="全部工具" :aria-pressed="!dock.some(d=>d.tab===tab)" @click="find()">
              <HomeIcon name="folder" :size="18"/><span class="dock-label">全部工具</span><span class="dock-mini">工具</span>
            </button>
          </div>
          <button class="dock-fold" :title="compact?'展开侧栏':'收起侧栏'" :aria-label="compact?'展开侧栏':'收起侧栏'" @click="compact=!compact">
            <svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="1.5" y="2" width="15" height="14" rx="2"/><path d="M6 2v14m7-10-3 3 3 3"/></svg>
            <span>收起侧栏</span>
          </button>
        </nav>
        <div class="kb-content kb-stack">
          <div v-if="showJob" class="kb-note kb-row" aria-live="polite">
            <strong>{{works.find(x=>x.id===job.workId)?.title}} · {{job.label==='提取'?'AI 分析':'增强搜索'}}</strong>
            <span class="kb-grow">{{job.status}}</span>
            <button v-if="job.controller" @click="job.controller.abort()">暂停{{job.label==='提取'?'分析':'准备'}}</button>
            <button v-else-if="job.label==='索引'&&info&&info.indexed<info.total" @click="resumeSearch" :disabled="busy">继续准备</button>
            <button v-if="!job.controller" class="kb-flat" @click="job.workId=''">收起</button>
            <div v-if="job.error" class="kb-warn" role="alert">{{job.error}}
              <button v-if="job.label==='提取'&&!/上限|预算/.test(job.error)" @click="router.push('/settings/llm')">检查文字模型</button>
            </div>
          </div>
          <p v-if="active&&tab!==0" class="kb-note">后台任务进行中，暂时只能查看资料。暂停后可编辑。</p>
          <div v-if="affected.length" class="kb-note kb-row">
            <span class="kb-grow">原著换版，{{affected.length}} 项已采用资料需要复核。旧资料已暂时隔离，其他分集可继续制作。</span>
            <button v-if="tab!==12" :disabled="busy||active" @click="navigate(12)">查看影响</button>
            <button v-if="tab!==2" :disabled="busy||active" @click="navigate(2)">去复核</button>
          </div>
          <div v-if="!dock.some(d=>d.tab===tab)" class="subhead"><button class="kb-flat" @click="find()">全部工具</button> / {{currentAction?.name}}</div>
          <button v-if="graphReturn&&tab===0" class="kb-flat return-link" :disabled="busy||active" @click="openGraph(graphReturn)">← 返回刚才的图谱</button>
          <GraphExplorer :key="graphVisit" v-if="tab===15" :work="work" :info="info" :focus-key="graphFocus"
            @source="showSource" @go="fromOverview" @memory="openMemory" @discuss="discuss"/>
          <WorkMemories v-if="tab===16" :work="work" :info="info" :initial-id="memoryId" :seed="seed" :persist="persist"
            @graph="openGraph" @busy="busy=$event" @go="fromOverview"/>
          <CharacterBeliefs v-if="tab===19" :work="work" :info="info" :persist="persist" @busy="busy=$event"/>
          <EventBranches v-if="tab===20" :work="work" :info="info" @saved="install" @busy="busy=$event"/>
          <MemoryBranches v-if="tab===20" :work="work" :info="info" :persist="persist" @busy="busy=$event"/>
          <StoryDiscussion v-if="tab===17" :work="work" :info="info" :focus-key="discussFocus" :selection="selection" @collect="collect" @graph="openGraph" @atlas="navigate(18)" @busy="busy=$event"/>
          <StoryAtlas v-if="tab===18" :work="work" :info="info" :persist="persist" @busy="busy=$event" @source="showSource" @focus="openGraph" @discuss="discussAtlas"/>
          <ScreenReleases v-if="tab===21" :work="work" :info="info" :persist="persist" :initial-id="initialId" @busy="busy=$event" @source="showSource" @go="fromOverview"/>
          <InspirationLab v-if="tab===22" :work="work" :info="info" :persist="persist" @busy="busy=$event" @source="showSource" @go="fromOverview"/>
          <MemoryLibrary v-if="tab===23" :work="work" :works="works" :info="info" :persist="persist" @busy="busy=$event" @go="fromOverview" @memory="openMemory"/>
          <ReleaseFeedback v-if="tab===24" :work="work" :info="info" :persist="persist" :initial-id="initialId" @busy="busy=$event" @source="showSource" @go="fromOverview"/>
          <SeriesOverview v-if="tab===14" @graph="openGraph" @find="find(true)" @source="showSource" @discuss="discuss" :work="work" :info="info" :report="report" :loading="reading" :persist="persist"
            @busy="busy=$event" @go="fromOverview" @refresh="refreshProgress"/>
          <SeriesSearchCheck v-if="tab===13" :work="work" :info="info" @source="showSource"/>
          <SeriesOutline v-if="tab===5" :work="work" :info="info" @source="showSource"/>
          <SeriesBook v-if="tab===0" :work="work" :info="info" :focus="source" @busy="busy=$event" @source="info=$event" @review="navigate(2)" @episodes="episodes" @plan="navigate(6)"/>
          <SeriesPlanner v-if="tab===6" :work="safeWork" :info="info" :persist="persistProduction" @episodes="episodes" @book="navigate(0)" @busy="busy=$event"/>
          <SeriesEpisodes v-if="tab===1" :work="safeWork" :persist="persistProduction" :info="info" :initial-id="initialId" @plan="navigate(6)" @match="match" @busy="busy=$event"/>
          <SeriesMatching v-if="tab===11" :work="work" :persist="persist" :info="info" :initial-id="initialId" @episodes="episodes" @assets="navigate(4)" @busy="busy=$event"/>
          <SeriesDelivery v-if="tab===10" :initial-id="initialId" :work="work" :info="info" :issues="issues" :persist="persist" @episodes="episodes" @busy="busy=$event"/>
          <SeriesLooks v-if="tab===7" :work="safeWork" :info="info" :persist="persistProduction" @busy="busy=$event" @review="navigate(2)" @assets="navigate(4)" @episodes="episodes"/>
          <SeriesStages v-if="tab===8" :work="work" :info="info" :persist="persist" @busy="busy=$event" @review="navigate(2)" @assets="navigate(4)"/>
          <SeriesSkills v-if="tab===9" :work="safeWork" :info="info" :persist="persistProduction" @busy="busy=$event" @review="navigate(2)" @assets="navigate(4)" @episodes="episodes"/>
          <SeriesDecisions v-if="tab===12" :work="work" :info="info" :persist="persist" @busy="busy=$event" @review="navigate(2)" @episodes="episodes"/>
          <SeriesFacts v-if="tab===2||tab===3" :work="work" :persist="persist" :graph="tab===3" :info="info" @source="showSource" @book="navigate(0)" @episodes="navigate(1)"/>
          <SeriesAssets v-if="tab===4" :work="safeWork" :persist="persistProduction" :projects="project.allProjects" @busy="busy=$event"/>
        </div>
      </div>
    </main>
    <KnowledgeFinder v-if="finder&&work" :work="work" :info="info" :tab="tab" :active="active" :library="finder==='library'"
      :actions="actions" @close="finder=undefined" @go="navigate" @graph="openGraph"/>
    <KnowledgeDialog v-if="guide" title="怎样把小说用到画布里？" @close="guide=false">
      <div class="kb-guide" v-for="(s,i) in steps" :key="s.tab">
        <span class="kb-number">{{i+1}}</span>
        <div><h4>{{s.name}}</h4>
          <p v-if="i===0">导入 TXT 后先选一章正文试试。AI 会整理章摘要、人物、地点和事件。你也可以只读原文、搜关键词或手动录入。</p>
          <p v-if="i===1">先核实人物和地点，再核对事件与关系。拿不准的资料可暂不采用。只有确认过的档案和事件才会作为剧情设定。</p>
          <p v-if="s.tab===6">先试排几章，按时长、冲突和高潮调整分集卡，确认后追加到分集目录。也可以跳过这一步手动分集。</p>
          <p v-if="s.tab===1">为每一集选好原文章节，关联已有项目或新建画布。打开剧本或图片节点的「本次引用」，选一段文字改写，确认差异后再采用。</p>
          <p v-if="s.tab===11">查看本集还缺哪些参考图，使用三个设计工具补齐造型、场景和招式，预览后再用到画布。</p>
          <p v-if="s.tab===10">核对成片和末态，确认后交给下一集。按篇章或整季检查问题并打包下载。</p>
        </div>
        <button v-if="work&&!creating" :disabled="busy||(active&&s.tab!==0)" @click="navigate(s.tab)">去{{s.name}}</button>
      </div>
      <div class="kb-note"><strong>原创 IP 和小说改编都能用</strong>
        <p>在「一起构思」记录灵感，挑选建议存进「作品记忆」。确认采用后，设定可以跨集引用。用「创作图谱」追溯单条设定，在「全剧脉络」看多段剧情和因果。</p>
        <p>在「试验分支」试用另一版设定，不改正篇。用「角色认知」记录角色的误会与纠正。回到画布，打开「本次引用」选择试验或角色。</p>
      </div>
      <div class="kb-note"><strong>什么时候用其他工具？</strong>
        <p>用「全书提纲」看哪些剧情已分集，用「关系与状态」查某一集的人物造型和经历，用「资产定稿」让多集沿用同一张参考图。</p>
      </div>
    </KnowledgeDialog>
    <KnowledgeDialog v-if="editing&&work&&!creating&&!recycleMode" title="作品设定" @close="editing=false">
      <form class="kb-stack" @submit.prevent="updateStyle">
        <DraftHistory :drafts="settingsDraft"/>
        <label>作品名称<input v-model="newName" required maxlength="180"></label>
        <label>全剧通用的美术与制作要求<textarea v-model="style" rows="5" maxlength="3000" placeholder="例如，水墨风格、固定画幅和配音要求。所有分集可见，请避免写入后续剧情。"></textarea></label>
        <OfflineSettings :key="work.id" :work="work" :source-version="info?.version||0" :edited="{title:newName,style}"
          :disabled="busy||active" @busy="offlineBusy=$event" @applied="applyOfflineSettings"/>
        <div class="kb-row"><button type="button" class="kb-push" @click="editing=false">取消</button><button class="kb-primary" :disabled="busy||active||offlineBusy">保存设定</button></div>
      </form>
      <section class="kb-removals">
        <h4>清理与删除</h4>
        <small v-if="active" class="kb-warn">正在处理这部作品。请先关闭弹窗，在进度条旁暂停任务后再操作。</small>
        <small v-else-if="settingsChanged" class="kb-warn">请先保存设定，或取消修改后重新打开。</small>
        <small v-else>可以先查看影响范围。输入作品名确认后，内容会移入回收站。</small>
        <div class="kb-row">
          <button :disabled="busy||active||settingsChanged" @click="recycleMode='clear'">清空知识库</button>
          <button :disabled="busy||active||settingsChanged||!info" :title="!info?'还未导入原著':undefined" @click="recycleMode='source'">删除原著</button>
          <button class="kb-remove-work" :disabled="busy||active||settingsChanged" @click="recycleMode='work'"><HomeIcon name="trash" :size="15"/>删除作品</button>
        </div>
      </section>
    </KnowledgeDialog>
    <SeriesRecycle v-if="recycleMode" :key="recycleMode" :mode="recycleMode" :work="work" :info="info"
      @close="recycleMode=undefined" @done="recycled"/>
  </div>
</template>
