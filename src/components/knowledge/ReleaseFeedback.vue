<script setup lang="ts">
import {computed,ref,watch} from 'vue'
import type {Work,SourceInfo,SourceRef} from '@/services/knowledge/types'
import {screenClock,type ScreenRelease} from '@/services/knowledge/screenReleases'
import {findScenes,latestFeedback,feedbackAppend,planFeedbackImport,type AudienceNote} from '@/services/knowledge/feedback'
import KnowledgeDialog from './KnowledgeDialog.vue'
const props=defineProps<{work:Work;info:SourceInfo|null;persist:(w:Work)=>Promise<Work>;initialId?:string}>()
const emit=defineEmits<{busy:[v:boolean];go:[tab:number,id?:string];source:[s:SourceRef]}>()
const versions=computed(()=>props.work.screenReleases?.slice().reverse()||[])
const query=ref(''),version=ref(''),limit=ref(20)
watch([()=>props.initialId,()=>props.work.id],()=>{
  version.value=versions.value.find(v=>v.id===props.initialId)?.id||''
  query.value=''
},{immediate:true})
watch([query,version],()=>{limit.value=20})
const scenes=computed(()=>findScenes(props.work,query.value,version.value))
const notes=computed(()=>latestFeedback(props.work).filter(n=>!version.value||n.releaseId===version.value))
const busy=ref(false),error=ref(''),draft=ref<AudienceNote>()
const preview=ref<ReturnType<typeof planFeedbackImport>>()
const importProblem=ref('')
async function readFeedbackFile(event:Event){
  const input=event.target as HTMLInputElement
  const file=input.files?.[0]
  input.value=''
  if(!file)return
  importProblem.value=''
  preview.value=undefined
  try{
    if(file.size>1024*1024)throw Error('反馈 JSON 文件最大 1 MiB。')
    preview.value=planFeedbackImport(props.work,JSON.parse(await file.text()))
  }catch(e){importProblem.value=(e as Error).message}
}
async function applyFeedbackFile(){
  const result=preview.value
  if(!result?.changes.length||busy.value)return
  if(result.baseRevision!==props.work.revision||result.work.id!==props.work.id){
    preview.value=undefined
    importProblem.value='作品已更新，请重新预览反馈文件。'
    return
  }
  busy.value=true;emit('busy',true)
  try{await props.persist(result.work);preview.value=undefined}
  catch(e){importProblem.value=(e as Error).message}
  finally{busy.value=false;emit('busy',false)}
}
const edited=computed(()=>versions.value.find(r=>r.id===draft.value?.releaseId))
const action=computed(()=>draft.value?.status==='withdrawn'?'确认撤回':draft.value?.version===1?'保存反馈':'保存更正')
const releaseName=(r:ScreenRelease)=>'第 '+r.order+' 集 · '+r.title+' · V'+r.version
const ratio=(n:AudienceNote)=>n.sample>0&&Number.isInteger(n.retained)&&n.retained>=0&&n.retained<=n.sample?
  '留存 '+(n.retained/n.sample*100).toFixed(1)+'% · 跳出 '+(n.sample-n.retained)+' 人（'+((1-n.retained/n.sample)*100).toFixed(1)+'%）':'请核对人数'
