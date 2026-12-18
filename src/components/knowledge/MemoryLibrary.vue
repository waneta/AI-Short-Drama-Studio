<script setup lang="ts">
import {computed,ref,shallowRef,watch} from 'vue'
import type {Work,SourceInfo,WorkSummary} from '@/services/knowledge/types'
import {latestMemories} from '@/services/knowledge/workMemories'
import {memoryKinds} from '@/services/knowledge/memoryTypes'
import {shareable,offers,reasonUnavailable,type Grant,type Receipt,type Invitation} from '@/services/knowledge/grants'
import {incoming} from '@/services/knowledge/grantsApi'
import KnowledgeDialog from './KnowledgeDialog.vue'
const props=defineProps<{work:Work;works:WorkSummary[];info:SourceInfo|null;persist:(w:Work)=>Promise<Work>}>()
const emit=defineEmits<{busy:[v:boolean];go:[tab:number];memory:[id?:string]}>()
const items=computed(()=>latestMemories(props.work).filter(m=>shareable(props.work,m)))
const issued=computed(()=>offers(props.work).reverse())
const targets=computed(()=>props.works.filter(w=>w.id!==props.work.id))
const received=shallowRef<Invitation[]>([]),loading=ref(false),busy=ref(false)
const error=ref(''),issue=ref(false),subject=ref(''),recipient=ref(''),ip=ref(''),until=ref('')
const review=ref<Invitation>(),reason=ref(''),op=ref<Receipt['decision']>('accept')
const chosen=computed(()=>items.value.find(m=>m.id===subject.value))
const stamp=()=>({id:crypto.randomUUID(),at:Date.now()})
const names={accept:'已接收',decline:'已拒绝',stop:'已停用'}
const date=(n?:number)=>n?new Date(n).toLocaleString('zh-CN')+' 到期':'长期有效'
const title=(id:string)=>props.works.find(w=>w.id===id)?.title||'作品已移除'
let token=0
async function refresh(){
  const id=++token
  loading.value=true;error.value='';received.value=[]
  try{const list=await incoming(props.work);if(id===token)received.value=list}
  catch(e){if(id===token)error.value=(e as Error).message}
  finally{if(id===token)loading.value=false}
}
watch(()=>[props.work.id,props.work.revision],refresh,{immediate:true})
async function save(row:Grant|Receipt){
  if(busy.value)return
  busy.value=true;emit('busy',true);error.value=''
  try{
    const w=props.work
    await props.persist('kind' in row?{...w,grants:[...w.grants||[],row]}:{...w,receipts:[...w.receipts||[],row]})
    review.value=undefined;issue.value=false
  }catch(e){error.value=(e as Error).message}
  finally{busy.value=false;emit('busy',false)}
}
function start(){
  error.value='';issue.value=true;subject.value=items.value[0]?.id||''
  recipient.value=targets.value.length===1?targets.value[0].id:'';ip.value=until.value=''
}
function send(){
  if(!chosen.value||!recipient.value)return
  void save({...stamp(),kind:'offer',memoryId:subject.value,version:chosen.value.version,
    targetId:recipient.value,ip:ip.value.trim()||undefined,expires:until.value?new Date(until.value).getTime():undefined})
}
function decide(item:Invitation,choice:Receipt['decision']){
  review.value=item;op.value=choice;reason.value='';error.value=''
}
function respond(){
  if(!review.value)return
  void save({...stamp(),sourceId:review.value.sourceId,offer:review.value.id,decision:op.value,reason:reason.value.trim()})
}
function revoke(id:string){
  if(confirm('撤回后，其他作品将无法继续引用这个授权版本。已生成的内容和历史记录会保留。'))
    void save({...stamp(),kind:'revoke',offer:id})
}
</script>
<template>
  <section class="kb-stack library-view">
    <header class="kb-row"><h2 class="kb-grow">跨作品记忆</h2>
      <button class="kb-flat" :disabled="busy||loading" @click="refresh">刷新授权</button>
      <button v-if="items.length&&targets.length" class="kb-primary" :disabled="busy" @click="start">授权给其他作品</button>
    </header>
    <p v-if="error&&!review&&!issue" role="alert" class="kb-warn">{{error}}</p>
    <div class="kb-panel intro">
      <h3>哪些经验可以沿用？</h3>
      <p>只分享已确认的全剧记忆，指定作品接收后才生效。偏好和经验由你逐镜勾选。IP 设定在适用范围内锁定，角色视角、闪回和试验分支不引用跨作品资料。</p>
      <button v-if="!items.length" class="kb-flat" @click="emit('memory')">去作品记忆确认一条偏好或设定 →</button>
      <small v-else-if="!targets.length">创建另一部作品后即可授权。</small>
    </div>
    <section class="kb-panel">
      <h3>收到的授权 · {{received.length}}</h3>
      <small v-if="loading">正在核对来源…</small>
      <p v-else-if="!received.length">暂无有效授权。可以从另一部作品的「跨作品记忆」分享给本作。</p>
      <article v-for="item in received" :key="item.sourceId+item.id" class="kb-stack">
        <small>{{item.source}} · {{item.ip||'个人'}} · {{memoryKinds[item.kind]}} V{{item.version}} · {{date(item.expires)}}</small>
        <strong>{{item.text}}</strong>
        <div class="kb-row"><span>{{item.branch}} · 时刻 {{item.start}} 至 {{item.end??'持续'}} · 揭示 {{item.reveal}}</span>
          <small class="kb-grow">{{item.receipt?names[item.receipt.decision]+' · '+item.receipt.reason:'仅预览'}}</small>
          <button v-if="item.receipt?.decision==='accept'" :disabled="busy" @click="decide(item,'stop')">停用</button>
          <template v-else>
            <button v-if="!item.receipt" class="kb-flat" :disabled="busy" @click="decide(item,'decline')">拒绝</button>
            <button :disabled="busy" @click="decide(item,'accept')">接收此版本</button>
          </template>
        </div>
      </article>
    </section>
    <section v-if="issued.length" class="kb-panel"><h3>我已分享的版本</h3>
      <article v-for="item in issued" :key="item.id" class="kb-stack">
        <small>{{item.ip||'个人'}} → {{title(item.targetId)}} · V{{item.version}} · {{date(item.expires)}}</small>
        <div class="kb-row">
          <strong class="kb-grow">{{work.memories?.find(m=>m.id===item.memoryId&&m.version===item.version)?.text}}</strong>
          <small>{{reasonUnavailable(work,item)||'已授权'}}</small>
          <button v-if="!reasonUnavailable(work,item)" :disabled="busy" @click="revoke(item.id)">撤回授权</button>
        </div>
      </article>
    </section>
    <details v-if="work.receipts?.length" class="kb-panel"><summary>接收与停用记录 · {{work.receipts.length}}</summary>
      <article v-for="r in work.receipts.slice().reverse()" :key="r.id">
        <small>{{new Date(r.at).toLocaleString('zh-CN')}} · {{title(r.sourceId)}} · 授权 {{r.offer.slice(0,8)}}</small>
        <p>{{names[r.decision]}} · {{r.reason}}</p>
      </article>
    </details>
    <KnowledgeDialog v-if="issue" title="选择要分享的记忆" @close="!busy&&(issue=false)">
      <form class="kb-stack" @submit.prevent="send">
        <label>已确认的全剧记忆<select v-model="subject" required><option v-for="m in items" :key="m.id" :value="m.id">{{memoryKinds[m.kind]}} · {{m.text.slice(0,35)}}</option></select></label>
        <p class="kb-note">{{chosen?.text}}</p>
        <label>接收作品<select required v-model="recipient"><option value="">选择一部作品</option>
          <option v-for="w in targets" :key="w.id" :value="w.id">{{w.title}} · {{w.id.slice(0,6)}}</option>
        </select></label>
        <label>所属 IP {{chosen?.kind==='rule'?'（设定必填）':'（个人偏好或经验可留空）'}}<input v-model="ip" maxlength="80" :required="chosen?.kind==='rule'"></label>
        <label>到期时间（可选）<input type="datetime-local" v-model="until"></label>
        <small>接收方可查看这段文字，确认后可在对应剧情范围用于模型输入。来源笔记不会发送。新版本需重新授权。</small>
        <p v-if="error" role="alert" class="kb-warn">{{error}}</p>
        <button class="kb-primary" :disabled="busy||!recipient||!chosen">确认授权</button>
      </form>
    </KnowledgeDialog>
    <KnowledgeDialog v-if="review" :title="op==='accept'?'接收此版本':op==='decline'?'拒绝此版本':'停用此版本'" @close="!busy&&(review=undefined)">
      <form class="kb-stack" @submit.prevent="respond">
        <p>{{review.text}}</p>
        <label>决定理由<input v-model="reason" maxlength="300" required></label>
        <p v-if="error" role="alert" class="kb-warn">{{error}}</p>
        <button class="kb-primary" :disabled="busy||!reason.trim()">保存决定</button>
      </form>
    </KnowledgeDialog>
  </section>
</template>
<style scoped>
.intro{background:linear-gradient(125deg,#1c393b,#1b2430);display:grid;gap:10px}
.intro button{justify-self:start;color:var(--kb-accent);padding:0}
.library-view article{gap:9px;overflow-wrap:anywhere}
.library-view .kb-panel>h3+p{margin-top:12px}
.library-view article:last-child{border-bottom:none;padding-bottom:2px}
.library-view article strong{font-size:16px;white-space:pre-wrap}
</style>
