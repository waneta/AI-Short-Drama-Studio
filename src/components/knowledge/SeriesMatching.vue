<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useProjectStore } from '@/stores'
import { getWork, sourceInfo } from '@/services/knowledge/api'
import { partBlob } from '@/services/knowledge/assets'
import { applyMatches, matchEpisode, seriesNeeds, type Need, type MatchPlan, type MatchRow, type MatchStatus } from '@/services/knowledge/matching'
import type { SourceInfo, Work } from '@/services/knowledge/types'
import KnowledgeDialog from './KnowledgeDialog.vue'

const props=defineProps<{work:Work;info:SourceInfo|null;persist:(w:Work)=>Promise<Work>;initialId?:string}>()
const emit=defineEmits<{episodes:[id?:string];assets:[];busy:[v:boolean]}>()
const store=useProjectStore()
const episodes=computed(()=>[...props.work.episodes].sort((a,b)=>a.order-b.order))
const episodeId=ref('')
const episode=computed(()=>episodes.value.find(e=>e.id===episodeId.value))
const project=computed(()=>{
  const id=episode.value?.projectId
  return store.current?.id===id?store.current:store.allProjects.find(p=>p.id===id)
})
const plan=shallowRef<MatchPlan>()
const busy=ref(false), dialog=ref(false), error=ref(''), message=ref('')
const query=ref(''), status=ref<MatchStatus|''>(''), limit=ref(36)
const selected=ref<string[]>([])
const names:Record<MatchStatus,string>={ready:'可应用',missing:'缺项',review:'待核对',protected:'已保护',done:'已使用',planned:'待绑镜头'}
const types=Object.keys(names) as MatchStatus[]
const rows=computed(()=>plan.value?.rows || [])
const filtered=computed(()=>rows.value.filter(r=>(!status.value || status.value===r.status) &&
  [r.name,r.kind,r.label,r.shotTitle,r.reason].join(' ').toLowerCase().includes(query.value.trim().toLowerCase())))
