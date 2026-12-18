<script setup lang="ts">
import {computed,onBeforeUnmount,ref,watch} from 'vue'
import type {Work,SourceInfo,SourceRef} from '@/services/knowledge/types'
import {useProjectStore} from '@/stores'
import {rollup,type overview,type OverviewRow} from '@/services/knowledge/overview'
import {getWork,sourceInfo} from '@/services/knowledge/api'
import {copy} from '@/services/knowledge/state'
import {seedEpisode} from '@/services/knowledge/seedEpisode'
import StoryWindow from './StoryWindow.vue'
import BookLandscape from './BookLandscape.vue'
import KnowledgeDialog from './KnowledgeDialog.vue'
import HomeIcon from '@/components/common/HomeIcon.vue'
const props=defineProps<{work:Work;info:SourceInfo|null;report:ReturnType<typeof overview>;persist:(w:Work)=>Promise<Work>;loading:boolean}>()
const emit=defineEmits<{go:[tab:number,id?:string];refresh:[];busy:[v:boolean];source:[s:SourceRef];graph:[key:string];find:[];discuss:[key:string]}>()
const store=useProjectStore()
const season=ref(''),todo=ref(false),limit=ref(25),filter=ref('')
const busy=ref(false),message=ref(''),error=ref(''),batch=ref(false),selected=ref<string[]>([])
const seasons=computed(()=>[...new Set(props.report.rows.map(r=>r.ep.plan?.season).filter((s):s is string=>!!s))])
const rows=computed(()=>props.report.rows.filter(r=>!season.value||r.ep.plan?.season===season.value))
const totals=computed(()=>rollup(rows.value))
const pending=computed(()=>rows.value.filter(r=>r.next))
const focus=computed(()=>pending.value.find(r=>r.ep.projectId===store.current?.id)||pending.value[0])
const filtered=computed(()=>(todo.value?pending.value:rows.value).filter(r=>
  ('第'+r.ep.order+'集 '+r.ep.title+' '+(r.next?.text||'')).includes(filter.value.trim())))
