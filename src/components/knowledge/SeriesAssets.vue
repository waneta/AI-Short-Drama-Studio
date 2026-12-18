<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useAssetsStore, useLibraryStore, useProjectStore } from '@/stores'
import { getWork } from '@/services/knowledge/api'
import type { SeriesAsset, SeriesPartRole, Work } from '@/services/knowledge/types'
import {
  applySeriesAsset, assetLabel, assetUsage, eligibleShots, imageModel,
  partBlob, publishAsset, roles, similarImages, type Selection, type PartInput
} from '@/services/knowledge/assets'
import { resolveState } from '@/services/knowledge/state'
import GenerationHistory from './GenerationHistory.vue'
const historyOpen=ref(false)

const emit = defineEmits<{ busy:[value:boolean] }>()
const props = defineProps<{
  work: Work
  persist: (updated: Work) => Promise<Work>
  projects: { id: string; name: string }[]
}>()
const store = useProjectStore(), media = useAssetsStore(), library = useLibraryStore()
const project = computed(() => store.current && props.work.episodes.some(e => e.projectId === store.current!.id) ? store.current : undefined)
const episode = computed(() => props.work.episodes.find(e => e.projectId === project.value?.id))
const linked = computed(() => props.work.episodes.filter(e => e.projectId && props.projects.some(p => p.id === e.projectId)))
const releases = computed(() => props.work.assets.slice().reverse())
const selected = ref(''), fileId = ref(''), text = ref(''), model = ref(''), semantic = ref(false)
const current = computed(() => releases.value.find(r => r.id === selected.value))
const part = computed(() => current.value?.parts.find(p => p.libraryId === fileId.value))
const sourceKind = ref<'upload'|'project'|'group'>('upload')
const localId = ref(''), roll = ref<SeriesPartRole>('main'), roleNames = Object.keys(roles) as SeriesPartRole[]
const name = ref(''), description = ref(''), entityId = ref(''), operation = ref<'new'|'revision'|'derive'|''>('')
const upload = ref<HTMLInputElement>(), searchFile = ref<HTMLInputElement>()
const sourceAssets = computed(() => project.value ? media.all.filter(a => a.projectId === project.value!.id && !a.library) : [])
const groups = computed(() => project.value?.canvas?.nodes.filter(n => n.data.lookSubjectId).map(n => ({
  id:n.id, label:n.data.label || '角色造型',
  sources:project.value!.canvas!.nodes.filter(c => c.parentGroupId === n.id && c.data.outputAssetId && c.data.lookRole)
    .map(c => ({role:c.data.lookRole!, sourceId:c.data.outputAssetId!}))
})) || [])
const revisionParent = computed(() => operation.value === 'new' ? undefined : current.value)
const note = ref(''), error = ref(''), busy = ref(false), searchMode = ref(false)
const target = ref(''), mode = ref<Selection['mode']>('look'), checked = ref<string[]>([])
const urls = ref<Record<string, string>>({})
const matches = ref<Awaited<ReturnType<typeof similarImages>> | null>(null)
let stopped = false, epoch = 0