const visible=computed(()=>filtered.value.slice(0,limit.value))
const ready=computed(()=>filtered.value.filter(r=>r.status==='ready'))
const chosen=computed(()=>{
  const checked=new Set(selected.value)
  return rows.value.filter(r=>r.status==='ready' && checked.has(r.id))
})
const shotCount=computed(()=>new Set(chosen.value.map(r=>r.shotId)).size)
const counts=computed(()=>Object.fromEntries(types.map(s=>[s,rows.value.filter(r=>r.status===s).length])))
const overview=ref(false),season=ref(''),arc=ref(''),search=ref(''),filter=ref<Need['status']|''>(''),page=ref(0)
const needNames={missing:'缺项',review:'待核对',available:'有定稿'} as const
const categories=Object.keys(needNames) as Need['status'][]
const distinct=(values:(string|undefined)[])=>[...new Set(values.filter((v):v is string=>!!v))]
const seasons=computed(()=>distinct(episodes.value.map(e=>e.plan?.season)))
const arcs=computed(()=>distinct(episodes.value.filter(e=>!season.value||e.plan?.season===season.value).map(e=>e.plan?.arc)))
const needs=computed(()=>seriesNeeds(props.work,props.info,season.value,arc.value))
const displayNeeds=computed(()=>{
  const term=search.value.trim().toLowerCase()
  return needs.value.rows.filter(r=>(!filter.value||filter.value===r.status)&&(!term||
    (r.kind+r.name+r.detail).toLowerCase().includes(term)||r.episodes.some(e=>e.title.toLowerCase().includes(term))))
})
const pageSize=20
const currentPage=computed(()=>displayNeeds.value.slice(page.value*pageSize,(page.value+1)*pageSize))
watch(season,()=>{arc.value=''})
watch([season,arc,filter,search],()=>{page.value=0})
async function prepare(need:Need,id:string) {
  if(!id)return
  if(need.kind==='剧情'||!need.episodes.find(e=>e.id===id)?.projectId)return emit('episodes',id)
  episodeId.value=id
  overview.value=false
  await nextTick()
  if(episode.value?.projectId)scan()
}
function exportNeeds(){
  const lines=[props.work.title+' · 定稿需求清单',[season.value||'全部季',arc.value||'全部篇章',displayNeeds.value.length+' 项'].join(' · '),'']
  for(const r of displayNeeds.value){
    lines.push([needNames[r.status],r.kind,r.name,r.detail].join(' · '),r.episodes.map(e=>'第 '+e.order+' 集 '+e.title).join('、'),'')
  }
  const a=document.createElement('a')
  const url=URL.createObjectURL(new Blob(['\ufeff'+lines.join('\n')],{type:'text/plain;charset=utf-8'}))
  a.href=url;a.download='定稿需求清单.txt'
  document.body.appendChild(a);a.click();a.remove()
  setTimeout(()=>URL.revokeObjectURL(url),30000)
}
const urls=ref<Record<string,string>>({}), failed=ref<Record<string,boolean>>({})
let token=0
function dispose() { token++;Object.values(urls.value).forEach(url=>URL.revokeObjectURL(url)); urls.value={}; failed.value={} }
onBeforeUnmount(dispose)
function reset() {
  plan.value=undefined; selected.value=[]; dialog.value=false; message.value='';error.value=''; query.value='';status.value='';dispose()
}
watch([episodes,()=>props.initialId],([eps,initial])=>{
  const first=eps.find(e=>initial && (e.id===initial || e.projectId===initial)) ||
    eps.find(e=>e.id===episodeId.value) || eps.find(e=>e.projectId===store.current?.id) ||
    eps.find(e=>e.projectId) || eps[0]
  episodeId.value=first?.id || ''
},{immediate:true})
watch([episodeId,()=>props.work.id,()=>props.work.revision,()=>props.info?.version],reset)
watch([query,status],()=>{limit.value=36})
async function image(work:Work,row:MatchRow) {
  const part=work.assets.find(a=>a.id===row.releaseId && a.entityId===row.entityId)?.parts.find(p=>p.libraryId===row.libraryId && p.kind==='image')
  if(!part) throw Error('定稿已变化，请重新预览。')
  return partBlob(work,part)
}
watch(visible,list=>{
  const t=++token
  const pictures=new Map(list.filter(r=>r.libraryId).map(r=>[r.libraryId!,r]))
  for(const id in urls.value) if(!pictures.has(id)) { URL.revokeObjectURL(urls.value[id]);delete urls.value[id] }
  void (async()=>{
    for(const [id,row] of pictures) {
      if(t!==token) return
      if(urls.value[id]) continue
      try {
        const blob=await image(props.work,row)
        if(t===token) {urls.value[id]=URL.createObjectURL(blob);delete failed.value[id]}
      } catch { if(t===token) failed.value[id]=true }
    }
  })()
})
async function run(task:()=>Promise<void>) {
  if(busy.value) return
  busy.value=true;emit('busy',true);message.value='';error.value=''
  try {await task()} catch(e) {error.value=e instanceof Error?e.message:String(e)}
  finally {busy.value=false;emit('busy',false)}
}
async function checkWork() {
  const id=props.work.id
  const [work,info]=await Promise.all([getWork(id),sourceInfo(id)])
  if(work.id!==props.work.id || work.revision!==props.work.revision || info?.version!==props.info?.version) throw Error('作品或原著已更新，请重新进入全剧知识库。')
  return {work,info}
}
function scan() {
  void run(async()=>{
    reset()
    await store.refreshList()
    const {work,info}=await checkWork()
    if(!project.value) throw Error('请先关联这一集的画布项目。')
    plan.value=matchEpisode(work,info,episodeId.value,project.value)
  })
}
function selectReady() {
  selected.value=[...new Set([...selected.value,...ready.value.filter(r=>!failed.value[r.libraryId!]).map(r=>r.id)])]
}
function apply() {
  void run(async()=>{
    const preview=plan.value
    const pending=chosen.value
    if(!preview || !pending.length) return
    const unique=new Map(pending.map(r=>[r.libraryId!,r]))
    for(const [id,row] of unique) {
      try { await image(props.work,row) }
      catch { failed.value[id]=true; throw Error('「'+row.label+'」原件不可用，未应用本批。请检查定稿文件。') }
    }
    let count=0, after:MatchPlan|undefined
    await store.mutateResourceProject(preview.projectId,async p=>{
      const {work,info}=await checkWork()
      if(plan.value!==preview) throw Error('预览已失效，请重新检查。')
      count=applyMatches(p,work,info,preview,pending.map(row=>row.id))
      after=matchEpisode(work,info,preview.episodeId,p)
    })
    dialog.value=false;plan.value=after;selected.value=[];status.value='';query.value=''
    message.value='已为「'+episode.value?.title+'」应用 '+count+' 项分镜参考。没有发起图片或视频生成。'
  })
}
onMounted(()=>store.refreshList().catch(e=>{error.value=e.message}))
</script>
<template>
  <section class="kb-stack matching">
    <div class="kb-row">
      <div class="kb-grow">
        <h3>{{overview?'全剧定稿需求':'本集备料'}}</h3>
        <p v-if="overview">从已选事件、地点出场和招式施展整理需求。相同版本按集次归并，尚未关联画布的分集也可查看。</p>
        <p v-else>对照已核对事件与分镜绑定，找出可复用的角色造型、场景图和道具图。勾选并确认后才会写入分镜。</p>
      </div>
      <button v-if="episodes.length" :disabled="busy" :aria-pressed="overview" @click="overview=!overview">{{overview?'返回本集备料':'按季和篇章看缺项'}}</button>
      <button :disabled="busy" @click="emit('assets')">去发布定稿</button>
    </div>
    <template v-if="overview">
      <div class="kb-panel kb-stack">
        <div class="kb-row">
          <select v-model="season" aria-label="筛选季"><option value="">全部季</option><option v-for="s in seasons" :key="s">{{s}}</option></select>
          <select v-model="arc" aria-label="筛选篇章"><option value="">全部篇章</option><option v-for="a in arcs" :key="a">{{a}}</option></select>
          <input type="search" v-model="search" aria-label="搜索定稿需求" placeholder="查找名称、集名或版本">
          <button :disabled="!displayNeeds.length" class="kb-push" @click="exportNeeds">导出本次清单 .txt</button>
        </div>
        <div class="kb-row">
          <button :aria-pressed="!filter" @click="filter=''">全部需求 {{needs.rows.length}}</button>
          <button v-for="s in categories" :key="s" :aria-pressed="filter===s" @click="filter=s">{{needNames[s]}} {{needs.rows.filter(r=>r.status===s).length}}</button>
          <small class="kb-push">共 {{needs.episodes.length}} 集 · 点击集次可检查分镜</small>
        </div>
        <details v-if="needs.noData.length">
          <summary>{{needs.noData.length}} 集暂无明确需求，可在分集里勾选事件</summary>
          <div class="kb-scroll kb-row">
            <button v-for="e in needs.noData" :key="e.id" @click="emit('episodes',e.id)">{{e.order}} · {{e.title}}</button>
          </div>
        </details>
      </div>
      <div class="kb-panel">
        <p v-if="!displayNeeds.length">当前没有符合筛选的需求。</p>
        <article v-for="r in currentPage" class="need" :key="r.id">
          <div><small>{{r.kind}} · <span :class="r.status==='available'?'ok':'kb-warn'">{{needNames[r.status]}}</span></small><h4>{{r.name}}</h4></div>
          <p>{{r.detail}}</p>
          <div class="kb-row">
            <button v-for="e in r.episodes.slice(0,3)" :key="e.id" :title="e.title"
              :aria-label="(r.kind==='剧情'||!e.projectId?'管理':'检查')+'第 '+e.order+' 集 · '+r.kind+' · '+r.name"
              @click="prepare(r,e.id)">第 {{e.order}} 集{{e.projectId?'':' · 待关联'}}</button>
            <select v-if="r.episodes.length>3" value="" :aria-label="r.name+' 全部集次'" @change="prepare(r,($event.target as HTMLSelectElement).value)">
              <option value="">查看全部 {{r.episodes.length}} 集</option>
              <option v-for="e in r.episodes" :key="e.id" :value="e.id">{{e.order}} · {{e.title}}</option>
            </select>
          </div>
        </article>
        <div v-if="displayNeeds.length>pageSize" class="kb-row page-controls">
          <button :disabled="!page" @click="page--">上一页</button>
          <small>{{page+1}} / {{Math.ceil(displayNeeds.length/pageSize)}}</small>
          <button :disabled="page+1>=Math.ceil(displayNeeds.length/pageSize)" @click="page++">下一页</button>
        </div>
      </div>
    </template>
    <template v-else>
    <div class="kb-panel kb-stack">
      <div class="kb-row">
        <label v-if="episodes.length" class="kb-inline">选择分集
          <select v-model="episodeId" :disabled="busy">
            <option v-for="ep in episodes" :key="ep.id" :value="ep.id">{{ep.order}} · {{ep.title}}{{ep.projectId?'':' · 未关联项目'}}</option>
          </select>
        </label>
        <small v-if="project">项目 · {{project.name}}　{{project.shots.length}} 镜</small>
        <p v-else>先把分集关联到对应的画布项目，再检查需要哪些素材。</p>
        <button :disabled="busy" class="kb-push" @click="emit('episodes',episodeId || undefined)">管理分集</button>
        <button class="kb-primary" :disabled="busy || !episode?.projectId" @click="scan">{{busy?'正在检查…':plan?'重新检查':'检查本集备料'}}</button>
      </div>
      <small>只匹配名称或别名完全相同的档案。仅在事件里提及的对象会列为待办。已有成片、已固定、正在生成或时期不符的镜头会跳过。</small>
    </div>
    <div v-if="error && !dialog" role="alert" class="kb-warn">{{error}}</div>
    <div v-if="message" role="status" class="kb-note">{{message}}</div>
    <template v-if="plan">
      <p v-if="!rows.length" class="kb-note">还没有可识别的需求。请在分集里选择已核对的事件，或在分镜中绑定角色、场景及道具。</p>
      <template v-else>
        <div class="kb-row">
          <button :aria-pressed="status===''" @click="status=''">全部 {{rows.length}}</button>
          <button v-for="s in types" :key="s" :aria-pressed="status===s" @click="status=s">{{names[s]}} {{counts[s]}}</button>
          <input v-model="query" type="search" aria-label="搜索备料" class="kb-push" placeholder="搜索名称、镜号或原因">
        </div>
        <div class="kb-row kb-note">
          <button :disabled="busy || !ready.length" @click="selectReady">勾选筛选结果中可用的 {{ready.length}} 项</button>
          <button :disabled="busy || !selected.length" @click="selected=[]">清空选择</button>
          <button class="kb-push kb-primary" :disabled="busy || !chosen.length" @click="dialog=true;error=''">预览应用 · {{chosen.length}} 项</button>
        </div>
        <div class="kb-panel">
          <p v-if="!visible.length">没有符合当前筛选条件的备料。</p>
          <article v-for="(r,i) in visible" :key="r.id+i" class="match">
            <input v-model="selected" type="checkbox" :value="r.id" :aria-label="'勾选 '+r.name+' '+r.shotTitle" :disabled="busy || r.status!=='ready' || failed[r.libraryId || '']">
            <div class="pic">
              <img v-if="r.libraryId && urls[r.libraryId]" :src="urls[r.libraryId]" :alt="r.label">
              <span v-else>{{r.kind}}</span>
            </div>
            <div>
              <h4>{{r.name}}</h4>
              <small>{{r.shotTitle || '本集事件或地点记录'}} · {{r.kind}}</small>
            </div>
            <div><strong v-if="r.label">{{r.label}}</strong><p>{{r.reason}}</p></div>
            <span v-if="r.libraryId && failed[r.libraryId]" class="kb-warn">原件不可用</span>
            <span v-else :class="r.status">{{names[r.status]}}</span>
          </article>
          <button v-if="filtered.length>limit" @click="limit+=36">加载更多 · 还有 {{filtered.length-limit}} 项</button>
        </div>
      </template>
    </template>
    </template>
    <KnowledgeDialog v-if="dialog" title="确认应用分镜参考" @close="!busy && (dialog=false)">
      <p>将更新「{{episode?.title}}」的 {{shotCount}} 个镜头，共 {{chosen.length}} 项。不会替换已固定的参考，也不会启动生成。</p>
      <div class="kb-scroll">
        <article v-for="r in chosen" :key="r.id">
          <h4>{{r.shotTitle}} · {{r.name}}</h4>
          <small>{{r.reason}} · {{r.label}}</small>
        </article>
      </div>
      <div v-if="error" class="kb-warn" role="alert">{{error}}</div>
      <div class="kb-row">
        <button :disabled="busy" @click="dialog=false;error=''">返回选择</button>
        <button class="kb-primary kb-push" :disabled="busy || !chosen.length" @click="apply">{{busy?'检查并保存中…':'确认应用所选定稿'}}</button>
      </div>
    </KnowledgeDialog>
  </section>
