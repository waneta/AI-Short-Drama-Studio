<script setup lang="ts">
import DraftHistory from './DraftHistory.vue'
import {useDraftHistory} from '@/services/knowledge/drafts'
import {computed,onBeforeUnmount,onMounted,ref,shallowRef} from 'vue'
import {useProjectStore} from '@/stores'
import {withOperation} from '@/services/taskActivity'
import type {Episode,SourceInfo,Work} from '@/services/knowledge/types'
import {
  confirmHandoff,deliveryScope,handoffCurrent,localHandoff,planFacts,reviewSeries,
  type DeliveryIssue,type EpisodeCut
} from '@/services/knowledge/delivery'
import {
  availableMedia,canExportFolder,chosenModel,deliver,measureEnding,previewMedia,proposeSummary,readCuts,stillCurrent,
  type Preview
} from '@/services/knowledge/deliveryMedia'
import {planNeedsReview} from '@/services/knowledge/revisions'
import KnowledgeDialog from './KnowledgeDialog.vue'

const props=defineProps<{work:Work;info:SourceInfo|null;initialId?:string;persist:(w:Work)=>Promise<Work>;issues?:DeliveryIssue[]}>()
const emit=defineEmits<{episodes:[id?:string];busy:[boolean]}>()
const store=useProjectStore()
const panels=['片尾交接','连续性审核','打包交付']
const pane=ref(0),season=ref(''),arc=ref(''),id=ref(props.initialId||''),only=ref(''),keyword=ref('')
const enabledFolder=canExportFolder()
const all=computed(()=>deliveryScope(props.work))
const seasons=computed(()=>Array.from(new Set(all.value.map(e=>e.plan?.season||'').filter(Boolean))))
const arcs=computed(()=>Array.from(new Set(deliveryScope(props.work,season.value).map(e=>e.plan?.arc||'').filter(Boolean))))
const scope=computed(()=>deliveryScope(props.work,season.value,arc.value))
const byId=computed(()=>new Map(scope.value.map(e=>[e.id,e])))
const episode=computed(()=>byId.value.get(id.value)||scope.value[0])
const cuts=shallowRef(new Map<string,EpisodeCut>())
const ready=ref(false)
const cut=computed(()=>cuts.value.get(episode.value?.projectId))
const record=computed(()=>props.work.delivery?.records[episode.value?.id])
const stale=computed(()=>episode.value&&planNeedsReview(episode.value,props.info))
const current=(e:Episode)=>handoffCurrent(e,cuts.value.get(e.projectId),props.work.delivery?.records[e.id],props.info,props.work)
const approved=computed(()=>scope.value.filter(current).length)
const facts=computed(()=>episode.value?planFacts(props.work,episode.value,props.info):undefined)
const issues=computed(()=>ready.value?reviewSeries(props.work,props.info,cuts.value,props.issues)
  .filter(r=>!r.episodeId||byId.value.has(r.episodeId)):[])
const reviewed=computed(()=>issues.value.filter(x=>!keyword.value||[x.title,x.detail,byId.value.get(x.episodeId||'')?.title].join(' ').includes(keyword.value.trim())))
const limit=ref(50)
const picked=computed(()=>scope.value.filter(e=>!only.value||e.id===only.value))
const finals=computed(()=>picked.value.filter(e=>cuts.value.get(e.projectId)?.finalId))
const scripts=computed(()=>picked.value.filter(e=>cuts.value.get(e.projectId)?.script))
const busy=ref(''),error=ref(''),message=ref(''),summary=ref(''),review=ref(''),visual=ref(''),baseline=ref('')
const draftKey=()=>JSON.stringify([summary.value,review.value,visual.value])
const changed=computed(()=>!!baseline.value&&baseline.value!==draftKey())
const drafts=useDraftHistory(()=>({work:props.work,info:props.info,key:'handoff'}),
  ()=>changed.value&&episode.value?{id:episode.value.id,summary:summary.value,review:review.value,stamp:cut.value?.stamp}:undefined,
  d=>{
    const e=all.value.find(ep=>ep.id===d.id)
    if(!e||!ready.value||cuts.value.get(e.projectId)?.stamp!==d.stamp){error.value='制作记录已改变或尚未读完，请先核对本集。';return}
    season.value=arc.value=only.value='';id.value=e.id;pane.value=0;reset()
    summary.value=d.summary;review.value=d.review;visual.value=''
  })