const next=computed(()=>{
  const r=props.report
  if(!r.review.full&&r.review.total)return {title:'核对 '+(r.review.total-r.review.done)+' 项资料',hint:'先确认人物和地点，再检查事件与关系。',tab:2}
  const row=focus.value
  if(row?.next)return {title:'第 '+row.ep.order+' 集 · '+row.ep.title,hint:row.next.text,tab:row.next.tab,id:row.ep.id}
  if(!rows.value.length&&r.planning.total&&props.info)return {title:'安排第一集',hint:'已有 '+r.planning.total+' 个公开事件，可以先试排已核对的章节。',tab:6}
  if(!r.analysis.full&&props.info)return {title:r.analysis.done?'继续分析原著':'从第一章开始',hint:'先用一章检查分析效果。你可以选择范围和本轮预算。',tab:0}
  if(!rows.value.length)return !props.info&&!r.review.total?{title:'从一个想法开始',hint:'写下一个场景或角色，和 AI 一起构思。改编小说可去「阅读与分析」导入 TXT。',tab:17}:
    {title:'创建第一集',hint:'选定章节和事件，写下本集梗概。',tab:1}
  return {title:'检查整季交付',hint:'复核跨集连续性，核对成片和导出清单。',tab:10}
})
const metrics=computed(()=>[
  {label:'原著分析',hint:'正文章节',value:props.report.analysis,tab:0},
  {label:'剧情核对',hint:'有效资料',value:props.report.review,tab:2},
  {label:'分集规划',hint:'已安排事件 / 已知公开事件',value:props.report.planning,tab:6},
  {label:'资产准备',hint:'参考齐备的集数',value:totals.value.materials,tab:11},
  {label:'成片制作',hint:'已有成片的集数',value:totals.value.finals,tab:10}
])
function go(tab:number,id?:string){if(!busy.value)emit('go',tab,id)}
const playable=computed(()=>rows.value.filter(r=>r.cut?.finalId))
const index=ref(-1),video=ref(''),player=ref<HTMLVideoElement>(),problem=ref('')
let ticket=0
function release(){ticket++;if(video.value)URL.revokeObjectURL(video.value);video.value=''}
function close(){index.value=-1;release()}
onBeforeUnmount(release)
async function play(i:number){
  const item=playable.value[i]
  if(!item?.cut?.finalId)return
  release()
  const epoch=ticket
  index.value=i;problem.value=''
  try{
    const {previewMedia}=await import('@/services/knowledge/deliveryMedia')
    const media=await previewMedia(props.work,item.cut,{id:item.cut.finalId,label:'成片',kind:'video'},false)
    if(epoch===ticket)video.value=URL.createObjectURL(media)
  }catch(e:any){if(epoch===ticket)problem.value=e.message}
}
watch([todo,filter,season],()=>limit.value=25)
watch(season,()=>{close();selected.value=[]})
const eligible=computed(()=>rows.value.filter(x=>!x.ep.projectId&&!x.invalid&&!x.changed))
async function createBatch(){
  const list=eligible.value.filter(x=>selected.value.includes(x.ep.id))
  if(busy.value||!list.length)return
  if(!confirm('为所选 '+list.length+' 集分别新建画布并填入梗概？将逐集保存，已有项目不变，不调用生成模型。'))return
  busy.value=true;emit('busy',true);error.value='';message.value=''
  let count=0,title=''
  try{
    if(store.dirty)await store.save()
    let current=props.work
    for(const row of list){
      const [w,s]=await Promise.all([getWork(current.id),sourceInfo(current.id)])
      if(w.revision!==current.revision||s?.version!==props.info?.version)throw Error('作品或原著已更新，请刷新后继续。')
      const e=w.episodes.find(x=>x.id===row.ep.id)
      if(!e||e.projectId)throw Error('分集关联已变化，请刷新后继续。')
      title=w.title+' · '+e.title
      const p=await store.createNamed(title)
      e.projectId=p.id
      await seedEpisode(store,w,e)
      current=await props.persist(copy(w))
      count++;title=''
      selected.value=selected.value.filter(id=>id!==e.id)
      message.value='已创建 '+count+' / '+list.length+' 集'
    }
    batch.value=false
  }catch(e:any){error.value=e.message+(title?' 请检查独立项目「'+title+'」，如已建好可在分集页手动关联。':'')}
  finally{busy.value=false;emit('busy',false);emit('refresh')}
}
function label(r:OverviewRow){return r.changed?'待复查':r.needs?r.missing.length?'缺 '+r.missing.length:'齐备':'待整理'}
</script>
<template>
  <section class="overview kb-stack">
    <div class="spot">
      <BookLandscape class="panorama"/>
      <div class="folio">
        <small>{{info?'小说改编':'原创作品'}} <span> / </span> {{work.episodes.length}} 集 <span> / </span> 已核对 {{report.review.done}} 项</small>
        <h2>{{work.title}}</h2>
        <div class="advance">
          <button class="kb-primary" :disabled="busy||loading" @click="go(next.tab,next.id)">继续制作 →</button>
          <div>
            <strong>{{loading?'正在核对本机记录…':next.title}}</strong>
            <p v-if="!loading">{{next.hint}}</p>
          </div>
        </div>
      </div>
    </div>
    <StoryWindow :work="work" :info="info" :busy="busy" @go="go" @source="emit('source',$event)"
      @find="emit('find')" @graph="emit('graph',$event)" @discuss="emit('discuss',$event)"/>
    <div class="kb-row section-top">
      <h3 class="kb-grow">制作进度</h3>
      <select v-if="seasons.length" aria-label="总览选择季" v-model="season" :disabled="busy"><option value="">全部季</option><option v-for="s in seasons" :key="s">{{s}}</option></select>
      <button class="kb-flat" :disabled="loading||busy" @click="emit('refresh')"><HomeIcon name="remake" :size="16"/> 刷新进度</button>
    </div>
    <div class="progress-grid">
      <button v-for="m in metrics" :key="m.tab" @click="go(m.tab)" :disabled="busy">
        <span>{{m.label}}</span><strong>{{m.value.label}}</strong>
        <progress :aria-label="m.label" :max="m.value.total||1" :value="m.value.done"/>
        <small>{{m.value.done.toLocaleString()}} / {{m.value.total.toLocaleString()}} {{m.hint}}</small>
      </button>
    </div>
    <details class="legend"><summary>进度如何计算</summary><small>前三项按全书统计，后两项按所选季统计。资产仅统计已识别需求都有可用定稿的集数。成片和交接按本机保存记录核对。</small></details>
    <section v-if="rows.length" class="kb-panel kb-stack">
      <div class="kb-row">
        <h3 class="kb-grow">逐集进度 <small>{{rows.length}} 集 · 已交接 {{totals.handoffs.done}} 集</small></h3>
        <button v-if="eligible.length" @click="batch=!batch" :aria-pressed="batch" :disabled="busy">批量建画布</button>
        <button @click="todo=!todo" :aria-pressed="todo">{{todo?'查看全部':'查看待办'}} · {{pending.length}}</button>
        <button :disabled="!playable.length||busy" @click="play(0)">整季预览 · {{playable.length}}</button>
      </div>
      <div v-if="batch" class="kb-note kb-stack">
        <div class="kb-row"><strong>仅创建未关联且无需复核的分集</strong><button :disabled="busy" @click="selected=eligible.map(x=>x.ep.id)">全选可建集</button><button :disabled="busy" @click="selected=[]">全不选</button></div>
        <div class="kb-scroll batch"><label v-for="r in eligible" :key="r.ep.id" class="kb-inline"><input type="checkbox" :disabled="busy" v-model="selected" :value="r.ep.id">第 {{r.ep.order}} 集 · {{r.ep.title}}</label></div>
        <button :disabled="!selected.length||busy" @click="createBatch">创建 {{selected.length}} 个画布并填入梗概</button>
      </div>
      <p role="status" v-if="message">{{message}}</p><p role="alert" class="kb-warn" v-if="error">{{error}}</p>
        <input type="search" v-model="filter" placeholder="搜集数、集名或待办" aria-label="筛选分集进度">
        <div class="line head"><span>集数与下一步</span><span>剧本</span><span>资产</span><span>分镜</span><span>视频</span><span>审核交接</span></div>
        <article class="line" v-for="r in filtered.slice(0,limit)" :key="r.ep.id">
          <button class="identity" @click="go(r.next?.tab??1,r.ep.id)"><strong>{{r.ep.order}} · {{r.ep.title}}</strong><small>{{r.next?.text||'已交接'}}</small></button>
          <button @click="go(1,r.ep.id)" :class="{ok:r.cut?.script&&r.cut.approved}"><i>剧本</i>{{!r.cut?.script?'待写':r.cut.approved?'已确认':'草稿'}}</button>
          <button @click="go(11,r.ep.id)" :class="{ok:r.ready,warn:r.missing.length}"><i>资产</i>{{label(r)}}</button>
          <span><i>分镜</i>{{r.shots}} 镜</span>
          <span :class="{ok:r.cut?.finalId}"><i>视频</i>{{r.cut?.finalId?'已成片':r.cut?.finalMissing?'文件缺失':r.shots?r.videos+'/'+r.shots:'待制作'}}</span>
          <button @click="go(10,r.ep.id)" :class="{ok:r.checked}"><i>审核交接</i>{{r.checked?'已交接':work.delivery?.records[r.ep.id]?'待复查':'待审核'}}</button>
        </article>
        <p v-if="!filtered.length">当前筛选没有相应分集。</p>
        <button v-if="filtered.length>limit" @click="limit+=25">显示更多分集</button>
    </section>
    <KnowledgeDialog v-if="index>=0" title="整季预览" @close="close">
      <h4>{{playable[index]?.ep.title}} · {{index+1}} / {{playable.length}}</h4>
      <small>按集序播放已有成片，跳过 {{rows.length-playable.length}} 集未找到成片的分集。</small>
      <video v-if="video" ref="player" :src="video" controls autoplay playsinline @ended="play(index+1)" @error="problem='文件无法播放，请检查成片格式。'"/>
      <p v-if="problem" class="kb-warn">{{problem}}</p>
      <div class="kb-row"><button :disabled="!index" @click="play(index-1)">上一集</button><button :disabled="index+1===playable.length" @click="play(index+1)">下一集</button></div>
    </KnowledgeDialog>
  </section>
