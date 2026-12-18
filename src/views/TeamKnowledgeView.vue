<script setup lang="ts">
import {computed,onBeforeUnmount,onMounted,ref,shallowRef} from 'vue'
import TeamCanvasPanel from '@/components/knowledge/TeamCanvasPanel.vue'
import {teamRPC as call,type TeamScope as Scope} from '@/services/knowledge/teamApi'
type Role='admin'|'writer'|'director'|'viewer'|'external'
type Purpose='research'|'script'|'scene'|'release'
type Principal={account:string;organization:string;role:Role;epoch:string}
type EventRow={id:string;title:string;time:number;tag:string}
type ModelEvent=Pick<EventRow,'id'|'title'|'time'>
type ModelPreview={token:string;epoch:string;events:ModelEvent[]}
type ModelTask={id:string;state:'queued'|'ready'|'blocked';result?:{events:ModelEvent[]}}
type WorkView={title:string;events:EventRow[];permissions:string[];epoch:string}
type Member={account:string;role:Role;active:boolean}
const roles:Record<Role,string>={admin:'管理员',writer:'编剧',director:'导演',viewer:'只读协作者',external:'外部账号'}
const purposes:Record<Purpose,string>={research:'查阅原著',script:'编剧',scene:'制作',release:'发行'}

const principal=shallowRef<Principal>(),scopes=shallowRef<Scope[]>([]),members=shallowRef<Member[]>([])
const scope=shallowRef<Scope>(),work=shallowRef<WorkView>()
const account=ref(''),password=ref(''),ready=ref(false),busy=ref(false),message=ref('')
const member=ref({account:'',password:'',role:'writer' as Role})
const grant=ref({account:'',work:'',ip:'',branch:'主线',edition:0,purpose:'script' as Purpose,action:'read',hours:24})
const originalChapter=ref(1),original=shallowRef<{text:string}[]>([])
const edit=ref<{row:EventRow;title:string}>(),history=shallowRef<EventRow[]>([]),modelInput=shallowRef<ModelPreview>()
const modelJob=shallowRef<ModelTask>()
let modelRequestId=''
const note=ref<{revision:number;body:string}>()
let poll:number|undefined

const admin=computed(()=>principal.value?.role==='admin')
const key=(row:Scope)=>JSON.stringify([row.work,row.branch,row.edition,row.purpose])
function closeWork(){scope.value=undefined;work.value=undefined;edit.value=undefined;original.value=[];history.value=[];modelInput.value=undefined;modelJob.value=undefined;modelRequestId=''}
function clear(){principal.value=undefined;scopes.value=[];members.value=[];note.value=undefined;closeWork()}
async function refresh(){
  const next=await call<Principal>('session')
  if(principal.value&&principal.value.epoch!==next.epoch)closeWork()
  principal.value=next
  scopes.value=await call<Scope[]>('list')
  if(scope.value&&!scopes.value.some(row=>key(row)===key(scope.value!)))closeWork()
  members.value=admin.value?await call<Member[]>('members'):[]
}
async function run(action:()=>Promise<void>){
  if(busy.value)return
  busy.value=true;message.value=''
  try{await action()}
  catch(error){message.value=(error as Error).message}
  finally{busy.value=false}
}
async function refreshSession(){
  if(busy.value)return
  try{await refresh()}
  catch{clear()}
  finally{ready.value=true}
}
onMounted(async()=>{await refreshSession();poll=window.setInterval(()=>void refreshSession(),8000)})
onBeforeUnmount(()=>{if(poll!==undefined)window.clearInterval(poll)})

