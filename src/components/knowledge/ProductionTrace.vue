<script setup lang="ts">
import {computed,onBeforeUnmount,ref,shallowRef,watch} from 'vue'
import {getWork,knowledgeRPC,sourceInfo} from '@/services/knowledge/api'
import {canTrace,productionTrace,type ProductionTrace} from '@/services/knowledge/productionTrace'
import type {Work,WorkSummary,SourceInfo} from '@/services/knowledge/types'
import type {GraphNode} from '@/services/knowledge/graphTypes'
import {listProjects,loadAsset} from '@/services/storage'
import {useRouter} from 'vue-router'
import {screenClock} from '@/services/knowledge/screenReleases'
import {openScreenNode} from '@/services/knowledge/screenBrowser'
import type {Asset,Project} from '@/types'
import {previewProductionRedo,redoCandidates,submitReviewedRedo,type RedoPreview} from '@/services/knowledge/productionReview'
import {useSettingsStore} from '@/stores'
import {browserClientId} from '@/services/assistant/transport'
import {shouldDelegate,taskRequest} from '@/services/executor/client'
import type {TaskRecord} from '@/services/executor/protocol'

// Mounted only in the whole-work author view. Changing scope unmounts the
// panel, so neither historical references nor pending results cross views.
const props=defineProps<{work:Work;info:SourceInfo|null;focus:GraphNode}>()
const emit=defineEmits<{go:[tab:number,id?:string]}>()
const result=shallowRef<ProductionTrace>()
const router=useRouter()
const showVideos=ref(4),showScreens=ref(4)
const page=ref(0),size=4,busy=ref(false),error=ref('')
const rows=computed(()=>result.value?.entries.slice(page.value*size,(page.value+1)*size)||[])
const outputPage=ref(0)
const images=computed(()=>result.value?.outputs.slice(outputPage.value*size,(outputPage.value+1)*size)||[])
const actual=computed(()=>result.value?.outputs.filter(o=>!o.simulated)||[])
const currentMemory=computed(()=>props.focus.kind==='memory'?props.work.memories?.filter(m=>m.id===props.focus.id)
  .sort((a,b)=>b.version-a.version)[0]:undefined)
