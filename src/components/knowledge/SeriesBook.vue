<script setup lang="ts">
import {computed,nextTick,onBeforeUnmount,onMounted,ref,shallowRef,watch} from 'vue'
import {onBeforeRouteLeave} from 'vue-router'
import {readChapter,importBook,decodeNovel,vectorInfo,sourceInfo,originalText,searchBook} from '@/services/knowledge/api'
import {seriesJob as job,beginSeriesJob,unfinished} from '@/services/knowledge/jobs'
import {evidenceLabel,evidenceLevel,evidenceSummary,searchNote} from '@/services/knowledge/evidence'
import type {AnalysisBudget} from '@/services/knowledge/analysisBudget'
import {progressOf} from '@/services/knowledge/analysis'
import {analysisStatus,chapterTitle,firstStoryChapter,matchingChapters,nextChapter,pendingItems} from '@/services/knowledge/guide'
import type {Work,SourceInfo,SourceRef,Chunk,Hit} from '@/services/knowledge/types'
import AnalysisDialog from './AnalysisDialog.vue'
import SourceCleanup from './SourceCleanup.vue'
import {describeSource} from '@/services/knowledge/cleanup'
import KnowledgeDialog from './KnowledgeDialog.vue'
import BookLandscape from './BookLandscape.vue'
import HomeIcon from '@/components/common/HomeIcon.vue'
const props=defineProps<{work:Work;info:SourceInfo|null;focus?:SourceRef}>()
const emit=defineEmits<{source:[SourceInfo];busy:[boolean];review:[];episodes:[];plan:[]}>()
const status=ref(''),busy=ref(''),error=ref(''),query=ref(''),chapter=ref(1),cap=ref(1),filter=ref('')
type Mode='hybrid'|'text'
const draftCap=ref(1),draftMode=ref<Mode>('hybrid')
const mode=ref<Mode>('hybrid'),hits=ref<Hit[]>([]),searched=ref(false),page=ref<Chunk[]>([])
const ranked=ref(false)
const summary=computed(()=>evidenceSummary(hits.value,query.value))
const note=computed(()=>searchNote(hits.value,ranked.value?'rerank':mode.value))
const version=shallowRef<SourceInfo|null>(null),models=ref({embedding:'',reranker:''}),file=ref<HTMLInputElement>()
const managing=ref(false),settings=ref(false),focus=ref(props.focus),mobileList=ref(false)
const analysis=ref<{range:[number,number];custom:boolean}>()
const list=ref<HTMLElement>(),reader=ref<HTMLElement>(),pageNo=ref(0)
const pageSize=80
const versions=computed(()=>{
  if(!props.info)return []
  const first=props.info.firstVersion??1
  return Array.from({length:props.info.version-first+1},(_,i)=>first+i)
})
const chapters=computed(()=>version.value?.chapters||[])
const total=computed(()=>chapters.value.length)
const filtered=computed(()=>matchingChapters(chapters.value,filter.value))
const pages=computed(()=>Math.ceil(filtered.value.length/pageSize))
const visible=computed(()=>filtered.value.slice(pageNo.value*pageSize,(pageNo.value+1)*pageSize))
const now=computed(()=>!!version.value&&props.info?.version===version.value.version)
const activeHere=computed(()=>!!job.controller&&job.workId===props.work.id)
const resume=computed(()=>!job.controller&&now.value&&version.value?unfinished(props.work.id,version.value,props.work):undefined)
const pending=computed(()=>pendingItems(props.work))
const first=computed(()=>firstStoryChapter(version.value))
const following=computed(()=>nextChapter(props.work,version.value))
const current=computed(()=>chapters.value[chapter.value-1])
const reviewed=computed(()=>chapters.value.some(c=>analysisStatus(props.work,c)==='done'))
const state=computed(()=>current.value?analysisStatus(props.work,current.value):'none')
const target=computed(()=>{
  if(state.value!=='done'&&current.value?.chars)return chapter.value
  return chapters.value.find(c=>c.number>chapter.value&&c.chars>0&&analysisStatus(props.work,c)!=='done')?.number||following.value
})
const title=(n:number)=>chapterTitle(version.value,n)
const skipIntro=computed(()=>chapter.value===first.value&&first.value>1&&!reviewed.value)
const progress=computed(()=>progressOf(props.work))
const percent=computed(()=>props.info?.total?Math.floor(100*props.info.indexed/props.info.total):0)
const stage=computed(()=>{
  if(!now.value)return 'old'
  if(activeHere.value)return 'running'
  if(resume.value)return 'resume'
  if(pending.value)return 'review'
  if(reviewed.value&&(state.value==='done'||!following.value))return 'episode'
  return 'start'
})
let live=true
onBeforeUnmount(()=>{live=false})
onBeforeRouteLeave(()=>busy.value!=='导入'||confirm('正在导入原著，离开后请刷新作品检查进度。'))
async function run(label:string,fn:()=>Promise<void>){
  if(busy.value)return
  status.value='';error.value='';busy.value=label;emit('busy',true)
  try{await fn()}
  catch(e:any){error.value=e.message||'操作失败，请重试'}
  finally{busy.value='';if(live)emit('busy',false)}
}
async function reveal(){
  await nextTick()
  const item=list.value?.querySelector<HTMLElement>('[aria-pressed=true]')
  if(item&&list.value){
    const box=list.value
    box.scrollTop+=item.getBoundingClientRect().top-box.getBoundingClientRect().top-Math.max(0,(box.clientHeight-item.offsetHeight)/2)
  }
}
watch(filter,()=>{pageNo.value=0;if(list.value)list.value.scrollTop=0},{flush:'sync'})
watch(pageNo,()=>{if(list.value)list.value.scrollTop=0})
async function read(n:number,at?:SourceRef){
  if(!version.value||!chapters.value[n-1])return
  const result=await readChapter(props.work.id,n,version.value.version)
  if(!live)return
  page.value=result;chapter.value=n;focus.value=at;mobileList.value=false;searched.value=false
  if(!filtered.value.some(c=>c.number===n))filter.value=''
  pageNo.value=Math.max(0,Math.floor(filtered.value.findIndex(c=>c.number===n)/pageSize))
  await reveal()
  const el=reader.value
  if(el){
    el.scrollTop=0
    const mark=el.querySelector<HTMLElement>('#kb-focus')
    if(mark)el.scrollTop=mark.getBoundingClientRect().top-el.getBoundingClientRect().top
  }
}
function go(n:number,at?:SourceRef){void run('读取',()=>read(n,at))}
async function change(v:SourceInfo|null,at?:SourceRef){
  version.value=v;cap.value=total.value;filter.value='';searched.value=false;hits.value=[];page.value=[]
  if(!v)return
  const last=progress.value.lastChapter
  const recent=last&&v.chapters[last-1]&&analysisStatus(props.work,v.chapters[last-1])!=='none'?last:undefined
  await read(at?.chapter||resume.value?.chapter||recent||first.value,at)
}
onMounted(()=>run('载入',async()=>{
  await change(props.focus?await sourceInfo(props.work.id,props.focus.version):props.info,props.focus)
  try{models.value=await vectorInfo()}catch{models.value={embedding:'',reranker:''}}
}))
function upload(f?:File){
  if(file.value)file.value.value=''
  if(!f||busy.value||activeHere.value)return
  if(!/\.txt$/i.test(f.name)){error.value='请选择 TXT 格式的小说';return}
  if(props.info&&!confirm('为《'+props.work.title+'》导入新版原文？旧原文与定稿都会保留，受影响的资料需要复核。'))return
  managing.value=false
  void run('导入',async()=>{
    const text=await decodeNovel(f)
    const meta=describeSource(f.name,text)
    const result=await importBook(props.work.id,f.name,text,props.info?.version??0)
    if(!live)return
    emit('source',result)
    await change(result)
    status.value='已导入 '+result.chapters.length+' 个目录条目 · 《'+meta.title+'》'+(meta.author?' · '+meta.author:'')+' · '+meta.chars.toLocaleString('zh-CN')+' 字。可在「原著管理」核对并清理原文。'
  })
}
function replaceSource(text:string,expectedVersion:number){
  if(activeHere.value||busy.value||!now.value||version.value?.version!==expectedVersion)return
  const original=version.value
  void run('导入',async()=>{
    const latest=await sourceInfo(props.work.id)
    if(!live)return
    if(activeHere.value||latest?.version!==expectedVersion||original.hash!==latest.hash)
      throw Error('原著或任务状态已变化，请刷新后重新预览。')
    const result=await importBook(props.work.id,original.name,text,expectedVersion)
    if(!live)return
    managing.value=false
    emit('source',result)
    await change(result)
    status.value='已保存原文第 '+result.version+' 版。可在「原著管理」切换或导出旧版，请核对受影响的资料。'
  })
}
function download(){
  void run('导出',async()=>{
    const raw=await originalText(props.work.id,version.value!.version)
    const a=document.createElement('a')
    a.href=URL.createObjectURL(new Blob([raw],{type:'text/plain;charset=utf-8'}))
    a.download=props.work.title+'-v'+version.value!.version+'.txt'
    a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)
  })
}
function switchTo(v:number){
  managing.value=false
  void run('切换',async()=>change(await sourceInfo(props.work.id,v)))
}
function prepare(custom=false,start=target.value||chapter.value,end=start) {
  if(!now.value||busy.value||job.controller)return
  analysis.value={range:[start,end],custom}
}
function startAnalysis(range:[number,number],budget:AnalysisBudget,background:boolean,expectedCodexRevision?:string){
  analysis.value=undefined
  if(!now.value||!version.value||job.controller)return
  status.value=''
  void beginSeriesJob(props.work,version.value,range,budget,background,expectedCodexRevision)
}
function index(){
  settings.value=false
  if(now.value&&version.value)void beginSeriesJob(props.work,version.value)
}
function openSearch(){
  draftCap.value=cap.value;draftMode.value=mode.value;settings.value=true
}
function applySearch(){
  settings.value=false;cap.value=draftCap.value;mode.value=draftMode.value
  if(query.value.trim())search()
}
function clearHits(){hits.value=[];searched.value=false;ranked.value=false}
watch([query,cap,mode],clearHits,{flush:'sync'})
function search(rerank=false){
  const q=query.value.trim()
  if(!q||busy.value||rerank&&(mode.value!=='hybrid'||hits.value.length<2||ranked.value))return
  const chapter=cap.value,method=mode.value,v=version.value?.version,workId=props.work.id
  if(!rerank)clearHits()
  void run(rerank?'重排':'查找',async()=>{
    const results=await searchBook(workId,q,{chapter,version:v,mode:rerank?'rerank':method,limit:12})
    if(!live||props.work.id!==workId||query.value.trim()!==q||cap.value!==chapter||mode.value!==method||version.value?.version!==v)return
    if(results.some(h=>h.version!==v||!Number.isInteger(h.chapter)||h.chapter<1||h.chapter>chapter))
      throw Error('结果超出指定范围或版本，请刷新后重试。')
    if(rerank&&!results.some(h=>h.reason.includes('模型重排'))){
      status.value=searchNote(results,'rerank')
      return
    }
    hits.value=results;searched.value=true;ranked.value=rerank
  })
}
function returnToReader(){searched.value=false;void reveal()}
</script>
<template>
  <section class="kb-stack book">
    <input ref="file" type="file" accept=".txt,text/plain" hidden @change="upload(file?.files?.[0])">
    <p class="kb-warn" role="alert" v-if="error">{{error}}</p>
    <div v-if="!version" class="kb-stack">
      <div class="kb-intro start">
        <BookLandscape class="kb-landscape"/>
        <div class="copy">
          <span class="eyebrow">第一步 · 准备原著</span>
          <h2>导入你的小说</h2>
          <p>选一个 TXT 文件，系统会在本机分章。你可以先阅读，再决定是否让 AI 分析。</p>
          <div class="kb-row">
            <button class="kb-primary" @click="file?.click()" :disabled="!!busy"><HomeIcon name="upload" :size="17"/>{{busy?busy+'中…':'导入小说 TXT'}}</button>
            <button class="kb-flat" :disabled="!!busy" @click="emit('episodes')">已有剧本，直接分集 →</button>
          </div>
        </div>
      </div>
      <small>支持 UTF-8、GB18030 和带编码标记的 UTF-16 文件，最大 128 MB。</small>
    </div>
    <template v-else>
      <section class="kb-intro start" v-if="stage!=='old'&&stage!=='running'">
        <BookLandscape class="kb-landscape"/>
        <div class="copy">
          <template v-if="stage==='resume'&&resume">
            <span class="eyebrow"><HomeIcon name="history" :size="16"/>有未完成的分析</span>
            <h2>从上次停下的地方继续</h2>
            <p>从「{{title(resume.chapter)}}」接着读，已完成的批次会自动跳过。中断时未返回的请求可能已计费，请先核对服务商记录。</p>
            <div class="kb-row">
              <button class="kb-primary" :disabled="!!busy" @click="prepare(false,resume.chapter,resume.stop)">继续上次分析</button>
              <button class="kb-flat" :disabled="!!busy" @click="prepare(true,chapter)">重新选章</button>
              <button v-if="pending" @click="emit('review')">先核对资料</button>
            </div>
          </template>
          <template v-else-if="stage==='review'">
            <span class="eyebrow"><HomeIcon name="check" :size="16"/>已整理出初稿</span>
            <h2>有 {{pending}} 项资料等你核对</h2>
            <p>先核对人物和地点，再看事件和关系。确认后，画布就能引用这些资料。</p>
            <div class="kb-row">
              <button class="kb-primary" :disabled="!!busy" @click="emit('review')">开始核对 →</button>
              <button v-if="target" class="kb-flat" :disabled="!!busy||!!job.controller" @click="prepare(true)">继续分析其他章节</button>
            </div>
          </template>
          <template v-else-if="stage==='episode'">
            <span class="eyebrow"><HomeIcon name="check" :size="16"/>本轮分析已完成</span>
            <h2>{{work.episodes.length?'回到分集，接着创作':'可以安排第一集了'}}</h2>
            <p>选好这一集要讲的章节，关联画布。在剧本或图片节点打开「本次引用」就能查看依据。</p>
            <div class="kb-row">
              <button class="kb-primary" :disabled="!!busy" @click="emit('plan')">试排多集 →</button>
              <button :disabled="!!busy" @click="emit('episodes')">去安排分集 →</button>
              <button v-if="target" class="kb-flat" :disabled="!!busy||!!job.controller" @click="prepare()">继续分析 · {{title(target)}}</button>
            </div>
          </template>
          <template v-else>
            <span class="eyebrow"><HomeIcon name="check" :size="16"/>原著已导入<span v-if="skipIntro"> · 已定位到正文</span></span>
            <h2>{{reviewed?'继续整理剧情':'先让 AI 读一章'}}</h2>
            <p>从「{{title(target||chapter)}}」开始，AI 会整理人物、地点和剧情，供你核对后用于画布。</p>
            <div class="kb-row">
              <button class="kb-primary" :disabled="!!job.controller||!!busy||!target" @click="prepare()"><HomeIcon name="wand" :size="18"/>{{target===chapter?'分析这一章':'分析推荐章节'}}</button>
              <button class="kb-flat" :disabled="!!job.controller||!!busy" @click="prepare(true)">选择其他章节</button>
            </div>
          </template>
        </div>
      </section>
      <div v-else-if="stage==='old'" class="kb-note kb-row">正在查看第 {{version.version}} 版原文。切回最新版本即可分析。
        <button v-if="info" class="kb-push" :disabled="!!busy" @click="switchTo(info.version)">回到最新版</button>
      </div>
      <div class="kb-row book-tools">
        <form class="kb-grow search-line" @submit.prevent="search()">
          <HomeIcon name="search" :size="18"/>
          <input type="search" v-model="query" placeholder="在原著中搜人名、地点或剧情" aria-label="搜索原文" maxlength="1200">
          <button type="submit" :disabled="!!busy||!query.trim()">{{busy==='查找'?'查找中…':'搜索'}}</button>
        </form>
        <button class="kb-flat" :disabled="!!busy" @click="openSearch"><HomeIcon name="filter" :size="16"/>搜索选项<span v-if="now&&info&&info.indexed>0&&info.indexed<info.total&&!activeHere"> · 已准备 {{percent}}%</span></button>
        <button class="kb-flat" :disabled="!!busy" @click="managing=true"><HomeIcon name="folder" :size="17"/>原著管理<span class="notice" v-if="version.warnings.length" title="有导入提示"></span></button>
      </div>
      <div v-if="status||cap<total||busy" class="kb-row" aria-live="polite">
        <small v-if="status||busy">{{busy?busy+'中…':status}}</small>
        <button v-if="cap<total" :disabled="!!busy" class="kb-flat" @click="cap=total;if(query.trim())search()">只搜到「{{title(cap)}}」 · 清除限制 ×</button>
      </div>
      <section v-if="searched" class="kb-panel kb-stack">
        <div class="kb-row">
          <h3>找到 {{hits.length}} 条候选片段</h3>
          <small>{{ranked?'已按本机模型重排':mode==='text'?'全文检索':'混合检索'}}</small>
          <template v-if="!ranked&&mode==='hybrid'&&hits.length>1&&models.reranker">
            <button :disabled="!!busy" @click="search(true)">按需重排</button>
            <small>仅本次查询，可能需要几十秒</small>
          </template>
          <button class="kb-push" :disabled="!!busy" @click="returnToReader">回到原文</button>
        </div>
        <div class="kb-note" role="status">{{summary}}<small v-if="note"> {{note}}</small></div>
        <article v-for="h in hits" :key="h.chunkId">
          <div class="kb-row">
            <button class="kb-flat" :disabled="!!busy" @click="go(h.chapter,h)">{{title(h.chapter)}} ↗</button>
            <small>第 {{h.paragraph}}–{{h.endParagraph}} 段</small>
            <small :class="{'kb-warn':evidenceLevel(h,query)!=='exact'}">{{evidenceLabel(evidenceLevel(h,query))}}</small>
          </div>
          <p class="kb-prose">{{h.text}}</p>
        </article>
      </section>
      <div v-else class="reader">
        <aside class="directory" :class="{open:mobileList}">
          <div class="kb-row"><h3>目录</h3><small>{{total.toLocaleString('zh-CN')}} 项</small>
            <button class="kb-flat kb-push" @click="filter='';pageNo=Math.floor((chapter-1)/pageSize);reveal()">定位当前章</button>
          </div>
          <input type="search" aria-label="筛选章节" v-model="filter" placeholder="输入章号或标题">
          <div ref="list" class="kb-scroll">
            <button v-for="c in visible" :key="c.number" class="kb-item" :aria-pressed="chapter===c.number" :disabled="!!busy" @click="go(c.number)">
              <span>{{c.title}}</span>
              <small v-if="analysisStatus(work,c)!=='none'">{{analysisStatus(work,c)==='done'?'已分析':'部分完成'}}</small>
            </button>
            <p v-if="!visible.length">没有匹配的章节</p>
          </div>
          <div v-if="pages>1" class="pager">
            <button :disabled="!pageNo" @click="pageNo--">上一页</button><small>{{pageNo+1}} / {{pages}}</small><button :disabled="pageNo>=pages-1" @click="pageNo++">下一页</button>
          </div>
        </aside>
        <section class="chapter">
          <div class="chapter-head kb-row">
            <button class="mobile-dir" @click="mobileList=!mobileList">{{mobileList?'收起目录':'查看目录'}}</button>
            <h3 class="kb-grow">{{title(chapter)}}</h3><small v-if="current">{{current.chars.toLocaleString('zh-CN')}} 字</small>
            <div class="pager"><button :disabled="!!busy||chapter<=1" @click="go(chapter-1)">上一章</button>
              <button :disabled="!!busy||chapter>=total" @click="go(chapter+1)">下一章</button>
            </div>
          </div>
          <div ref="reader" class="kb-scroll prose">
            <div v-if="state!=='none'" class="kb-note">
              <strong>AI 章摘要{{state==='partial'?' · 部分完成':''}}</strong>
              <p class="kb-prose">{{progress.summaries[chapter]}}</p>
            </div>
            <p class="kb-prose" v-for="c in page" :key="c.chunkId" :id="focus?.chunkId===c.chunkId?'kb-focus':undefined">{{c.text}}</p>
            <p v-if="!page.length&&!busy">本章无正文，试试下一章。</p>
          </div>
        </section>
      </div>
      <AnalysisDialog v-if="analysis&&now" :work="work" :info="version" :initial="analysis.range" :custom="analysis.custom"
        @close="analysis=undefined" @confirm="startAnalysis" @manual="analysis=undefined;emit('review')"/>
      <KnowledgeDialog v-if="managing" title="原著管理" @close="!busy&&(managing=false)">
        <p>{{version.name}} · 目录 {{total}} 项</p>
        <label>查看哪个版本
          <select v-if="info" aria-label="原文版本" :value="version.version" :disabled="!!busy" @change="switchTo(Number(($event.target as HTMLSelectElement).value))">
            <option v-for="i in versions" :key="i" :value="i">原文 V{{i}}{{i===info.version?' · 当前':''}}</option>
          </select>
        </label>
        <SourceCleanup :key="work.id+'-'+version.version" :work-id="work.id" :version="version" :latest="now" :disabled="!!busy||activeHere" @replace="replaceSource"/>
        <small v-if="busy==='导入'" role="status">正在为新版重新分章并建立索引…</small>
        <details v-if="version.warnings.length||version.version>1">
          <summary>导入报告 · {{version.warnings.length}} 条提示</summary>
          <p v-for="(warning,i) in version.warnings" :key="i">{{warning}}</p>
          <p v-if="version.changedChapters?.length">有变化的目录序号 {{version.changedChapters.join('、')}}，请复核对应资料。</p>
        </details>
        <div class="kb-row">
          <button @click="download" :disabled="!!busy">导出原文</button>
          <button @click="file?.click()" :disabled="!!busy||activeHere">导入新版 TXT</button>
        </div>
        <small>只有原著内容发生变化时才需要导入新版。旧版和已确认的资料会保留。</small>
        <p role="alert" v-if="error" class="kb-warn">{{error}}</p>
      </KnowledgeDialog>
      <KnowledgeDialog v-if="settings" title="搜索选项" @close="settings=false">
        <label>搜索范围
          <select v-model="draftCap" aria-label="搜索范围">
            <option :value="total">整部原著</option>
            <option v-for="c in chapters.slice(0,-1)" :key="c.number" :value="c.number">截至 {{c.title}}</option>
          </select>
        </label>
        <label>查找方式
          <select v-model="draftMode" aria-label="检索方式">
            <option value="hybrid">混合检索 · 关键词和相近剧情</option>
            <option value="text">只搜关键词</option>
          </select>
        </label>
        <small v-if="draftMode==='hybrid'&&models.reranker">找到多个候选片段后，可在结果中点「按需重排」。</small>
        <div class="kb-note kb-stack" v-if="now&&info">
          <strong>按剧情搜索（可选）</strong>
          <p>记得情节、想不起原话时，可以用自己的话搜索。首次准备会占用本机算力，期间可以阅读和搜关键词。想先分析章节，可在启动任务的窗口暂停准备。</p>
          <template v-if="models.embedding">
            <progress :max="info.total" :value="info.indexed"></progress>
            <div class="kb-row">
              <span>{{info.indexed===info.total?'已就绪':'已准备 '+percent+'%'}}</span>
              <button v-if="info.indexed<info.total" :disabled="!!busy||!!job.controller" class="kb-push" @click="index">{{info.indexed?'继续准备':'开启按剧情搜索'}}</button>
            </div>
          </template>
          <small v-else>本机尚未配置剧情搜索，仍可按关键词查找。</small>
          <details>
            <summary>技术详情</summary>
            <p>向量 {{info.indexed}} / {{info.total}} · {{models.embedding||'未配置'}} {{models.reranker}}</p>
            <small>启动工作区时设置本机服务地址 MESA_KB_EMBED_URL 和 MESA_KB_RERANK_URL。</small>
          </details>
        </div>
        <div class="kb-row"><button class="kb-primary kb-push" @click="applySearch">{{query.trim()?'应用并搜索':'完成'}}</button></div>
      </KnowledgeDialog>
    </template>
  </section>
