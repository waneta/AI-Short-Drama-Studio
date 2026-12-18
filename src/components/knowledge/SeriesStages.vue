<script setup lang="ts">
import DraftHistory from './DraftHistory.vue'
import {useDraftHistory} from '@/services/knowledge/drafts'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useProjectStore } from '@/stores'
import { isDesktop } from '@/services/desktop'
import { nextFreeformPosition } from '@/services/canvas/layout'
import { emptyCanvas, type CanvasNode } from '@/types/canvas'
import { sceneFiles } from '../../../packages/previs-editor/storage'
import { getWork, sourceInfo } from '@/services/knowledge/api'
import { copy, defaultCursor, newId } from '@/services/knowledge/state'
import { assetLabel, partBlob } from '@/services/knowledge/assets'
import { currentFacts } from '@/services/knowledge/revisions'
import type { Entity, Episode, SeriesPart, SourceInfo, Work } from '@/services/knowledge/types'
import { isPlace, placeVisible, stageAt, stagePlace, withStagePlace, type StagePlace } from '@/services/knowledge/stages'
import { copyNode, installWhiteScene, publishSet, stageSetDraft, type StageSet } from '@/services/knowledge/stageScene'
import KnowledgeDialog from './KnowledgeDialog.vue'

const props = defineProps<{work:Work; info:SourceInfo|null; persist:(w:Work)=>Promise<Work>}>()
const emit = defineEmits<{assets:[]; review:[]; busy:[value:boolean]}>()
const store = useProjectStore()
const desktop = isDesktop()
const busy = ref(false), error = ref(''), message = ref('')
const data = computed(()=>currentFacts(props.work,props.info))
const places = computed(()=>data.value.entities.filter(isPlace))
const byId = computed(()=>new Map(places.value.map(e=>[e.id,e])))
const episodes = computed(()=>[...data.value.episodes].sort((a,b)=>a.order-b.order))
const episodeId = ref(''), query = ref(''), showUsed = ref(false), onlyMissing = ref(false)
const tab = ref<'wall'|'matrix'|'sets'>('wall')
const episode = computed(()=>episodes.value.find(e=>e.id===episodeId.value))
const cursor = computed(()=>episode.value || defaultCursor())
const page = ref(0), epPage = ref(0), pageSize = 18, epSize = 10
const columns = computed(()=>episodes.value.slice(epPage.value*epSize,(epPage.value+1)*epSize))
const eventLinks = computed(()=>{
  const events = new Map(data.value.events.filter(e=>!e.inferred && !e.rejected).map(e=>[e.id,e.entityIds]))
  return new Map(episodes.value.map(e=>[e.id,new Set(e.eventIds.flatMap(id=>events.get(id) || []))]))
})
function used(id:string,ep:Episode) {
  return eventLinks.value.get(ep.id)?.has(id) || stagePlace(data.value,id).episodeIds.includes(ep.id)
}
function imageOf(id:string, assetId:string) {
  const img = data.value.assets.find(a=>a.id===assetId && a.entityId===id)
  return img?.parts.find(p=>p.libraryId===img.libraryId && p.kind==='image')
}
const filtered = computed(()=>places.value.filter(e=>{
  const p = stagePlace(data.value,e.id)
  const text = [e.name,...e.aliases,p.layout,byId.value.get(p.parentId)?.name,...p.states.map(s=>s.name)].join(' ')
  if (!text.toLowerCase().includes(query.value.trim().toLowerCase())) return false
  if (tab.value!=='wall') return true
  if (showUsed.value && episode.value && !used(e.id,episode.value)) return false
  if (!onlyMissing.value) return true
  const s = stageAt(data.value,e.id,cursor.value)
  return !s || !imageOf(e.id,s.assetId)
}))
const cards = computed(()=>filtered.value.slice(page.value*pageSize,(page.value+1)*pageSize).map(e=>{
  const p=stagePlace(data.value,e.id), state=stageAt(data.value,e.id,cursor.value)
  return {e,p,state,parent:byId.value.get(p.parentId),visible:placeVisible(data.value,e.id,cursor.value),
    image:state && imageOf(e.id,state.assetId)}
}))
watch([tab,query,onlyMissing,showUsed],()=>{page.value=0})
watch(episodes,eps=>{
  if (!eps.some(e=>e.id===episodeId.value)) episodeId.value=(eps.find(e=>e.projectId===store.current?.id) || eps[0])?.id || ''
  if (epPage.value*epSize>=eps.length) epPage.value=0
},{immediate:true})
watch(filtered,items=>{ if(page.value*pageSize>=items.length) page.value=0 })
watch(tab,()=>{ error.value='';message.value='' })
function cell(id:string,ep:Episode) {
  if (!used(id,ep)) return '—'
  const state=stageAt(data.value,id,ep)
  if(!placeVisible(data.value,id,ep)) return '未揭示'
  if(!state) return '缺状态'
  return state.name+(imageOf(id,state.assetId)?'':' · 缺图')
}
const urls = ref<Record<string,string>>({}), broken = ref<Record<string,boolean>>({})
let ticket = 0
watch(()=>tab.value==='wall'?cards.value.flatMap(c=>c.image || []):[],(files:SeriesPart[])=>{
  const t=++ticket
  for(const id in urls.value) if(!files.some(p=>p.libraryId===id)) { URL.revokeObjectURL(urls.value[id]); delete urls.value[id] }
  void (async()=>{
    for(const file of files) {
      const id=file.libraryId
      if(t!==ticket) return
      if(urls.value[id]) continue
      try {
        const blob=await partBlob(data.value,file)
        if(t===ticket) { urls.value[id]=URL.createObjectURL(blob); delete broken.value[id] }
      } catch { if(t===ticket) broken.value[id]=true }
    }
  })()
},{immediate:true})
onBeforeUnmount(()=>{ ticket++; Object.values(urls.value).forEach(url=>URL.revokeObjectURL(url)) })
async function run(fn:()=>Promise<void>) {
  if (busy.value) return
  busy.value=true; emit('busy',true); error.value='';message.value=''
  try { await fn() } catch(e) { error.value=e instanceof Error?e.message:String(e) }
  finally { busy.value=false;emit('busy',false) }
}
const draft = ref<StagePlace>(), newName = ref(''), creating = ref(false), draftEpoch = ref(0)
const initial = ref(''), manualQuery = ref(''), manualLimit = ref(30)
const manualEpisodes = computed(()=>episodes.value.filter(e=>(e.order+' '+e.title).includes(manualQuery.value.trim())))
const choices = computed(()=>places.value.filter(e=>e.id!==draft.value?.entityId))
const images = computed(()=>data.value.assets.filter(a=>a.entityId===draft.value?.entityId &&
  a.parts.some(p=>p.kind==='image' && p.libraryId===a.libraryId)))