const redoRows=ref<string[]>([])
const priceImage=ref(''),priceVideo=ref(''),budget=ref('')
const redoPlan=shallowRef<RedoPreview>()
const redoProjects=shallowRef<Project[]>([])
const redoStatus=ref('')
const imageNodes=new Set(['shotImage','imageGen'])
const videoNodes=new Set(['shotVideo','videoGen'])
const candidates=computed(()=>result.value?redoCandidates(props.work,result.value).filter(row=>{
  const node=redoProjects.value.find(p=>p.id===row.projectId)?.canvas?.nodes.find(n=>n.id===row.nodeId)
  return node&&(row.kind==='image'?imageNodes:videoNodes).has(node.type)
}):[])
const scoped=computed(()=>props.focus.kind==='episode'||props.focus.kind==='canvas')
let ticket=0
function reset(){
  ticket++
  result.value=undefined
  redoProjects.value=[]
  redoRows.value=[]
  redoPlan.value=undefined
  redoStatus.value=''
  page.value=0
  outputPage.value=0
  showVideos.value=showScreens.value=4
  error.value=''
  busy.value=false
}
watch(()=>[props.work.id,props.work.revision,props.info?.version,props.focus.key],reset,{flush:'sync'})
onBeforeUnmount(reset)
async function openNode(episodeId:string,nodeId:string){
  const projectId=props.work.episodes.find(e=>e.id===episodeId)?.projectId
  if(!projectId||busy.value)return
  const request=ticket
  busy.value=true
  try{await openScreenNode(router,props.work,episodeId,projectId,nodeId)}
  catch(e){if(request===ticket)error.value=(e as Error).message}
  finally{if(request===ticket)busy.value=false}
}
async function lookup(){
  if(busy.value||!canTrace(props.focus))return
  reset()
  const request=ticket
  const {work,info,focus}=props
  busy.value=true
  try{
    // loadProject changes the desktop media directory and seeds editor merge
    // state on web. This listing leaves the foreground project untouched.
    const projects=work.episodes.some(e=>e.projectId)?await listProjects():[]
    if(request!==ticket)return
    const ids=new Set(work.episodes.filter(e=>focus.kind==='episode'?e.id===focus.id:focus.kind!=='canvas'||e.id===focus.episodeId).map(e=>e.projectId))
    const known=new Set(work.screenReleases?.map(r=>r.finalAssetId))
    const finals=projects.filter(p=>ids.has(p.id)&&p.finalVideoAssetId&&!known.has(p.finalVideoAssetId))
    const media:Asset[]=[]
    for(let i=0;i<finals.length;i+=5){
      const files=await Promise.all(finals.slice(i,i+5).map(p=>loadAsset(p.finalVideoAssetId!).catch(()=>undefined)))
      if(request!==ticket)return
      for(const f of files)if(f)media.push(f)
    }
    const [owners,edition]=await Promise.all([knowledgeRPC<WorkSummary[]>({op:'list'}),sourceInfo(work.id)])
    if(request!==ticket)return
    redoProjects.value=projects
    result.value=productionTrace(work,info,focus,projects,owners,edition,media)
  }catch(e){
    if(request===ticket)error.value=e instanceof Error?e.message:'无法核对改稿，请重试。'
  }finally{if(request===ticket)busy.value=false}
}
watch([redoRows,priceImage,priceVideo,budget],()=>{redoPlan.value=undefined},{deep:true})
function cents(value:string){
  return /^\d+(?:\.\d{1,2})?$/.test(String(value).trim())?Math.round(Number(value)*100):undefined
}
function buildRedoPreview(){
  error.value=redoStatus.value=''
  try{
    redoPlan.value=previewProductionRedo(props.work,props.info?.version||0,candidates.value,redoRows.value,
      {image:cents(priceImage.value),video:cents(priceVideo.value)},cents(budget.value)??-1)
  }catch(e){error.value=(e as Error).message}
}
async function executeRedo(){
  const plan=redoPlan.value
  if(!plan||busy.value||!shouldDelegate()||
    !confirm('提交 '+plan.items.length+' 个选中镜头，估算 '+(plan.upperEstimateMinor/100).toFixed(2)+' 元？'))return
  const localKey='mesa-trace-redo:'+JSON.stringify([plan.workId,plan.revision,plan.sourceVersion,plan.items.map(item=>item.id),
    plan.upperEstimateMinor,plan.budgetMinor])
  let batch=localStorage.getItem(localKey)
  if(!batch){batch=crypto.randomUUID();localStorage.setItem(localKey,batch)}
  const request=ticket
  busy.value=true
  error.value=redoStatus.value=''
  try{
    // Verify every selected node before starting the batch. Recheck the
    // revision and saved project again directly before each submission.
    const projects=await listProjects()
    const fresh=new Map(projects.map(project=>[project.id,project]))
    for(const row of plan.items){
      const p=fresh.get(row.projectId),before=redoProjects.value.find(project=>project.id===row.projectId)
      if(!p||!before||p.updatedAt!==before.updatedAt||
        !p.canvas?.nodes.some(node=>node.id===row.nodeId&&(row.kind==='image'?imageNodes:videoNodes).has(node.type)))
        throw Error('选中的画布或节点已更新，请重新核对。')
    }
    const settings=JSON.parse(JSON.stringify(useSettingsStore().config))
    const accepted=await submitReviewedRedo(plan,async()=>{
      if(request!==ticket)throw Error('已离开当前追溯结果，剩余镜头未提交。')
      const [work,info]=await Promise.all([getWork(plan.workId),sourceInfo(plan.workId)])
      return {workId:work.id,revision:work.revision,sourceVersion:info?.version||0}
    },async (item,index)=>{
      const requestKey='trace-redo-'+batch+'-'+index
      const prior:TaskRecord|null=await taskRequest('by-request?key='+encodeURIComponent(requestKey))
      if(prior){
        if(prior.projectId!==item.projectId||prior.operation!=='runner.runCanvasNode')throw Error('任务回执不匹配。')
        return prior
      }
      const current=(await listProjects()).find(p=>p.id===item.projectId)
      if(!current||current.updatedAt!==fresh.get(item.projectId)?.updatedAt||
        !current.canvas?.nodes.some(node=>node.id===item.nodeId&&(item.kind==='image'?imageNodes:videoNodes).has(node.type)))
        throw Error('画布已更新，待核对的镜头未提交。')
      return await taskRequest('submit',{requestKey,projectId:item.projectId,operation:'runner.runCanvasNode',
        args:[item.nodeId],settings,project:JSON.parse(JSON.stringify(current)),clientId:browserClientId,
        label:'复做 · 第 '+item.order+' 集'}) as TaskRecord
    })
    localStorage.removeItem(localKey)
    redoPlan.value=undefined
    redoRows.value=[]
    redoStatus.value='已登记 '+accepted.length+' 个任务，可在后台任务中核对。'
  }catch(e){
    const accepted=(e as Error&{accepted?:TaskRecord[]}).accepted?.length||0
    redoStatus.value=accepted?'已返回 '+accepted+' 个回执。':''
    error.value=(e as Error).message
  }finally{if(request===ticket)busy.value=false}
}
</script>

