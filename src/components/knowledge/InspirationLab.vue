<script setup lang="ts">
import {computed,nextTick,ref,shallowRef,watch} from 'vue'
import type {SourceInfo,SourceRef,Work} from '@/services/knowledge/types'
import {clock,history,labAppend,labFind,labSources,labUses,purposes,referencedBy,type LabSource} from '@/services/knowledge/lab'
import {checkLabVersion,hashOf,inspectLabFile,saveMedia,readLabMedia,type LabFile} from '@/services/knowledge/labMedia'
import {decodeNovel,getPersonalLab} from '@/services/knowledge/api'
import {withOperation} from '@/services/taskActivity'
import AuthorEmpty from './AuthorEmpty.vue'
import LabMedia from './LabMedia.vue'
import LabExperiment from './LabExperiment.vue'
import LabVision from './LabVision.vue'
const props=defineProps<{personal?:boolean;work:Work;info:SourceInfo|null;persist:(w:Work)=>Promise<Work>}>()
const emit=defineEmits<{close:[];busy:[flag:boolean];go:[tab:number,id?:string];source:[s:SourceRef]}>()
const tab=ref<'sources'|'trials'>('sources'),prefill=ref(''),focus=ref(''),query=ref(''),kind=ref('')
const pool=shallowRef<Work>(),trialId=ref('')
const shelf=computed(()=>pool.value||props.work)
const personalShelf=computed(()=>props.personal||!!pool.value)
const sources=computed(()=>labSources(shelf.value))
const found=computed(()=>labFind(shelf.value,query.value,kind.value))
const current=computed(()=>found.value.find(r=>r.id===focus.value)||found.value[0])
const related=computed(()=>current.value?referencedBy(shelf.value,current.value.id):[])
const versions=computed(()=>history(shelf.value,'source').filter(r=>r.id===current.value?.id).reverse())
const limit=ref(30),draft=ref<LabSource>(),file=shallowRef<LabFile>(),error=ref(''),busy=ref(false)
const chooser=ref<HTMLInputElement>(),panel=ref<HTMLElement>()
const filters={note:'笔记',image:'图片',video:'视频',audio:'音频'}
const editMode=computed(()=>draft.value&&draft.value.version>1)
function show(){
  if(matchMedia('(max-width:780px)').matches)void nextTick(()=>panel.value?.scrollIntoView({block:'start'}))
}
function choose(id:string){
  focus.value=id;error.value='';show()
}
function selectVisual(id:string){
  query.value=kind.value=''
  choose(id)
}
function begin(s?:LabSource){
  error.value='';file.value=undefined
  draft.value=s?{...JSON.parse(JSON.stringify(s)),version:s.version+1}:
    {type:'source',id:crypto.randomUUID(),version:1,at:Date.now(),note:'',noteHash:'',title:'',purpose:'表演',origin:'作者手记',rights:[]}
  show()
}
function cancel(){draft.value=undefined;file.value=undefined;error.value=''}
function shoot(){
  if(!current.value)return
  trialId.value='';prefill.value=current.value.id;tab.value='trials'
}
function seeTrial(id:string){
  trialId.value=id;prefill.value='';tab.value='trials'
}
function togglePool(){
  void run(async()=>{
    pool.value=pool.value?undefined:await getPersonalLab()
    kind.value=query.value=focus.value=''
  })
}
function copyHere(s:LabSource){
  if(!pool.value||!confirm('将「'+s.title+'」的笔记和素材原件复制到「'+props.work.title+'」？副本仅供查阅，后续修改与授权互不联动。'))return
  void run(async()=>{
    const fresh=await getPersonalLab()
    const latest=labSources(fresh).find(r=>r.id===s.id)
    if(!latest||latest.version!==s.version)throw Error('个人灵感夹有更新，请返回作品再重新选取。')
    const w=props.work
    await checkLabVersion(w,props.info)
    const copy:LabSource={...latest,id:crypto.randomUUID(),version:1,at:Date.now(),rights:[],
      copied:{id:s.id,version:s.version,noteHash:s.noteHash}}
    if(latest.media){
      const data=await readLabMedia(fresh,latest.media)
      copy.media={...latest.media,key:'lab_'+crypto.randomUUID()}
      await saveMedia(w,{media:copy.media,data})
    }
    await props.persist(labAppend(w,copy))
    pool.value=undefined;kind.value=query.value='';choose(copy.id)
  })
}
function closeShelf(){
  if(!draft.value||confirm('离开后将放弃这条未保存的灵感，继续吗？'))emit('close')
}
watch([query,kind],()=>limit.value=30)
watch(()=>props.work.id,()=>{cancel();pool.value=undefined;tab.value='sources';query.value=kind.value=focus.value=prefill.value=trialId.value=''})
function activity(next:boolean){busy.value=next;emit('busy',next)}
async function run(fn:()=>Promise<void>){
  if(busy.value)return
  error.value='';activity(true)
  try{await withOperation('灵感素材',fn)}
  catch(e:any){error.value=e?.message||'操作未完成，请检查文件。'}
  finally{activity(false)}
}
async function pick(f?:File){
  if(chooser.value)chooser.value.value=''
  if(!f||editMode.value)return
  await run(async()=>{
    if(f.size>1024*1024&&/\.(txt|md)$/i.test(f.name))throw Error('请选择短笔记，长篇原著请从阅读页导入。')
    const text=/\.(txt|md)$/i.test(f.name)?await decodeNovel(f):undefined
    if(text!==undefined&&text.length>4000)throw Error('一条笔记最多 4,000 字，请分段导入。')
    const loaded=text===undefined?await inspectLabFile(f,f.name):undefined
    if(!draft.value)begin()
    const d=draft.value!
    file.value=loaded
    if(!d.title)d.title=f.name.replace(/\.[^.]+$/,'').slice(0,120)
    d.origin=f.name.slice(0,256)
    if(text!==undefined)d.note=text
    d.media=loaded?.media
    d.range=d.media?.duration?[0,d.media.duration]:undefined
    d.box=undefined;d.frame=d.media?.kind==='video'?0:undefined
    d.rights=[]
  })
}
function save(){
  if(!draft.value)return
  const captured:LabSource=JSON.parse(JSON.stringify(draft.value))
  void run(async()=>{
    const w=props.work
    captured.note=captured.note.trim()
    captured.title=captured.title.trim()||captured.note.split('\n')[0].slice(0,40)
    captured.noteHash=await hashOf(captured.note);captured.at=Date.now()
    const next=labAppend(w,captured)
    if(editMode.value&&history(w,'trial').some(t=>t.refs.some(r=>r.id===captured.id&&r.version===captured.version-1))&&
      !confirm('新版本将停止旧版试拍与经验的后续引用，原有评价仍可追溯。继续保存？'))return
    if(file.value){await checkLabVersion(w,props.info);await saveMedia(w,file.value)}
    await props.persist(next)
    cancel()
    kind.value=query.value='';choose(captured.id)
  })
}
function switchPage(next:'sources'|'trials'){
  if(next===tab.value||busy.value)return
  if(draft.value&&!confirm('离开后将放弃这条未保存的灵感，继续吗？'))return
  cancel();pool.value=undefined;trialId.value=prefill.value=kind.value=query.value='';tab.value=next
}
</script>
<template>
  <section class="lab kb-stack">
    <header class="kb-row">
      <h2 class="kb-grow">{{personalShelf?'个人灵感夹':'灵感与试拍'}}</h2>
      <button v-if="personal" :disabled="busy" @click="closeShelf">返回</button>
      <button v-else-if="pool" :disabled="busy" @click="togglePool">返回本作灵感夹</button>
      <nav v-else class="kb-row">
        <button :disabled="busy" :aria-pressed="tab==='sources'" @click="switchPage('sources')">灵感夹 · {{sources.length}}</button>
        <button :disabled="busy" :aria-pressed="tab==='trials'" @click="switchPage('trials')">对照试拍 · {{history(work,'trial').length}}</button>
      </nav>
    </header>
    <small v-if="personalShelf">{{pool?'选择一条灵感，复制到「'+work.title+'」。副本与个人夹分开保存，默认仅供查阅。':'先收藏，不会自动发送给模型。开始创作后，到作品的「灵感与试拍」中选取副本。'}}</small>
    <LabExperiment v-if="tab==='trials'&&!personalShelf" :initial-trial="trialId" :work="work" :info="info" :persist="persist" :prefill="prefill"
      @busy="activity" @sources="switchPage('sources');choose($event)" @go="emit('go',$event)"/>
    <template v-else>
      <input v-if="!pool" ref="chooser" hidden type="file" aria-label="导入灵感文件" accept=".txt,.md,image/png,image/jpeg,image/webp,image/gif,video/*,audio/*"
        @change="pick(($event.target as HTMLInputElement).files?.[0])">
      <div v-if="error" class="kb-warn" role="alert">{{error}}</div>
      <form v-if="draft" class="kb-panel kb-stack edit" @submit.prevent="save">
        <header class="kb-row"><h3 class="kb-grow">{{editMode?'修订标注与用途':'记录灵感'}}</h3>
          <button type="button" class="kb-flat" :disabled="busy" @click="cancel">取消</button></header>
        <fieldset :disabled="busy" class="kb-stack">
          <div v-if="!editMode" class="kb-row">
            <button type="button" @click="chooser?.click()">{{draft.media?'换一份素材':'导入本机文件'}}</button>
            <small>短笔记 .txt / .md，或 256 MiB 以内的图片、视频、声音</small>
          </div>
          <LabMedia v-if="draft.media" :work="work" :media="draft.media" :source="draft" :file="file?.data" edit
            @select="Object.assign(draft!,$event)"/>
          <label>观察与灵感<textarea v-model="draft.note" aria-label="观察与灵感" maxlength="4000" rows="4" required
            placeholder="喜欢哪一刻？可以粘贴该段对白，或记下想借鉴的节奏。"/></label>
          <div class="kb-form">
            <label>标题<input v-model="draft.title" aria-label="灵感标题" maxlength="120" placeholder="留空用第一行"></label>
            <label>来源<input required v-model.trim="draft.origin" aria-label="灵感来源" maxlength="256"></label>
            <label>用途<select v-model="draft.purpose" aria-label="灵感用途"><option v-for="k in purposes" :key="k">{{k}}</option></select></label>
          </div>
          <div v-if="!personalShelf" class="kb-note kb-stack">
            <div class="kb-row"><strong>本作可查阅</strong>
              <label class="kb-inline" v-for="(label,key) in labUses" :key="key">
                <input type="checkbox" v-model="draft.rights" :value="key">{{label}}
              </label>
            </div>
            <small>只勾选你拥有的用途。试拍需要制作授权。调用模型另须模型授权并确认实际输入。取消勾选、保存新版本即可撤回。这里不会自动发布。</small>
          </div>
          <div class="kb-row"><button class="kb-primary kb-push">{{busy?'正在处理…':editMode?'保存新版本':'保存灵感'}}</button></div>
        </fieldset>
      </form>
      <AuthorEmpty v-else-if="pool&&!sources.length" title="个人灵感夹还是空的" kind="memory"
        description="可以从全剧知识库进入个人灵感夹，先记下未归属作品的灵感。"/>
      <AuthorEmpty v-else-if="!sources.length" title="留住某一刻" kind="memory"
        description="圈出一段运镜、一个神情，或写下一个想法。先收藏，确定用途再拍。">
        <div class="kb-row"><button class="kb-primary" :disabled="busy" @click="begin()">写一条笔记</button>
          <button :disabled="busy" @click="chooser?.click()">导入本机文件</button>
          <button v-if="!personalShelf" :disabled="busy" @click="togglePool">从个人灵感夹选取</button></div>
      </AuthorEmpty>
      <template v-else>
        <div class="kb-row">
          <input type="search" class="kb-grow" aria-label="查找灵感" v-model="query" placeholder="搜观察、对白、用途、文件或时间码">
          <select aria-label="素材类别" v-model="kind"><option value="">全部素材</option>
            <option v-for="(label,key) in filters" :key="key" :value="key">{{label}}</option>
          </select>
          <button v-if="!personalShelf" :disabled="busy" @click="togglePool">从个人灵感夹选取</button>
          <button v-if="!pool" class="kb-primary" @click="begin()" :disabled="busy">新建灵感</button>
        </div>
        <LabVision v-if="!personalShelf" :work="work" :disabled="busy" @busy="activity" @select="selectVisual"/>
        <div v-if="current" class="kb-columns">
          <aside class="kb-panel kb-scroll">
            <button class="kb-item" v-for="s in found.slice(0,limit)" :key="s.id" :aria-pressed="current.id===s.id" @click="choose(s.id)">
              <small>{{filters[s.media?.kind||'note']}} · {{s.purpose}}</small>
              <strong>{{s.title}}</strong>
              <small v-if="s.range">{{clock(s.range[0])}} — {{clock(s.range[1])}}</small>
            </button>
            <button v-if="found.length>limit" @click="limit+=30">再看 30 项</button>
          </aside>
          <section class="kb-stack kb-panel detail" ref="panel">
            <div class="kb-row">
              <small class="kb-grow">{{filters[current.media?.kind||'note']}} · {{current.purpose}} · V{{current.version}}</small>
              <button v-if="!pool" @click="begin(current)" class="kb-flat" :disabled="busy">{{personal?'编辑标注':'编辑标注与用途'}}</button>
            </div>
            <h3>{{current.title}}</h3>
            <LabMedia v-if="current.media" :key="current.id+current.version" :work="shelf" :media="current.media" :source="current"/>
            <p class="kb-prose">{{current.note}}</p>
            <small v-if="current.copied">来自个人灵感夹 V{{current.copied.version}} · 独立副本，授权不联动</small>
            <div v-if="personalShelf" class="kb-row">
              <small class="kb-grow">{{current.origin}} · 仅供查阅</small>
              <button v-if="pool" :disabled="busy" class="kb-primary" @click="copyHere(current)">复制到本作</button>
            </div>
            <div v-else class="kb-row">
              <small class="kb-grow">{{current.origin}} · {{current.rights.map(r=>labUses[r]).join('、')||'仅本作查阅'}}</small>
              <button v-if="current.rights.includes('make')" class="kb-primary" :disabled="busy" @click="shoot">用它试拍 ↗</button>
              <button v-else :disabled="busy" @click="begin(current)">确认试拍用途</button>
            </div>
            <div v-if="related.length" class="kb-stack">
              <strong>用到这份灵感的试拍 · {{related.length}}</strong>
              <button :disabled="busy" v-for="item in related" :key="item.trial.id" @click="seeTrial(item.trial.id)">
                {{item.trial.name}} · V{{item.version}} · {{item.review?(item.review.winner===-1?'未采用':'已选 '+String.fromCharCode(65+item.review.winner)):'待评选'}} ↗
              </button>
            </div>
            <details :key="current.id">
              <summary>来源和版本 · {{versions.length}}</summary>
              <article v-for="s in versions" :key="s.version" class="kb-stack">
                <strong>V{{s.version}} · {{s.title}} · {{s.origin}}</strong>
                <small>{{new Date(s.at).toLocaleString()}}　{{s.rights.map(r=>labUses[r]).join('、')||'仅查阅'}}</small>
                <p class="kb-prose">{{s.note}}</p>
                <small v-if="s.range">{{clock(s.range[0])}} — {{clock(s.range[1])}}</small>
                <small>笔记 SHA-256 · {{s.noteHash}}</small>
                <small v-if="s.media">原件 SHA-256 · {{s.media.hash}}</small>
              </article>
            </details>
          </section>
        </div>
        <p v-else>这组条件没有匹配的灵感。可换个关键词，或选择全部素材。</p>
      </template>
    </template>
  </section>
</template>
<style scoped>
.lab nav{gap:0;background:#131923;padding:4px;border-radius:11px}
.lab nav button{border:0;background:none;color:var(--kb-muted);padding:8px 14px}
.lab nav button[aria-pressed=true]{background:#233e42;color:var(--kb-accent)}
.lab fieldset{border:0;margin:0;padding:0}
.lab aside{padding:10px}
.lab .detail{background:linear-gradient(160deg,#1c3036,#1c222d 54%)}
.lab details{border-top:1px solid var(--kb-line);padding-top:14px;color:var(--kb-muted);overflow-wrap:anywhere}
.lab .kb-item[aria-pressed=true] strong{color:var(--kb-accent)}
.lab .kb-item strong{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
@media(max-width:620px){.lab nav button{padding:7px 10px}.lab nav{width:100%}.lab nav button{flex:1}.lab .kb-inline{min-width:45%}}
</style>