const range=(n:{start:number;end:number})=>screenClock(n.start)+' – '+screenClock(n.end)
function begin(releaseId:string,start:number,end:number){
  error.value=''
  draft.value={id:crypto.randomUUID(),version:1,status:'live',releaseId,start,end,channel:'',sample:0,retained:0,at:Date.now(),note:'',reason:''}
}
function revise(row:AudienceNote,remove=false){
  error.value=''
  draft.value={...row,status:remove?'withdrawn':'live',version:row.version+1,reason:''}
}
async function save(){
  if(busy.value||!draft.value)return
  busy.value=true;emit('busy',true);error.value=''
  try{
    const row=draft.value
    await props.persist(feedbackAppend(props.work,{...row,at:Date.now(),channel:row.channel.trim(),note:row.note.trim(),reason:row.reason.trim()}))
    draft.value=undefined
  }catch(e){error.value=(e as Error).message}
  finally{busy.value=false;emit('busy',false)}
}
</script>
<template>
  <section class="kb-stack kb-feedback">
    <header class="kb-row"><h2 class="kb-grow">发布复盘</h2><button @click="emit('go',22)">去对比试拍</button></header>
    <div v-if="!versions.length" class="kb-panel kb-stack">
      <h3>先选一版成片，再看观众在哪一镜离开</h3>
      <p>在成片追溯中锁定本地版本，就能按时间段记录观看样本。每次改剪保留自己的反馈。</p>
      <div><button class="kb-primary" @click="emit('go',21)">去成片追溯</button></div>
    </div>
    <template v-else>
      <div class="kb-panel kb-stack">
        <div class="kb-row">
          <input class="kb-grow" v-model="query" type="search" placeholder="搜时间码、镜头、设定或反馈，空格组合" aria-label="跨片段搜索">
          <select v-model="version" aria-label="发布版本"><option value="">全部发布版本</option>
            <option v-for="r in versions" :value="r.id" :key="r.id">{{releaseName(r)}}</option></select>
        </div>
        <label>导入反馈 JSON <input type="file" accept=".json,application/json" :disabled="busy" @change="readFeedbackFile"></label>
        <div v-if="preview" class="kb-stack">
          <small>新增 {{preview.changes.length}} 条，跳过 {{preview.duplicates}} 条重复记录</small>
          <ul v-if="preview.changes.length">
            <li v-for="n in preview.changes" :key="n.id+':'+n.version">
              {{releaseName(versions.find(r=>r.id===n.releaseId)!)}} · {{range(n)}} · {{n.channel}} ·
              {{n.imported?.batch}} · {{n.retained}} / {{n.sample}} 人 · {{n.status==='withdrawn'?'撤回':n.version>1?'更正':'录入'}}
            </li>
          </ul>
          <div class="kb-row">
            <button :disabled="busy||!preview.changes.length" @click="applyFeedbackFile">保存导入</button>
            <button :disabled="busy" @click="preview=undefined">关闭预览</button>
          </div>
        </div>
        <small v-if="importProblem" role="alert" class="kb-warn">{{importProblem}}</small>
        <small>{{scenes.length}} 个匹配片段 · 时间段可跨镜。每组样本单独列出，同一批观众可能重复出现。留存变化仅用于提出假设。</small>
      </div>
      <p v-if="!scenes.length">没有匹配的片段，试试其他关键词或切换版本。</p>
      <article v-for="{clip,release,notes:attached} in scenes.slice(0,limit)" :key="release.id+':'+clip.id" class="kb-panel kb-stack feedback-scene">
        <div class="kb-row"><small class="kb-grow">{{releaseName(release)}} · {{clip.model||'模型未知'}}</small><b>{{range(clip)}}</b></div>
        <div class="kb-row"><h3 class="kb-grow">{{clip.label}}</h3>
          <button @click="emit('go',21,release.id+'@'+clip.start)">查看成片</button>
          <button class="kb-primary" @click="begin(release.id,clip.start,clip.end)">记录样本</button>
        </div>
        <details v-if="clip.inputs.length"><summary>查看制作依据 · {{clip.inputs.length}}</summary>
          <div v-for="(i,j) in clip.inputs" :key="j"><p>{{i.title}} · {{i.text}}</p><button v-if="i.source" @click="emit('source',i.source)">核对原文</button></div>
        </details>
        <div v-for="n in attached" :key="n.id" class="observation">
          <div class="kb-row"><b class="kb-grow">{{n.channel}} · {{n.retained}} / {{n.sample}} 人 · {{ratio(n)}}</b>
            <button v-if="!n.imported" @click="revise(n)">更正</button><button v-if="!n.imported" @click="revise(n,true)">撤回</button></div>
          <small>{{range(n)}} · 记录 V{{n.version}} {{n.reason}}</small>
          <p v-if="n.note">{{n.note}}</p>
        </div>
      </article>
      <button v-if="scenes.length>limit" @click="limit+=20">再看 20 个片段</button>
      <details class="kb-panel" v-if="notes.length"><summary>所选版本的样本与更正历史 · {{notes.length}} 组</summary>
        <article v-for="n in (work.feedback||[]).slice().reverse().filter(n=>!version||n.releaseId===version)" :key="n.id+n.version">
          <strong>{{releaseName(versions.find(r=>r.id===n.releaseId)!)}} · {{range(n)}} · {{n.channel}} · {{n.retained}} / {{n.sample}} 人</strong>
          <p>{{n.status==='withdrawn'?'已撤回':n.version===1?'录入':'已更正'}} · V{{n.version}} · {{new Date(n.at).toLocaleString()}} {{n.reason}}</p>
          <small>{{n.note}}</small>
        </article>
      </details>
    </template>
    <KnowledgeDialog v-if="draft&&edited" :title="action" @close="!busy&&(draft=undefined)">
      <form class="kb-stack" @submit.prevent="save">
        <strong>{{releaseName(edited)}} · 全长 {{screenClock(edited.duration)}}</strong>
        <template v-if="draft.status==='live'">
          <div class="pair">
            <label>开始（秒）<input v-model.number="draft.start" type="number" step="any" min="0" :max="edited.duration" required></label>
            <label>结束（秒）<input v-model.number="draft.end" type="number" step="any" min="0" :max="edited.duration" required></label>
          </div>
          <label>样本来源<input name="channel" v-model="draft.channel" maxlength="100" required placeholder="如 周六内测 · 首次观看"></label>
          <div class="pair">
            <label>开始观看人数<input name="sample" type="number" min="1" step="1" v-model.number="draft.sample" required></label>
            <label>留到结束人数<input name="retained" type="number" min="0" step="1" :max="draft.sample" v-model.number="draft.retained" required></label>
          </div>
          <small>{{ratio(draft)}}</small>
          <label>观察与待验证的猜想<textarea name="note" v-model="draft.note" rows="2" maxlength="600" placeholder="例如，字幕出现时跳出较多，下次试试延长停留"></textarea></label>
        </template>
        <p v-else>{{range(draft)}} · {{draft.channel}} · {{draft.sample}} 人。撤回后仍可在历史中核对。</p>
        <label v-if="draft.version>1">本次操作原因<input name="reason" v-model="draft.reason" maxlength="300" required></label>
        <p v-if="error" role="alert" class="kb-warn">{{error}}</p>
        <button class="kb-primary" :disabled="busy">{{action}}</button>
      </form>
    </KnowledgeDialog>
  </section>
</template>
<style scoped>
.kb-feedback{overflow-wrap:anywhere}
.kb-feedback select,.kb-feedback input{min-width:0;max-width:100%}
.kb-feedback .feedback-scene{gap:12px;padding:18px}
.observation{background:#152d30;padding:12px;border-radius:9px;display:grid;gap:6px}
.pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.pair input{min-width:0;width:100%}
@media(max-width:600px){.kb-feedback select,.kb-feedback input{width:100%}.kb-feedback h3{flex-basis:100%}}
</style>
