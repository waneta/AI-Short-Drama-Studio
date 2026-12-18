<script setup lang="ts">
import {computed,nextTick,onBeforeUnmount,ref,shallowRef,watch} from 'vue'
import HomeIcon from '@/components/common/HomeIcon.vue'
import type {SourceInfo,Work} from '@/services/knowledge/types'
import {asIdea,discussionNotes,discussionRequest,type MemorySeed,type Turn} from '@/services/knowledge/discussion'
import {queryGraph} from '@/services/knowledge/graphApi'
import type {GraphPage} from '@/services/knowledge/graphTypes'
import {callLLM} from '@/services/ai/client'
import {getWork,sourceInfo} from '@/services/knowledge/api'
import {discussionKey} from '@/services/knowledge/drafts'
import {atlasNotes,type AtlasSelection} from '@/services/knowledge/storyAtlas'
import {reportNotes} from '@/services/knowledge/storyReport'
import {beginOperation} from '@/services/taskActivity'
const props=defineProps<{work:Work;info:SourceInfo|null;focusKey?:string;selection?:AtlasSelection}>()
const emit=defineEmits<{collect:[record:MemorySeed];graph:[key?:string];atlas:[];busy:[v:boolean]}>()
const graph=shallowRef<GraphPage>(),loading=ref(false),graphError=ref('')
const prompt=ref(''),error=ref(''),storageWarning=ref('')
const turns=shallowRef<Turn[]>([]),skip=ref<string[]>([]),excludePast=ref(false)
const ctl=shallowRef<AbortController>()
const key=computed(()=>discussionKey(props.work.id))
const revision=()=>props.work.revision
const edition=()=>props.info?.version||0
const scope=computed(()=>props.selection?JSON.stringify(props.selection):props.focusKey||'')
const current=(t:Turn)=>t.revision===revision()&&t.edition===edition()&&(t.scope||'')===scope.value
const thread=computed(()=>turns.value.filter(current))
const earlier=computed(()=>turns.value.filter(t=>!current(t)).reverse())
const recent=computed(()=>thread.value.slice(-3))
const composer=ref<HTMLTextAreaElement>(),stream=ref<HTMLElement>()
const questions=computed(()=>thread.value.length?[
  '把上一个想法改成一场没有对白的戏，写出关键动作。',
  '如果主角做出相反的选择，接下来会怎样？',
  '检查这个提案，有哪些地方和已有设定冲突？'
]:props.selection?.report?[
  '按动机、触发、选择和后果梳理这条线，逐点列出原文依据和证据缺口。',
  '哪些伏笔已回收？把建议和已有事实分开说明。',
  '这段角色转变缺少什么铺垫？用已有事件作证。'
]:props.selection?[
  '这段故事的转折在哪里？哪些地方还缺铺垫？',
  '沿着人物的选择，梳理这段剧情的因果。',
  '把这段改成一集漫剧，结尾停在哪里最吸引人？'
]:graph.value?.focus?[
  '从这条线索出发，设计一个意料之外又合理的反转。',
  '哪些细节适合提前埋下伏笔？',
  '不用旁白，怎么把这段故事拍出来？'
]:[
  '从一个小小的误会开始，设计一场有反转的相遇。',
  '给主角一个想要却不敢争取的目标。',
  '用三个镜头写一个悬念开场。'
])
const canSuggest=computed(()=>!prompt.value.trim()||questions.value.includes(prompt.value))
function start(text:string){
  if(ctl.value||!canSuggest.value)return
  prompt.value=text
  void nextTick(()=>composer.value?.focus())
}
function showLatest(){
  void nextTick(()=>{
    const el=stream.value,last=el?.lastElementChild as HTMLElement|undefined
    if(el&&last)el.scrollTop=last.offsetTop
  })
}
watch([thread,ctl],showLatest,{flush:'post',immediate:true})