</template>

<style scoped>
.book .start{display:flex;align-items:center;min-height:210px;padding:24px clamp(22px,2.2vw,36px)}
.copy{position:relative;max-width:58%;display:grid;gap:7px;grid-template-columns:minmax(0,1fr)}
.copy .eyebrow{display:flex;align-items:center;gap:6px;font-size:13px;color:var(--kb-accent)}
.copy h2{font-size:clamp(22px,2.05vw,29px);line-height:1.36;letter-spacing:.02em}
.copy p{font-size:15px;color:#c5d9d7;line-height:1.65;text-wrap:pretty}
.copy .kb-row{margin-top:10px}
.copy .kb-primary{display:inline-flex;gap:7px;align-items:center;padding:10px 18px}
.copy .kb-flat{color:#d1e7e4}
.book .book-tools{gap:5px}
.search-line{display:flex;align-items:center;gap:10px;border:1px solid var(--kb-line);border-radius:11px;background:#202127;padding:4px 5px 4px 15px;color:var(--kb-muted);margin-right:6px}
.search-line:focus-within{border-color:var(--kb-accent)}
.search-line input{flex:1;min-width:0;outline:none;background:none;border:0;padding:6px 0;color:var(--color-text-1)}
.search-line button{background:var(--color-bg-3);padding:5px 17px;border-radius:7px;border:1px solid var(--kb-line);color:var(--color-text-1);white-space:nowrap}
.notice{width:6px;height:6px;background:#f2b775;border-radius:50%}
.reader{display:grid;grid-template-columns:clamp(230px,25%,325px) minmax(0,1fr);background:#202126;border:1px solid var(--kb-line);border-radius:15px;overflow:hidden}
.directory,.chapter{min-width:0;display:flex;flex-direction:column}
.directory{background:#1c1d22;border-right:1px solid var(--kb-line);padding:14px 12px 10px;gap:10px}
.directory h3{font-size:16px}
.directory .kb-row{padding-left:8px;gap:6px}
.directory .kb-flat,.pager button{padding:4px 7px;font-size:13px}
.directory input{margin:0 5px;padding:7px 10px}
.directory .kb-item{padding:10px 12px;display:flex;align-items:center;gap:8px;color:#c7ccd6;margin:0 0 3px}
.directory .kb-item span{min-width:0;overflow-wrap:anywhere}
.directory .kb-item small{flex:none;margin-left:auto;color:var(--kb-accent);font-size:12px}
.directory .kb-scroll{flex:1;padding-right:4px;overscroll-behavior:contain}
.pager{display:flex;gap:9px;align-items:center;justify-content:space-between}
.reader .kb-scroll{max-height:none;min-height:0}
.chapter,.directory{height:clamp(420px,calc(100dvh - 438px),850px)}
.chapter-head{padding:20px 28px;border-bottom:1px solid var(--kb-line)}
.chapter-head h3{font-size:19px;line-height:1.4}
.chapter-head .pager{margin-left:auto}
.prose{padding:22px clamp(20px,3.4vw,60px);scrollbar-width:thin}
.prose .kb-prose{color:#d8dbe2;font-size:16px;line-height:2.05;max-width:46em;margin:0 auto;letter-spacing:.025em}
.prose .kb-prose+.kb-prose{margin-top:10px}
.prose .kb-note{margin-bottom:20px}
.prose .kb-note .kb-prose{margin:4px 0;font-size:14px}
.mobile-dir{display:none}
.book progress{width:100%;accent-color:var(--kb-accent)}
@media(max-width:1160px){
 .copy{max-width:68%}
 .book .kb-landscape{max-width:47%}
}
@media(max-width:760px){
 .book .start{padding:20px;min-height:0}
 .copy{max-width:100%;gap:6px}
 .book .kb-landscape{display:none}
 .copy p{font-size:14px}
 .copy .kb-row{gap:4px;margin-top:5px}
 .copy .kb-row button{padding:8px 10px}
 .book .book-tools{justify-content:space-between}
 .book .search-line{flex-basis:100%;margin:0}
 .book-tools .kb-flat{padding:6px}
 .reader{grid-template-columns:minmax(0,1fr)}
 .mobile-dir{display:block;padding:5px 9px;font-size:13px}
 .directory{display:none;border-right:0;border-bottom:1px solid var(--kb-line)}
 .directory.open{display:flex;height:335px}
 .chapter-head{padding:14px;gap:8px}
 .chapter-head h3{font-size:17px;flex-basis:140px}
 .chapter-head .pager{margin-left:0}
 .prose{padding:14px 17px}
 .prose .kb-prose{font-size:15px}
}
</style>