const shotMode = computed(() => ['look','scene','extra'].includes(mode.value))
const rows = computed(() => project.value && shotMode.value && current.value ? eligibleShots(project.value, mode.value, target.value, props.work, current.value) : [])
const needsSubject = computed(() => ['look','group','voice','template'].includes(mode.value))
const usages = computed(() => {
  const asset = current.value
  if (!asset) return []
  const projects = new Map(store.allProjects.map(p => [p.id,p]))
  if (project.value) projects.set(project.value.id,project.value)
  return props.work.episodes.flatMap(e => {
    const p = projects.get(e.projectId)
    const labels = p && assetUsage(p,asset)
    return labels?.length ? [e.title + ' · ' + labels.join('、')] : []
  })
})
const visibility = computed(() => {
  if (!episode.value || !current.value?.entityId) return true
  return resolveState(props.work,episode.value).entities.some(e => e.id === current.value?.entityId)
})
const shown = computed(() => {
  if (matches.value) return matches.value.map(item => ({ ...item, score: item.score.toFixed(2) }))
  const key = text.value.trim().toLowerCase()
  return releases.value.filter(r => semantic.value || !key ||
    [r.name,r.description,entityName(r.entityId),...r.parts.map(p=>p.filename)].join(' ').toLowerCase().includes(key))
    .map(release => ({ release, part: release.parts.find(p => p.libraryId === release.libraryId)!, score: '' }))
})
const count = ref(24)
const visible = computed(() => shown.value.slice(0,count.value))
const previewIds = computed(() => new Set([
  ...visible.value.filter(row => row.part.kind === 'image').map(row => row.part.libraryId),
  ...(part.value ? [part.value.libraryId] : [])
]))
watch(previewIds, ids => {
  const ticket = ++epoch
  for (const key of Object.keys(urls.value)) {
    if (!ids.has(key)) { URL.revokeObjectURL(urls.value[key]); delete urls.value[key] }
  }
  void (async () => {
    for (const id of ids) {
      if (ticket !== epoch) return
      if (urls.value[id]) continue
      const p = releases.value.flatMap(r => r.parts).find(p => p.libraryId === id)
      if (!p) continue
      try {
        const blob = await partBlob(props.work,p)
        if (ticket === epoch) urls.value[id] = URL.createObjectURL(blob)
      } catch {
        if (ticket === epoch) error.value = '有定稿原件不可用，已保留版本记录，请检查工作区'
      }
    }
  })()
}, { immediate:true })
function entityName(id:string) { return props.work.entities.find(e => e.id === id)?.name || '通用' }
function start(action:'new'|'revision'|'derive') {
  operation.value = action
  const parent = revisionParent.value
  name.value = parent ? parent.name + (action === 'derive' ? ' · 派生' : '') : ''
  description.value = parent?.description || ''
  entityId.value = parent?.entityId || ''
  sourceKind.value = 'upload'
  roll.value = parent && parent.parts.every(p => p.role !== 'main') ? part.value!.role : 'main'
  localId.value = ''; note.value = ''; error.value = ''
  if(upload.value) upload.value.value = ''
}
function resetTarget() {
  target.value = ''
  checked.value = []
  if (part.value?.kind === 'audio') mode.value = 'voice'
  else if (part.value?.kind === 'video') mode.value = 'canvas'
  else {
    const kind = props.work.entities.find(e => e.id === current.value?.entityId)?.kind
    mode.value = kind === '地点' ? 'scene' : kind === '角色' ? 'look' : 'extra'
  }
}
function select(id:string, itemId?:string) {
  selected.value = id
  fileId.value = itemId || current.value?.libraryId || ''
  operation.value = ''
  note.value = ''; error.value = ''
  resetTarget()
}
watch(() => props.work.id, () => {
  historyOpen.value=false
  stopped = true
  matches.value = null
  text.value = ''
  select(releases.value[0]?.id || '')
}, { immediate:true })
watch(() => project.value?.id, () => {
  localId.value = ''
  resetTarget()
})
watch([mode,target], () => { checked.value=[] })
watch(sourceKind, () => { localId.value='' })
watch([text,semantic], () => { matches.value=null; count.value=24 })
onMounted(async() => {
  await Promise.all([store.refreshList(),media.refresh(),library.refresh()]).catch(() => {error.value='素材清单刷新失败'})
  try { model.value = await imageModel() } catch { model.value = '' }
})
onBeforeUnmount(() => {
  stopped = true; epoch++
  for (const src of Object.values(urls.value)) URL.revokeObjectURL(src)
})