function login(){
  void run(async()=>{
    try{await call('login',{account:account.value,password:password.value});await refresh()}
    finally{password.value=''}
  })
}
function logout(){void run(async()=>{try{await call('logout')}finally{clear()}})}
function open(row:Scope){
  void run(async()=>{
    closeWork()
    const result=await call<WorkView>('read',{scope:row})
    if(principal.value)principal.value={...principal.value,epoch:result.epoch}
    scope.value=row
    work.value=result
  })
}
function readChapter(){
  const row=scope.value
  if(row)void run(async()=>{original.value=await call<{text:string}[]>('chapter',{scope:row,chapter:originalChapter.value})})
}
function showHistory(event:EventRow){
  const row=scope.value
  if(row)void run(async()=>{history.value=await call<EventRow[]>('history',{scope:row,eventId:event.id})})
}
function showModelInput(){
  const row=scope.value
  if(row)void run(async()=>{
    modelInput.value=await call<ModelPreview>('prepareModel',{scope:row,epoch:work.value?.epoch})
    modelRequestId=crypto.randomUUID()
    modelJob.value=undefined
  })
}
function queueModel(){
  const row=scope.value,preview=modelInput.value
  if(row&&preview)void run(async()=>{
    modelJob.value=await call<ModelTask>('queueModel',{scope:row,epoch:preview.epoch,
      requestId:modelRequestId,token:preview.token})
    message.value='上下文任务已入队。'
  })
}
function checkModelTask(){
  const row=scope.value,job=modelJob.value,preview=modelInput.value
  if(row&&job&&preview)void run(async()=>{
    modelJob.value=await call<ModelTask>('modelTask',{scope:row,epoch:preview.epoch,id:job.id})
  })
}
function download(){
  const row=scope.value
  if(row)void run(async()=>{
    const text=await call<string>('download',{scope:row,epoch:work.value?.epoch})
    const url=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}))
    try{
      const link=document.createElement('a')
      link.href=url
      link.download='原著-V'+row.edition+'.txt'
      link.click()
    }finally{window.setTimeout(()=>URL.revokeObjectURL(url),1000)}
  })
}
function saveEvent(){
  const row=scope.value,current=edit.value
  if(!row||!current)return
  void run(async()=>{
    await call('editEvent',{scope:row,eventId:current.row.id,tag:current.row.tag,title:current.title,epoch:work.value?.epoch})
    edit.value=undefined
    work.value=await call<WorkView>('read',{scope:row})
    message.value='事件已保存。'
  })
}
function openNote(){
  void run(async()=>{note.value=await call<{revision:number;body:string}>('privateNote')})
}
function saveNote(){
  const current=note.value
  if(current)void run(async()=>{
    note.value=await call<{revision:number;body:string}>('savePrivateNote',current)
    message.value='个人便笺已保存。'
  })
}
function manage(op:string,fields:Record<string,unknown>){
  void run(async()=>{await call(op,{...fields,epoch:principal.value?.epoch});await refresh();message.value='权限设置已更新。'})
}
function grantChange(remove:boolean){
  const {account,action,hours,...row}=grant.value
  manage('grant',{account,action,scope:row,expiresAt:remove?null:Date.now()+hours*3600_000})
}
function add(){
  const {account,password,role}=member.value
  member.value.password=''
  manage('addMember',{account,password,role})
}
</script>