const media=computed(()=>cut.value?availableMedia(cut.value):[])
const player=shallowRef<{url:string;label:string;kind:'video'|'audio'|'image';blob:Blob}>()
const mediaEl=ref<HTMLMediaElement>()
const sound=shallowRef<Awaited<ReturnType<typeof measureEnding>>>()
const soundText=computed(()=>sound.value&&player.value?player.value.label+' · '+sound.value.description:'')
const request=shallowRef<{label:string;key:string;image?:{blob:Blob;label:string}}>()
const proposal=ref<{summary:string;review:string;visual:string}>()
function release(){
  if(player.value)URL.revokeObjectURL(player.value.url)
  player.value=undefined
  sound.value=undefined
}
let controller:AbortController|undefined,alive=true
onBeforeUnmount(()=>{alive=false;controller?.abort();release()})

function reset(){
  release();proposal.value=undefined;request.value=undefined
  const e=episode.value,r=record.value
  const matches=!!(e&&r&&r.projectId===e.projectId)
  summary.value=e && (!r || matches)?e.handoff:''
  review.value=matches?r?.review||'':''
  visual.value=e && current(e)?r?.visualSource||'':''
  baseline.value=draftKey()
}
const discard=()=>!changed.value||confirm('这集有未保存的交接文字。放弃修改并继续吗？')
function select(e:Episode){
  if(busy.value || (e.id!==episode.value?.id&&!discard()))return
  if(e.id!==episode.value?.id){id.value=e.id;reset()}
  pane.value=0
  error.value='';message.value=''
}
function filter(event:Event,key:'season'|'arc'){
  const el=event.target as HTMLSelectElement
  if(!discard()){el.value=key==='season'?season.value:arc.value;return}
  if(key==='season'){season.value=el.value;arc.value=''}else arc.value=el.value
  only.value='';keyword.value='';id.value='';limit.value=50;message.value='';error.value=''
  reset()
}
function edit(e?:Episode){if(discard())emit('episodes',e?.id)}
function checkUnsaved(list:Episode[]){
  if(store.dirty && list.some(e=>e.projectId===store.current?.id))throw Error('当前画布有未保存修改，请先保存画布，再刷新制作记录。')
}
async function execute(label:string,fn:(signal:AbortSignal)=>Promise<void>){
  if(busy.value)return
  controller=new AbortController()
  busy.value=label;error.value='';message.value=''
  emit('busy',true)
  try {await withOperation(label,()=>fn(controller!.signal))}
  catch(ex:any){error.value=ex?.name==='AbortError'?'操作已取消。':ex?.message||'操作失败，请重试。'}
  finally{controller=undefined;busy.value='';if(alive)emit('busy',false)}
}
function refresh(){
  if(!discard())return
  void execute('正在读取制作记录',async signal=>{
    ready.value=false
    cuts.value=await readCuts(all.value,signal)
    ready.value=true
    reset()
  })
}
onMounted(refresh)
function draft(){
  if(!cut.value||(!discard()))return
  const text=localHandoff(cut.value)
  if(!text){error.value='该项目没有可用的剧本或末镜描述，请手动填写。';return}
  summary.value=text;review.value='';visual.value=''
  message.value='草稿来自保存的剧本或分镜描述。请播放素材，核对实拍结果后再交接。'
}
function preview(item:Preview,frame=false){
  const c=cut.value
  if(!c)return
  release()
  void execute(frame?'正在读取片尾画面':'正在读取素材',async signal=>{
    const blob=await previewMedia(props.work,c,item,frame)
    signal.throwIfAborted()
    player.value={url:URL.createObjectURL(blob),blob,kind:frame?'image':item.kind,label:item.label+(frame?'近尾帧':'')}
  })
}
function listen(){
  const source=player.value,el=mediaEl.value
  if(!source||!el)return
  void execute('正在本机测量声音',async signal=>{
    const result=await measureEnding(source.blob,el.duration,signal)
    if(player.value===source)sound.value=result
  })
}
function appendSound(){
  const text=[summary.value,soundText.value].filter(Boolean).join('\n')
  if(text.length>2000){error.value='交接内容将超过 2,000 字，请先精简。';return}
  summary.value=text
  message.value='已添加到草稿。请试听、核对，再确认交接。'
}
function ask(vision:boolean){
  error.value='';message.value=''
  const model=chosenModel(vision)
  if(!model.ready){error.value='请在设置中启用'+(vision?'支持看图的视觉模型':'文字模型')+'后重试。也可以手动填写交接。';return}
  const image=vision&&player.value?.kind==='image'?{blob:player.value.blob,label:player.value.label}:undefined
  if(vision&&!image)return
  request.value={label:model.label,key:model.key,image}
}
async function verify(signal:AbortSignal,e:Episode){
  checkUnsaved([e])
  await stillCurrent(props.work,props.info,[e],cuts.value,signal)
}
function analyze(){
  const c=cut.value,e=episode.value,r=request.value
  request.value=undefined
  if(!e||!c||!r)return
  void execute('AI 正在整理交接草稿',async signal=>{
    await verify(signal,e)
    const draft=await proposeSummary(props.work,props.info,e,c,r.key,signal,r.image)
    await verify(signal,e)
    proposal.value={...draft,visual:r.image?.label||''}
  })
}
function useProposal(){
  if(!proposal.value)return
  summary.value=proposal.value.summary
  review.value=proposal.value.review
  visual.value=proposal.value.visual
  proposal.value=undefined
  message.value='已填入草稿，请修改或确认。'
}
function save(){
  const e=episode.value,c=cut.value
  if(!e||!c)return
  void execute('正在保存交接',async signal=>{
    const source=props.work
    await verify(signal,e)
    await props.persist(confirmHandoff(source,e,c,props.info,summary.value,review.value,visual.value||undefined))
    drafts.discard()
    reset()
    message.value='已确认交接。下一集剧本在同一故事线的常规位置可读取这段文字。'
  })
}
function download(mode:'manifest'|'zip'|'folder'){
  const list=picked.value
  void execute('准备交付资料',async signal=>{
    checkUnsaved(list)
    await deliver(props.work,props.info,list,cuts.value,issues.value,mode,signal,value=>{busy.value=value})
    message.value=mode==='folder'?'已写入新的交付目录。':'已发起下载，请查看浏览器下载记录。'
  })
}
</script>
<template>
  <section class="kb-stack delivery">
    <DraftHistory v-if="ready&&!busy" :drafts="drafts"/>
    <div class="kb-panel kb-stack">
      <div class="kb-row">
        <div class="kb-grow">
          <h3>交接与审核</h3>
          <small>核对每集最后一镜，给下一集留下可用的接戏提示。</small>
        </div>
        <button :disabled="!!busy" @click="refresh">刷新制作记录</button>
      </div>
      <div v-if="all.length" class="kb-row">
        <select aria-label="筛选季" v-if="seasons.length" :value="season" :disabled="!!busy" @change="filter($event,'season')">
          <option value="">全部季</option><option v-for="value in seasons" :key="value">{{value}}</option>
        </select>
        <select aria-label="筛选篇章" v-if="arcs.length" :value="arc" :disabled="!!busy" @change="filter($event,'arc')">
          <option value="">全部篇章</option><option v-for="value in arcs" :key="value">{{value}}</option>
        </select>
        <small v-if="ready">{{scope.length}} 集 · 已交接 {{approved}} 集 · {{issues.length}} 项待核对</small>
      </div>
      <div v-if="all.length" class="kb-row">
        <button v-for="(title,n) in panels" :key="title" :aria-pressed="pane===n" :disabled="!!busy" @click="pane=n;message='';error=''">{{title}}</button>
      </div>
      <div v-if="busy" class="kb-row" role="status">{{busy}}… <button v-if="busy!=='正在保存交接'" @click="controller?.abort()">取消</button></div>
      <p v-if="error" class="kb-warn" role="alert">{{error}}</p>
      <div v-if="message" class="kb-note" role="status">{{message}}</div>
    </div>
    <div v-if="!all.length" class="kb-panel kb-stack">
      <h3>先安排第一集</h3>
      <p>关联画布后，这里会读取已保存的剧本、分镜和成片。也可以先在分集页手写交接提示。</p>
      <div><button class="kb-primary" :disabled="!!busy" @click="edit()">去安排分集</button></div>
    </div>
    <template v-else-if="ready">
      <div v-if="pane===0&&episode" class="kb-columns">
        <aside class="kb-panel kb-stack">
          <strong>按播出顺序</strong>
          <div class="kb-scroll">
            <button v-for="e in scope" :key="e.id" class="kb-item" :aria-pressed="episode.id===e.id" :disabled="!!busy" @click="select(e)">
              {{e.title}}
              <small>{{current(e)?'已交接':!e.projectId?'未关联':cuts.get(e.projectId)?.finalId?'成片待核对':'待交接'}}</small>
            </button>
          </div>
        </aside>
        <section class="kb-panel kb-stack">
          <div class="kb-row">
            <h3 class="kb-grow">{{episode.title}}</h3>
            <button :disabled="!!busy" @click="edit(episode)">编辑分集</button>
          </div>
          <p v-if="stale" class="kb-warn">分集所用原文有变化，请先点「编辑分集」核对并保存本集，再整理和确认交接。</p>
          <p v-if="!cut">{{episode.projectId?'找不到关联项目，请检查项目是否移动或删除。':'这集还没有关联画布。可以到分集页关联已有项目，或新建项目。'}}</p>
          <template v-else>
            <small>{{cut.name}} · {{cut.approved?'已验收剧本':'剧本待验收'}} · {{cut.count}} 镜 · 约 {{cut.duration}} 秒</small>
            <div class="compare">
              <div class="kb-note">
                <h4>本集计划</h4>
                <p>{{episode.brief||'还没有梗概'}}</p>
                <p v-if="episode.plan?.hook">悬念 · {{episode.plan.hook}}</p>
                <p v-if="facts?.events.length">事件 · {{facts.events.join('、')}}</p>
                <p v-for="line in facts?.status" :key="line">{{line}}</p>
              </div>
              <div class="kb-note">
                <h4>{{cut.source}} · {{cut.last?.name||'无末镜绑定'}}</h4>
                <p class="kb-prose">{{localHandoff(cut)||'未记录末态'}}</p>
                <small>以上来自项目描述，请再核对实际画面和声音。</small>
              </div>
            </div>
            <details v-if="cut.script">
              <summary>查看剧本结尾</summary>
              <p class="kb-prose kb-scroll">{{cut.script.slice(-2500)}}</p>
            </details>
            <div class="kb-row" v-if="media.length">
              <template v-for="item in media" :key="item.id">
                <button :disabled="!!busy" @click="preview(item)">{{item.label}}</button>
                <button v-if="item.kind==='video'" :disabled="!!busy" @click="preview(item,true)">{{item.label}}尾帧</button>
              </template>
            </div>
            <small v-if="!cut.finalId" class="kb-warn">{{cut.finalMissing?'成片引用不可用。':'目前没有已合成的成片。'}} 可先根据制作记录交接，成片完成后再复核。</small>
            <div v-if="player" class="kb-stack">
              <img v-if="player.kind==='image'" :alt="player.label" :src="player.url">
              <video v-else-if="player.kind==='video'" ref="mediaEl" controls playsinline :src="player.url"></video>
              <audio v-else ref="mediaEl" controls :src="player.url"></audio>
              <div class="kb-row">
                <small class="kb-grow">{{player.label}}</small>
                <button v-if="player.kind==='image'" :disabled="!!busy||stale" @click="ask(true)">让 AI 对照这张图</button>
                <button v-else :disabled="!!busy" @click="listen">本机检查末尾声音</button>
                <button :disabled="!!busy" @click="release">关闭预览</button>
              </div>
              <div v-if="sound" class="kb-note kb-stack">
                <strong>{{soundText}}</strong>
                <small>只测这份素材最后 {{sound.span.toFixed(2)}} 秒。每 40 毫秒测一次平均电平，低于 −45 dBFS 视为很轻。{{sound.peak==null?'没有测到信号。':'最高约 '+sound.peak+' dBFS。'}} 不能辨认台词或音效，素材结尾可能与混音后的片尾不同。</small>
                <div><button :disabled="!!busy||summary.includes(soundText)" @click="appendSound">把测量结果加到草稿</button></div>
              </div>
            </div>
            <div class="kb-row">
              <button :disabled="!!busy||(!cut.script&&!cut.last)" @click="draft">按制作记录起草</button>
              <button :disabled="!!busy||stale||(!cut.script&&!cut.last)" @click="ask(false)">AI 整理文字</button>
            </div>
            <small>本机起草可直接使用。AI 只在确认后调用，需核对画面时先点视频尾帧。</small>
            <p v-if="record&&!current(episode)" class="kb-warn">上次确认后资料已变化，请重新核对交接。</p>
            <label>交接给下一集
              <textarea aria-label="交接给下一集" rows="6" v-model="summary" :disabled="!!busy" maxlength="2000" placeholder="人物在哪里？穿着什么？谁拿着道具？动作是否结束，灯光和声音还要持续多久？"></textarea>
            </label>
            <small>只写下一集可以知道的内容。确认后将更新分集页的交接提示，保留现有剧本和成片。</small>
            <label>导演复核备注 · 仅本页可见
              <textarea rows="2" v-model="review" :disabled="!!busy" maxlength="1500" placeholder="例如，计划亮三盏灯，实际只见两盏。已确认以成片为准。"></textarea>
            </label>
            <small v-if="visual">AI 核对过一张{{visual}}，仍需人工检查动作和声音。</small>
            <div class="kb-row">
              <small class="kb-grow">{{changed?'有改动待保存':record && current(episode)?'已确认 · '+new Date(record.confirmedAt).toLocaleString('zh-CN'):'尚未确认'}}</small>
              <button v-if="changed" :disabled="!!busy" @click="reset">撤销修改</button>
              <button class="kb-primary" :disabled="!!busy||stale||!summary.trim()||(!changed && current(episode))" @click="save">确认并交接</button>
            </div>
          </template>
        </section>
      </div>
      <section v-else-if="pane===1" class="kb-panel kb-stack">
        <div class="kb-row">
          <h3 class="kb-grow">待核对 {{reviewed.length}} 项</h3>
          <input type="search" placeholder="搜分集或问题" aria-label="筛选审核问题" v-model="keyword" @input="limit=50">
        </div>
        <small>本机按已保存的播放顺序核对相邻分镜和跨集衔接。仅比对已记录的造型、道具归属和同一场地的环境、站位与视线。这里可能包含后续剧情，请确认是否属于有意删改、跳时或换装。</small>
        <p v-if="!reviewed.length">{{issues.length?'没有符合条件的问题。':'未发现规则命中的问题，仍需人工回看成片。'}}</p>
        <article v-for="(r,n) in reviewed.slice(0,limit)" :key="n" class="kb-row">
          <div class="kb-grow">
            <strong>{{r.episodeId?byId.get(r.episodeId)?.title:'全剧'}} · {{r.title}}</strong>
            <p>{{r.detail}}</p>
          </div>
          <button v-if="r.episodeId" :disabled="!!busy" @click="select(byId.get(r.episodeId)!)">查看这集</button>
        </article>
        <button v-if="reviewed.length>limit" @click="limit+=50">再看 50 项</button>
      </section>
      <section v-else class="kb-panel kb-stack">
        <h3>整理交付文件</h3>
        <label>交付范围
          <select v-model="only" :disabled="!!busy">
            <option value="">当前筛选的全部 {{scope.length}} 集</option>
            <option v-for="e in scope" :key="e.id" :value="e.id">{{e.title}}</option>
          </select>
        </label>
        <div class="kb-note">共 {{picked.length}} 集 · 可交付 {{finals.length}} 个成片、{{scripts.length}} 份剧本和 1 份审核清单</div>
        <p>按集编号保留单独的视频文件，剧本会标明验收状态。未合成的集只带现有文字资料。清单含梗概、有效交接和待核对项，供制作团队内部使用。</p>
        <div class="kb-row">
          <button :disabled="!!busy||!picked.length" @click="download('manifest')">导出审核清单</button>
          <button :disabled="!!busy||!picked.length" class="kb-primary" @click="download('zip')">下载交付包</button>
          <button v-if="enabledFolder" :disabled="!!busy||!picked.length" @click="download('folder')">导出到新文件夹</button>
        </div>
        <small>ZIP 最多 768 MB，长篇可按集下载。<template v-if="enabledFolder">选择目录后将新建子文件夹逐集写入，中途取消会保留已写入文件。</template></small>
      </section>
    </template>
    <KnowledgeDialog v-if="request" title="确认交接分析" @close="request=undefined">
      <p>将把本集梗概、可见事件与状态、剧本末尾最多 6,000 字、末镜记录{{request.image?'及一张'+request.image.label:''}}发给 {{request.label}}，可能产生费用。</p>
      <p>不会发送完整视频或音频。{{request.image?'AI 只能看到这一张图。':'本次仅分析文字。'}} 结果需要你核对并确认后才会保存。</p>
      <div class="kb-row">
        <button @click="request=undefined">取消</button>
        <button class="kb-primary kb-push" @click="analyze">确认发送</button>
      </div>
    </KnowledgeDialog>
    <KnowledgeDialog v-if="proposal" title="核对 AI 交接建议" @close="proposal=undefined">
      <div class="kb-scroll">
        <h4>交接文字</h4><p class="kb-prose">{{proposal.summary}}</p>
        <h4>导演复核备注</h4><p class="kb-prose">{{proposal.review||'没有补充'}}</p>
      </div>
      <small>采用后会替换当前未保存的交接和备注，仍需确认交接。</small>
      <div class="kb-row">
        <button @click="proposal=undefined">保留原稿</button>
        <button class="kb-primary kb-push" @click="useProposal">填入草稿</button>
      </div>
    </KnowledgeDialog>
  </section>
</template>
<style scoped>
.delivery .compare{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr));gap:12px}
.delivery .compare h4{margin-bottom:8px;color:var(--kb-accent)}
.delivery .compare .kb-note:last-child{background:#ffffff08}
.delivery .compare .kb-note{max-height:320px;overflow:auto}
.delivery img,.delivery video,.delivery audio{width:100%;max-height:48vh;object-fit:contain;background:#111218;border-radius:10px}
.delivery .kb-item{overflow-wrap:anywhere}
.delivery .kb-panel,.delivery .kb-prose{overflow-wrap:anywhere}
.delivery .kb-scroll{max-height:46vh}
@media(max-width:620px){
 .delivery .kb-row{gap:6px}
 .delivery .kb-row button{padding-inline:8px}
 .delivery aside .kb-scroll{max-height:140px}
}
</style>
