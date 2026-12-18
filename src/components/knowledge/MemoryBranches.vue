<script setup lang="ts">
import {computed,ref,watch} from 'vue'
import AuthorEmpty from './AuthorEmpty.vue'
import type {SourceInfo,Work} from '@/services/knowledge/types'
import type {WorkMemory} from '@/services/knowledge/memoryTypes'
import {appendMemory,memoryTargetAvailable} from '@/services/knowledge/workMemories'
import {memoryParents,createMemoryBranch,branchRows,decideRule,effectiveMemories} from '@/services/knowledge/memoryBranches'

const props=defineProps<{work:Work;info:SourceInfo|null;persist:(w:Work)=>Promise<Work>}>()
const emit=defineEmits<{busy:[v:boolean]}>()
const creating=ref(false)
const parent=ref('主线'),name=ref(''),selected=ref(''),busy=ref(false),message=ref(''),error=ref('')
const editing=ref(''),text=ref(''),limit=ref(15)
const parents=computed(()=>memoryParents(props.work))
const branch=computed(()=>props.work.memoryBranches?.find(b=>b.name===selected.value))
const rows=computed(()=>branch.value?branchRows(props.work,branch.value):[])
const visible=computed(()=>rows.value.slice(0,limit.value))
const available=computed(()=>new Map(props.work.entities.filter(e=>memoryTargetAvailable(e,props.info)).map(e=>[e.id,e.name])))
const effective=computed(()=>branch.value?effectiveMemories(props.work,branch.value.parent,branch.value.name)
  .filter(m=>m.kind==='rule'&&(!m.entityId||available.value.has(m.entityId))):[])