<template>
  <main class="team">
    <header>
      <div><h1>创作知识库</h1><p v-if="principal">{{principal.organization}} · {{principal.account}} · {{roles[principal.role]}}</p></div>
      <button v-if="principal" type="button" :disabled="busy" @click="logout">退出登录</button>
    </header>
    <p v-if="message" class="status" role="status">{{message}}</p>
    <p v-if="!ready">正在检查工作区会话…</p>
    <form v-else-if="!principal" class="card login" @submit.prevent="login">
      <h2>登录工作区</h2>
      <label>账号 <input v-model.trim="account" required autocomplete="username" maxlength="128"></label>
      <label>密码 <input v-model="password" required type="password" autocomplete="current-password" maxlength="512"></label>
      <button class="primary" :disabled="busy">登录</button>
    </form>
    <div v-else class="layout">
      <section class="card">
        <h2>可访问的作品</h2>
        <p v-if="!scopes.length">当前账号还没有可访问的作品。</p>
        <button v-for="row in scopes" :key="key(row)" class="scope" type="button" :disabled="busy" @click="open(row)">
          <strong>{{row.title}}</strong><span>{{row.branch}} · {{purposes[row.purpose]}} · 原著 V{{row.edition}}</span>
        </button>
      </section>
      <section v-if="scope&&work" class="card">
        <h2>{{work.title}}</h2>
        <p>{{scope.branch}} · {{purposes[scope.purpose]}}</p>
        <h3>事件</h3>
        <p v-if="!work.events.length">当前范围内没有事件。</p>
        <ul>
          <li v-for="row in work.events" :key="row.id">
            {{row.title}}
            <button type="button" :disabled="busy" @click="showHistory(row)">查看修订</button>
            <button v-if="work.permissions.includes('edit')&&(scope.purpose==='script'||scope.purpose==='scene')"
              type="button" :disabled="busy" @click="edit={row,title:row.title}">编辑事件</button>
          </li>
        </ul>
        <div v-if="history.length">
          <h3>事件修订</h3>
          <ul><li v-for="row in history" :key="row.tag">{{row.title}}</li></ul>
        </div>
        <button v-if="work.permissions.includes('model')" type="button" :disabled="busy" @click="showModelInput">查看模型输入</button>
        <div v-if="modelInput">
          <h3>模型输入预览</h3>
          <p v-if="!modelInput.events.length">当前范围内没有可用事件。</p>
          <ul v-else><li v-for="row in modelInput.events" :key="row.id">{{row.title}}</li></ul>
          <button v-if="!modelJob" type="button" :disabled="busy" @click="queueModel">排队准备上下文</button>
          <div v-else>
            <p>{{{queued:'等待团队任务进程',ready:'已复核并整理上下文',blocked:'权限或内容已变更'}[modelJob.state]}}</p>
            <button v-if="modelJob.state==='queued'" type="button" :disabled="busy" @click="checkModelTask">查询任务</button>
            <p v-if="modelJob.result">上下文包含 {{modelJob.result.events.length}} 个已授权事件。</p>
          </div>
        </div>
        <form v-if="edit" @submit.prevent="saveEvent">
          <label>事件名称 <input v-model="edit.title" maxlength="300" required></label>
          <button :disabled="busy">保存事件</button>
        </form>
        <form v-if="scope.purpose==='research'&&scope.edition>0&&scope.branch==='主线'" @submit.prevent="readChapter">
          <label>章节编号 <input v-model.number="originalChapter" type="number" min="1" required></label>
          <button :disabled="busy">读取章节</button>
          <button v-if="work.permissions.includes('download')" type="button" :disabled="busy" @click="download">下载当前版原著</button>
        </form>
        <p v-for="(row,i) in original" :key="i">{{row.text}}</p>
        <TeamCanvasPanel v-if="scope.purpose==='scene'" :key="key(scope)" :scope="scope" :epoch="work.epoch"
          :permissions="work.permissions"/>
      </section>
      <section class="card access">
        <button type="button" :disabled="busy" @click="note?note=undefined:openNote()">{{note?'关闭个人便笺':'打开个人便笺'}}</button>
        <form v-if="note" @submit.prevent="saveNote">
          <label>个人便笺 <textarea v-model="note.body" rows="5" maxlength="20000"></textarea></label>
          <button :disabled="busy">保存便笺</button>
        </form>
      </section>
      <details v-if="admin" class="card access">
        <summary>成员与授权</summary>
        <h3>成员</h3>
        <ul><li v-for="row in members" :key="row.account">
          {{row.account}} · {{roles[row.role]}}<span v-if="!row.active"> · 已退出</span>
          <button v-if="row.active&&row.account!==principal.account" type="button" :disabled="busy"
            @click="manage('endMembership',{account:row.account})">结束成员资格</button>
        </li></ul>
        <form @submit.prevent="add">
          <label>新成员账号 <input v-model.trim="member.account" required maxlength="128"></label>
          <label>初始密码 <input v-model="member.password" type="password" autocomplete="new-password" minlength="12" required></label>
          <label>角色 <select v-model="member.role"><option v-for="(name,role) in roles" :key="role" :value="role">{{name}}</option></select></label>
          <button :disabled="busy">添加成员</button>
        </form>
        <h3>作品授权</h3>
        <form @submit.prevent="grantChange(false)">
          <label>作品编号 <input v-model.trim="grant.work" required></label>
          <label>IP 编号 <input v-model.trim="grant.ip" required></label>
          <button type="button" :disabled="busy||!grant.work||!grant.ip" @click="manage('bindWork',{work:grant.work,ip:grant.ip})">绑定作品与 IP</button>
          <label>成员账号 <input v-model.trim="grant.account" required></label>
          <label>剧情分支 <input v-model.trim="grant.branch" required maxlength="80"></label>
          <label>原著版本 <input v-model.number="grant.edition" type="number" min="0" required></label>
          <label>用途 <select v-model="grant.purpose"><option v-for="(name,id) in purposes" :key="id" :value="id">{{name}}</option></select></label>
          <label>操作 <select v-model="grant.action"><option value="read">读取</option><option value="edit">编辑</option>
            <option value="download">下载</option><option value="model">模型输入</option><option value="publish">发行</option></select></label>
          <label>有效小时 <input v-model.number="grant.hours" type="number" min="1" max="8760" required></label>
          <div class="toolbar"><button class="primary" :disabled="busy">保存授权</button>
            <button type="button" :disabled="busy" @click="grantChange(true)">撤销授权</button></div>
        </form>
      </details>
    </div>
  </main>
</template>

<style scoped>
.team{height:100%;overflow:auto;padding:32px max(24px,calc((100vw - 1100px)/2));background:#f4f6fb;color:#1b243a;font-family:Inter,'Noto Sans',sans-serif}
header,.toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px}
h1{font-size:30px;margin:0} h2{font-size:19px;margin:0} h3{font-size:15px}
p{line-height:1.6}.layout{display:grid;grid-template-columns:275px minmax(0,1fr);gap:20px;align-items:start}
.card{background:white;border:1px solid #d8deeb;border-radius:12px;padding:20px;margin-top:18px}
.login{max-width:370px}.access{grid-column:1/-1} summary{cursor:pointer;font-weight:650}
form{display:grid;gap:12px;max-width:420px}.access form{margin-bottom:18px}
label{display:grid;gap:5px}.team button,.team input,.team select,.team textarea{font:inherit;border:1px solid #aeb8cf;border-radius:6px;padding:8px 11px;color:inherit;background:white}
.team button{cursor:pointer}.team button:disabled{opacity:.55;cursor:default}.team .primary{background:#234986;border-color:#234986;color:white}
.scope{display:grid;width:100%;text-align:left;margin-top:10px;gap:4px}.scope span{font-size:12px;color:#495575}
li+li{margin-top:8px}.status{border:1px solid #aebad2;background:#e7eefb;padding:8px 12px;border-radius:8px}
@media(max-width:720px){.layout{grid-template-columns:1fr}.team{padding:20px}}
</style>