</template>
<style scoped>
.overview select{width:auto}
.spot{position:relative;overflow:hidden;isolation:isolate;border-radius:18px;background:linear-gradient(103deg,#193237 0%,#1c3a40 47%,#285459);border:1px solid #83dac837}
.spot .panorama{position:absolute;bottom:0;right:0;height:100%;max-width:58%;z-index:-1;pointer-events:none}
.folio{padding:23px 30px 26px;width:65%}
.folio small{color:#afcfca;letter-spacing:.045em}
.folio small span{padding-inline:7px;color:#73928e}
.folio h2{font:600 clamp(28px,3.3vw,48px)/1.32 "Noto Serif CJK SC","Songti SC",serif;letter-spacing:.05em;margin:6px 0 19px;color:#fff9e9}
.advance{display:flex;align-items:center;gap:17px}
.advance strong{font-size:15px;overflow-wrap:anywhere}
.advance button{padding:10px 20px;flex:none}
.advance p{color:#bed2d0;font-size:13px;line-height:1.55;margin-top:3px}
.ok{color:var(--kb-accent)}
.section-top{margin:2px 0 -10px}
.progress-grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:0;background:#1c222d;border:1px solid var(--kb-line);border-radius:14px;padding:9px}
.progress-grid button{display:grid;text-align:left;align-content:start;grid-template-columns:1fr auto;align-items:baseline;gap:7px;background:none;border:0;padding:12px 14px}
.progress-grid strong{font-size:14px;font-variant-numeric:tabular-nums;font-weight:500;color:var(--kb-accent)}
.progress-grid progress{appearance:none;grid-column:1/-1;width:100%;border:none;border-radius:6px;height:5px;background:#ffffff12;overflow:hidden;accent-color:var(--kb-accent)}
progress::-webkit-progress-bar{background:transparent}
progress::-webkit-progress-value{background:var(--kb-accent);border-radius:6px}
.progress-grid small{grid-column:1/-1;font-size:12px}
.legend{margin-top:-7px;color:var(--kb-muted);font-size:12px}
.legend summary{width:fit-content}
.legend small{display:block;padding:5px 0}
.overview .line{display:grid;grid-template-columns:minmax(160px,2.7fr) repeat(5,minmax(0,1fr));gap:8px;align-items:center;text-align:center}
.line button{text-align:center;padding:6px 2px;font-size:13px;background:transparent;border-color:transparent}
.line .identity{text-align:left;display:grid;gap:4px;font-size:14px}
.head{font-size:13px;color:var(--kb-muted);border-bottom:1px solid var(--kb-line);padding-bottom:10px}
.line span{font-size:13px;overflow-wrap:anywhere}
.line i{display:none}
.warn{color:#ffc399}
.overview article{padding:0 0 10px}
.batch{max-height:200px;display:grid;gap:6px}
video{width:100%;max-height:60vh}
@media(max-width:1190px){.progress-grid button{padding:10px 7px;font-size:13px}.folio{width:68%;padding:21px}.advance{gap:12px}}
@media(max-width:920px){.progress-grid{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media(max-width:760px){.folio{width:100%;padding:18px}.spot .panorama{height:auto;bottom:auto;top:0;width:68%;max-width:365px;mask-image:linear-gradient(180deg,#000 55%,transparent)}.folio h2{font-size:30px;max-width:66%;margin-bottom:23px}.advance{background:linear-gradient(90deg,#193237bd,#19323799);border-radius:10px;padding:8px}.advance button{font-size:13px;padding:8px 10px}.advance p{font-size:12px}.advance strong{font-size:14px}}
@media(max-width:800px){
  .overview .head{display:none}
  .overview .line:not(.head){grid-template-columns:repeat(3,minmax(0,1fr))}
  .line .identity{grid-column:1/-1}
  .line i{display:block;color:var(--kb-muted);font-style:normal;font-size:12px}
}
@media(max-width:580px){.progress-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.progress-grid button{padding:10px}.folio{padding:16px 12px 10px}.folio small{font-size:12px}.folio small span{padding-inline:2px}}
</style>