const history = (id:string)=>[...(data.value.stages?.sets || [])].filter(s=>s.workId===data.value.id && s.entityId===id).reverse()
const locationId=ref('')
function edit(e?:Entity,ep?:Episode) {
  if(busy.value) return
  if(ep) episodeId.value=ep.id
  creating.value=!e
  newName.value=''; manualQuery.value=''; manualLimit.value=30; error.value=''; message.value=''
  draftEpoch.value=props.work.revision
  draft.value=copy(stagePlace(data.value,e?.id || newId()))
  if(!draft.value.states.length) addState()
  initial.value=JSON.stringify(draft.value)
}
const drafts=useDraftHistory(()=>({work:props.work,info:props.info,key:'stage'}),
  ()=>draft.value&&(newName.value||JSON.stringify(draft.value)!==initial.value)?
    {place:draft.value,name:newName.value,creating:creating.value,initial:initial.value,episode:episodeId.value}:undefined,
  d=>{
    draftEpoch.value=props.work.revision;episodeId.value=d.episode;initial.value=d.initial
    newName.value=d.name;creating.value=d.creating;draft.value=d.place
  })
function cancelEdit() {
  if(busy.value || ((newName.value || JSON.stringify(draft.value)!==initial.value) && !window.confirm('放弃本次未保存的场景修改？'))) return
  draft.value=undefined;error.value=''
}
function addState() {
  if(!draft.value) return
  const {branch,time,reveal}=cursor.value
  const list=draft.value.states
  const previous=list.filter(s=>s.branch===branch).sort((a,b)=>b.start-a.start)[0]
  const start=previous?Math.max(time,previous.end??previous.start+1):time
  if(previous && previous.end==null) previous.end=start
  list.push({id:newId(),name:list.length?'':'常态',branch,start,reveal,weather:'',changes:'',assetId:'',setId:''})
}
function savePlace() {
  void run(async()=>{
    if(!draft.value) return
    const updated=copy(draft.value)
    for(const state of updated.states) if(String(state.end)==='') delete state.end
    let work=props.work
    if(work.revision!==draftEpoch.value) throw Error('资料已更新，请关闭后重新编辑。')
    if(creating.value) {
      const name=newName.value.trim()
      if(!name || places.value.some(e=>e.name===name)) throw Error('请填写不重复的地点名。')
      const start=updated.states[0]
      const entity:Entity={id:updated.entityId,name,kind:'地点',aliases:[],description:'',time:start?.start??cursor.value.time,reveal:start?.reveal??cursor.value.reveal,edited:true}
      work={...work,entities:[...work.entities,entity]}
    }
    const checked=withStagePlace(currentFacts(work,props.info),updated)
    await props.persist({...work,stages:checked.stages})
    drafts.discard()
    locationId.value=updated.entityId
    if(creating.value) { query.value='';showUsed.value=false;onlyMissing.value=false;page.value=Math.max(0,Math.floor((places.value.length-1)/pageSize)) }
    draft.value=undefined; message.value='场景已保存。'
  })
}

