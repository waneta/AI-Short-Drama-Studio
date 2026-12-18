<script setup lang="ts">
import DraftHistory from './DraftHistory.vue'
import {useDraftHistory} from '@/services/knowledge/drafts'
import {computed,ref,watch} from 'vue'
import {useRouter} from 'vue-router'
import {useProjectStore,useToastStore} from '@/stores'
import {getWork} from '@/services/knowledge/api'
import type {Work,SourceInfo} from '@/services/knowledge/types'
import {type Look,describeLook,emptyDesigns,checkPeriod,inPeriod} from '@/services/knowledge/design'
import {copy,newId,resolveState} from '@/services/knowledge/state'
import {partBlob,assetLabel,roles} from '@/services/knowledge/assets'
import {createCharacterLook} from '@/services/canvas/characterLooks'
import DesignPeriod from './DesignPeriod.vue'
const props=defineProps<{work:Work;info:SourceInfo|null;persist:(w:Work)=>Promise<Work>}>()
const emit=defineEmits<{review:[];assets:[];episodes:[];busy:[boolean]}>()
const store=useProjectStore(),toast=useToastStore(),router=useRouter()
const characters=computed(()=>props.work.entities.filter(e=>e.kind==='角色'&&!e.inferred&&!e.rejected))
const hero=ref(characters.value[0]?.id||'')
const who=computed(()=>characters.value.find(e=>e.id===hero.value))
const options=computed(()=>props.work.assets.filter(a=>a.entityId===hero.value&&a.parts.some(p=>p.kind==='image')))
const list=computed(()=>(props.work.designs?.looks||[]).filter(l=>l.entityId===hero.value).sort((a,b)=>a.start-b.start))
const groups=computed(()=>[...new Set(list.value.map(l=>l.stage))])
const byId=(id?:string)=>list.value.find(l=>l.id===id)
const draft=ref<Look>(),error=ref(''),busy=ref(false),projectId=ref('')
const release=computed(()=>options.value.find(a=>a.id===draft.value?.release))
const contact=ref<{role:string;url:string}[]>([])
watch(release,async (a,_,cleanup)=>{
  const items:{role:string;url:string}[]=[]
  let stale=false
  cleanup(()=>{stale=true;items.forEach(x=>URL.revokeObjectURL(x.url))})
  contact.value=[]
  for(const part of a?.parts||[]){
    if(part.kind!=='image')continue
    try{
      const blob=await partBlob(props.work,part)
      if(stale)return
      items.push({role:roles[part.role],url:URL.createObjectURL(blob)})
      contact.value=items.slice()
    }catch{if(!stale)error.value='定稿原件读取失败，请检查素材库。'}
  }
})
const clean=ref('')
function select(item?:Look){
  error.value='';projectId.value=''
  draft.value=item?copy(item):{id:newId(),entityId:hero.value,stage:'初登场',title:'日常造型',preferred:true,
    identity:who.value?.description||'',style:props.work.style,hair:'',clothes:'',accessories:'',voice:'',
    start:who.value?.time??1,reveal:who.value?.reveal??1,branch:'主线',release:''}
  clean.value=JSON.stringify(draft.value)
}
watch(hero,()=>select(list.value[0]),{immediate:true,flush:'sync'})
const drafts=useDraftHistory(()=>({work:props.work,info:props.info,key:'look'}),
  ()=>draft.value&&JSON.stringify(draft.value)!==clean.value?draft.value:undefined,
  d=>{hero.value=d.entityId;select(byId(d.id));draft.value=d})
