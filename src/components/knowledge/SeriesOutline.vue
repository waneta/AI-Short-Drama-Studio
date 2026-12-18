<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { matchingChapters } from '@/services/knowledge/guide'
import { progressOf } from '@/services/knowledge/analysis'
import type { Episode, SourceInfo, SourceRef, StoryEvent, Work } from '@/services/knowledge/types'

const props = defineProps<{ work: Work; info: SourceInfo | null }>()
const emit = defineEmits<{ source: [SourceRef] }>()
const from = ref<number | ''>(''), to = ref<number | ''>(''), query = ref('')
const extracted = ref(false), page = ref(1), pageSize = 20
type Section = '当前原文' | '旧来源 · 待复核' | '手动事件 · 无原文出处'
type Row = {
  section: Section
  title: string
  source?: SourceRef
  number?: number
  draft?: string
  status?: string
  events: StoryEvent[]
  episodes: Episode[]
}
const scope = ref<Section | ''>('')
const sections: Section[] = ['当前原文', '旧来源 · 待复核', '手动事件 · 无原文出处']
const position = (s:SourceRef) => '原文 V' + s.version + ' · 目录第 ' + s.chapter + ' 项 · 第 ' + s.paragraph + ' 段'
const eventLine = (e:StoryEvent) => [e.title, e.branch + ' · 时刻 ' + e.time, e.description].filter(Boolean).join(' · ')
const episodeLine = (e:Episode) => '第 ' + e.order + ' 集 · ' + e.title + (e.brief ? ' · ' + e.brief : '')

const outline = computed(() => {
  const {work,info} = props
  const progress: ReturnType<typeof progressOf> & {complete?:Record<string,boolean>} = progressOf(work)
  const chapters = new Map<number,Row>()
  const old = new Map<string,Row>()
  const manual: Row[] = []
  const episodes = work.episodes.slice().sort((a,b)=>a.order-b.order)
  const linked = new Map<string,Episode[]>()
  for (const e of episodes) for (const id of e.eventIds) {
    const group = linked.get(id) || []
    group.push(e)
    linked.set(id,group)
  }
  if (info) for (const c of info.chapters) {
    const n = c.number
    const draft = progress.chapterHash?.[n] === c.hash ? progress.summaries[n] : undefined
    chapters.set(n, {
      section:'当前原文', title:c.title, number:n,
      source:{chapter:n,version:info.version,paragraph:1},
      draft, status:draft ? progress.complete?.[n] === false ? '部分提取' : '已提取' : '未提取',
      events:[], episodes:[]
    })
  }
  // A hash mismatch cannot identify which earlier version the summary came from.
  for (const [key,draft] of Object.entries(progress.summaries)) {
    const n = Number(key)
    if (!draft || chapters.get(n)?.draft || !Number.isInteger(n)) continue
    old.set('draft:'+key, {
      section:'旧来源 · 待复核', title:'原目录第 ' + n + ' 项 · 摘要版本未核实', number:n,
      draft, events:[], episodes:[]
    })
  }
  for (const e of work.events) {
    if (e.inferred || e.rejected) continue
    const s = e.source
    if (!s) {
      manual.push({section:'手动事件 · 无原文出处', title:e.title, events:[e], episodes:linked.get(e.id) || []})
      continue
    }
    const current = s.version === info?.version && chapters.get(s.chapter)
    if (current) current.events.push(e)
    else {
      const key = s.version + ':' + s.chapter
      const row:Row = old.get(key) || {
        section:'旧来源 · 待复核', title:'原文 V' + s.version + ' · 目录第 ' + s.chapter + ' 项',
        number:s.chapter, source:{version:s.version,chapter:s.chapter,paragraph:1}, events:[], episodes:[]
      }
      row.events.push(e)
      old.set(key,row)
    }
  }
  // Include coverage by chapter range as well as events adapted out of order.
  for (const episode of episodes) {
    const start = Math.max(1,episode.fromChapter || 1)
    const end = Math.min(episode.chapter,chapters.size)
    for (let n=start;n<=end;n++) chapters.get(n)?.episodes.push(episode)
  }
  const rows = [...chapters.values(), ...Array.from(old.values()).sort((a,b)=>a.number!-b.number!)]
  for (const row of rows) {
    row.events.sort((a,b)=>a.source!.paragraph-b.source!.paragraph || a.time-b.time)
    const refs = new Set(row.episodes)
    for (const event of row.events) for (const ep of linked.get(event.id) || []) refs.add(ep)
    row.episodes = [...refs].sort((a,b)=>a.order-b.order)
  }
  return [...rows,...manual]
})
const invalid = computed(()=>[from.value,to.value].some(n=>n!=='' && (!Number.isInteger(n) || n<1)) ||
  (from.value!=='' && to.value!=='' && from.value>to.value))
const filtered = computed(() => {
  if(invalid.value) return []
  const keyword = query.value.trim().toLowerCase()
  const byNumber = props.info && /^\d{1,6}$/.test(keyword.normalize('NFKC'))
  const matched = new Set(keyword ? matchingChapters(props.info?.chapters||[],keyword).map(c=>c.number) : [])
  return outline.value.filter(row=>{
    if(scope.value && row.section!==scope.value) return false
    if(extracted.value && !(row.section==='当前原文' && row.draft)) return false
    if(from.value!=='' && (!row.number || row.number<from.value)) return false
    if(to.value!=='' && (!row.number || row.number>to.value)) return false
    if(row.section==='当前原文' && row.number && matched.has(row.number)) return true
    if(byNumber) return false
    return !keyword || [row.section==='当前原文'?undefined:row.title,row.draft,...row.events.map(eventLine),...row.episodes.map(episodeLine)]
      .some(text=>text?.toLowerCase().includes(keyword))
  })
})
const total = computed(()=>Math.max(1,Math.ceil(filtered.value.length/pageSize)))
const visible = computed(()=>filtered.value.slice((page.value-1)*pageSize,page.value*pageSize))
const count = computed(()=>filtered.value.filter(row=>row.section==='当前原文').length)
watch(filtered,()=>{page.value=1})
function reset(){
  from.value=''; to.value=''; query.value=''; scope.value=''; extracted.value=false; page.value=1
}
watch(()=>props.work.id,reset)