const linked = computed(()=>episodes.value.filter(e=>e.projectId && store.allProjects.some(p=>p.id===e.projectId)))
const sourceId=ref(''), nodeId=ref(''), stateId=ref(''), setName=ref(''), targetId=ref('')
const sourceNodes=computed(()=>{
  const project=store.current?.id===sourceId.value?store.current:store.allProjects.find(p=>p.id===sourceId.value)
  return project?.canvas?.nodes.filter(n=>n.type==='directorStage' || (n.type==='trumanMap' && !desktop)) || []
})
const sourceEp=computed(()=>linked.value.find(e=>e.projectId===sourceId.value))
const location=computed(()=>byId.value.get(locationId.value))
const states=computed(()=>stagePlace(data.value,locationId.value).states)
const boundState=computed(()=>sourceEp.value && stageAt(data.value,locationId.value,sourceEp.value))
const published=computed(()=>history(locationId.value))
const preview=shallowRef<StageSet>()
let previewSource='', previewRevision=0
watch(places,list=>{ if(!list.some(e=>e.id===locationId.value)) locationId.value=list[0]?.id || '' },{immediate:true})
watch(linked,list=>{
  const choice=list.find(e=>e.id===episodeId.value) || list[0]
  if(!list.some(e=>e.projectId===sourceId.value)) sourceId.value=choice?.projectId || ''
  if(!list.some(e=>e.projectId===targetId.value)) targetId.value=(list.find(e=>e.projectId!==sourceId.value) || choice)?.projectId || ''
},{immediate:true})
watch(sourceNodes,nodes=>{if(!nodes.some(n=>n.id===nodeId.value)) nodeId.value=nodes[0]?.id || ''},{immediate:true})
watch([locationId,boundState,states],()=>{stateId.value=boundState.value?.id || states.value[0]?.id || ''},{immediate:true})
watch(location,()=>{setName.value=location.value?.name || ''},{immediate:true})
watch([locationId,sourceId,nodeId,setName,stateId],()=>{preview.value=undefined;previewSource=''})
const target=computed(()=>linked.value.find(e=>e.projectId===targetId.value))
const targetState=computed(()=>target.value && stageAt(data.value,locationId.value,target.value))
function openSets(id:string) {
  locationId.value=id
  if(episode.value?.projectId) sourceId.value=episode.value.projectId
  tab.value='sets'
}
function refresh() { void run(async()=>{await store.refreshList()}) }
onMounted(()=>store.refreshList().catch(e=>{error.value=e.message}))
async function fresh() {
  const before=props.work
  const [w,info]=await Promise.all([getWork(before.id),sourceInfo(before.id)])
  if(w.id!==props.work.id || w.revision!==before.revision || w.revision!==props.work.revision || info?.version!==props.info?.version) {
    throw Error('分集或原著已更新，请重新打开全剧知识库。')
  }
  return currentFacts(w,info)
}
async function readSource() {
  const id=sourceId.value, originalNodeId=nodeId.value
  if(store.current?.id===id) await store.flushForUpdate()
  await store.refreshList()
  const node=store.allProjects.find(p=>p.id===id)?.canvas?.nodes.find(n=>n.id===nodeId.value)
  if(!node || !sourceEp.value || node.id!==originalNodeId || id!==sourceId.value) throw Error('找不到已保存的源片场，请刷新项目后重试。')
  const scene=node.type==='trumanMap'?await sceneFiles(id,node.id).read('scene.json'):undefined
  return {node,scene,stamp:JSON.stringify([id,node.id,node.type,node.data.aspectRatio,node.data.previsStage,scene])}
}
function prepare() {
  void run(async()=>{
    preview.value=undefined
    const {node,scene,stamp}=await readSource()
    const work=await fresh()
    preview.value=stageSetDraft(work,locationId.value,setName.value,node,scene)
    previewRevision=work.revision;previewSource=stamp
  })
}
function publish() {
  void run(async()=>{
    const set=preview.value
    if(!set) return
    const {stamp}=await readSource()
    const w=await fresh()
    if(stamp!==previewSource || previewRevision!==w.revision || !preview.value) throw Error('源片场或资料已更新，请重新预览。')
    const checked=publishSet(w,set,stateId.value)
    await props.persist({...props.work,stages:checked.stages})
    preview.value=undefined;previewSource=''
    message.value='已发布「'+set.name+'」V'+set.version+'。可在下方选择目标集并复制到画布。'
  })
}
function apply(set:StageSet) {
  void run(async()=>{
    const id=targetId.value
    if(set.kind==='trumanMap' && desktop) throw Error('请在网页版复制白模片场。')
    let inserted:CanvasNode|undefined
    await store.mutateResourceProject(id,async p=>{
      const w=await fresh()
      const nodes=p.canvas?.nodes || []
      const node=copyNode(w,set.id,p.id,nextFreeformPosition(nodes,{}))
      p.canvas??=emptyCanvas()
      p.canvas.nodes.push(node)
      inserted=node
    })
    if(!inserted) return
    if(set.kind==='trumanMap') {
      try { await installWhiteScene(id,inserted,set) }
      catch(e) { throw Error('已新增白模节点，布景写入未完成，未覆盖任何已有内容。'+(e instanceof Error?e.message:'')) }
    }
    message.value='「'+target.value?.title+'」画布已新增「'+inserted.data.label+'」，可以独立调整布景与机位。'
  })
}
</script>
<template>
  <section class="kb-stack stages">
    <DraftHistory :drafts="drafts"/>
    <div class="kb-row">
      <div class="kb-grow">
        <h3>全剧场景与片场</h3>
        <p>先记录地点和固定布局，再按剧情变化补上布景、天气与定稿图。同一片场可以跨集复用。</p>
      </div>
      <button :disabled="busy" @click="emit('assets')">发布定稿图</button>
      <button class="kb-primary" :disabled="busy" @click="edit()">＋ 新建地点</button>
    </div>
    <div v-if="error && !draft" role="alert" class="kb-warn">{{error}}</div>
    <div v-if="message" role="status" class="kb-note">{{message}}</div>
    <fieldset :disabled="busy" class="kb-stack">
      <div v-if="!places.length" class="kb-panel kb-stack">
        <h4>从一个反复出现的地点开始</h4>
        <p>例如先建「老街」，再建「茶馆」，把茶馆放在老街下。写下门窗朝向和通往后院的路线，后续分镜就有统一的空间依据。</p>
        <div class="kb-row"><button @click="emit('review')">从原著核对地点</button><button @click="edit()">手动新建地点</button></div>
      </div>
      <template v-else>
        <nav class="kb-row" aria-label="场景视图">
          <button :aria-pressed="tab==='wall'" @click="tab='wall'">场景图库 · {{places.length}}</button>
          <button :aria-pressed="tab==='matrix'" @click="tab='matrix'">出现集次</button>
          <button :aria-pressed="tab==='sets'" @click="tab='sets'">片场版本 · {{data.stages?.sets.length || 0}}</button>
          <input v-if="tab!=='sets'" v-model="query" type="search" class="kb-push" placeholder="搜索地点、布局或状态" aria-label="搜索场景">
        </nav>
        <template v-if="tab==='wall'">
          <div v-if="episodes.length" class="kb-row">
            <label class="kb-inline">查看分集
              <select v-model="episodeId"><option v-for="ep in episodes" :key="ep.id" :value="ep.id">{{ep.order}} · {{ep.title}}</option></select>
            </label>
            <small>{{cursor.branch}} · 时刻 {{cursor.time}} · 揭示 {{cursor.reveal}}</small>
            <label class="kb-inline kb-push"><input v-model="showUsed" type="checkbox">只看本集出现</label>
            <label class="kb-inline"><input v-model="onlyMissing" type="checkbox">只看待补</label>
          </div>
          <small v-else>还没有分集。当前预览主线起点，建好分集后可以逐集查看状态。</small>
          <div class="wall">
            <div v-for="c in cards" :key="c.e.id" class="tile">
              <button class="tile-open" @click="edit(c.e)">
                <div class="picture">
                  <img v-if="c.image && urls[c.image.libraryId]" :src="urls[c.image.libraryId]" :alt="c.e.name+'定稿图'" loading="lazy">
                  <svg v-else viewBox="0 0 240 135" fill="none" aria-hidden="true">
                    <circle cx="175" cy="40" r="19" fill="#d1c69c" opacity=".63"/>
                    <path d="M0 86 46 44 85 77 129 38 212 98 240 70V135H0" fill="#3a555b"/>
                    <path d="M0 97 62 70 105 104 155 70 240 100V135H0" fill="#2f464e"/>
                    <path d="M0 103 Q65 89 111 108T240 98V135H0" fill="#26373f"/>
                    <path d="M97 81Q113 82 124 66 134 82 151 81L144 85H104Z M106 105H143 M109 85V105 M139 85V105 M119 85V105 M129 85V105" stroke="#c5ddd4" stroke-width="2" stroke-linecap="round"/>
                  </svg>
                  <span v-if="episode && used(c.e.id,episode)">本集出现</span>
                </div>
                <div class="caption">
                  <small>{{c.parent?.name || '独立地点'}} · {{c.p.states.length}} 个状态</small>
                  <h4>{{c.e.name}}</h4>
                  <small v-if="!c.visible" class="kb-warn">此时尚未揭示</small>
                  <small v-else-if="!c.state" class="kb-warn">待补本集状态</small>
                  <small v-else>{{c.state.name}} {{c.state.weather}} <span v-if="!c.image" class="kb-warn">· 缺定稿图</span><span v-else-if="broken[c.image.libraryId]" class="kb-warn">· 图片不可用</span></small>
                </div>
              </button>
              <div class="kb-row tile-actions">
                <button class="kb-flat" @click="edit(c.e)">编辑场景</button>
                <button class="kb-flat kb-push" @click="openSets(c.e.id)">片场 {{history(c.e.id).length}} →</button>
              </div>
            </div>
          </div>
        </template>
        <template v-else-if="tab==='matrix'">
          <div class="kb-row">
            <small>来自本集已核对事件和手动勾选。点击格子可修改该地点的状态与出现集次。</small>
            <div v-if="episodes.length>epSize" class="kb-row kb-push">
              <button :disabled="epPage===0" @click="epPage--">前 10 集</button>
              <button :disabled="(epPage+1)*epSize>=episodes.length" @click="epPage++">后 10 集</button>
            </div>
          </div>
          <div v-if="!episodes.length" class="kb-note">有分集后，这里会按集次列出出现的地点和缺图情况。</div>
          <div v-else class="kb-scroll">
            <table>
              <thead><tr><th>地点 / 分集</th><th v-for="ep in columns" :key="ep.id" :title="ep.title">第 {{ep.order}} 集</th></tr></thead>
              <tbody><tr v-for="c in cards" :key="c.e.id">
                <th><button class="kb-flat" @click="edit(c.e)">{{c.e.name}}</button></th>
                <td v-for="ep in columns" :key="ep.id">
                  <button :title="ep.title" :aria-label="c.e.name+' · '+ep.title+' · '+cell(c.e.id,ep)" :class="{present:used(c.e.id,ep)}" @click="edit(c.e,ep)">{{cell(c.e.id,ep)}}</button>
                </td>
              </tr></tbody>
            </table>
          </div>
        </template>
        <template v-if="tab!=='sets'">
          <small v-if="!cards.length">没有符合条件的地点，请调整搜索或筛选条件。</small>
          <div v-if="filtered.length>pageSize" class="kb-row">
            <button :disabled="!page" @click="page--">上一页</button>
            <small>第 {{page+1}} / {{Math.ceil(filtered.length/pageSize)}} 页</small>
            <button :disabled="(page+1)*pageSize>=filtered.length" @click="page++">下一页</button>
          </div>
        </template>
        <template v-else>
          <div class="kb-row">
            <label class="kb-inline">当前地点
              <select v-model="locationId"><option v-for="e in places" :key="e.id" :value="e.id">{{e.name}}</option></select>
            </label>
            <button @click="edit(location)">编辑场景状态</button>
            <button class="kb-push" @click="refresh">刷新项目</button>
          </div>
          <div class="kb-note">先在某一集的画布里保存 3D 导演台{{desktop?'':'或白模片场'}}。发布后会保留布景与基础机位，排除演员、表演时间线、台词、截图和外部模型。旧版本会保留，已复制的画布不受影响。</div>
          <div class="kb-panel kb-stack">
            <h4>从分集发布片场</h4>
            <p v-if="!linked.length">先在分集里关联画布项目，再回来刷新项目。</p>
            <p v-else-if="!states.length">先编辑这个地点，添加一个场景状态，再选择片场。</p>
            <template v-else>
              <div class="kb-form">
                <label>来源分集<select v-model="sourceId">
                  <option v-for="ep in linked" :key="ep.id" :value="ep.projectId">{{ep.order}} · {{ep.title}}</option>
                </select></label>
                <label>画布节点<select v-model="nodeId" :disabled="!sourceNodes.length">
                  <option v-if="!sourceNodes.length" value="">本集暂无片场节点</option>
                  <option v-for="(n,i) in sourceNodes" :key="n.id" :value="n.id">{{i+1}} · {{n.data.label || (n.type==='directorStage'?'3D 导演台':'白模片场')}}</option>
                </select></label>
                <label>片场名称<input v-model="setName" maxlength="80" placeholder="如 茶馆内景"></label>
                <label>发布后用于<select v-model="stateId">
                  <option v-for="s in states" :key="s.id" :value="s.id">{{s.name}} · {{s.branch}} {{s.start}} 起</option>
                </select></label>
              </div>
              <small v-if="boundState?.id!==stateId" class="kb-warn">所选状态与来源分集的当前状态不同，请核对布景适用的时期。</small>
              <div class="kb-row"><button :disabled="!nodeId || !stateId || !setName.trim()" @click="prepare">预览片场</button></div>
              <div v-if="preview" class="kb-stack kb-note">
                <h4>{{preview.name}} · V{{preview.version}} · {{preview.kind==='directorStage'?'3D 导演台':'白模片场'}}</h4>
                <p>将保留 {{preview.scene.objects.length}} 件布景、{{preview.scene.cameras.length}} 个基础机位，排除 {{preview.removed}} 个对象。</p>
                <small v-if="preview.scene.objects.length">布景 · {{preview.scene.objects.slice(0,12).map(o=>o.name).join('、')}}{{preview.scene.objects.length>12?'…':''}}</small>
                <small v-if="preview.scene.cameras.length">机位 · {{preview.scene.cameras.slice(0,12).map(c=>c.name).join('、')}}</small>
                <div class="kb-row"><button class="kb-primary" @click="publish">确认发布并关联状态</button></div>
              </div>
            </template>
          </div>
          <div class="kb-panel kb-stack">
            <div class="kb-row"><h4>历史版本与跨集复用</h4>
              <label v-if="linked.length" class="kb-inline kb-push">目标分集<select v-model="targetId">
                <option v-for="ep in linked" :key="ep.id" :value="ep.projectId">{{ep.order}} · {{ep.title}}</option>
              </select></label>
            </div>
            <small v-if="!published.length">还没有版本。发布后可在另一集新增独立的片场节点，原有节点会保留。</small>
            <div v-else-if="target" class="kb-row">
              <small>{{target.branch}} · 时刻 {{target.time}} · {{targetState?.name || '无可用状态'}}。如需换版，请在目标状态中选择片场版本。</small>
              <button @click="edit(location,target)">调整目标状态</button>
            </div>
            <article v-for="s in published" :key="s.id" class="kb-row">
              <div class="kb-grow">
                <h4>{{s.name}} · V{{s.version}}</h4>
                <small>{{s.kind==='directorStage'?'3D 导演台':'白模片场'}} · {{s.scene.objects.length}} 件布景 · {{s.scene.cameras.length}} 个机位 · {{new Date(s.createdAt).toLocaleDateString()}}</small>
              </div>
              <button :disabled="targetState?.setId!==s.id || (desktop && s.kind==='trumanMap')" @click="apply(s)">
                {{desktop && s.kind==='trumanMap'?'请用网页版':targetState?.setId===s.id?'复制到目标画布':'目标状态未选用'}}
              </button>
            </article>
          </div>
        </template>
      </template>
    </fieldset>
    <KnowledgeDialog v-if="draft" :title="creating?'新建地点':(byId.get(draft.entityId)?.name || '编辑场景')" class="stage-dialog" @close="cancelEdit">
      <fieldset :disabled="busy" class="kb-stack">
        <div class="kb-form">
          <label v-if="creating">地点名<input v-model="newName" maxlength="80" placeholder="如 老街茶馆"></label>
          <label>上级地点<select v-model="draft.parentId"><option value="">独立地点</option>
            <option v-for="e in choices" :key="e.id" :value="e.id">{{e.name}}</option>
          </select></label>
        </div>
        <label>固定布局<textarea v-model="draft.layout" rows="2" placeholder="如 北面是柜台，东侧两扇窗，楼梯在柜台左边"/></label>
        <div class="kb-row"><h4>空间连接</h4>
          <button class="kb-push" :disabled="!choices.length" @click="draft.links.push({to:choices[0].id,via:''})">＋ 添加路线</button>
        </div>
        <small v-if="!choices.length">添加更多地点后可连接门、走廊等路线。</small>
        <div v-for="(link,i) in draft.links" :key="i" class="kb-row">
          <input v-model="link.via" class="kb-grow" placeholder="如 穿过后门" aria-label="路线说明"> →
          <select v-model="link.to" aria-label="通往地点"><option v-for="e in choices" :key="e.id" :value="e.id">{{e.name}}</option></select>
          <button @click="draft.links.splice(i,1)">移除</button>
        </div>
        <details v-if="episodes.length">
          <summary>出现集次 · 手动添加 {{draft.episodeIds.length}} 集</summary>
          <div class="kb-stack checks">
            <small>已关联事件自动计入。此处只需勾选额外出现的集次。</small>
            <input v-model="manualQuery" type="search" placeholder="搜索集次或标题" aria-label="搜索出现集次">
            <label v-for="ep in manualEpisodes.slice(0,manualLimit)" :key="ep.id" class="kb-inline">
              <input v-if="eventLinks.get(ep.id)?.has(draft.entityId) && !draft.episodeIds.includes(ep.id)" type="checkbox" checked disabled>
              <input v-else v-model="draft.episodeIds" type="checkbox" :value="ep.id">
              {{ep.order}} · {{ep.title}} <small v-if="eventLinks.get(ep.id)?.has(draft.entityId)">来自事件</small>
            </label>
            <button v-if="manualEpisodes.length>manualLimit" @click="manualLimit+=30">显示更多集次</button>
          </div>
        </details>
        <div>
          <h4>场景状态 · {{draft.states.length}}</h4>
          <small>当前 {{episode?.title || '预览'}} · {{cursor.branch}} 时刻 {{cursor.time}} · 揭示 {{cursor.reveal}}。结束时刻起切换到下一状态，留空表示持续。新增时会自动填写上一状态的结束时刻，保存前可调整。</small>
        </div>
        <div v-for="(s,i) in draft.states" :key="s.id" class="kb-stack kb-panel state">
          <div class="kb-row">
            <strong>{{i+1}}</strong>
            <input v-model="s.name" class="kb-grow" placeholder="布景状态，如 雨后修缮" aria-label="布景状态">
            <button @click="draft.states.splice(i,1)">移除状态</button>
          </div>
          <div class="times">
            <label>故事线<input v-model.trim="s.branch"></label>
            <label>开始时刻<input v-model.number="s.start" type="number" min="0"></label>
            <label>结束时刻<input v-model.number="s.end" type="number" min="0" placeholder="持续"></label>
            <label>揭示位置<input v-model.number="s.reveal" type="number" min="0"></label>
          </div>
          <div class="kb-form">
            <label>天气与光线<input v-model="s.weather" placeholder="如 雨夜，灯笼暖光"></label>
            <label>持续变化<input v-model="s.changes" placeholder="如 南窗破损，桌椅搬空"></label>
          </div>
          <div class="kb-form">
            <label>定稿图<select v-model="s.assetId">
              <option value="">{{images.length?'暂不选择':'还没有本地点定稿图'}}</option>
              <option v-for="a in images" :key="a.id" :value="a.id">{{assetLabel(a)}}</option>
            </select></label>
            <label>片场版本<select v-model="s.setId">
              <option value="">暂不选择</option>
              <option v-for="set in history(draft.entityId)" :key="set.id" :value="set.id">{{set.name}} · V{{set.version}}</option>
            </select></label>
          </div>
        </div>
        <small v-if="!images.length">保存后可到「发布定稿图」上传图片，关联这个地点，再回来选择版本。</small>
        <div class="kb-row"><button @click="addState">＋ 添加状态</button></div>
        <div class="footer kb-stack">
          <div v-if="error" role="alert" class="kb-warn">{{error}}</div>
          <div class="kb-row">
            <button class="kb-push" @click="cancelEdit">取消</button>
            <button class="kb-primary" @click="savePlace">{{busy?'正在保存…':'保存场景'}}</button>
          </div>
        </div>
      </fieldset>
    </KnowledgeDialog>
  </section>