watch(()=>props.work.id,()=>{
  creating.value=false
  selected.value=props.work.memoryBranches?.[0]?.name||'';parent.value='主线'
  name.value=message.value=error.value=editing.value=text.value=''
},{immediate:true})
watch(selected,()=>{editing.value=text.value='';limit.value=15})
async function save(change:()=>Work,success:string,select?:string){
  if(busy.value)return
  error.value=message.value=''
  try{
    const next=change()
    busy.value=true;emit('busy',true)
    await props.persist(next)
    if(select){creating.value=false;selected.value=select;name.value=''}
    editing.value=text.value=''
    message.value=success
  }catch(e:any){error.value=e.message}
  finally{if(busy.value){busy.value=false;emit('busy',false)}}
}
function begin(){
  creating.value=true
  message.value=error.value=''
  parent.value=branch.value?.parent||'主线'
}
function create(){
  save(()=>createMemoryBranch(props.work,props.info,parent.value,name.value),'已固定当前版本。在镜头的引用设置里选择试验分支即可试用。',name.value.trim())
}
function start(m:WorkMemory){
  editing.value=m.id;text.value=m.text;message.value=error.value=''
}
function decide(id:string,action:'replace'|'hide'|'restore'){
  const result={hide:'已在本线屏蔽。',restore:'已恢复继承，原设定停用时仍不可用。',replace:'已保存替代草稿。核对并确认后生效。'}
  save(()=>decideRule(props.work,props.info,selected.value,id,action,text.value),result[action])
}
function adopt(m:WorkMemory){
  if(!confirm('确认仅在「'+selected.value+'」采用此替代设定？父线保持原样。'))return
  save(()=>appendMemory(props.work,props.info,{...m,status:'confirmed',version:m.version+1,createdAt:Date.now()}),'已确认替代，仅影响本试验。')
}
</script>
<template>
  <section class="memory-branches kb-stack">
    <header class="kb-row">
      <div class="kb-grow">
        <h2>试验分支</h2>
        <p v-if="branch&&!creating">对照创建时的设定，查看这一版改了什么。</p>
      </div>
      <button v-if="branch&&!creating" :disabled="busy||!!editing" @click="begin">新建试验</button>
    </header>
    <p v-if="error" class="kb-warn" role="alert">{{error}}</p>
    <p v-if="message" role="status" class="kb-note">{{message}}</p>
    <form v-if="creating" class="kb-panel kb-stack" @submit.prevent="create">
      <h3>试试另一种设定</h3>
      <label v-if="parents.length>1">从哪条线开始
        <select v-model="parent" :disabled="busy"><option v-for="p in parents" :key="p">{{p}}</option></select>
      </label>
      <label>试验名称<input aria-label="试验名称" v-model="name" required maxlength="80" :disabled="busy" placeholder="例如，夜巡 B 版"></label>
      <small>固定「{{parent}}」当前采用的设定。之后新增和改写的设定不会同步。创意、偏好和经验不继承。</small>
      <div class="kb-row">
        <button class="kb-primary" :disabled="busy||!name.trim()">创建试验分支</button>
        <button type="button" class="kb-flat" :disabled="busy" @click="creating=false;error=name=''">取消</button>
      </div>
    </form>
    <AuthorEmpty v-else-if="!branch" kind="branch" title="保留原版，试试新想法" description="例如，主线让豆包佩戴蓝色徽章，试验版换成红色。只有选择这次试验的镜头才会引用新设定。">
      <button class="kb-primary" :disabled="busy" @click="begin">新建试验</button>
    </AuthorEmpty>
    <section v-else class="kb-stack" :key="branch.name">
      <div class="kb-row">
        <label v-if="(work.memoryBranches?.length||0)>1" class="kb-inline">当前试验
          <select v-model="selected" :disabled="busy||!!editing" aria-label="当前试验">
            <option v-for="b in work.memoryBranches" :key="b.name">{{b.name}}</option>
          </select>
        </label>
        <h3 v-else>{{branch.name}}</h3>
        <small>来自{{branch.parent}} · 修订 {{branch.baseRevision}} · 固定 {{rows.length}} 条设定</small>
      </div>
      <p v-if="!rows.length">创建时没有可继承的设定。可在「作品记忆」中新建设定，把故事线填为「{{branch.name}}」，确认后仅在这里使用。</p>
      <article v-for="row in visible" :key="row.ref.id" class="kb-panel kb-stack compare-card">
        <template v-if="row.source">
          <div class="kb-row">
            <strong>{{row.source.entityId?available.get(row.source.entityId)||'档案待核对':'全作品'}}</strong>
            <small>时刻 {{row.source.start}} 至 {{row.source.end??'持续'}} · 揭示 {{row.source.reveal}}</small>
            <span class="state kb-push" :class="{'paused':!row.effective}">{{row.source.entityId&&!available.has(row.source.entityId)?'档案待核对':row.effective?row.effective.id===row.ref.id?'继承中':'已替代':row.action==='hide'?'本线已屏蔽':row.action==='replace'?'替代已暂停':'原版本不可用'}}</span>
          </div>
          <div class="pair">
            <div class="original">
              <small>{{branch.parent}} · 创建时 V{{row.ref.version}}</small>
              <p class="kb-prose">{{row.source.text}}</p>
            </div>
            <div class="experiment">
              <small>{{branch.name}}{{row.effective?' · V'+row.effective.version:''}}</small>
              <p class="kb-prose">{{row.effective?.text||(row.action==='hide'?'本次试验不引用这条设定':'当前没有可用版本')}}</p>
            </div>
          </div>
          <div v-if="editing===row.ref.id" class="kb-stack">
            <label>替代设定<textarea v-model="text" :disabled="busy" aria-label="替代设定" rows="3" maxlength="600"></textarea></label>
            <div class="kb-row">
              <button class="kb-primary" :disabled="busy||!text.trim()" @click="decide(row.ref.id,'replace')">保存替代草稿</button>
              <button :disabled="busy" @click="editing='';error=''">取消</button>
            </div>
          </div>
          <template v-else>
            <div v-if="row.pending" class="kb-note kb-stack">
              <p>待确认 · {{row.pending.text}}</p>
              <div class="kb-row">
                <button class="kb-primary" :disabled="busy||!!editing" @click="adopt(row.pending)">确认替代</button>
                <small>确认前仍按上面的版本执行。</small>
              </div>
            </div>
            <div class="kb-row">
              <button class="kb-flat" :disabled="busy||!!editing" @click="start(row.pending||row.effective||row.source)">改写本条</button>
              <details :key="branch.changes.length" class="actions">
                <summary>继承设置</summary>
                <div class="kb-row">
                  <button v-if="row.action!=='hide'||row.pending" :disabled="busy||!!editing" @click="decide(row.ref.id,'hide')">仅在本线屏蔽</button>
                  <button v-if="row.action==='replace'||row.action==='hide'||row.pending" :disabled="busy||!!editing" @click="decide(row.ref.id,'restore')">恢复继承</button>
                </div>
              </details>
            </div>
          </template>
        </template>
        <p v-else class="kb-warn">找不到创建时的设定，请先核对版本。</p>
      </article>
      <button v-if="limit<rows.length" @click="limit+=15">更多设定</button>
      <details class="effective kb-panel">
        <summary>本线可用的 {{effective.length}} 条设定</summary>
        <div class="kb-scroll"><p v-for="m in effective" :key="m.id">{{m.branch}} · V{{m.version}} · {{m.text}}</p></div>
        <small>实际引用还取决于角色、时刻、揭示进度和本镜排除项。角色受限视角不带入记忆。父线改为草稿时暂停继承，停用后原版本永久失效。</small>
      </details>
    </section>
  </section>
</template>
<style scoped>
.memory-branches{overflow-wrap:anywhere}
.memory-branches form{max-width:620px}
.memory-branches .compare-card{background:#181d26;padding:clamp(14px,2.2vw,25px)}
.memory-branches .pair{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,255px),1fr));gap:12px}
.memory-branches .pair>div{padding:18px;border-radius:10px;min-width:0}
.memory-branches .original{background:#202f34}
.memory-branches .experiment{background:#2b283e}
.memory-branches .original small{color:#80dfce}
.memory-branches .experiment small{color:#c8b8ff}
.memory-branches .pair p{font-size:17px;color:#f4f5fb;margin-top:9px}
.memory-branches .state{font-size:13px;color:#80dfce;background:#203a3d;padding:3px 10px;border-radius:8px}
.memory-branches .state.paused{color:#ffcf94;background:#3a3023}
.memory-branches .actions summary{color:#b1bdcb;font-size:13px}
.memory-branches details[open] summary{margin-bottom:12px}
.memory-branches .effective{background:#141820;padding:14px 18px}
.memory-branches .effective .kb-scroll{margin-bottom:10px}
@media(max-width:550px){.memory-branches header .kb-grow{flex-basis:106px}.memory-branches header p{display:none}.memory-branches header button{padding-inline:8px;font-size:13px}}
</style>
