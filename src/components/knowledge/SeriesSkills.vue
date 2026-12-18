<script setup lang="ts">
import DraftHistory from './DraftHistory.vue'
import {useDraftHistory} from '@/services/knowledge/drafts'
import {ref,computed,watch} from 'vue'
import {useToastStore} from '@/stores'
import type {Work,SourceInfo} from '@/services/knowledge/types'
import {copy,newId,entityName,resolveState} from '@/services/knowledge/state'
import {checkPeriod,emptyDesigns,learned,describeLevel,phase,type SkillLevel,type Cast} from '@/services/knowledge/design'
import DesignPeriod from './DesignPeriod.vue'
const props=defineProps<{work:Work;info:SourceInfo|null;persist:(w:Work)=>Promise<Work>}>()
const emit=defineEmits<{review:[];assets:[];episodes:[];busy:[boolean]}>()
const toast=useToastStore()
const entities=(kind:string)=>props.work.entities.filter(e=>e.kind===kind&&!e.inferred&&!e.rejected)
const owners=computed(()=>entities('角色')),arts=computed(()=>entities('招式'))
const owner=ref(owners.value[0]?.id||''),skill=ref(arts.value[0]?.id||'')
const available=computed(()=>!!owner.value&&!!skill.value)
const books=computed(()=>props.work.designs||emptyDesigns())
const levels=computed(()=>books.value.skills.filter(x=>x.owner===owner.value&&x.skill===skill.value).sort((a,b)=>a.rank-b.rank))
const casts=computed(()=>books.value.casts.filter(c=>levels.value.some(l=>l.id===c.levelId)))
const episodes=computed(()=>[...props.work.episodes].sort((a,b)=>a.order-b.order))
const eventChoices=computed(()=>props.work.events.filter(e=>!e.inferred&&!e.rejected&&e.entityIds.includes(owner.value)))
const level=ref<SkillLevel>(),cast=ref<Cast>()
const busy=ref(false),error=ref(''),page=ref(0)
const mediaFields=[['actionAsset','动作参考'],['effectAsset','特效参考'],['audioAsset','音效参考']] as const
const clean=ref('')
function current(){return {owner:owner.value,skill:skill.value,level:level.value,cast:page.value?cast.value:undefined,page:page.value}}
function choose(value?:SkillLevel){
  const previous=levels.value.at(-1)
  level.value=value?copy(value):{id:newId(),owner:owner.value,skill:skill.value,name:'',rank:(previous?.rank||0)+1,
    start:previous?.start||1,reveal:previous?.reveal||1,branch:previous?.branch||'主线',eventId:'',
    motion:'',effect:'',sound:'',actionAsset:'',effectAsset:'',audioAsset:''}
  error.value='';page.value=0;clean.value=JSON.stringify(current())
}
function unlock(){
  const e=eventChoices.value.find(x=>x.id===level.value?.eventId)
  if(e&&level.value)Object.assign(level.value,{start:e.time,reveal:e.reveal,branch:e.branch})
}
function chooseCast(c?:Cast){
  const id=episodes.value.find(e=>level.value&&learned(props.work,level.value,e))?.id||episodes.value[0]?.id||''
  cast.value=c?copy(c):{id:newId(),levelId:levels.value.find(l=>l.id===level.value?.id)?.id||levels.value[0]?.id||'',
    from:id,to:id,first:1,last:1,result:'',tail:'',interrupted:false}
  page.value=1;error.value='';clean.value=JSON.stringify(current())
}
watch([owner,skill],()=>choose(levels.value[0]),{immediate:true,flush:'sync'})
const drafts=useDraftHistory(()=>({work:props.work,info:props.info,key:'skills'}),
  ()=>JSON.stringify(current())!==clean.value?current():undefined,d=>{
    owner.value=d.owner;skill.value=d.skill;level.value=d.level;cast.value=d.cast;page.value=d.page
  })