async function run(fn:()=>Promise<void>) {
  if (busy.value) return
  error.value = ''; note.value = ''; busy.value = true; emit('busy',true)
  try { await fn() }
  catch (e) { error.value = e instanceof Error ? e.message : '操作未完成'; note.value='' }
  finally { busy.value=false; searchMode.value=false; emit('busy',false) }
}
function openEpisode(ev:Event) {
  const id = (ev.target as HTMLSelectElement).value
  if (!id || !linked.value.some(e => e.projectId === id)) return
  void run(async () => {
    await store.load(id)
    if (store.current?.id !== id) throw Error('项目不可用，请刷新后重试')
    await media.refresh()
    operation.value = ''
  })
}
function publish() {
  void run(async () => {
    const draft = JSON.parse(JSON.stringify(props.work)) as Work
    const sources:PartInput[] = sourceKind.value === 'group' ?
      groups.value.find(g => g.id === localId.value)?.sources || [] :
      sourceKind.value === 'upload' ? [{file:upload.value?.files?.[0], role:roll.value}] : [{sourceId:localId.value, role:roll.value}]
    if (!sources.length || sources.some(p => !p.sourceId && !p.file)) throw Error('请选择要发布的素材')
    const options = {
      name:name.value, entityId:entityId.value, description:description.value, projectId:project.value?.id,
      sources, parentId:revisionParent.value?.id, revision:operation.value === 'revision'
    }
    if ((await getWork(draft.id)).revision !== draft.revision) throw Error('作品已更新，请重新打开后再发布')
    const release = await publishAsset(draft, options)
    if (draft.id !== props.work.id) throw Error('作品已切换')
    draft.assets.push(release)
    await props.persist(draft)
    await library.refresh()
    matches.value=null; text.value=''
    select(release.id,release.libraryId)
    note.value='已发布 ' + assetLabel(release) + '，已有镜头沿用原版本。'
  })
}
function apply() {
  const p = project.value, asset = current.value, mediaPart=part.value
  if (!p || !asset || !mediaPart) return
  const state = props.work, revision = store.historyRevision
  const pick:Selection = { mode:mode.value, shots:[...checked.value], targetId:target.value, libraryId:mediaPart.libraryId }
  const warn = rows.value.some(r => pick.shots.includes(r.shot.id) && (r.produced || r.pinned))
  if ((warn || pick.mode==='voice') && !window.confirm('所选范围已有定稿、手动绑定或音色。仅更新下一次制作使用的参考，保留已有成片。继续？')) return
  void run(async () => {
    for (const item of pick.mode === 'template' ? [] : pick.mode === 'group' ? asset.parts : [mediaPart]) await partBlob(state,item)
    const latest = await getWork(state.id)
    if (latest.revision !== state.revision || latest.id !== props.work.id) throw Error('作品已更新，请重新打开再应用')
    if (project.value !== p || store.historyRevision !== revision) throw Error('当前项目已变化，请重新预览')
    applySeriesAsset(p,latest,asset.id,pick)
    store.markDirty()
    await store.save()
    checked.value = []
    note.value = '已应用到 ' + p.name + (pick.shots.length ? ' 的 ' + pick.shots.length + ' 个镜头' : '') + '，未重新生成。'
  })
}
function chooseDraftShots() {
  checked.value = rows.value.filter(r => !r.busy && !r.hidden && !r.produced && !r.pinned).map(r => r.shot.id)
}
function search(file?:File) {
  const state=props.work
  void run(async () => {
    stopped=false; searchMode.value=true
    const input = file || (text.value.trim() && semantic.value ? text.value.trim() :
      part.value?.kind === 'image' ? await partBlob(state,part.value) : null)
    if (!input) throw Error('先选择图片，或输入多模态查询文字')
    const result = await similarImages(state,input,semantic.value ? model.value : '',msg=>{note.value=msg},()=>stopped)
    if (!stopped && props.work.id === state.id) {
      matches.value = result; count.value=24
      note.value='仅显示候选，确认身份与剧情阶段后再应用。'
    }
  })
}
function uploadSearch() {
  const file=searchFile.value?.files?.[0]
  if (file) search(file)
  if (searchFile.value) searchFile.value.value=''
}
</script>

