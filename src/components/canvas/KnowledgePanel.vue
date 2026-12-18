<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useProjectStore, useToastStore } from '@/stores'
import type { Work, NodeBinding, Cursor } from '@/services/knowledge/types'
import { saveWork } from '@/services/knowledge/api'
import { resolveState } from '@/services/knowledge/state'
import {memoryExperiments} from '@/services/knowledge/memoryBranches'
import { budgetPacket, CONTEXT_LIMIT, projectWork, getStoryContext, nodeCursor, formatPacket, type ContextPacket } from '@/services/knowledge/context'
import { evidenceLabel } from '@/services/knowledge/evidence'
import {continuityReport} from '@/services/knowledge/continuity'
import { draftKey, editableDraft, previewEdit, adoptEdit, type RevisionPreview } from '@/services/knowledge/edit'

const props=defineProps<{nodeId:string}>()
const emit=defineEmits<{close:[]}>()
const store=useProjectStore(), toast=useToastStore(), router=useRouter()
const owner=store.current!
const work=shallowRef<Work>()
const episode=computed(()=>work.value?.episodes.find(e=>e.projectId===owner.id))
const node=computed(()=>owner.canvas?.nodes.find(n=>n.id===props.nodeId))
const draft=computed(()=>editableDraft(owner,props.nodeId)?.text)
const binding=ref<NodeBinding>({})
const time=ref<Cursor>()
const override=ref(false)
const choice=ref('')
const excluded=ref<string[]>([])
const instruction=ref('')
const packet=shallowRef<ContextPacket>()
const revision=shallowRef<RevisionPreview>()
const selection=ref<[number,number]>()
const area=ref<HTMLTextAreaElement>()
const dialog=ref<HTMLDialogElement>()
const pending=ref(''), error=ref('')
const controller=new AbortController()
const edits=computed(()=>owner.knowledgeEdits?.filter(i=>i.nodeId===props.nodeId && i.workId===work.value?.id).slice().reverse())
const captured=computed(()=>owner.agentState?.workflows?.slice().reverse().find(e=>e.knowledge && e.knowledgeWorkId===work.value?.id && e.nodeId===props.nodeId))
const cursor=computed(()=>episode.value && nodeCursor(episode.value,override.value && time.value ? time.value : {}))
const experiments=computed(()=>work.value&&cursor.value?memoryExperiments(work.value,cursor.value.branch):[])
const available=computed(()=>{
  if(!work.value || !cursor.value || !packet.value)return []
  const staleIds=new Set(packet.value?.unavailable)
  return resolveState(work.value,cursor.value).entities.filter(e=>!staleIds.has(e.id))
})
const nextBinding=computed<NodeBinding>(()=>({
  ...(override.value ? cursor.value : {}),
  exceptions:binding.value.exceptions || [],
  viewerId: binding.value.viewerId || undefined,
  memoryBranch:binding.value.viewerId?undefined:binding.value.memoryBranch||undefined,
  shotId:node.value?.data.shotId,entityIds:binding.value.entityIds || [],note:binding.value.note?.trim(),
  excluded:excluded.value
}))
const signature=computed(()=>JSON.stringify([{...nextBinding.value,excluded:undefined},instruction.value,draftKey(owner,props.nodeId)]))
const budget=computed(()=>packet.value && budgetPacket(packet.value))
const diff=computed(()=>{
  if(!revision.value)return
  const old=Array.from(revision.value.original), revised=Array.from(revision.value.result)
  let start=0,end=0
  const limit=Math.min(old.length,revised.length)
  while(start<limit && old[start]===revised[start])start++
  while(end<limit-start && old[old.length-end-1]===revised[revised.length-end-1])end++
  return {
    prefix:old.slice(0,start).join(''),suffix:old.slice(old.length-end).join(''),
    removed:old.slice(start,old.length-end).join(''),added:revised.slice(start,revised.length-end).join('')
  }
})
const lastLookup=ref('')
const review=computed(()=>budget.value&&diff.value?
  continuityReport(budget.value.payload,instruction.value,diff.value.removed,diff.value.added):undefined)