const preview=computed(()=>episodes.value.flatMap(e=>{
  const c=cast.value
  if(!c)return []
  const text=phase(props.work,c,e),l=levels.value.find(x=>x.id===c.levelId)
  return text?[{e,text,ok:!!l&&learned(props.work,l,e)}]:[]
}))
async function save(remove=false){
  if(busy.value)return
  busy.value=true;emit('busy',true);error.value=''
  try{
    const w=copy(props.work),db=w.designs??=emptyDesigns()
    if(page.value===0){
      const d=copy(level.value!)
      checkPeriod(d)
      if(!d.name.trim()||!Number.isInteger(d.rank)||d.rank<1)throw Error('请填写等级名称和正整数阶数。')
      if(db.skills.some(l=>l.owner===d.owner&&l.skill===d.skill&&l.branch===d.branch&&l.rank===d.rank&&l.id!==d.id))throw Error('同一条故事线已有这一阶，请选择已有等级修改。')
      const event=d.eventId&&eventChoices.value.find(x=>x.id===d.eventId)
      if(d.eventId&&(!event||event.time>d.start||event.reveal>d.reveal||event.branch!==d.branch))throw Error('可用时间和揭示位置不能早于习得事件，请检查故事线。')
      if(levels.value.some(l=>l.branch===d.branch&&l.id!==d.id&&((l.rank<d.rank&&l.start>d.start)||(l.rank>d.rank&&l.start<d.start))))throw Error('低阶掌握时间晚于高阶，请核对成长顺序。')
      if(!learned(w,d,{time:d.start,reveal:d.reveal,branch:d.branch,chapter:Number.MAX_SAFE_INTEGER}))throw Error('人物、招式或习得事件在这个时刻还不可见，请调整开始时刻和揭示位置。')
      if(!d.motion.trim()&&!d.effect.trim()&&!d.sound.trim())throw Error('请至少写明动作、特效或声音中的一项。')
      db.skills=db.skills.filter(l=>l.id!==d.id).concat(d)
    }else{
      const c=copy(cast.value!)
      if(remove&&!confirm('移除此处施展记录？分镜和已生成的成片会保留。'))return
      if(!remove){
        if(!preview.value.length||!c.from||!c.to||![c.first,c.last].every(n=>Number.isInteger(n)&&n>0)||c.from===c.to&&c.last<c.first)throw Error('请检查起止集次和镜号。')
        if(preview.value.some(x=>!x.ok)||!preview.value.some(x=>x.e.id===c.from)||!preview.value.some(x=>x.e.id===c.to))throw Error('所选范围包含尚未习得、等级失效或不同故事线的分集，无法保存。')
        if(!c.interrupted&&!c.result.trim())throw Error('请描述施展后留下的结果。')
      }
      db.casts=db.casts.filter(item=>item.id!==c.id)
      if(!remove)db.casts.push(c)
    }
    await props.persist(w)
    if(remove)chooseCast()
    clean.value=JSON.stringify(current());drafts.discard()
    toast.success(remove?'已移除施展记录':page.value?'施展已保存，分镜引用会按镜号承接':'等级设计已保存')
  }catch(e:any){error.value=e.message}finally{busy.value=false;emit('busy',false)}
}
</script>
<template>
<div class="kb-stack">
  <DraftHistory :drafts="drafts"/>
  <section class="kb-panel kb-stack">
    <div class="kb-row"><h3 class="kb-grow">招式与特效设计</h3><button @click="emit('assets')">管理视听定稿 ↗</button></div>
    <template v-if="!available">
      <p>先到「核对资料」建立角色和招式档案。可以手动创建，例如「阿澜」与「引灯术」。</p>
      <button class="kb-primary" @click="emit('review')">去核对档案</button>
    </template>
    <div class="kb-form" v-else>
      <label>谁在使用<select :disabled="busy" v-model="owner"><option v-for="x in owners" :key="x.id" :value="x.id">{{x.name}} · {{x.description.slice(0,24)}}</option></select></label>
      <label>招式<select :disabled="busy" v-model="skill"><option v-for="x in arts" :key="x.id" :value="x.id">{{x.name}} · {{x.description.slice(0,24)}}</option></select></label>
    </div>
  </section>
  <div v-if="available&&level" class="kb-columns">
    <aside class="kb-panel kb-stack">
      <div class="kb-row"><h4>成长阶段</h4><button :disabled="busy" class="kb-push" @click="choose()">＋ 等级</button></div>
      <small v-if="!levels.length">从初学开始，逐阶记录动作和效果。</small>
      <button v-for="l in levels" :key="l.id" class="kb-item" :aria-pressed="page===0&&level.id===l.id" @click="choose(l)" :disabled="busy">
        <strong>{{l.rank}} 阶 · {{l.name}}</strong><small>{{l.branch}} · 时刻 {{l.start}} 起</small>
      </button>
      <h4>施展记录</h4>
      <button v-for="c in casts" :key="c.id" class="kb-item" @click="chooseCast(c)" :disabled="busy" :aria-pressed="page===1&&cast?.id===c.id">
        <strong>{{levels.find(l=>l.id===c.levelId)?.name}}</strong><small>{{episodes.find(e=>e.id===c.from)?.title}} · 第 {{c.first}} 镜起</small>
      </button>
      <button @click="chooseCast()" :disabled="busy||!levels.length">＋ 安排一次施展</button>
    </aside>
    <form class="kb-panel" @submit.prevent="save()">
      <fieldset class="kb-stack" :disabled="busy">
        <template v-if="!page">
          <h3>{{entityName(work,owner)}} · {{entityName(work,skill)}}</h3>
          <div class="kb-form"><label>阶数<input type="number" v-model.number="level.rank" min="1" required></label>
            <label>等级名称<input v-model="level.name" placeholder="例如，初学、连灯" maxlength="64" required></label>
          </div>
          <label>习得或突破事件<select v-model="level.eventId" @change="unlock"><option value="">手动指定时间</option>
            <option v-for="e in eventChoices" :key="e.id" :value="e.id">{{e.title}} · {{e.time}}</option>
          </select></label>
          <DesignPeriod :value="level" :work="work" :hide-event="true"/>
          <label>起手和动作<textarea v-model="level.motion" rows="2" maxlength="400" placeholder="抬手拨动岸灯，指尖轻轻一引"></textarea></label>
          <label>特效表现<textarea v-model="level.effect" rows="2" maxlength="500" placeholder="三盏灯依次点亮，水面形成三条光带"></textarea></label>
          <label>声音与节奏<input v-model="level.sound" maxlength="240" placeholder="三声清响，末声延续两秒"></label>
          <div class="kb-form">
            <label v-for="[key,label] in mediaFields" :key="key">{{label}}<select v-model="level[key]"><option value="">尚未绑定</option>
              <option v-for="a in work.assets.filter(x=>(!x.entityId||x.entityId===skill||x.entityId===owner)&&x.parts.some(p=>key==='audioAsset'?p.kind==='audio':p.kind!=='audio'))" :key="a.id" :value="a.id">{{a.name}} · V{{a.version}}</option>
            </select></label>
          </div>
        </template>
        <template v-else-if="cast">
          <h3>安排一次施展</h3>
          <p>同一次动作只记录一次。若跨集，下一集自动沿用结果和余效。</p>
          <button v-if="!episodes.length" type="button" @click="emit('episodes')">先安排分集</button>
          <label>选择等级<select v-model="cast.levelId"><option v-for="l in levels" :key="l.id" :value="l.id">{{describeLevel(l).slice(0,64)}}</option></select></label>
          <div class="kb-form">
            <label>开始集<select v-model="cast.from"><option v-for="e in episodes" :value="e.id" :key="e.id">{{e.title}}</option></select></label>
            <label>起始镜号<input type="number" v-model.number="cast.first" min="1" required></label>
          </div>
          <div class="kb-form">
            <label>结束集<select v-model="cast.to"><option v-for="e in episodes" :value="e.id" :key="e.id">{{e.title}}</option></select></label>
            <label>结束镜号<input type="number" v-model.number="cast.last" min="1" required></label>
          </div>
          <label class="kb-inline"><input type="checkbox" v-model="cast.interrupted">起手后中断，不产生结果</label>
          <template v-if="!cast.interrupted">
            <label>留下的结果<input v-model="cast.result" required maxlength="400" placeholder="三盏岸灯亮起"></label>
            <label>持续的余效<input v-model="cast.tail" maxlength="400" placeholder="保留水面反光和最后一声余音"></label>
          </template>
          <div v-for="{e,text,ok} in preview" :key="e.id" class="kb-note"><b>{{e.title}}</b> · {{text}}<span v-if="!ok" class="kb-warn"> · 尚不可用</span></div>
        </template>
        <p v-if="error" role="alert" class="kb-warn">{{error}}</p>
        <div class="kb-row">
          <button type="button" v-if="page&&casts.some(x=>x.id===cast?.id)" @click="save(true)">移除记录</button>
          <button class="kb-primary kb-push">{{page?'保存施展':'保存等级'}}</button>
        </div>
      </fieldset>
    </form>
  </div>
</div>
</template>
<style scoped>fieldset{border:0;min-width:0;margin:0;padding:0}</style>