</template>
<style scoped>
.stages fieldset { border:0; padding:0; margin:0; min-width:0; }
.stages select { max-width:min(100%,380px); }
.wall { display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,230px),1fr));gap:16px; }
.tile { background:var(--color-bg-2); border:1px solid var(--kb-line);border-radius:14px; overflow:hidden;display:flex;flex-direction:column; }
.tile:focus-within,.tile:hover { border-color:var(--kb-accent); }
.tile .tile-open { width:100%; padding:0; border:0; text-align:left; background:transparent; }
.picture { position:relative;aspect-ratio:16/9; background:linear-gradient(150deg,#354854,#203e40); overflow:hidden; }
.picture img,.picture svg { display:block;width:100%;height:100%;object-fit:cover; }
.picture span { position:absolute;top:9px;left:10px;background:#142023cc;color:var(--kb-accent);padding:3px 9px;border-radius:6px;font-size:12px; }
.caption { padding:12px 14px; display:grid;gap:4px; }
.tile-actions { margin: auto 8px 4px; border-top:1px solid var(--kb-line); }
.tile-actions button { padding-inline:6px;font-size:13px; }
.stages table { border-collapse:separate;border-spacing:3px;width:100%;text-align:center; }
.stages th { min-width:112px;background:var(--color-bg-2);padding:8px; }
.stages tr>th:first-child { position:sticky;left:0;max-width:150px; }
.stages td button { width:100%;height:100%;font-size:13px; }
.stages td button.present { color:var(--kb-accent);background:var(--kb-tint); }
.stages .stage-dialog { width:min(760px,calc(100vw - 30px)); }
.times { display:grid;gap:12px;grid-template-columns:repeat(4,minmax(0,1fr)); }
.checks { max-height:245px;overflow:auto;padding:12px 6px;gap:8px; }
.footer { position:sticky;bottom:-26px;background:#22242a;padding:10px 0 18px; }
@media(max-width:640px) {
  .times { grid-template-columns:repeat(2,minmax(0,1fr)); }
  .state { padding:12px; }
  .footer { bottom:-15px; }
  .stages .kb-row select { max-width:100%; }
}
</style>