const stale=computed(()=>lastLookup.value!==signature.value)
function close() {controller.abort();dialog.value?.close();emit('close')}
function assertActive() {
  controller.signal.throwIfAborted()
  if(owner!==store.current) throw Error('已切换项目。')
}
async function run(label:string,fn:()=>Promise<void>) {
  if(pending.value)return
  pending.value=label
  error.value=''
  try{await fn()}catch(e){ if(!controller.signal.aborted)error.value=e instanceof Error?e.message:String(e) }
  finally{pending.value=''}
}
async function lookup(refresh:boolean|'rerank'=false) {
  assertActive()
  if(!work.value || !time.value)return
  const at=override.value?time.value:cursor.value!
  if(!at.branch?.trim() || ![at.reveal,at.time,at.chapter].every(Number.isFinite) || !Number.isInteger(at.chapter) ||
    at.chapter<0 || (at.paragraph!=null && (!Number.isInteger(at.paragraph)|| at.paragraph<1))) throw Error('请检查故事线、时间、揭示位置和原文范围。')
  const key=signature.value
  revision.value=undefined
  lastLookup.value=''
  packet.value=undefined
  const result=await getStoryContext(owner,props.nodeId,instruction.value,work.value,nextBinding.value,refresh)
  assertActive()
  if(key!==signature.value)throw Error('检索期间原稿或筛选条件已变化，请重新检索。')
  packet.value=result
  lastLookup.value=key
}
async function init() {
  const current=await projectWork(owner.id)
  assertActive()
  if(!current)return
  work.value=current
  const saved=current.bindings[owner.id]?.[props.nodeId] || {}
  binding.value=JSON.parse(JSON.stringify(saved))
  excluded.value=[...(saved.excluded||[])]
  time.value=nodeCursor(episode.value!,saved)
  override.value=saved.time!=null || saved.branch!=null || saved.reveal!=null || saved.chapter!=null
  await lookup()
}
function addEntity(){
  if(!choice.value)return
  binding.value.entityIds=[...new Set([...(binding.value.entityIds || []),choice.value])]
  choice.value=''
}
function useSuggested(ids:string[]){
  if(stale.value || !ids.length)return
  binding.value.entityIds=[...new Set([...(binding.value.entityIds||[]),...ids])]
  void run('正在按所选档案更新引用',()=>lookup())
}
function entityName(id:string) {return available.value.find(e=>e.id===id)?.name || '此处不可见'}
async function saveBinding() {
  await lookup()
  if(!work.value || !packet.value)return
  formatPacket(packet.value)
  const w=work.value
  const next={...w,bindings:{...w.bindings,[owner.id]:{...w.bindings[owner.id],[props.nodeId]:nextBinding.value}}}
  const saved=await saveWork(next,packet.value.sourceVersion||0)
  assertActive()
  work.value=saved
  await lookup()
  toast.success('已保存到本节点，下次优化会沿用这些设置。')
}
function chapterLabel(n:number) {return packet.value?.labels?.[n]||'目录第 '+n+' 项'}
function allowException(key:string){
  if(!confirm('仅本节点在当前剧情位置沿用已绑定版本？其他镜头和全剧状态会保留。'))return
  binding.value.exceptions=[...new Set([...(binding.value.exceptions||[]),key])]
  void run('正在核对例外',()=>lookup())
}
function readRange() {
  const t=area.value
  selection.value=t && t.selectionEnd>t.selectionStart ? [t.selectionStart,t.selectionEnd] : undefined
  revision.value=undefined
}
async function preview(){
  if(!instruction.value.trim())throw Error('请输入改稿要求。')
  if(!packet.value || stale.value) {await lookup();toast.warn('已按新要求更新引用，核对后再次点击生成改稿。');return}
  const key=signature.value
  const res=await previewEdit(packet.value,instruction.value,selection.value || [0,draft.value!.length],controller.signal)
  assertActive()
  if(signature.value!==key)throw Error('生成时条件已变化，已丢弃旧结果。')
  revision.value=res
}
async function apply(){
  if(!revision.value || !packet.value || stale.value)throw Error('原稿或引用已变，请重新生成改稿。')
  await adoptEdit(revision.value,packet.value,controller.signal)
  toast.success(props.nodeId==='script'?'已更新本集剧本，已有分镜与素材保留，请核对后重新提炼。':'仅修改了本节点文字，未发起媒体生成。')
  close()
}
function changeExclusion(id:string,confirm=false){
  if(confirm && packet.value){
    const accepted=packet.value.accepted
    excluded.value=excluded.value.filter(k=>k!==id)
    packet.value={...packet.value,excluded:excluded.value,accepted:accepted.includes(id)?accepted.filter(x=>x!==id):[...accepted,id]}
    return
  }
  const items=excluded.value
  excluded.value=items.includes(id)?items.filter(x=>x!==id):[...items,id]
  if(packet.value)packet.value={...packet.value,excluded:excluded.value}
}
function openWork(){close();void router.push({path:'/knowledge',query:work.value?{work:work.value.id}:{}})}
watch(()=>store.current?.id,id=>{if(id!==owner.id)close()})
watch(signature,()=>{revision.value=undefined})
watch(draft,()=>{selection.value=undefined})
watch(dialog,el=>{if(el && !el.open)el.showModal()},{flush:'post'})
onBeforeUnmount(()=>{controller.abort();dialog.value?.close()})
void run('正在准备本镜引用',init)
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="kb-dialog nodrag nopan nowheel nokey" aria-labelledby="kb-caption" @cancel.prevent="close" @keydown.stop @pointerdown.stop @click.stop>
      <header>
        <div>
          <p>{{ work?.title || '全剧知识库' }}<span v-if="episode"> · {{ episode.title }}</span></p>
          <h2 id="kb-caption">本次引用 · {{ node?.data.label || (nodeId==='script' ? '剧本' : nodeId) }}</h2>
        </div>
        <button @click="openWork" :disabled="!!pending">作品知识库</button>
        <button aria-label="关闭引用" @click="close">关闭</button>
      </header>
      <div v-if="pending || error" class="status" :class="{error:!!error}" :role="error?'alert':'status'">{{ error || pending }}</div>
      <div v-if="!pending && !error && !work" class="empty">当前项目尚未关联作品。可在作品知识库的分集页绑定，也可以继续使用单篇流程。</div>
      <div v-if="episode && work && time" class="kb-body">
        <fieldset :disabled="!!pending">
          <div class="layout">
            <section>
              <h3>剧情范围</h3>
              <label class="pick"><input type="checkbox" v-model="override">单独设置此节点的时间和原文范围</label>
              <div v-if="override" class="inputs">
                <label>故事线<input v-model.trim="time.branch" placeholder="主线"></label>
                <label>故事时刻<input type="number" v-model.number="time.time"></label>
                <label>揭示位置<input type="number" v-model.number="time.reveal" :max="episode.reveal"></label>
                <label>截至目录序号<input type="number" v-model.number="time.chapter" min="0" :max="episode.chapter"></label>
                <label>末章截至段<input type="number" :value="time.paragraph" min="1" :max="time.chapter===episode.chapter?episode.paragraph:undefined" placeholder="本集允许范围" @input="time.paragraph=($event.target as HTMLInputElement).value?Number(($event.target as HTMLInputElement).value):undefined"></label>
              </div>
              <small v-if="override">本镜可独立设置故事时刻。揭示上限为 {{episode.reveal}}，原文最晚至「{{chapterLabel(episode.chapter)}}」{{episode.paragraph?'第 '+episode.paragraph+' 段':''}}。超出部分自动收窄。</small>
              <p v-else>{{ episode.branch }} · 时刻 {{ episode.time }} · 揭示至 {{ episode.reveal }} · {{ chapterLabel(episode.chapter) }}{{ episode.paragraph ? '第 '+episode.paragraph+' 段':'' }}</p>
              <label>叙事视角
                <select v-model="binding.viewerId">
                  <option :value="undefined">观众视角</option>
                  <option v-for="e in available.filter(x=>x.kind==='角色')" :key="e.id" :value="e.id">{{ e.name }} · {{ e.id.slice(-5) }}</option>
                </select>
              </label>
              <label v-if="!binding.viewerId&&(experiments.length||binding.memoryBranch)">本镜设定
                <select v-model="binding.memoryBranch" aria-label="本镜试验分支">
                  <option :value="undefined">使用当前故事线的设定</option>
                  <option v-for="b in experiments" :key="b.name" :value="b.name">{{b.name}} · 基于修订 {{b.baseRevision}}</option>
                </select>
                <small>试验只替换本镜的记忆设定，事件和剧情时间沿用原故事线。</small>
              </label>
              <label>指定档案（可多选）</label>
              <div class="line">
                <select v-model="choice" aria-label="选择可见档案" @change="addEntity">
                  <option value="">添加角色、地点、招式或道具…</option>
                  <option v-for="e in available" :key="e.id" :value="e.id">{{ e.kind }} · {{ e.name }} · {{ e.id.slice(-5) }}</option>
                </select>
              </div>
              <div class="tags"><button v-for="id in binding.entityIds" :key="id" @click="binding.entityIds=binding.entityIds?.filter(x=>x!==id)">{{ entityName(id) }} ×</button></div>
              <div v-if="!stale && packet?.suggestions" class="suggestions">
                <template v-if="packet.suggestions.length">
                  <strong>本集推荐档案</strong>
                  <p>画面还没有关联档案。按本集可见事件推荐，点击后才会加入引用。</p>
                  <div class="tags">
                    <button v-for="s in packet.suggestions" :key="s.id" @click="useSuggested([s.id])">
                      ＋ {{ s.name }} <small>{{ s.kind }} · {{ s.count }} 件事</small>
                    </button>
                    <button v-if="packet.suggestions.length>1" @click="useSuggested(packet.suggestions.map(s=>s.id))">添加这 {{ packet.suggestions.length }} 份</button>
                  </div>
                </template>
                <p v-else>暂未匹配到档案。可在上方指定角色或场景，或在分集页勾选本集事件。</p>
              </div>
              <label>节点要求<textarea v-model="binding.note" maxlength="1400" rows="2" placeholder="例如只调整神态，保留服色与机位"></textarea></label>
              <h3>依据与定稿</h3>
              <div v-if="stale" class="warning">条件已变，请重新检索后核对引用。</div>
              <template v-if="packet && !stale">
                <div v-if="budget" class="capacity" :class="{error:budget.overflow}">
                  <div>引用容量 {{ budget.usedSize.toLocaleString() }} / {{ CONTEXT_LIMIT.toLocaleString() }} 字符</div>
                  <progress aria-label="本次引用容量" :max="CONTEXT_LIMIT" :value="budget.usedSize"></progress>
                  <small>含格式开销，锁定资料占 {{ budget.fixedSize.toLocaleString() }} 字符</small>
                </div>
                <div v-for="m in packet.blocked" :key="m" class="error">{{ m }}</div>
                <button v-for="x in packet.conflicts" :key="x.key" @click="allowException(x.key)">本镜沿用已绑定版本 · 确认例外</button>
                <button v-if="binding.exceptions?.length" @click="binding.exceptions=[];run('核对中',()=>lookup())">撤销本节点的例外</button>
                <div v-for="m in packet.warnings" :key="m" class="warning">{{ m }}</div>
                <div v-if="budget?.overflow" class="error">锁定资料超出 {{ (budget.fixedSize-CONTEXT_LIMIT).toLocaleString() }} 字符。请精简节点要求，或到「分集与画布」按组选择本集事件。</div>
                <div v-else-if="budget?.skipped.size" class="warning">有 {{ budget.skipped.size }} 项超出输入预算，未发送。可取消其他引用腾出空间。</div>
                <div v-for="r in packet.rows" :key="r.id" class="item">
                  <label class="pick">
                    <input type="checkbox" :disabled="r.fixed" :checked="r.fixed || (r.needsConfirmation?packet.accepted.includes(r.id):!excluded.includes(r.id))" @change="revision=undefined;changeExclusion(r.id,r.needsConfirmation)">
                    <strong>{{ r.title }}</strong>
                    <span v-if="r.needsConfirmation">{{ packet.accepted.includes(r.id)?'仅本次确认':'待确认' }}</span>
                    <span v-if="budget?.skipped.has(r.id)" class="warning">超出预算</span>
                  </label>
                  <strong v-if="packet.sourceMatches?.[r.id]" class="match">{{ evidenceLabel(packet.sourceMatches[r.id]) }}</strong>
                  <small>{{ r.fixed?'锁定 · ':'' }}{{ packet.sourceMatches?.[r.id] ? (r.why.includes('模型重排')?'已按本机模型重排':'原文候选') : r.why }}<template v-if="r.source"> · 原著 V{{ r.source.version }} {{ r.source.version===packet.sourceVersion?chapterLabel(r.source.chapter):"目录第 "+r.source.chapter+" 项" }} 第 {{ r.source.paragraph }} 段</template></small>
                  <details v-if="r.text.length>130"><summary>{{ r.text.slice(0,85) }}…</summary><p>{{ r.text }}</p></details>
                  <p v-else>{{ r.text }}</p>
                </div>
              </template>
            </section>
            <section>
              <template v-if="draft!=null">
                <h3>{{ nodeId==='script'?'本集剧本':'当前提示词' }}</h3>
                <p>可在原稿中选中需要改写的片段。未选中时按全文改稿。</p>
                <textarea :value="draft" ref="area" readonly aria-label="原稿" rows="9" @select="readRange" @click="readRange" @keyup="readRange"></textarea>
                <small>{{ selection ? '仅改选中的 '+(selection[1]-selection[0])+' 字':'原稿 '+draft.length+' 字' }}</small>
                <label>本次改稿要求<textarea v-model="instruction" rows="3" maxlength="1500" placeholder="例如结合刚刚的遭遇，让阿澜更紧张。"></textarea></label>
              </template>
              <label v-else>补充检索内容<input v-model="instruction" placeholder="输入角色名或剧情线索"></label>
              <div class="line">
                <button @click="run('快速检索中',()=>lookup(true))">重新检索</button>
                <button v-if="packet?.canRerank && !stale" @click="run('本机正在重排，可能需要几十秒',()=>lookup('rerank'))">按需重排</button>
                <button v-if="draft?.trim()" :disabled="!instruction.trim() || stale || !!packet?.blocked.length || budget?.overflow" class="primary" @click="run('正在生成改稿',preview)">生成改稿预览</button>
              </div>
              <small v-if="!binding.viewerId && packet?.sourceVersion">默认快速检索。多个候选难以判断时可用本机重排，耗时较长。重新检索会清除仅本次确认的片段。</small>
              <template v-if="revision">
                <h3>建议稿 · 仅当前节点</h3>
                <p v-if="revision.original===revision.result">建议稿与原文相同。</p>
                <p v-else-if="diff" class="diff">{{ diff.prefix }}<del>{{ diff.removed }}</del><mark>{{ diff.added }}</mark>{{ diff.suffix }}</p>
                <div v-if="review&&revision.original!==revision.result" class="capacity" aria-label="连续性检查">
                  <strong>本次修改 · {{review.targets.join('、')||'按改稿要求核对上方差异'}}</strong>
                  <p v-if="review.protectedItems.length">请保持不变 · {{review.protectedItems.join('、')}}</p>
                  <p>连续性依据 · {{review.available.join('、')||'缺少可核对的状态记录'}}</p>
                  <p v-if="review.check.length" class="warning">差异还涉及{{review.check.join('、')}}，请确认是否符合预期。</p>
                  <p v-if="review.risks.length" class="warning">请核对可能被改动的决定 · {{review.risks.join('、')}}</p>
                  <small>仅比对文字和本次引用。采用前请核对人物阶段、镜头衔接和剧情揭示范围。</small>
                </div>
                <div class="line"><button @click="revision=undefined">放弃改稿</button><button class="primary" :disabled="revision.original===revision.result" @click="run('核对并写入',apply)">采用此稿</button></div>
              </template>
              <details v-if="edits?.length || captured?.knowledge" class="history">
                <summary>查看本节点实际采用的依据</summary>
                <details v-if="captured?.knowledge"><summary>最近制作任务 · {{ captured.label }}</summary><p>{{ captured.knowledge }}</p></details>
                <details v-for="entry in edits" :key="entry.createdAt"><summary>{{ new Date(entry.createdAt).toLocaleString() }} · {{ entry.instruction }}</summary><p>原稿</p><p>{{ entry.original }}</p><p>采用稿</p><p>{{ entry.result }}</p><p>{{ entry.evidence }}</p></details>
              </details>
            </section>
          </div>
        </fieldset>
      </div>
      <footer v-if="work"><p>改稿只影响本节点。保存引用后，常规优化沿用本节点的时间、档案和排除项。</p><button :disabled="!!pending" @click="run('正在保存引用',saveBinding)">保存节点引用</button></footer>
    </dialog>
  </Teleport>