function derive(){
  const x=draft.value!
  draft.value={...copy(x),parentId:x.id,id:newId(),title:x.title+' · 新造型',preferred:false,release:''}
  projectId.value=''
}
const matches=computed(()=>props.work.episodes.filter(e=>draft.value&&inPeriod(draft.value,e)&&resolveState(props.work,e).entities.some(h=>h.id===hero.value)))
const overlap=computed(()=>list.value.filter(l=>{const d=draft.value!
  return d.id!==l.id&&d.preferred&&l.preferred&&l.branch===d.branch&&Math.max(l.start,d.start)<Math.min(l.end??Infinity,d.end??Infinity)
}))
async function save(){
  const d=copy(draft.value!),w=copy(props.work)
  checkPeriod(d)
  if(!d.title.trim()||!d.stage.trim()||!who.value)throw Error('请填写角色阶段和造型名称')
  if(d.release&&!release.value)throw Error('请重新选择该角色的定稿')
  const design=w.designs??=emptyDesigns()
  const idx=design.looks.findIndex(l=>l.id===d.id)
  if(idx<0)design.looks.push(d)
  else design.looks[idx]=d
  const result=await props.persist(w)
  clean.value=JSON.stringify(draft.value);drafts.discard()
  toast.success('已保存造型设计，已有镜头的定稿保持不变')
  return result
}
async function submit(send=false){
  if(busy.value)return
  const id=projectId.value
  if(send&&!confirm('保存设计并在所选分集新增六个图片节点？没有同名角色时会一并创建，不自动出图。'))return
  busy.value=true;emit('busy',true);error.value=''
  try{
    const d=copy(draft.value!),w=await save()
    if(!send)return
    const ep=w.episodes.find(e=>e.projectId===id&&!!id)
    if(!ep||!matches.value.some(e=>e.id===ep.id))throw Error('请选择适用的分集。')
    if(store.current?.id!==id)await store.load(id)
    const project=store.current
    if(!project||project.id!==id)throw Error('无法打开该分集项目')
    const person=who.value!
    const names=[person.name,...person.aliases]
    const same=(project.subjects||[]).filter(x=>names.includes(x.name))
    if(same.length>1)throw Error('分集内有多个同名角色，请先消除歧义。')
    const subject=same[0]||{id:newId(),kind:'person' as const,name:person.name,description:d.identity}
    const latest=await getWork(w.id)
    if(latest.revision!==w.revision||store.current!==project)throw Error('项目或作品已变化，请刷新。')
    const portrait=release.value?.parts.find(p=>p.role==='portrait')
    const {graph,group}=createCharacterLook(project,subject,d.stage+' · '+d.title,portrait?.libraryId,true)
    for(const n of graph.nodes.filter(n=>n.parentGroupId===group.id)) {
      n.data.subjectId=subject.id
      n.data.prompt=[n.data.prompt,describeLook(d)].join('\n')
      const part=release.value?.parts.find(p=>p.role===n.data.lookRole)
      if(part){n.data.outputAssetId=part.libraryId;n.status='success'}
    }
    if(!same.length)(project.subjects??=[]).push(subject)
    project.canvas=graph;store.markDirty();await store.save()
    await router.push('/studio')
  }catch(e:any){error.value=e.message}
  finally{busy.value=false;emit('busy',false)}
}
</script>
<template>
<section class="kb-stack">
  <DraftHistory :drafts="drafts"/>
  <div class="kb-panel kb-stack">
    <div class="kb-row"><h3>角色造型设计</h3><button class="kb-push" @click="emit('assets')">管理定稿 ↗</button></div>
    <p v-if="!characters.length">先在「核对资料」确认一位角色，就可以设计不同时期的衣着、发型和配饰。</p>
    <button v-if="!characters.length" class="kb-primary" @click="emit('review')">去核对角色</button>
    <label v-else>为谁设计<select v-model="hero" :disabled="busy"><option v-for="e in characters" :value="e.id" :key="e.id">{{e.name}} · {{e.description.slice(0,36)}}</option></select></label>
  </div>
  <div v-if="who&&draft" class="kb-columns">
    <aside class="kb-panel kb-stack"><button :disabled="busy" @click="select()">＋ 新造型</button>
      <small v-if="!list.length">保存第一套造型后，可以从它派生其他服装。</small>
      <section v-for="stage in groups" :key="stage"><h4>{{stage}}</h4>
        <button class="kb-item" v-for="l in list.filter(x=>x.stage===stage)" :key="l.id" :aria-pressed="draft.id===l.id" :disabled="busy" @click="select(l)">
          <small v-if="l.parentId">↳ 源自 {{byId(l.parentId)?.title}}</small><strong>{{l.title}}</strong>
          <small>时刻 {{l.start}} 起 · {{l.release?'已绑定稿':'待选图'}}</small>
        </button>
      </section>
    </aside>
    <form class="kb-panel kb-stack" @submit.prevent="submit()">
      <fieldset class="kb-stack" :disabled="busy">
        <div class="kb-row"><h3 class="kb-grow">{{draft.title||'新造型'}}</h3><button type="button" v-if="byId(draft.id)" @click="derive">派生造型</button></div>
        <div class="kb-form">
          <label>成长阶段<input v-model.trim="draft.stage" required maxlength="60"></label>
          <label>造型名称<input v-model.trim="draft.title" required maxlength="100"></label>
        </div>
        <label>不变的辨识特征<textarea v-model="draft.identity" maxlength="700" rows="2" placeholder="眼型、轮廓、痣或标志物"></textarea></label>
        <label>美术风格<input v-model="draft.style" maxlength="400" list="look-styles" placeholder="选择风格或自由填写"></label>
        <datalist id="look-styles"><option>水墨国风</option><option>赛璐璐动画</option><option>写实 3D</option><option>复古连环画</option></datalist>
        <div class="kb-form">
          <label>发型<input v-model="draft.hair" maxlength="160"></label><label>服装细节<input v-model="draft.clothes" maxlength="220" placeholder="例如，靛蓝学徒短衣"></label>
          <label>配饰细节<input v-model="draft.accessories" maxlength="220"></label><label>音色与年龄<input v-model="draft.voice" maxlength="160"></label>
        </div>
        <DesignPeriod :work="work" :value="draft"/>
        <label>关联造型定稿<select v-model="draft.release"><option value="">先保存设计，稍后选图</option><option v-for="a in options" :key="a.id" :value="a.id">{{assetLabel(a)}}</option></select></label>
        <div class="sheets" v-if="contact.length"><figure v-for="x in contact" :key="x.role"><img :src="x.url" :alt="x.role"><figcaption>{{x.role}}</figcaption></figure></div>
        <label class="kb-inline"><input type="checkbox" v-model="draft.preferred">作为这个时期的优先造型</label>
        <p class="kb-warn" v-if="overlap.length">与 {{overlap.map(l=>l.title).join('、')}} 的优先时段重叠。建议调整时间，或保留为备选。</p>
        <p role="alert" v-if="error" class="kb-warn">{{error}}</p>
        <div class="kb-row"><small class="kb-grow">适用于 {{matches.length}} 集，不会更改已选镜头。</small><button class="kb-primary">保存造型</button></div>
        <details><summary>在分集画布制作六张设定图</summary>
          <p>新增头像、全身、表情、转身、服装和配饰节点。可在画布逐张调整并发布定稿。</p>
          <div class="kb-row"><select class="kb-grow" aria-label="造型制作项目" v-model="projectId"><option value="">选择已关联的分集</option><option v-for="e in matches.filter(e=>e.projectId)" :value="e.projectId" :key="e.id">{{e.title}}</option></select>
            <button type="button" @click="submit(true)" :disabled="!projectId">创建造型组并打开</button><button type="button" @click="emit('episodes')">管理分集</button>
          </div>
        </details>
      </fieldset>
    </form>
  </div>
</section>
</template>
<style scoped>
fieldset{border:0;min-width:0;padding:0;margin:0}
.sheets{display:grid;grid-template-columns:repeat(auto-fit,minmax(88px,1fr));gap:8px}
figure{margin:0;color:var(--kb-muted);text-align:center;font-size:12px}
figure img{width:100%;aspect-ratio:1;object-fit:contain;border-radius:8px;background:var(--color-bg-1)}
</style>