const notes=computed(()=>props.selection?{notes:(props.selection.report?reportNotes:atlasNotes)(props.work,props.info,props.selection),more:0}:discussionNotes(props.work,props.info,graph.value))
const invalidRange=computed(()=>Boolean(props.selection&&!notes.value.notes.length))
const selected=computed(()=>notes.value.notes.filter(r=>!skip.value.includes(r.id)))
const storeError=()=>storageWarning.value='本标签页无法保存讨论。离开前请复制需要的内容。'
watch(key,id=>{
  error.value=storageWarning.value=prompt.value=''
  turns.value=[]
  try{
    const data=JSON.parse(sessionStorage.getItem(id)||'null')
    if(typeof data?.prompt==='string')prompt.value=data.prompt
    if(Array.isArray(data?.turns))turns.value=data.turns.filter((t:Turn)=>t&&typeof t.prompt==='string'&&typeof t.answer==='string').slice(-10)
  }catch{storeError()}
},{immediate:true,flush:'sync'})
watch([turns,prompt],()=>{
  try{
    if(!turns.value.length&&!prompt.value)sessionStorage.removeItem(key.value)
    else sessionStorage.setItem(key.value,JSON.stringify({turns:turns.value,prompt:prompt.value}))
  }catch{storeError()}
})
watch([()=>props.focusKey,revision,edition,scope,key],async([focus],_,cleanup)=>{
  let stale=false
  cleanup(()=>{stale=true})
  graph.value=undefined;graphError.value='';loading.value=false;skip.value=[];excludePast.value=false
  if(!focus||props.selection)return
  loading.value=true
  try{
    const p=await queryGraph(props.work,props.info,{focus})
    if(stale)return
    if(!p.focus)throw Error('所选资料已变更，请回图谱重新选择。')
    graph.value=p
  }catch(e:any){if(!stale)graphError.value=e.message}
  finally{if(!stale)loading.value=false}
},{immediate:true})
function include(id:string){
  skip.value=skip.value.includes(id)?skip.value.filter(x=>x!==id):[...skip.value,id]
}
function clear(){
  if(!ctl.value&&confirm('清除本标签页中该作品的讨论和输入？已保存的作品记忆会保留。')){
    turns.value=[];prompt.value='';error.value=''
  }
}
async function ask(){
  if(ctl.value||loading.value||graphError.value||invalidRange.value||!prompt.value.trim())return
  const work=props.work,rev=work.revision,v=edition(),question=prompt.value.trim(),topic=scope.value
  const notes=selected.value,history=excludePast.value?[]:recent.value
  if(!confirm('将作品名、当前问题、选中的 '+notes.length+' 条资料和 '+history.length+' 轮讨论发送给设置中的文字模型，可能产生费用。继续吗？'))return
  let operation:()=>void
  try{operation=beginOperation('一起构思')}catch(e:any){error.value=e.message;return}
  const controller=new AbortController()
  ctl.value=controller;error.value='';emit('busy',true)
  async function check(){
    const [w,info]=await Promise.all([getWork(work.id),sourceInfo(work.id)])
    controller.signal.throwIfAborted()
    if(w.revision!==rev||(info?.version||0)!==v||props.work.id!==work.id||revision()!==rev||edition()!==v||scope.value!==topic)
      throw Error('作品或原著已更新。请刷新作品，核对后重新讨论。')
  }
  try{
    const messages=discussionRequest(work,props.info,question,history,notes)
    await check()
    const response=await callLLM({messages,signal:controller.signal,skipProjectContext:true,maxTokens:2500,temperature:0.7,singleAttempt:true})
    controller.signal.throwIfAborted()
    await check()
    if(!response.content?.trim()||response.finishReason==='length')throw Error('未收到完整建议，请缩小问题范围。')
    turns.value=[...turns.value,{id:crypto.randomUUID(),at:Date.now(),prompt:question,answer:response.content.trim(),
      revision:rev,edition:v,used:notes.map(n=>n.label),scope:topic}].slice(-10)
    prompt.value=''
  }catch(e:any){error.value=controller.signal.aborted?'已停止等待，已发出的请求仍可能计费。':e.message}
  finally{operation();ctl.value=undefined;emit('busy',false)}
}
onBeforeUnmount(()=>ctl.value?.abort())
</script>
<template>
  <section class="discussion kb-stack">
    <header class="kb-row">
      <h2 class="kb-grow">一起构思</h2>
      <button class="kb-flat" :disabled="!!ctl" @click="emit('atlas')"><HomeIcon name="library" :size="16"/>从全剧选范围</button>
      <button class="kb-flat" :disabled="!!ctl" @click="emit('graph',graph?.focus?.key)"><HomeIcon name="canvas" :size="16"/>从图谱选题</button>
    </header>
    <div class="desk">
      <div class="topic" :class="{compact:thread.length}">
        <span class="quill"><HomeIcon name="edit" :size="thread.length?18:26"/></span>
        <div>
          <h3 v-if="selection">{{notes.notes[0]?.label||'所选范围已变化，请重新选择'}}</h3>
          <h3 v-else>{{graph?.focus?'围绕「'+graph.focus.title+'」想故事':loading?'正在读取图谱…':thread.length?'自由构思':'从一句想法开始'}}</h3>
          <small>作者视角 · 可能涉及后续剧情，AI 提案需由你决定是否采用。</small>
        </div>
      </div>
      <div class="stream" v-if="thread.length||ctl" ref="stream" aria-label="当前话题的讨论" aria-live="polite">
        <article v-for="t in thread" :key="t.id">
          <p class="question kb-prose">{{t.prompt}}</p>
          <div class="proposal">
            <div class="kb-row"><HomeIcon name="wand" :size="16"/><b>AI 提案</b>
              <small>{{new Date(t.at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})}}</small>
            </div>
            <p class="kb-prose">{{t.answer}}</p>
            <div class="kb-row">
              <details v-if="t.used?.length" class="kb-grow">
                <summary>当时参考了 {{t.used.length}} 条资料</summary>
                <small>{{t.used.join('、')}}</small>
              </details>
              <button class="kb-flat kb-push" :disabled="!!ctl" @click="emit('collect',asIdea(t.answer,t))"><HomeIcon name="plus" :size="15"/>整理为记忆草稿</button>
            </div>
          </div>
        </article>
        <article v-if="ctl">
          <p class="question kb-prose">{{prompt.trim()}}</p>
          <small role="status">正在构思，等待文字模型回复…</small>
        </article>
      </div>
      <div v-if="!thread.length&&!ctl" class="starters" aria-label="起手问题">
        <button v-for="(q,i) in questions" :key="q" :disabled="!canSuggest||loading" :aria-pressed="prompt===q" @click="start(q)">
          <HomeIcon :name="i===0?'wand':i===1?'star':'film'" :size="20"/>
          <span>{{q}}</span>
        </button>
      </div>
      <div class="compose">
        <textarea ref="composer" v-model="prompt" rows="3" maxlength="2500" aria-label="构思想法" :disabled="!!ctl"
          :placeholder="thread.length?'继续讨论，或提出另一种可能…':'写一句人物设定、一个转折，或先选上面的问题…'"></textarea>
        <div class="kb-row actions">
          <button class="kb-flat" @click="emit('collect',asIdea(prompt))" :disabled="!prompt.trim()||!!ctl">
            <HomeIcon name="script" :size="16"/>记为创意草稿
          </button>
          <small v-if="prompt.length" class="kb-push">{{prompt.length}} / 2500</small>
          <button v-if="ctl" class="stop" @click="ctl.abort()">停止讨论</button>
          <button v-else class="kb-primary" :class="{'kb-push':!prompt.length}" :disabled="loading||!!graphError||invalidRange||!prompt.trim()" @click="ask">
            <HomeIcon name="wand" :size="16"/>和 AI 讨论
          </button>
        </div>
      </div>
      <div class="delivery">
        <details class="references" v-if="notes.notes.length">
          <summary>本轮参考 · 已选 {{selected.length}} / {{notes.notes.length}} 条</summary>
          <div class="kb-row ref-tools">
            <small class="kb-grow">{{notes.more?'只列出最近 10 条确认记忆，另有 '+notes.more+' 条未带入。':'取消勾选即可排除资料。'}}</small>
            <button :disabled="!!ctl" class="kb-flat" @click="skip=selected.length?notes.notes.map(n=>n.id):[]">{{selected.length?'全部排除':'全选'}}</button>
          </div>
          <div class="kb-scroll">
            <div v-for="n in notes.notes" :key="n.id" class="ref-item">
              <label class="kb-inline"><input type="checkbox" :disabled="!!ctl" :checked="!skip.includes(n.id)" @change="include(n.id)">{{n.label}}</label>
              <p class="kb-prose">{{n.value}}</p>
              <button v-if="selection?.report&&n.id.startsWith('event:')" class="kb-flat" :disabled="!!ctl" @click="emit('graph',n.id)">看事件依据 ↗</button>
            </div>
          </div>
        </details>
        <small v-else>本轮未附作品资料</small>
        <label v-if="recent.length" class="kb-inline past"><input type="checkbox" v-model="excludePast" :disabled="!!ctl">本轮不带上文（最近 {{recent.length}} 轮）</label>
        <small>记草稿无需 AI，发送前会再次确认。</small>
      </div>
      <p v-if="error||graphError||storageWarning" class="kb-warn" role="alert">{{error||graphError||storageWarning}}</p>
      <div v-if="thread.length&&!prompt.trim()&&!ctl" class="continuations">
        <button v-for="q in questions" :key="q" @click="start(q)">{{q}}</button>
      </div>
      <footer v-if="turns.length">
        <div class="kb-row">
          <small class="kb-grow">本标签页保留最近 10 轮讨论。</small>
          <button class="kb-flat" :disabled="!!ctl" @click="clear"><HomeIcon name="trash" :size="14"/>清空讨论</button>
        </div>
        <details v-if="earlier.length">
          <summary>其他话题与旧版本 · {{earlier.length}} 轮，仅供回看</summary>
          <article v-for="t in earlier" :key="t.id">
            <small>{{new Date(t.at).toLocaleString('zh-CN')}} · 作品修订 {{t.revision}}</small>
            <p class="kb-prose">{{t.prompt}}</p>
            <p class="kb-prose">{{t.answer}}</p>
            <small v-if="t.used?.length">当时参考了 {{t.used.join('、')}}</small>
            <button class="kb-flat" :disabled="!!ctl" @click="emit('collect',asIdea(t.answer,t))">整理为记忆草稿</button>
          </article>
        </details>
      </footer>
    </div>
  </section>