<template>
  <div class="series-assets">
    <div class="asset-toolbar">
      <h3>作品定稿 <small>{{ releases.length }} 个版本</small></h3>
      <button :disabled="busy" :aria-expanded="historyOpen" @click="historyOpen=!historyOpen">{{historyOpen?'收起历史出图':'历史出图'}}</button>
      <label v-if="linked.length">当前分集
        <select :value="project?.id || ''" :disabled="busy" @change="openEpisode">
          <option value="" disabled>打开关联项目</option>
          <option v-for="e in linked" :key="e.id" :value="e.projectId">{{ e.title }}</option>
        </select>
      </label>
      <button class="primary" :disabled="busy" @click="start('new')">＋ 发布定稿</button>
    </div>
    <GenerationHistory v-if="historyOpen" :work="work"/>
    <p v-if="!linked.length">先发布全剧定稿。关联分集项目后，可在这里选用该集素材、批量设置分镜参考。</p>
    <div class="asset-toolbar">
      <input v-model="text" :disabled="busy" :placeholder="semantic ? '输入画面描述，或留空使用选中图片' : '搜名称、设定、档案、文件名'" aria-label="定稿检索">
      <label v-if="model"><input v-model="semantic" type="checkbox" :disabled="busy"> 多模态 · {{ model }}</label>
      <button :disabled="busy" @click="search()">{{ semantic && text.trim() ? '以文搜图' : '查找相似图' }}</button>
      <input ref="searchFile" type="file" accept="image/*" hidden @change="uploadSearch">
      <button :disabled="busy" @click="searchFile?.click()">上传图片检索</button>
      <button v-if="matches" :disabled="busy" @click="matches=null; text=''; note=''">全部版本</button>
      <button v-if="searchMode" @click="stopped=true">停止检索</button>
    </div>
    <small>{{ semantic ? '在本机模型中比较图文语义，首次检索需处理本作定稿。' : '相似图按构图与色调排序，不会自动替换参考。' }}</small>
    <p v-if="error" class="err" role="alert">{{ error }}</p>
    <p v-else-if="note || busy" role="status">{{ note || '正在处理…' }}</p>
    <div class="asset-layout">
      <section class="gallery" aria-label="作品资产列表">
        <button v-for="row in visible" :key="row.release.id+row.part.libraryId" :disabled="busy"
          :class="{chosen:row.release.id===selected && (!matches || fileId===row.part.libraryId)}"
          @click="select(row.release.id,row.part.libraryId)">
          <img v-if="row.part.kind==='image' && urls[row.part.libraryId]" :src="urls[row.part.libraryId]" alt="">
          <span v-else>{{ row.part.kind==='audio'?'音频':row.part.kind==='video'?'视频':'图片' }}</span>
          <strong>{{ assetLabel(row.release) }}</strong>
          <small>{{ entityName(row.release.entityId) }} · {{ roles[row.part.role] }} {{ row.score }}</small>
        </button>
        <button v-if="shown.length>count" @click="count+=24">再看一页</button>
        <p v-if="!shown.length">{{ releases.length ? '暂无匹配的素材。' : '上传第一份定稿，也可直接使用分集画布上已选用的四图造型组。' }}</p>
      </section>
      <aside v-if="operation || current">
        <fieldset v-if="operation" :disabled="busy">
          <h4>{{ operation==='new'?'新建定稿':operation==='revision'?'修订当前版本':'派生独立定稿' }}</h4>
          <small v-if="revisionParent">基于 {{ assetLabel(revisionParent) }}。同用途的图会更新，其他造型图沿用父版。主素材单独保存。</small>
          <label>定稿名称<input v-model.trim="name" maxlength="100" placeholder="如 守渡披风"></label>
          <label>关联档案
            <select v-model="entityId" :disabled="operation==='revision'"><option value="">通用</option>
              <option v-for="e in work.entities" :key="e.id" :value="e.id">{{ e.kind }} · {{ e.name }} · {{ e.id.slice(-5) }}</option>
            </select>
          </label>
          <label>使用条件与修改说明<textarea v-model="description" maxlength="2000" rows="3" placeholder="如 守渡期，保留发型，仅更换披风"></textarea></label>
          <label>来源
            <select v-model="sourceKind"><option value="upload">本地文件</option>
              <option v-if="project" value="project">本集已有素材</option>
              <option v-if="project" value="group">本集造型组</option>
            </select>
          </label>
          <input v-if="sourceKind==='upload'" ref="upload" type="file" aria-label="上传定稿素材" accept="image/png,image/jpeg,image/webp,image/gif,audio/*,video/*">
          <select v-else-if="sourceKind==='project'" v-model="localId" aria-label="本集已有素材">
            <option value="">选择素材（{{ sourceAssets.length }}）</option><option v-for="a in sourceAssets" :key="a.id" :value="a.id">{{ a.filename }} · {{ a.id.slice(-4) }}</option>
          </select>
          <select v-else v-model="localId" aria-label="本集造型组">
            <option value="">选择造型组（{{ groups.length }}）</option><option v-for="g in groups" :key="g.id" :value="g.id">{{ g.label }} · {{ g.sources.length }} 张</option>
          </select>
          <label v-if="sourceKind!=='group'">用途<select v-model="roll"><option v-for="key in roleNames" :key="key" :value="key">{{ roles[key] }}</option></select></label>
          <div class="asset-toolbar">
            <button :disabled="!name" class="primary" @click="publish">确认发布</button>
            <button @click="operation=''">取消</button>
          </div>
        </fieldset>
        <fieldset v-else-if="current && part" :disabled="busy">
          <h4>{{ assetLabel(current) }}</h4>
          <small>{{ entityName(current.entityId) }} · {{ new Date(current.createdAt).toLocaleString() }}</small>
          <button v-if="current.parentId" @click="select(current.parentId)">源自 {{ releases.find(a=>a.id===current?.parentId)?.name }} V{{ releases.find(a=>a.id===current?.parentId)?.version }}</button>
          <p v-if="current.description">{{ current.description }}</p>
          <div v-if="current.parts.length>1" class="asset-toolbar">
            <button v-for="p in current.parts" :key="p.libraryId" :class="{chosen:p.libraryId===fileId}" @click="select(current.id,p.libraryId)">{{ roles[p.role] }}</button>
          </div>
          <template v-if="urls[fileId]">
            <img v-if="part.kind==='image'" class="preview" :src="urls[fileId]" :alt="part.filename">
            <video v-else-if="part.kind==='video'" controls :src="urls[fileId]"></video>
            <audio v-else controls :src="urls[fileId]"></audio>
          </template>
          <small>{{ part.filename }}</small>
          <div class="asset-toolbar">
            <button @click="start('revision')">修订版本</button>
            <button @click="start('derive')">派生新资产</button>
          </div>
          <details>
            <summary>查阅引用 · {{ usages.length }} 集</summary>
            <p v-for="use in usages" :key="use">{{ use }}</p>
            <small v-if="!usages.length">关联项目中尚未使用。新版本不会自动覆盖旧引用。</small>
          </details>
          <template v-if="project">
            <h4>应用到 {{ episode?.title }}</h4>
            <label>目标<select v-model="mode">
              <template v-if="part.kind==='image'">
                <option value="look">分镜 · 本镜造型</option><option value="scene">分镜 · 固定场景图</option>
                <option value="extra">分镜 · 追加参考图</option><option value="group">画布 · 创建可编辑造型组</option>
                <option value="template">画布 · 套用空白造型模板</option>
              </template>
              <option v-if="part.kind==='audio'" value="voice">本集角色音色</option>
              <option v-else value="canvas">画布 · 添加素材节点</option>
            </select></label>
            <label v-if="needsSubject">本集角色<select v-model="target">
              <option value="">选择角色</option><option v-for="s in project.subjects" :key="s.id" :value="s.id">{{ s.name }} · {{ s.id }}</option>
            </select></label>
            <label v-if="mode==='scene'">本集场景<select v-model="target">
              <option value="">选择场景</option><option v-for="s in project.scenes" :key="s.id" :value="s.id">{{ s.name }} · {{ s.id }}</option>
            </select></label>
            <small v-if="!visibility" class="warn">关联档案超出本集可见范围，请核对剧情时间、身份和闪回位置。</small>
            <small v-if="mode==='template'">仅创建四图结构与组内连线，清空原人物和输出。</small>
            <small v-if="mode==='group'">继承各用途定稿，可在画布中修改。单张主素材作为全身图。</small>
            <template v-if="shotMode">
              <div class="asset-toolbar">
                <button @click="chooseDraftShots">选未制作且未固定的镜头</button><button @click="checked=[]">清空</button>
              </div>
              <div class="shots">
                <label v-for="row in rows" :key="row.shot.id">
                  <input v-model="checked" :value="row.shot.id" type="checkbox" :disabled="row.busy || row.hidden">
                  {{ row.shot.index+1 }} · {{ row.shot.title }}
                  <small>{{ row.hidden?'本镜不可见':row.busy?'生成中':row.pinned || (row.produced?'已制作':'未制作') }}</small>
                </label>
                <small v-if="!rows.length">暂无适用镜头，请先检查本集角色和场景绑定。</small>
              </div>
              <small>已选 {{ checked.length }} 镜 · {{ roles[part.role] }} · 只改下次制作的参考。</small>
            </template>
            <button class="primary" :disabled="(!urls[fileId] && mode!=='template') || (shotMode && !checked.length) || (needsSubject && !target) || (!visibility && mode!=='template')" @click="apply">确认应用</button>
          </template>
        </fieldset>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.series-assets{display:grid;gap:12px;min-width:0;overflow-wrap:anywhere}
