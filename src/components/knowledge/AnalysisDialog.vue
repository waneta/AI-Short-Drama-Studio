<script setup lang="ts">
import {computed, onMounted, ref} from 'vue'
import {useRouter} from 'vue-router'
import {endpointReady, useSettingsStore} from '@/stores'
import {getLlmConfig} from '@/services/ai/runtime'
import {readCodexStatus} from '@/services/assistant/transport'
import type {Work,SourceInfo} from '@/services/knowledge/types'
import {analysisStatus, chapterTitle, firstStoryChapter, matchingChapters} from '@/services/knowledge/guide'
import {seriesJob,backgroundAvailable,unfinished} from '@/services/knowledge/jobs'
import {estimateAnalysis, validateBudget, type AnalysisBudget} from '@/services/knowledge/analysisBudget'
import KnowledgeDialog from './KnowledgeDialog.vue'

const props=defineProps<{work:Work;info:SourceInfo;initial:[number,number];custom:boolean}>()
const emit=defineEmits<{close:[];confirm:[range:[number,number],budget:AnalysisBudget,background:boolean,expectedCodexRevision?:string];manual:[]}>()
const backend=ref(false),background=ref(false)
const retry=unfinished(props.work.id,props.info,props.work)
const savedBudget=retry?.chapter===props.initial[0]&&retry?.stop===props.initial[1]?retry?.budget:undefined
const batches=ref<number|''>(savedBudget?.batches??''),amount=ref<number|''>(savedBudget?.yuan??'')
const inputPrice=ref<number|''>(savedBudget?.inputPrice??''),outputPrice=ref<number|''>(savedBudget?.outputPrice??'')
const budget=computed<AnalysisBudget>(()=>({
  batches:batches.value===''?undefined:batches.value,yuan:amount.value===''?undefined:amount.value,
  inputPrice:inputPrice.value===''?undefined:inputPrice.value,outputPrice:outputPrice.value===''?undefined:outputPrice.value
}))
const malformed=ref(false)
function checkNumbers(e:Event){
  const fields=(e.currentTarget as HTMLElement).querySelectorAll<HTMLInputElement>('input[type=number]')
  malformed.value=Array.from(fields).some(field=>field.validity.badInput)
}
const invalid=computed(()=>{
  if(malformed.value)return '请更正预算中的无效数字，留空表示不限制。'
  try{validateBudget(budget.value);return ''}
  catch(e){return (e as Error).message}
})
onMounted(async()=>{backend.value=await backgroundAvailable();background.value=backend.value})
const router=useRouter(),settings=useSettingsStore()
const start=ref(props.initial[0]),stop=ref(props.initial[1])
const custom=ref(props.custom||start.value!==stop.value)
const picking=ref<'start'|'end'>(),filter=ref(''),limit=ref(60)
const options=computed(()=>matchingChapters(props.info.chapters,filter.value))
const codex=computed(()=>settings.config.assistantEngine==='codex')
const checking=ref(codex.value),connected=ref(false),codexRevision=ref<string>()
onMounted(async()=>{
  if(!codex.value)return
  try{
    const status=await readCodexStatus()
    codexRevision.value=status.connectionRevision
    connected.value=!!status.authenticated
  }
  catch{connected.value=false}finally{checking.value=false}
})
const model=computed(()=>codex.value?settings.config.codexModel||'Codex':getLlmConfig().model)
const ready=computed(()=>codex.value?connected.value:endpointReady(getLlmConfig()))
const chosen=computed(()=>props.info.chapters.slice(start.value-1,stop.value))
const eligible=computed(()=>chosen.value.filter(c=>c.chars>0&&analysisStatus(props.work,c)!=='done'))
const chars=computed(()=>eligible.value.reduce((sum,c)=>sum+c.chars,0))
const estimate=computed(()=>estimateAnalysis(eligible.value,budget.value))
const format=(n:number)=>n.toLocaleString('zh-CN')
const name=(n:number)=>chapterTitle(props.info,n)
const presets=[1,3,10]
function select(which:'start'|'end'){
  if(malformed.value)return
  picking.value=which;filter.value='';limit.value=60
}
function setChapter(n:number){
  if(picking.value==='start'){start.value=n;stop.value=n}
  else stop.value=n
  picking.value=undefined
}
function apply(n:number){
  custom.value=false
  stop.value=start.value+n-1
}
function goSettings(){emit('close');void router.push('/settings/llm')}
</script>
<template>
  <KnowledgeDialog :title="picking?(picking==='start'?'从哪章开始？':'分析到哪章？'):'确认分析范围'" @close="emit('close')">
    <template v-if="picking">
      <input aria-label="查找章节" placeholder="输入章号或标题" type="search" v-model="filter" @input="limit=60">
      <div class="kb-scroll">
        <button v-for="c in options.slice(0,limit)" :key="c.number" class="kb-item" :disabled="picking==='end'&&c.number<start"
          :aria-pressed="c.number===(picking==='start'?start:stop)" @click="setChapter(c.number)">{{c.title}}</button>
        <button v-if="options.length>limit" @click="limit+=60">显示更多</button>
        <p v-if="!options.length">没有找到章节，请换个章号或标题。</p>
      </div>
      <button @click="picking=undefined">返回范围设置</button>
    </template>
    <template v-else>
      <p>AI 会按章整理摘要、人物、地点和剧情。分析完成后，你可以对照原文逐条确认。</p>
      <div class="kb-row">
        <button v-for="n in presets" :key="n" :disabled="start+n-1>info.chapters.length"
          :aria-pressed="!custom&&chosen.length===n" @click="apply(n)">{{n===1?'只分析这一章':'连续 '+n+' 章'}}</button>
        <button :aria-pressed="custom" @click="custom=true">自选范围</button>
      </div>
      <div class="range kb-stack">
        <template v-if="custom">
          <label>从哪章开始<button @click="select('start')">{{name(start)}} ⌄</button></label>
          <label>分析到哪章<button @click="select('end')">{{name(stop)}} ⌄</button></label>
        </template>
        <strong v-else>{{name(start)}}<template v-if="stop!==start"> 至 {{name(stop)}}</template></strong>
        <small v-if="start<firstStoryChapter(info)">所选范围包含卷首或序章，请确认是否需要。</small>
        <small>选中 {{chosen.length}} 项 · 待分析约 {{chars.toLocaleString('zh-CN')}} 字<span v-if="eligible.length!==chosen.length"> · 跳过已完成或无正文的 {{chosen.length-eligible.length}} 项</span></small>
      </div>
      <p v-if="!eligible.length" class="kb-note">这些章节已经分析过或没有正文，请选择其他章节。</p>
      <p v-else-if="checking">正在检查文字模型…</p>
      <div v-else-if="!ready" class="kb-note">
        <strong>先连接一个文字模型</strong>
        <p>打开设置，选择可用的文字模型并保存。你也可以直接手动录入人物和事件。</p>
      </div>
      <p v-else class="cost">确认后会把选中的原文和必要的前文资料发给 <strong>{{model}}</strong>，可能产生费用。可随时暂停，已完成的批次会保留。</p>
      <section v-if="eligible.length" class="estimate kb-stack">
        <strong>预计 {{format(estimate.batches)}} 批 · 约 {{format(estimate.seconds/60)}} 分钟</strong>
        <small>输入约 {{format(estimate.input)}} Token，按批预估输出约 {{format(estimate.output)}} Token。按每批 1 分钟估算，分段、模型和已完成的部分会影响用时。</small>
        <details :open="!!savedBudget?.batches||!!savedBudget?.yuan">
          <summary>本轮预算与单价（可选）</summary>
          <div class="kb-form budget" @input="checkNumbers">
            <label>本轮最多批次<input type="number" min="1" step="1" placeholder="不限" v-model.number="batches"></label>
            <label>本轮预算上限（元）<input type="number" min="0" step="any" placeholder="不限" v-model.number="amount"></label>
            <label>输入单价（元 / 百万 Token）<input type="number" min="0" step="any" placeholder="按模型报价" v-model.number="inputPrice"></label>
            <label>输出单价（元 / 百万 Token）<input type="number" min="0" step="any" placeholder="按模型报价" v-model.number="outputPrice"></label>
          </div>
          <small>金额按每批实际消息的字节数、格式余量和每批 4,200 个输出 Token 估算预留，可能提前停止。金额保护仅基于估算，实际账单以服务商为准。继续时重新确认本轮上限。<template v-if="codex">Codex 的实际输出长度由服务端决定，建议同时限制批次。</template></small>
        </details>
        <small v-if="invalid" role="alert" class="kb-warn">{{invalid}}</small>
        <strong v-else-if="inputPrice!==''&&outputPrice!==''">所选范围预计 {{estimate.yuan.toFixed(4)}} 元</strong>
        <small v-else>填写模型单价后可查看预估费用。未填上限将处理整个选定范围。</small>
        <small v-if="batches||amount" class="kb-warn">本轮{{batches?'最多 '+batches+' 批':''}}{{amount?' 预算 '+amount+' 元':''}}。下一批超限前暂停，已完成内容保留。</small>
        <label v-if="backend" class="kb-inline"><input type="checkbox" v-model="background">独立后台分析</label>
        <small>{{background?'提交成功后可关闭浏览器和编辑器，请保持电脑与本机执行器运行。':'前台分析期间请保持页面打开。'}}中断后可从已保存的批次继续。</small>
      </section>
      <div class="kb-row">
        <button type="button" class="kb-flat" @click="emit('close')">取消</button>
        <button type="button" class="kb-push" @click="emit('manual')">手动录入</button>
        <button v-if="!checking&&!ready&&eligible.length" class="kb-primary" @click="goSettings">去设置文字模型</button>
        <button v-else class="kb-primary" :disabled="!!seriesJob.controller||!ready||!eligible.length||!!invalid" @click="emit('confirm',[start,stop],budget,background,codex?codexRevision:undefined)">确认开始分析</button>
      </div>
    </template>
  </KnowledgeDialog>
</template>
<style scoped>
.range{padding:16px;background:var(--color-bg-1);border-radius:10px;gap:10px}
.range strong,.range button{overflow-wrap:anywhere;text-align:left}
.range button{background:var(--color-bg-3)}
.estimate{gap:6px;padding-top:12px;border-top:1px solid var(--kb-line);font-size:13px}
.estimate summary{cursor:pointer;color:var(--kb-accent)}
.budget{grid-template-columns:repeat(2,minmax(0,1fr));margin-block:10px}
.budget input{width:100%}
@media(max-width:480px){.budget{grid-template-columns:minmax(0,1fr)}}
.cost{font-size:13px}
.cost strong{color:#fcce92}
</style>