<template>
  <section class="trace kb-panel kb-stack" v-if="canTrace(focus)" aria-label="已采用的改稿" :aria-busy="busy">
    <div class="kb-row">
      <h4 class="kb-grow">{{scoped?'这里用过哪些资料？':'哪些镜头用过它？'}}</h4>
      <button :disabled="busy" @click="lookup">{{busy?'正在核对…':result?'重新核对':'查看改稿和出图'}}</button>
    </div>
    <small>按生成记录检查图片、视频和成片区间。每个项目最多保留最近 20 条改稿，生成依据另随结果保存。</small>
    <p v-if="error" role="alert" class="kb-warn">{{error}}</p>
    <template v-if="result">
      <strong>成片中匹配 {{result.screens.length}} 个区间</strong>
      <button v-for="c in result.screens.slice(0,showScreens)" :key="c.target" class="cut" @click="emit('go',21,c.target)">
        第 {{c.order}} 集 · {{c.version?'清单 V'+c.version:'当前成片'}} · {{c.label}}{{c.simulated?' · 含模拟生成':''}} ↗
        <small>{{screenClock(c.start)}} – {{screenClock(c.end)}}</small>
        <small v-if="currentMemory">{{[...new Set(c.inputs.map(i=>'引用 V'+i.memoryVersion+(i.memoryVersion!==currentMemory?.version?'（旧版本，待复核）':'')))].join('、')}}</small>
      </button>
      <button v-if="result.screens.length>showScreens" @click="showScreens+=8">更多区间</button>
      <small class="kb-warn" v-if="result.unknownScreens">另有 {{result.unknownScreens}} 处成片依据无法核实。</small>
      <p v-if="!result.linked" role="status">尚未关联项目，当前使用情况未知。请先在「分集与画布」核对关联。</p>
      <template v-else>
        <template v-if="currentMemory">
          <p>当前 V{{currentMemory.version}} · {{currentMemory.status==='confirmed'?'已确认':currentMemory.status==='draft'?'草稿':'已停用'}} · {{currentMemory.text}}</p>
          <details>
            <summary>剧本或分镜原文提及 · {{result.mentions.length}} 处</summary>
            <small>只查已确认过的设定原句。提及不能证明用了哪一版，也不能证明出图。</small>
            <div class="kb-scroll kb-stack">
              <button v-for="(hit,i) in result.mentions" :key="i" @click="emit('go',1,hit.episodeId)">
                第 {{hit.order}} 集 · {{hit.index!=null?'第 '+(hit.index+1)+' 镜':'剧本'}} · {{hit.phrase}}
              </button>
            </div>
          </details>
        </template>
        <strong>视频匹配 {{result.videos.length}} 条 · 其中模拟 {{result.videos.filter(v=>v.record.simulated).length}} 条</strong>
        <article v-for="v in result.videos.slice(0,showVideos)" :key="v.record.assetId" class="kb-stack">
          <div class="kb-row">
            <strong class="kb-grow">第 {{v.order}} 集 · {{v.shot!=null?'第 '+(v.shot+1)+' 镜 · ':''}}{{v.record.model}} · {{v.adopted?'当前采用':'未在原节点采用'}}</strong>
            <button v-if="v.record.nodeId" :disabled="busy" @click="openNode(v.episodeId,v.record.nodeId)">定位画布节点 ↗</button>
          </div>
          <small>{{v.record.simulated?'模拟生成':'已生成'}} · 请求 {{v.record.runId}} · 结果 {{v.record.versionId}}</small>
          <p v-for="(m,i) in v.inputs.filter(x=>x.memoryVersion)" :key="i" :class="{'kb-warn':currentMemory&&m.memoryVersion!==currentMemory.version}">
            {{m.assetId===v.record.assetId?'直接改稿':'经参考素材'}} · 引用 V{{m.memoryVersion}} · {{m.text}}{{currentMemory&&m.memoryVersion!==currentMemory.version?'（旧版本，待复核）':''}}
          </p>
          <details><summary>查看视频依据</summary>
            <small>素材 {{v.record.assetId}} · 提示词版本 {{v.record.promptVersionId||'未知'}} · 参考素材 {{v.record.referenceIds.join(' → ')||'无记录'}}</small>
            <p v-for="(x,i) in v.inputs" :key="i">{{x.title}} · {{x.key}} · {{x.nodeId}}</p>
          </details>
        </article>
        <button v-if="result.videos.length>showVideos" @click="showVideos+=8">更多视频</button>
        <small class="kb-warn" v-if="result.unknownVideos">{{result.unknownVideos}} 条视频的部分依据无法核实。</small>
        <strong>实际生成 {{actual.length}} 张 · 当前采用 {{actual.filter(o=>o.adopted).length}} 张 · 模拟 {{result.outputs.length-actual.length}} 张</strong>
        <small>核对当时提交的提示词版本和已保存的结果。画面是否符合设定需人工确认。</small>
        <small class="kb-warn" v-if="result.unknownOutputs">另有 {{result.unknownOutputs}} 个结果缺少完整的改稿依据，关联未知。</small>
        <div :key="'images'+outputPage" class="kb-stack">
          <article v-for="o in images" :key="o.assetId" class="kb-stack">
            <div class="kb-row">
              <strong class="kb-grow">第 {{o.order}} 集 · {{o.projectName}} · {{o.simulated?'模拟结果':'已生成'}} · {{o.cleaned?'已清理':o.adopted?'当前采用':'未在原节点采用'}}</strong>
              <button @click="emit('go',1,o.episodeId)">查看分集</button>
              <button :disabled="busy" @click="openNode(o.episodeId,o.nodeId)">定位画布节点 ↗</button>
            </div>
            <small>{{new Date(o.createdAt).toLocaleString()}} · {{o.model}} · {{o.nodeLabel?'当前节点名 '+o.nodeLabel:o.shotId?'分镜 '+o.shotId:'节点 '+o.nodeId}}</small>
            <p v-for="(m,i) in o.memories" :key="i" :class="{'kb-warn':currentMemory&&m.version!==currentMemory.version}">
              引用 V{{m.version}} · {{m.text}}{{currentMemory&&m.version!==currentMemory.version?'（旧版本，待复核）':''}}
            </p>
            <details>
              <summary>查看生成依据</summary>
              <div class="kb-scroll kb-stack">
                <small>作品修订 {{o.input.revision}} · {{o.input.memoryBranch||'默认创作线'}} · {{o.input.viewerId?'角色 '+o.input.viewerId:'观众视角'}}</small>
                <small>提示词版本 {{o.input.promptVersionId}} · 节点 {{o.nodeId}}</small>
                <small>生成请求 {{o.runId}} · 结果版本 {{o.versionId}} · 图片 {{o.assetId}}</small>
                <small>种子 {{o.seed??'未记录'}} · 参考图顺序 {{o.referenceIds.join(' → ')||'无记录'}}</small>
                <small>改稿时引用 {{o.input.used.join('、')}}</small>
                <small>未发送的候选 {{o.input.excluded.join('、')||'无'}}</small>
              </div>
            </details>
          </article>
        </div>
        <div class="kb-row" v-if="result.outputs.length>size">
          <button :disabled="!outputPage" @click="outputPage--">上一组图片</button>
          <small>{{outputPage+1}} / {{Math.ceil(result.outputs.length/size)}}</small>
          <button :disabled="(outputPage+1)*size>=result.outputs.length" @click="outputPage++">下一组图片</button>
        </div>
        <details v-if="candidates.length">
          <summary>复做选中镜头 · {{candidates.length}} 个历史结果</summary>
          <div class="kb-stack">
            <label v-for="row in candidates" :key="row.id">
              <input v-model="redoRows" :value="row.id" type="checkbox" :disabled="busy">
              第 {{row.order}} 集 · {{row.kind==='image'?'图片':'视频'}} · {{row.model}} · {{row.version}}
            </label>
            <div class="kb-row">
              <label>图片单次估算（元） <input v-model="priceImage" inputmode="decimal"></label>
              <label>视频单次估算（元） <input v-model="priceVideo" inputmode="decimal"></label>
              <label>本次预算（元） <input v-model="budget" inputmode="decimal"></label>
            </div>
            <button :disabled="busy||!redoRows.length" @click="buildRedoPreview">核对镜头和预算</button>
            <p v-if="redoPlan">选中 {{redoPlan.items.length}} 镜 · 估算 {{(redoPlan.upperEstimateMinor/100).toFixed(2)}} 元</p>
            <button v-if="redoPlan&&shouldDelegate()" :disabled="busy" @click="executeRedo">提交选中镜头</button>
            <small v-else-if="redoPlan">此工作台未启用后台执行器，可定位画布逐镜复做。</small>
            <p v-if="redoStatus" role="status">{{redoStatus}}</p>
          </div>
        </details>
        <strong>已采用的改稿</strong>
        <p role="status">关联 {{result.linked}} 个项目 · 核实 {{result.checked}} 条记录 · 匹配 {{result.entries.length}} 条</p>
        <small v-if="result.missing||result.withoutLog||result.unknown" class="kb-warn">
          {{result.missing}} 个项目无法核实，{{result.withoutLog}} 个没有记录，{{result.unknown}} 条快照无法核实。这部分使用情况未知。
        </small>
        <p v-if="!result.entries.length" class="kb-note">现存快照里没有匹配记录。更早的改稿或缺失的记录无法判断。</p>
        <div :key="page" class="kb-stack">
          <article v-for="(entry,i) in rows" :key="i" class="kb-stack">
            <div class="kb-row">
              <strong class="kb-grow">第 {{entry.episodeOrder}} 集 · {{entry.projectName}} · {{entry.nodeName}}</strong>
              <button @click="emit('go',1,entry.episodeId)">查看分集</button>
              <button :disabled="busy" @click="openNode(entry.episodeId,entry.nodeId)">定位画布节点 ↗</button>
            </div>
            <small>{{new Date(entry.createdAt).toLocaleString()}} · {{entry.viewer}}</small>
            <small>作品修订 {{entry.revision}}（当前 {{work.revision}}） · {{entry.sourceVersion?'原著 V'+entry.sourceVersion:'未记录原著版本'}}（当前{{info?' V'+info.version:'无原著'}}）</small>
            <details>
              <summary>当时的引用 · {{entry.citations.length}} 项{{scoped?'':'匹配'}}</summary>
              <div class="kb-scroll kb-stack">
                <small>{{entry.position}}</small>
                <small>节点编号 {{entry.nodeId}} · 项目编号 {{entry.projectId}}</small>
                <small v-if="entry.viewerId">视角角色编号 {{entry.viewerId}}</small>
                <div v-for="(row,j) in entry.citations" :key="j" class="citation">
                  <strong>{{row.title}}{{row.version?' · V'+row.version:''}}</strong>
                  <small>{{row.why}}</small>
                  <p class="kb-prose">{{row.text}}</p>
                  <template v-if="row.current">
                    <small :class="{'kb-warn':!row.same||row.current.version!==row.version}">
                      当前{{row.current.version?' V'+row.current.version:''}} · {{row.same?'引用文字相同':'引用文字与当前资料不同'}}
                    </small>
                    <p v-if="!row.same" class="kb-prose">{{row.current.title?row.current.title+' · ':''}}{{row.current.text}}</p>
                  </template>
                  <small v-else>仅有当时的快照，无法直接比较当前内容。</small>
                </div>
              </div>
            </details>
          </article>
        </div>
        <div class="kb-row" v-if="result.entries.length>size">
          <button :disabled="!page" @click="page--">上一页</button>
          <small>{{page+1}} / {{Math.ceil(result.entries.length/size)}}</small>
          <button :disabled="(page+1)*size>=result.entries.length" @click="page++">下一页</button>
        </div>
      </template>
    </template>
  </section>
</template>

<style scoped>
.trace,.trace article,.trace details,.trace .citation{min-width:0;overflow-wrap:anywhere}
.trace article{padding-top:12px;border-top:1px solid var(--kb-line);gap:6px}
.trace summary{cursor:pointer;color:var(--kb-accent)}
.trace .cut{display:grid;gap:3px;text-align:left;white-space:normal;overflow-wrap:anywhere;min-width:0}
.trace .kb-scroll{max-height:300px;margin-top:9px}
.trace .citation{display:grid;gap:5px;padding:10px;border-radius:8px;background:#15191f}
</style>