</template>

<style scoped>
.kb-dialog{width:min(950px,95vw);max-height:92dvh;box-sizing:border-box;padding:0;color:var(--color-text-1);background:var(--color-bg-1);border:1px solid var(--color-border);border-radius:16px;box-shadow:var(--shadow-lg);font-size:13px;line-height:1.55}
.kb-dialog[open]{display:flex;flex-direction:column}.kb-dialog::backdrop{background:#0009}
.kb-body{overflow:auto;min-height:0}fieldset{margin:0;padding:0;min-width:0;border:0}
.layout{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.28fr)}
header,footer,.line,.pick,.tags{display:flex;align-items:center;gap:8px}
header,footer{padding:13px 20px;border-bottom:1px solid var(--color-border);flex:none}
footer{border-top:1px solid var(--color-border);border-bottom:0}
header>div,footer>p{flex:1;min-width:0}
section{min-width:0;padding:0 20px 18px;overflow-wrap:anywhere}
section+section{border-left:1px solid var(--color-border)}
h2,h3,p{margin:0}h2{font-size:16px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
h3{font-size:14px;margin:16px 0 9px}
p,small,summary{white-space:pre-wrap;color:var(--color-text-2);overflow-wrap:anywhere}
small,header p,footer p{font-size:12px;color:var(--color-text-3)}
button,input,textarea,select{font:inherit;color:inherit;border:1px solid var(--color-border);border-radius:7px;background:var(--color-bg-2);padding:6px 9px;box-sizing:border-box}
button,summary,select{cursor:pointer}button{flex:none}button:disabled{opacity:.5;cursor:default}
button.primary{background:var(--color-accent);color:var(--color-bg-0)}
button:hover:not(:disabled){border-color:var(--color-accent)}
input:not([type=checkbox]),select,textarea{display:block;width:100%;margin-top:4px}
input[type=checkbox]{accent-color:var(--color-accent);flex:none}
label{display:block;margin-top:8px}textarea{resize:vertical}
.inputs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 10px}.tags,.line{flex-wrap:wrap;margin-top:8px}
.tags button{max-width:100%;white-space:normal;overflow-wrap:anywhere}
.suggestions,.capacity{margin-top:10px;padding:10px 12px;border-radius:10px;background:var(--color-bg-2)}
.suggestions{border:1px solid color-mix(in srgb,var(--color-accent) 40%,var(--color-border))}
.suggestions strong,.match{color:var(--color-accent)}
.suggestions p,.line+small{display:block;margin-top:6px}
.capacity progress{display:block;width:100%;height:8px;margin:6px 0;accent-color:var(--color-accent)}
.capacity.error progress{accent-color:#ed8d7e}
.match{display:block;font-size:12px;margin-top:3px}
.item{padding:6px 0 10px;border-bottom:1px solid var(--color-border)}.history{padding-top:18px}
.status,.empty{padding:12px 20px}.warning,.error{margin-top:6px;color:#dca64d}.error{color:#ed8d7e}
.diff{padding:12px;background:var(--color-bg-2);border-radius:8px}del{color:#dc8279}mark{background:color-mix(in srgb,var(--color-accent) 18%,transparent);color:inherit}
@media(max-width:700px){.layout{grid-template-columns:1fr}section+section{border:0;border-top:1px solid var(--color-border)}header,footer{padding:10px}.kb-dialog{font-size:12px}section{padding:0 12px 10px}}
</style>