</template>
<style scoped>
.discussion{container-type:inline-size;overflow-wrap:anywhere}
.discussion header{padding-bottom:12px;border-bottom:1px solid var(--kb-line)}
.discussion .desk{width:min(100%,850px);justify-self:center;display:grid;grid-template-columns:minmax(0,1fr);gap:16px}
.desk .topic{display:flex;align-items:center;gap:16px;margin:40px 0 12px}
.topic .quill{display:grid;place-items:center;background:#80dfce12;color:var(--kb-accent);border:1px solid #80dfce38;border-radius:16px;width:54px;height:54px;flex:none}
.topic h3{font-size:23px;letter-spacing:.02em;margin-bottom:4px}
.topic.compact{margin:6px 0 0;gap:12px}
.compact .quill{width:38px;height:38px;border-radius:12px}
.compact h3{font-size:17px;margin-bottom:0}
.starters{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin-bottom:8px}
.starters button{text-align:left;padding:18px;display:grid;gap:16px;align-content:start;border-radius:14px;background:linear-gradient(125deg,#1f2d36,#1b222d);color:#d9e4eb;line-height:1.7}
.starters button:nth-child(2){background:linear-gradient(125deg,#272739,#1d222d)}
.starters button:nth-child(3){background:linear-gradient(125deg,#302b29,#20232d)}
.starters svg{color:var(--kb-accent)}
.starters button:nth-child(2) svg{color:#c5b2ef}
.starters button:nth-child(3) svg{color:#e6bd85}
.starters button[aria-pressed=true],.starters button:not(:disabled):hover{border-color:#80dfce90;color:#fff}
.desk .compose{background:#1c2430;border-radius:18px;border:1px solid #435465;padding:14px 17px 12px;box-shadow:0 12px 42px #030b121f}
.compose:focus-within{border-color:#80dfce94;box-shadow:0 0 0 3px #80dfce0c}
.compose textarea{border:0;outline:0;width:100%;display:block;padding:4px;background:transparent;min-height:95px;font-size:16px;line-height:1.8;color:#ebf1f5}
.compose .actions{margin-top:6px;padding-top:10px;border-top:1px solid var(--kb-line)}
.actions .kb-primary,.actions .stop{display:flex;align-items:center;justify-content:center;gap:8px;padding:10px 18px}
.actions .kb-flat{padding-inline:2px}
.delivery{display:flex;gap:10px 16px;flex-wrap:wrap;align-items:center;font-size:13px;color:var(--kb-muted)}
.delivery>small:last-child{margin-left:auto}
.delivery .references[open]{flex-basis:100%}
.discussion summary{color:#b5c3d5;font-size:13px;cursor:pointer}
.references summary{color:var(--kb-accent)}
.references .ref-tools{margin-top:10px}
.references .kb-scroll{max-height:290px}
.ref-item{padding-block:12px;border-top:1px solid var(--kb-line)}
.ref-item label.kb-inline{align-items:baseline;flex-wrap:nowrap;color:#d9e4eb}
.ref-item input{flex:none}
.ref-item p{margin:4px 0 0 23px;line-height:1.7;color:#acb8ca}
.stream{position:relative;max-height:clamp(280px,42vh,540px);overflow:auto;scrollbar-width:thin;padding-right:8px}
.stream article{display:grid;grid-template-columns:minmax(0,1fr);gap:20px;padding:12px 0 14px;border:0}
.stream .question{background:#233e40;border:1px solid #80dfce17;color:#dff8f3;max-width:88%;justify-self:end;padding:12px 18px;border-radius:18px 18px 4px 18px;line-height:1.75}
.proposal b,.proposal svg{color:#c5b2ef}
.proposal p{font-size:15px;padding:10px 0;color:#dde6ef;line-height:1.85}
.proposal button,footer button{font-size:13px}
.continuations{display:flex;flex-wrap:wrap;gap:8px}
.continuations button{padding:6px 10px;text-align:left;font-size:13px;border-radius:12px;background:transparent;color:#b8c7db}
footer{margin-top:8px;padding-top:8px;border-top:1px solid var(--kb-line)}
footer article{display:grid;gap:8px}
footer article button{justify-self:start}
@container(max-width:610px){
  .discussion header{gap:4px}
  .discussion header h2{flex-basis:100%}
  .discussion header button{padding:4px 6px;font-size:13px}
  .desk .topic{margin:4px 0;align-items:start;gap:10px}
  .topic h3{font-size:19px}
  .topic .quill{width:36px;height:36px;border-radius:10px}
  .topic svg{width:18px}
  .starters{grid-template-columns:minmax(0,1fr);gap:7px;margin:0}
  .starters button{display:flex;align-items:center;gap:10px;padding:10px 12px;text-align:left;font-size:13px}
  .desk .compose{padding:10px 12px}
  .actions{gap:5px}
  .actions :is(.kb-flat,.kb-primary){padding:7px;font-size:13px}
  .actions small{display:none}
  .actions .kb-primary,.actions .stop{margin-left:auto}
  .delivery>small:last-child{margin:0}
}
</style>