.series-assets h3,.series-assets h4,.series-assets p{margin:0}
.series-assets p,.series-assets small,.series-assets label{font-size:13px;line-height:1.6;color:var(--color-text-2)}
.series-assets .err{color:var(--color-error)}
.series-assets .warn{color:var(--color-warning)}
.series-assets button,.series-assets select,.series-assets input:not([type=checkbox]),.series-assets textarea{background:var(--color-bg-2);color:var(--color-text-1);border:1px solid var(--color-border-strong);border-radius:8px;padding:8px 11px;font:inherit;min-width:0;max-width:100%}
.series-assets textarea{resize:vertical}
.series-assets input[type=checkbox]{accent-color:var(--color-accent)}
.series-assets button,.series-assets summary{cursor:pointer;font-size:13px}
.series-assets button:disabled{cursor:default;opacity:.45}
.series-assets button:not(:disabled):hover,.series-assets button.chosen{border-color:var(--color-accent)}
.series-assets button.primary{background:var(--color-accent);color:var(--color-on-accent);font-weight:600}
.asset-toolbar{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.asset-toolbar h3{margin-right:auto}
.asset-toolbar input:not([type=checkbox]){flex:1;min-width:140px}
.asset-layout{display:grid;grid-template-columns:minmax(0,1fr) minmax(270px,36%);align-items:start;gap:16px}
.asset-layout:not(:has(aside)){grid-template-columns:1fr}
.gallery{display:grid;gap:12px;grid-template-columns:repeat(auto-fill,minmax(min(150px,100%),1fr));align-items:start}
.gallery button{display:grid;text-align:left;gap:6px;overflow:hidden}
.gallery button span,.gallery img{width:100%;aspect-ratio:4/3;object-fit:contain;border-radius:5px;background:var(--color-bg-0);display:grid;place-items:center}
.gallery strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.asset-layout aside{background:var(--color-bg-1);border:1px solid var(--color-border);padding:16px;border-radius:12px;min-width:0}
.asset-layout fieldset{display:grid;gap:10px;border:0;margin:0;padding:0;min-width:0}
.asset-layout fieldset>label{display:grid;gap:4px}
.asset-layout details{border-block:1px solid var(--color-border);padding:10px 0}
.preview,.asset-layout video,.asset-layout audio{width:100%;max-height:240px;object-fit:contain;background:var(--color-bg-0)}
.shots{display:grid;gap:7px;max-height:240px;overflow-y:auto}
.shots label{display:flex;align-items:center;gap:8px;cursor:pointer}
.shots label small{margin-left:auto;color:var(--color-accent)}
@media(max-width:900px){.asset-layout{grid-template-columns:minmax(0,1fr)}.asset-layout aside{order:-1}}
</style>
