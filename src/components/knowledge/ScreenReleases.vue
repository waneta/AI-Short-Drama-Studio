<script setup lang="ts">
import {computed,nextTick,onBeforeUnmount,ref,shallowRef,watch} from 'vue'
import {useRouter} from 'vue-router'
import type {Work,SourceInfo,SourceRef} from '@/services/knowledge/types'
import {screenAt,screenClock,validateScreenReleases,type ScreenRelease} from '@/services/knowledge/screenReleases'
import {appendProductionSupplement,latestSupplements,supplementKinds,traceCoverage,type ProductionSupplement}
  from '@/services/knowledge/productionReview'
import {previewScreenRelease,readScreenVideo,openScreenNode} from '@/services/knowledge/screenBrowser'

const props=defineProps<{work:Work;info:SourceInfo|null;initialId?:string;persist:(work:Work)=>Promise<Work>}>()
const emit=defineEmits<{busy:[value:boolean];source:[ref:SourceRef];go:[tab:number,id?:string]}>()
const router=useRouter()
const epId=ref(''),selected=ref(''),time=ref(0),busy=ref(false),reading=ref(false),error=ref('')
const preview=shallowRef<ScreenRelease>()
const versions=computed(()=>props.work.screenReleases||[])
const episodes=computed(()=>{
  const rows=props.work.episodes.filter(e=>e.projectId).map(({id,order,title})=>({id,order,title,history:false}))
  for(const r of versions.value)if(!rows.some(e=>e.id===r.episodeId))
    rows.push({id:r.episodeId,order:r.order,title:r.title,history:true})
  return rows.sort((a,b)=>a.order-b.order)
})
const ep=computed(()=>props.work.episodes.find(e=>e.id===epId.value&&e.projectId))
const history=computed(()=>versions.value.filter(v=>v.episodeId===epId.value).reverse())
const view=computed(()=>selected.value?history.value.find(r=>r.id===selected.value):preview.value)
const attached=computed(()=>!!ep.value&&(!view.value||view.value.projectId===ep.value.projectId))
const clip=computed(()=>view.value&&screenAt(view.value,time.value))
const rail=ref<HTMLElement>(),player=ref<HTMLVideoElement>(),url=ref('')
const linked=computed(()=>clip.value?.inputs.filter(x=>x.source||x.memoryVersion)||[])
const nowNode=computed(()=>clip.value?.records.find(x=>x.assetId===clip.value?.assetId)?.nodeId)
const missed=computed(()=>view.value?.clips.filter(c=>!c.runId||c.unknown||c.truncated).length||0)
const simulated=computed(()=>view.value?.clips.some(c=>c.records.some(r=>r.simulated)))
const supplement=ref<{kind:ProductionSupplement['kind'];source:string;note:string;duration:string;receipt:string;fileSha256:string}>()
const additions=computed(()=>selected.value&&clip.value?latestSupplements(props.work,selected.value,clip.value.id):[])
const coverage=computed(()=>view.value&&traceCoverage(view.value))
const withdrawal=ref<{row:ProductionSupplement;reason:string}>()
watch([selected,()=>clip.value?.id],()=>{supplement.value=undefined;withdrawal.value=undefined})
let ticket=0
function clear(){
  ticket++
  if(url.value)URL.revokeObjectURL(url.value)
  url.value='';time.value=0;error.value='';reading.value=false
}
onBeforeUnmount(clear)
function seek(seconds:number,manual=true){
  const r=view.value
  if(!r||!Number.isFinite(seconds))return
  time.value=Math.max(0,Math.min(r.duration-.000001,seconds))
  if(manual&&player.value&&player.value.readyState)player.value.currentTime=time.value
}
function selectSaved(r:ScreenRelease,seconds=0){
  clear()
  epId.value=r.episodeId;selected.value=r.id
  seek(seconds)
}
watch(()=>clip.value?.id,()=>void nextTick(()=>{
  const box=rail.value,item=box?.querySelector<HTMLElement>('[aria-pressed=true]')
  if(box&&item){
    const row=item.getBoundingClientRect(),area=box.getBoundingClientRect()
    if(row.left<area.left||row.right>area.right)box.scrollLeft+=row.left-area.left-box.clientWidth/2+row.width/2
  }
}))
async function readCurrent(seconds=0){
  clear()
  selected.value='';preview.value=undefined
  const episode=ep.value,request=ticket
  if(!episode)return
  reading.value=true
  try{
    const r=await previewScreenRelease(props.work,episode)
    if(request!==ticket)return
    const known=history.value.find(h=>h.finalAssetId===r.finalAssetId)
    if(known)selectSaved(known,seconds)
    else{preview.value=r;seek(seconds)}
  }catch(e){if(request===ticket)error.value=(e as Error).message}
  finally{if(request===ticket)reading.value=false}
}
function change(id:string){
  epId.value=id
  preview.value=undefined
  if(history.value.length)selectSaved(history.value[0])
  else void readCurrent()
}
watch(()=>[props.work.id,props.work.revision,props.initialId],()=>{
  clear()
  preview.value=undefined
  const [id,seconds]=(props.initialId||'').split('@')
  const target=versions.value.find(r=>r.id===id)
  if(target)selectSaved(target,Number(seconds||0))
  else if(id.startsWith('current:')&&episodes.value.some(e=>e.id===id.slice(8))){
    epId.value=id.slice(8);void readCurrent(Number(seconds||0))
  }
  else change(episodes.value.find(e=>e.id===id)?.id||episodes.value[0]?.id||'')
},{immediate:true})
async function run(fn:()=>Promise<void>){
  if(busy.value)return
  busy.value=true;emit('busy',true);error.value=''
  try{await fn()}catch(e){error.value=(e as Error).message}
  finally{busy.value=false;emit('busy',false)}
}
function lock(){
  const r=preview.value,episode=ep.value
  if(!r||!episode||selected.value||!confirm('将第 '+r.order+' 集的 '+r.clips.length+' 个片段锁定为本地发布清单 V'+r.version+'？记录只可追加，不会对外发布，也不会复制媒体文件。'))return
  void run(async()=>{
    await previewScreenRelease(props.work,episode,r)
    const next={...props.work,screenReleases:[...versions.value,r]}
    validateScreenReleases(props.work,next)
    const saved=await props.persist(next)
    await nextTick()
    selectSaved(saved.screenReleases!.find(x=>x.id===r.id)!)
  })
}
function startSupplement(){
  supplement.value={kind:'legacyPrompt',source:'',note:'',duration:'',receipt:'',fileSha256:''}
}
function saveSupplement(){
  const draft=supplement.value,target=clip.value
  if(!draft||!target||!selected.value)return
  const {kind,source,note,duration,receipt,fileSha256}=draft
  const row:ProductionSupplement={id:crypto.randomUUID(),version:1,at:Date.now(),status:'recorded',
    releaseId:selected.value,clipId:target.id,assetId:target.assetId,kind,source:source.trim(),note:note.trim(),reason:'',
    ...(fileSha256.trim()?{fileSha256:fileSha256.trim()}:{}),
    ...(kind==='instructionTime'?{duration:Number(duration)}:{}),...(kind==='receipt'?{receipt:receipt.trim()}:{}),
  }
  void run(async()=>{
    await props.persist(appendProductionSupplement(props.work,row))
    await nextTick()
    const release=props.work.screenReleases?.find(x=>x.id===row.releaseId)
    if(release)selectSaved(release,target.start)
    supplement.value=undefined
  })
}
function withdrawSupplement(){
  const item=withdrawal.value,target=clip.value
  if(!item||!target)return
  const row:ProductionSupplement={...item.row,at:Date.now(),version:item.row.version+1,status:'withdrawn',reason:item.reason.trim()}
  void run(async()=>{
    await props.persist(appendProductionSupplement(props.work,row))
    await nextTick()
    const release=props.work.screenReleases?.find(x=>x.id===row.releaseId)
    if(release)selectSaved(release,target.start)
    withdrawal.value=undefined
  })
}
function watchVideo(){
  const r=view.value
  if(!r)return
  if(url.value){
    URL.revokeObjectURL(url.value);url.value=''
    return
  }
  void run(async()=>{const request=ticket;const file=await readScreenVideo(props.work,r);if(ticket===request)url.value=URL.createObjectURL(file)})
}
function jump(id=nowNode.value){
  const r=view.value
  if(r&&id)void run(()=>openScreenNode(router,props.work,r.episodeId,r.projectId,id))
}
</script>
<template>
  <section class="screen-releases kb-stack">
    <header class="kb-row">
      <div class="kb-grow"><h2>成片追溯</h2><small>从时间码回看这一镜的生成任务、参考素材与原著依据。</small></div>
      <button @click="emit('go',1,epId)" :disabled="busy" class="kb-flat">分集与画布 ↗</button>
    </header>
    <section v-if="!episodes.length" class="kb-panel empty">
      <h3>先把一集故事带到画布</h3>
      <p>在画布里生成镜头并合成视频，回来就能逐镜核对。锁定清单会保留当时的版本和剪辑位置。</p>
      <button class="kb-primary" @click="emit('go',1)">去关联画布 →</button>
    </section>
    <template v-else>
      <div class="kb-row choices">
        <select aria-label="追溯分集" :value="epId" @change="change(($event.target as HTMLSelectElement).value)" :disabled="busy">
          <option v-for="e in episodes" :value="e.id" :key="e.id">第 {{e.order}} 集 · {{e.title}} {{e.history?'（留档）':''}}</option>
        </select>
        <button v-if="ep" :disabled="busy||reading" :aria-pressed="!selected" @click="readCurrent()">读取当前成片</button>
        <button v-for="r in history" :key="r.id" :disabled="busy" :aria-pressed="selected===r.id" @click="selectSaved(r)">清单 V{{r.version}}</button>
      </div>
      <p v-if="error" class="kb-warn" role="alert">{{error}}</p>
      <p v-if="reading" role="status">正在读取合成记录…</p>
      <template v-if="view">
        <div class="slate kb-stack">
          <div class="kb-row">
            <div class="kb-grow">
              <small>{{selected?'已锁定 · 本地发布清单 V'+view.version:'当前成片 · 待核对'}} · {{view.format.toUpperCase()}} · {{view.clips.length}} 个片段</small>
              <h3>第 {{view.order}} 集 · {{view.title}}</h3>
            </div>
            <button v-if="attached" :disabled="busy" class="kb-flat" @click="watchVideo">{{url?'收起视频':'查看成片'}}</button>
            <button class="kb-primary" v-if="!selected" :disabled="busy" @click="lock">锁定发布清单</button>
            <button v-else class="kb-primary" :disabled="busy" @click="emit('go',24,view.id)">发布复盘 ↗</button>
          </div>
          <video controls v-if="url" ref="player" playsinline :src="url" @loadedmetadata="seek(time)" @timeupdate="seek(($event.target as HTMLVideoElement).currentTime,false)"/>
          <div class="scrubber">
            <output>{{screenClock(time)}}</output>
            <input aria-label="成片时间码" type="range" min="0" :max="view.duration" step="0.001" :value="time" @input="seek(+($event.target as HTMLInputElement).value)">
            <span>{{screenClock(view.duration)}}</span>
          </div>
          <nav ref="rail" class="strip" aria-label="成片剪辑区间">
            <button v-for="c in view.clips" :key="c.id" :aria-pressed="c.id===clip?.id" @click="seek(c.start)"
              :style="{flexGrow:c.end-c.start,flexBasis:Math.min(245,114+(c.end-c.start)*6)+'px'}">
              <small>{{screenClock(c.start)}} · {{c.kind==='video'?'视频':'图片'}}</small>
              <b>{{c.shotIndex!=null?'第 '+(c.shotIndex+1)+' 镜 · ':''}}{{c.label}}</b>
            </button>
          </nav>
          <small>拖动时间码或点选片段。{{view.measured?'按转码片段实测时长定位':'按合成指令定位'}}，精确帧请对照视频。<span v-if="simulated" class="kb-warn">含模拟生成。</span>
            <span v-if="missed" class="kb-warn">{{missed}} 个片段存在未知来源或未查完的关联。</span></small>
          <small v-if="view.mediaDuration&&Math.abs(view.mediaDuration-view.duration)>.1" class="kb-warn">文件实测 {{screenClock(view.mediaDuration)}}。区间依合成指令定位，实际帧边界需对照视频。</small>
          <small v-if="coverage">可由运行记录回查 {{coverage.complete}} / {{coverage.total}} 个片段。</small>
          <details><summary>成片与合成记录</summary>
            <p>成片 {{view.finalAssetId}} · 作品修订 {{view.workRevision}} · {{new Date(view.createdAt).toLocaleString()}}</p>
            <p>合成任务 {{view.compositionRunId||'未知'}} · 结果版本 {{view.finalVersionId||'未知'}}</p>
          </details>
        </div>
        <section class="details" v-if="clip" :key="view.id+clip.id">
          <article class="kb-panel kb-stack">
            <div class="kb-row">
              <h3 class="kb-grow">{{clip.shotIndex!=null?'第 '+(clip.shotIndex+1)+' 镜 · ':''}}{{clip.label}}</h3>
              <button v-if="attached&&nowNode" :disabled="busy" @click="jump()">定位画布节点 ↗</button>
            </div>
            <small>{{screenClock(clip.start)}} – {{screenClock(clip.end)}} · 素材入点 {{screenClock(clip.sourceIn)}} · {{clip.speed}}×</small>
            <p>分镜 {{clip.shotId||'自由片段'}} · 素材 {{clip.assetId}}</p>
            <p v-if="!clip.records.length" class="kb-note">有剪辑记录，生成任务未知。外部导入或旧版结果不会按同名提示词推断来源。</p>
            <details v-for="(r,i) in clip.records" :key="r.assetId" :open="!i">
              <summary>{{i?'参考素材':'本片段'}} · {{r.kind==='video'?'视频':'图片'}} · {{r.model}}{{r.simulated?' · 模拟生成':''}}</summary>
              <div class="kb-stack record">
                <small>生成请求 {{r.runId}} · 结果版本 {{r.versionId}}</small>
                <small>画布任务 {{r.resourceRunId}}<template v-if="r.taskId"> · 服务任务 {{r.taskId}}</template></small>
                <small>素材 {{r.assetId}} · 节点 {{r.nodeId||'未知'}} · 提示词版本 {{r.promptVersionId||'未知'}}</small>
                <small>{{r.mode||'生成记录'}} · 种子 {{r.seed??'未知'}} · {{r.width||'?'}} × {{r.height||'?'}} {{r.duration?r.duration+' 秒':''}}</small>
                <small v-if="r.revision">作品修订 {{r.revision}} · {{r.memoryBranch||'默认创作线'}}</small>
                <small>按提交顺序参考 {{r.referenceIds.join(' → ')||'无记录'}}</small>
                <small v-if="r.excluded?.length">未发送 {{r.excluded.join('、')}}</small>
                <button v-if="i&&attached&&r.nodeId" :disabled="busy" @click="jump(r.nodeId)">定位参考节点 ↗</button>
              </div>
            </details>
            <small class="kb-warn" v-if="clip.truncated">关联数量超过查询上限，仍有来源未检查。</small>
            <small v-if="attached&&nowNode">定位后可在画布单独复做本镜。新结果保留为候选，历史清单不受影响。</small>
          </article>
          <article class="kb-panel kb-stack">
            <h3>这段用过哪些依据</h3>
            <p v-if="!clip.inputs.length">缺少可核实的知识引用，暂时无法判断。</p>
            <div v-for="(x,i) in linked" class="citation" :key="i">
              <small>{{clip.assetId===x.assetId?'直接改稿':'经参考素材'}} · {{x.title}} · 修订 {{x.revision}}</small>
              <p v-if="x.text">{{x.text}}</p>
              <button v-if="x.source" class="kb-flat" :disabled="busy||!info||x.source.version<(info.firstVersion||1)" @click="emit('source',x.source)">
                原著 V{{x.source.version}} · 目录 {{x.source.chapter}} · 第 {{x.source.paragraph}} 段 ↗
              </button>
            </div>
            <details v-if="clip.inputs.length" :open="!linked.length">
              <summary>完整引用清单 · {{clip.inputs.length}} 项</summary>
              <div class="kb-scroll record">
                <p v-for="(x,i) in clip.inputs" :key="i">{{x.title}} · {{x.key}} · {{x.nodeId}}</p>
              </div>
            </details>
            <small>按采用的提示词版本与实际参考素材核对。角色是否符合设定仍需人工看画面。</small>
            <div v-if="selected" class="kb-stack">
              <div class="kb-row"><h4 class="kb-grow">人工补证</h4><button :disabled="busy" @click="startSupplement">登记补充证据</button></div>
              <div v-for="row in additions" :key="row.id" class="citation">
                <strong>{{supplementKinds[row.kind]}} · {{row.status==='withdrawn'?'已撤回':'人工登记'}}</strong>
                <p>{{row.note}}</p>
                <small>出处 {{row.source}}{{row.receipt?' · 回执 '+row.receipt:''}}{{row.duration?' · 指令 '+row.duration+' 秒':''}}</small>
                <small v-if="row.fileSha256">SHA-256 {{row.fileSha256}}</small>
                <small v-if="row.reason">原因 {{row.reason}}</small>
                <button v-if="row.status==='recorded'" :disabled="busy" @click="withdrawal={row,reason:''}">撤回补证</button>
              </div>
              <form v-if="supplement" class="kb-stack" @submit.prevent="saveSupplement">
                <label>证据类型 <select v-model="supplement.kind"><option v-for="(title,key) in supplementKinds" :key="key" :value="key">{{title}}</option></select></label>
                <label>出处 <input v-model="supplement.source" maxlength="200" required></label>
                <label>补充内容 <textarea v-model="supplement.note" maxlength="800" required rows="2"></textarea></label>
                <label v-if="supplement.kind==='instructionTime'">旧版指令时长（秒） <input v-model="supplement.duration" type="number" min=".001" step="any" required></label>
                <label v-if="supplement.kind==='receipt'">回执编号 <input v-model="supplement.receipt" maxlength="180" required></label>
                <label>证据 SHA-256（可选） <input v-model="supplement.fileSha256" maxlength="64"></label>
                <div class="kb-row"><button class="kb-primary" :disabled="busy">保存补证</button><button type="button" @click="supplement=undefined">取消</button></div>
              </form>
              <form v-if="withdrawal" class="kb-stack" @submit.prevent="withdrawSupplement">
                <label>撤回原因 <input v-model="withdrawal.reason" maxlength="300" required></label>
                <div class="kb-row"><button :disabled="busy">确认撤回补证</button><button type="button" @click="withdrawal=undefined">取消</button></div>
              </form>
            </div>
          </article>
        </section>
      </template>
    </template>
  </section>