// Keep user and model text literal, even in Markdown readers that allow HTML.
function literal(text:string){
  return text.replace(/[\r\n]+/g,' ').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/[\\`*_[\]~|]/g,'\\$&')
}
function download(){
  const lines = ['# ' + literal(props.work.title) + ' · 全书提纲','',
    '作品修订 ' + props.work.revision + (props.info?' · 原文 V'+props.info.version:'') + ' · 已筛选 '+filtered.value.length+' 项','']
  for(const section of sections){
    const group = filtered.value.filter(row=>row.section===section)
    if(!group.length) continue
    lines.push('## '+section,'')
    for(const row of group){
      lines.push('### '+literal(row.title)+(row.status?' · '+row.status:''),'')
      if(row.draft) lines.push('**章摘要 · AI 草稿**','',...row.draft.split('\n').map(line=>'> '+literal(line)),'')
      for(const event of row.events) lines.push('- 已确认事件 · '+literal(eventLine(event))+(event.source?'（'+position(event.source)+'）':''))
      for(const episode of row.episodes) lines.push('- 对应分集 · '+literal(episodeLine(episode)))
      lines.push('')
    }
  }
  const link=document.createElement('a')
  const url=URL.createObjectURL(new Blob([lines.join('\n')],{type:'text/markdown;charset=utf-8'}))
  link.href=url
  link.download=(props.work.title.replace(/[\\/:*?"<>|]/g,'_').slice(0,60)||'作品')+'-全书提纲.md'
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(()=>URL.revokeObjectURL(url),30000)
}
</script>

<template>
  <div class="kb-stack">
    <section class="kb-panel kb-stack">
      <div class="kb-row">
        <h3>全书提纲</h3>
        <small v-if="info">原文 V{{ info.version }} · 目录 {{ info.chapters.length }} 项</small>
        <button class="kb-primary kb-push" :disabled="!filtered.length" @click="download">导出筛选结果 .md</button>
      </div>
      <div class="kb-row">
        <select v-model="scope" aria-label="提纲来源">
          <option value="">全部来源</option>
          <option v-for="name in sections" :key="name" :value="name">{{name}}</option>
        </select>
        <label class="kb-inline">起始序号<input v-model.number="from" type="number" min="1" placeholder="不限"></label>
        <label class="kb-inline">结束序号<input v-model.number="to" type="number" min="1" placeholder="不限"></label>
        <input v-model="query" class="kb-grow" type="search" placeholder="搜章号、章名、摘要、事件或分集" aria-label="提纲关键词">
        <label class="kb-inline"><input v-model="extracted" type="checkbox">只看已提取（含部分）</label>
        <button @click="reset">重置</button>
      </div>
      <small>序号按目录排列，包含卷首资料。查原著第几章可直接搜索章号。限定范围后隐藏无出处事件，导出包含所有筛选结果。</small>
      <p v-if="invalid" class="kb-warn">请填写正整数，结束序号不能小于起始序号。</p>
      <p v-else-if="!filtered.length">{{ outline.length ? '没有匹配的提纲条目。' : '导入原文或确认事件后，可在这里查看提纲。' }}</p>
      <div v-else class="kb-row">
        <span>当前原文 {{ count }} 项 · 其他 {{ filtered.length-count }} 项</span>
        <button class="kb-push" :disabled="page<=1" @click="page--">上一页</button>
        <select :value="page" aria-label="提纲页码" @change="page=Number(($event.target as HTMLSelectElement).value)">
          <option v-for="n in total" :key="n" :value="n">{{n}} / {{total}}</option>
        </select>
        <button :disabled="page>=total" @click="page++">下一页</button>
      </div>
    </section>
    <template v-for="section in sections" :key="section">
      <section v-if="visible.some(row=>row.section===section)" class="kb-panel">
        <h3 :class="{'kb-warn':section==='旧来源 · 待复核'}">{{section}}</h3>
        <article v-for="row in visible.filter(item=>item.section===section)" :key="row.source?.version+'-'+row.number+'-'+row.events[0]?.id" class="kb-stack">
          <div class="kb-row">
            <h4>{{row.title}}</h4>
            <small v-if="row.number">目录第 {{row.number}} 项</small>
            <small v-if="row.status" :class="{'kb-warn':row.status==='部分提取'}">{{row.status}}</small>
            <button v-if="row.source" class="kb-push" @click="emit('source',row.source)">查看原文</button>
          </div>
          <div v-if="row.draft" class="kb-note">
            <strong>章摘要 · AI 草稿</strong>
            <p class="kb-prose">{{row.draft}}</p>
          </div>
          <div v-if="row.events.length">
            <small>已确认事件</small>
            <div v-for="event in row.events" :key="event.id" class="kb-row">
              <p class="kb-grow">{{eventLine(event)}}</p>
              <button v-if="event.source" @click="emit('source',event.source)">{{position(event.source)}}</button>
            </div>
          </div>
          <div v-if="row.episodes.length">
            <small>对应分集</small>
            <p v-for="episode in row.episodes" :key="episode.id">{{episodeLine(episode)}}</p>
          </div>
        </article>
      </section>
    </template>
  </div>
</template>