</template>
<style scoped>
.matching select { max-width:min(100%,360px); }
.need { display:grid; grid-template-columns:minmax(0,.9fr) minmax(0,1fr) minmax(0,1.3fr); gap:16px; align-items:center; overflow-wrap:anywhere; }
.need .ok { color:var(--kb-accent); }
.need select { max-width:100%; }
.page-controls { margin-top:14px; }
.match { display:grid;align-items:center;grid-template-columns:20px 66px minmax(0,1fr) minmax(0,1.2fr) 85px;gap:16px;overflow-wrap:anywhere; }
.match .pic { width:66px;height:56px;background:var(--kb-tint);border-radius:8px;display:grid;place-items:center;overflow:hidden;color:var(--kb-muted); }
.pic img { width:100%;height:56px;object-fit:contain; }
.match .ready { color:var(--kb-accent); }
.match .missing,.match .review { color:#ffc399; }
.match .done,.match .protected,.match .planned { color:var(--kb-muted); }
@media(max-width:670px) {
  .matching > .kb-row:first-child .kb-grow { flex-basis:100%; }
  .need { grid-template-columns:minmax(0,1fr); gap:6px; }
  .match { grid-template-columns:18px 66px minmax(0,1fr); gap:9px; }
  .match div:nth-child(4) { grid-column:2/-1; }
  .match > span {grid-column:2/-1; }
}
</style>