</template>
<style scoped>
.screen-releases,.screen-releases *{min-width:0;overflow-wrap:anywhere}
.empty{padding:38px 24px;display:grid;gap:16px;justify-items:start}
.choices{gap:6px}
.choices select{max-width:min(100%,340px)}
.slate{padding:20px;border-radius:16px;border:1px solid #44655f;background:linear-gradient(125deg,#1b3537,#1a222f)}
video{width:100%;max-height:42vh;object-fit:contain;background:#10141a;border-radius:10px}
.scrubber{display:flex;align-items:center;gap:12px;font-size:13px;font-variant-numeric:tabular-nums}
.scrubber output,.scrubber span{flex:none;color:#aabdc9}
.scrubber output{color:var(--kb-accent)}
.scrubber input{flex:1;padding:0;accent-color:var(--kb-accent);cursor:ew-resize}
.strip{display:flex;gap:5px;overflow-x:auto;scrollbar-width:thin;padding-bottom:6px}
.strip button{display:grid;text-align:left;gap:4px;flex-shrink:0;padding:12px 14px;max-width:100%;background:#171d26;border-color:#404a57}
.strip button[aria-pressed=true]{background:#254743;color:#aaf5e7;border-color:var(--kb-accent)}
.strip b{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.details{display:grid;grid-template-columns:1.08fr 1fr;gap:16px;align-items:start}
.details article{padding:19px;gap:11px}
.record{padding:11px;gap:8px;background:#0002;border-radius:8px;margin-top:8px;user-select:text}
details summary{font-size:14px;color:var(--kb-accent)}
.citation{padding:10px 14px;border-left:2px solid #8dd1c7;background:#8dd1c70a}
.citation button{padding:4px 0;color:var(--kb-accent)}
@media(max-width:1020px){.details{grid-template-columns:minmax(0,1fr)}}
@media(max-width:620px){.slate,.details article{padding:14px}.scrubber{gap:6px;font-size:11px}.strip button{padding:9px}.choices select{width:100%}}
</style>
