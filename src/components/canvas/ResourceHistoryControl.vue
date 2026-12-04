<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useAssetsStore, useProjectStore } from '@/stores'
import type { ResourceReference, ResourceTarget, ResourceVersion } from '@/types/resourceVersion'
import { ensureResourceHistory, nodeResourceTarget, outputIds, parseResourceKey, resourceHistory, resourceKey, resourcePinKey, versionDisplayLabel } from '@/services/canvas/resourceVersions'
import { resourceInputSnapshot } from '@/services/canvas/resourceInputs'
import { adoptResult } from '@/services/canvas/resourceVersionActions'
import { resourceCleanupPlan, cleanupContext, cleanResourceVersions, resourceBytes } from '@/services/canvas/resourceCleanup'

const props = defineProps<{ nodeId?: string; target?: ResourceTarget }>()
const project = useProjectStore(), assets = useAssetsStore()
const target = computed(() => {
  const p = project.current, node = p?.canvas?.nodes.find(n => n.id === props.nodeId)
  return props.target || (p && node ? nodeResourceTarget(p, node) : undefined)
})
const history = computed(() => project.current && target.value ? resourceHistory(project.current, target.value) : undefined)
const versions = computed(() => history.value?.versions || [])
const adopted = computed(() => versions.value.find(v => v.id === history.value?.adoptedVersionId))
const input = computed(() => project.current && target.value ? resourceInputSnapshot(project.current, target.value) : undefined)
const changed = computed(() => Boolean(adopted.value?.input && input.value?.state !== adopted.value.input.state))
const visible = ref(false), dialog = ref<HTMLDialogElement>(), left = ref(''), right = ref('')
const saving = ref(false), error = ref(''), notice = ref(''), urls = ref<Record<string, string>>({})
const cleaning = ref<string[] | null>(null), cleanupSize = ref(0)
const displayed = computed(() => [...new Set([left.value, right.value])].flatMap(id => { const v = versions.value.find(v => v.id === id); return v ? [v] : [] }))
const references = computed(() => input.value?.references.filter((ref, i, list) => !ref.sourceKey.startsWith('asset:') && list.findIndex(other => other.sourceKey === ref.sourceKey && other.slot === ref.slot) === i) || [])
const bytes = (value: number) => value >= 1024 ** 3 ? `${(value / 1024 ** 3).toFixed(2)} GB` : value >= 1024 ** 2 ? `${(value / 1024 ** 2).toFixed(1)} MB` : `${Math.ceil(value / 1024)} KB`
function label(v: ResourceVersion) { return history.value ? versionDisplayLabel(history.value, v) : '' }
function close() { dialog.value?.close(); visible.value = false; cleaning.value = null }
async function open() {
  error.value = ''; notice.value = ''; cleaning.value = null
  left.value = versions.value.at(-1)?.id || ''
  right.value = adopted.value && adopted.value.id !== left.value ? adopted.value.id : ''
  visible.value = true; await nextTick(); if (visible.value && !dialog.value?.open) dialog.value?.showModal()
}
async function operation(action: (projectId: string, target: ResourceTarget) => Promise<void>) {
  const p = project.current, t = target.value
  if (!p || !t || saving.value) return
  saving.value = true; error.value = ''; notice.value = ''; cleaning.value = null
  try { await action(p.id, t) } catch (e) { error.value = e instanceof Error ? e.message : String(e) }
  finally { saving.value = false }
}
function adopt(v: ResourceVersion) { void operation(async (id, t) => { await adoptResult(id, t, v.id); notice.value = '已采用此版。跟随此节点的下游输入已更新，已有成品保留。' }) }
function edit(v: ResourceVersion, patch: Pick<Partial<ResourceVersion>, 'favorite' | 'label'>) {
  void operation(async (id, t) => { await project.mutateResourceProject(id, p => { const item = ensureResourceHistory(p, t).versions.find(item => item.id === v.id); if (item) Object.assign(item, patch) }) })
}
function sourceVersions(ref: ResourceReference) {
  return project.current ? resourceHistory(project.current, parseResourceKey(ref.sourceKey)).versions.filter(v => !v.incomplete && !v.cleanedAssetIds?.length && v.outputs[ref.slot]) : []
}
function pinValue(ref: ResourceReference) {
  return project.current && target.value ? project.current.resourcePins?.[resourceKey(target.value)]?.[resourcePinKey(ref.sourceKey, ref.slot)]?.assetId || '' : ''
}
function pin(ref: ResourceReference, value: string) {
  void operation(async (id, t) => {
    if (value && !(await assets.getBlob(value))) throw new Error('固定版本的原文件无法读取')
    if (project.current?.id !== id) throw new Error('项目已切换')
    await project.mutateResourceProject(id, p => {
      p.resourcePins ??= {}; const pins = p.resourcePins[resourceKey(t)] ??= {}
      const key = resourcePinKey(ref.sourceKey, ref.slot)
      if (value) {
        const valid = resourceHistory(p, parseResourceKey(ref.sourceKey)).versions.some(v => !v.cleanedAssetIds?.length && !v.incomplete && v.outputs[ref.slot] === value)
        if (!valid) throw new Error('这个来源版本已不可用，请重新选择')
        pins[key] = { assetId: value, sourceLabel: ref.label }
      } else delete pins[key]
    })
    notice.value = value ? '已固定这个参考版本，仅影响当前节点下一次生成。' : '已改为跟随来源的已采用版本。'
  })
}
function prepareCleanup(version?: ResourceVersion) {
  void operation(async (id, t) => {
    const plan = await cleanupContext()
    if (project.current?.id !== id) throw new Error('项目已切换')
    const candidates = resourceCleanupPlan(project.current, t, plan.projects, plan.assets, version ? [version.id] : undefined)
    if (!candidates.length) throw new Error('没有可清理的版本：已采用、已收藏、正在引用或用于保留结果追溯的文件会受到保护。')
    cleaning.value = candidates.map(v => v.id); cleanupSize.value = resourceBytes(candidates, assets.all)
  })
}
function confirmCleanup() {
  const ids = [...(cleaning.value || [])]
  void operation(async (id, t) => { const released = await cleanResourceVersions(id, t, ids); notice.value = `已释放 ${bytes(released)}，缩略图与生成记录已保留。` })
}
function mediaKind(id: string, v: ResourceVersion) { return assets.getMeta(id)?.kind || v.generation?.[id]?.kind || (id.startsWith('video_') ? 'video' : id.startsWith('audio_') ? 'audio' : 'image') }
const mediaIds = computed(() => visible.value ? [...new Set(displayed.value.flatMap(v => outputIds(v.outputs).filter(id => !v.cleanedAssetIds?.includes(id))))] : [])
watch(mediaIds, async (ids, _, onCleanup) => {
  let live = true; onCleanup(() => { live = false })
  const values = await Promise.all(ids.map(async id => [id, await assets.getUrl(id).catch(() => undefined) || ''] as const))
  if (live) urls.value = Object.fromEntries(values)
})
watch(() => [project.current?.id, props.nodeId, props.target && resourceKey(props.target)], close)
</script>

<template>
  <div v-if="target" class="resource-control nodrag nopan nowheel" @pointerdown.stop @mousedown.stop @click.stop @keydown.stop>
    <button type="button" class="trigger" aria-label="生成结果版本" @click="open">结果 <span>{{ versions.length }}</span></button>
    <span v-if="adopted" class="adopted">采用 {{ label(adopted).split(' · ')[0] }}</span>
    <span v-if="changed" class="changed" title="当前输入与这份成品的生成依据不同，重新生成后再选择是否采用">输入已变化</span>
    <Teleport to="body">
      <dialog ref="dialog" class="resource-dialog" aria-label="生成结果版本" @cancel.prevent="close" @pointerdown.stop @mousedown.stop @click.stop @keydown.stop>
        <template v-if="visible">
          <header><h2>生成结果版本</h2><button type="button" aria-label="关闭结果版本" autofocus @click="close">×</button></header>
          <p class="hint">查看与对比不会改变节点。采用此版只更换输出；下游已有成品及当次生成依据保留。</p>
          <div class="controls">
            <label>查看版本<select v-model="left" aria-label="查看版本"><option v-for="v in [...versions].reverse()" :key="v.id" :value="v.id">{{ label(v) }}{{ v.id === history?.adoptedVersionId ? ' · 已采用' : '' }}{{ v.cleanedAssetIds?.length ? ' · 原文件已清理' : '' }}</option></select></label>
            <label>对照版本<select v-model="right" aria-label="对照版本"><option value="">不对照</option><option v-for="v in [...versions].reverse()" :key="v.id" :value="v.id" :disabled="v.id === left">{{ label(v) }}</option></select></label>
            <button type="button" :disabled="saving" @click="prepareCleanup()">清理未采用版本</button>
            <span class="hint">本节点原文件 {{ bytes(resourceBytes(versions, assets.all)) }}</span>
          </div>
          <p v-if="error" class="error" role="alert">{{ error }}</p><p v-if="notice" class="notice" role="status">{{ notice }}</p>
          <section v-if="cleaning" class="cleanup" aria-label="清理确认">
            <strong>将永久删除 {{ cleaning.length }} 个版本的原文件，预计释放 {{ bytes(cleanupSize) }}。</strong>
            <p>保留缩略图与生成记录，清理后无法播放、放大或恢复采用。</p>
            <ul><li v-for="id in cleaning" :key="id">{{ label(versions.find(v => v.id === id)!) }} · {{ outputIds(versions.find(v => v.id === id)!.outputs).map(id => assets.getMeta(id)?.filename || id).join('、') }}</li></ul>
            <button type="button" :disabled="saving" @click="confirmCleanup">确认清理原文件</button><button type="button" @click="cleaning = null">取消</button>
          </section>
          <details v-if="references.length" class="references">
            <summary>下次生成使用的参考版本 · {{ references.length }} 项</summary>
            <div v-for="ref in references" :key="resourcePinKey(ref.sourceKey, ref.slot)" class="reference-row">
              <span>{{ ref.label }}{{ ref.slot === 'first' ? ' · 首帧' : ref.slot === 'last' ? ' · 尾帧' : '' }}<small>{{ assets.getMeta(ref.assetId)?.filename || ref.assetId }}</small></span>
              <select :aria-label="`${ref.label}参考版本`" :value="pinValue(ref)" :disabled="saving" @change="pin(ref, ($event.target as HTMLSelectElement).value)">
                <option value="">跟随已采用版本</option><option v-for="v in sourceVersions(ref)" :key="v.id" :value="v.outputs[ref.slot]">固定 {{ versionDisplayLabel(resourceHistory(project.current!, parseResourceKey(ref.sourceKey)), v) }}</option>
              </select>
            </div>
          </details>
          <main class="compare" :class="{ two: displayed.length === 2 }">
            <p v-if="!versions.length" class="hint">生成或上传后，结果会保存在这里。第一次完整结果自动采用，后续结果作为候选。</p>
            <article v-for="v in displayed" :key="v.id" class="version">
              <div class="version-head"><strong>{{ label(v) }}</strong><span v-if="v.id === history?.adoptedVersionId" class="adopted">已采用</span><span v-if="v.incomplete">未完成的首尾帧</span></div>
              <p class="hint">{{ v.createdAt ? new Date(v.createdAt).toLocaleString() : '旧版导入，生成时间未完整记录' }} · {{ v.source === 'assigned' ? '上传／手工选用' : v.source === 'legacy' ? '历史结果' : '生成结果' }}</p>
              <div v-for="(id, slot) in v.outputs" :key="id" class="result-media">
                <p v-if="slot !== 'output'">{{ slot === 'first' ? '首帧' : '尾帧' }}</p>
                <template v-if="id && !v.cleanedAssetIds?.includes(id) && urls[id]">
                  <video v-if="mediaKind(id, v) === 'video'" :src="urls[id]" controls preload="metadata" playsinline />
                  <audio v-else-if="mediaKind(id, v) === 'audio'" :src="urls[id]" controls preload="metadata" />
                  <a v-else :href="urls[id]" target="_blank" rel="noopener"><img :src="urls[id]" alt="结果版本图片" /></a>
                </template>
                <template v-else><img v-if="id && v.previews?.[id]" :src="v.previews[id]" alt="已清理版本的缩略图" /><p class="hint">{{ v.cleanedAssetIds?.length ? v.cleanupPendingAssetIds?.length ? '原文件清理待完成，可重试清理' : '原文件已清理，仅保留缩略图与记录' : '原文件暂不可读取' }}</p></template>
                <details v-if="id && v.generation?.[id]"><summary>当次提交与参数</summary><pre>{{ JSON.stringify(v.generation[id], null, 2) }}</pre></details>
              </div>
              <div class="version-actions">
                <button type="button" :disabled="saving || v.incomplete || Boolean(v.cleanedAssetIds?.length) || v.id === history?.adoptedVersionId" @click="adopt(v)">采用此版</button>
                <button type="button" :disabled="saving" @click="edit(v, { favorite: !v.favorite })">{{ v.favorite ? '★ 已收藏' : '☆ 收藏' }}</button>
                <button type="button" :disabled="saving || v.id === history?.adoptedVersionId || v.favorite || Boolean(v.cleanedAssetIds?.length && !v.cleanupPendingAssetIds?.length)" @click="prepareCleanup(v)">{{ v.cleanupPendingAssetIds?.length ? '重试清理' : '清理原文件' }}</button>
              </div>
              <label class="version-name">备注<input :value="v.label" maxlength="60" :disabled="saving" placeholder="例如：表情最好的一版" @change="edit(v, { label: ($event.target as HTMLInputElement).value.trim().slice(0, 60) })" /></label>
              <details><summary>生成依据{{ v.input ? '' : ' · 旧记录不完整' }}</summary>
                <template v-if="v.input"><p v-for="(r, i) in v.input.references" :key="i">参考 {{ i + 1 }}：{{ r.label }} · {{ assets.getMeta(r.assetId)?.filename || r.assetId }}</p><pre>{{ JSON.stringify(JSON.parse(v.input.state), null, 2) }}</pre></template>
                <p v-else class="hint">此版本未保存完整输入快照，无法推断当时的参考与参数。</p>
              </details>
            </article>
          </main>
          <details v-if="history?.attempts.length" class="attempts"><summary>生成任务记录</summary><p v-for="run in [...history.attempts].reverse()" :key="run.id">{{ new Date(run.createdAt).toLocaleString() }} · {{ { pending:'生成中', success:'已完成', failed:'失败', cancelled:'已取消' }[run.status] }}<span v-if="run.error"> · {{ run.error }}</span></p></details>
        </template>
      </dialog>
    </Teleport>
  </div>
</template>

<style scoped>
.resource-control{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:10px;padding:5px 9px;color:var(--color-text-3)}
button,select,input{font:inherit;color:var(--color-text-1);background:var(--color-bg-2);border:1px solid var(--color-border);border-radius:6px;padding:5px 8px}button{cursor:pointer}button:disabled{opacity:.4;cursor:default}.trigger{font-size:11px}.trigger span{opacity:.7}.adopted{color:#66c8b2}.changed{color:#e9bc70}
.resource-dialog{box-sizing:border-box;width:min(1040px,96vw);max-width:96vw;max-height:88vh;padding:18px;border:1px solid var(--color-border);border-radius:12px;color:var(--color-text-1);background:var(--color-bg-1);font-size:12px;overflow:auto;box-shadow:0 24px 80px #0009}.resource-dialog::backdrop{background:#0009}header,.controls,.version-head,.version-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap}header{justify-content:space-between}h2{font-size:17px;margin:0}header button{font-size:20px}.controls{margin:14px 0}.controls label,.version-name{display:flex;align-items:center;gap:6px}.controls select{max-width:230px}.compare{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;margin:14px 0}.compare.two{grid-template-columns:repeat(2,minmax(0,1fr))}.version{min-width:0;padding:12px;border:1px solid var(--color-border);border-radius:8px}.version img,.version video{display:block;max-width:100%;width:100%;max-height:380px;object-fit:contain;background:#101014}.version audio{max-width:100%;width:100%}.version-actions{margin:10px 0}.version-name input{min-width:0;flex:1}.hint,small{color:var(--color-text-3);line-height:1.6}small{display:block;overflow-wrap:anywhere}.error{color:#f4a4a4}.notice{color:#66c8b2}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:11px;max-height:280px;overflow:auto;line-height:1.6}details{margin:10px 0}summary{cursor:pointer;color:var(--color-text-2)}.reference-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 0;border-bottom:1px solid var(--color-border)}.reference-row>span{min-width:0}.reference-row select{max-width:45%;flex-shrink:0}.cleanup{padding:12px;border:1px solid #d99c55;border-radius:8px;background:#aa772211}.cleanup button{margin-right:8px}.cleanup ul{max-height:130px;overflow:auto}.attempts{overflow-wrap:anywhere}
@media(max-width:640px){.compare.two{grid-template-columns:minmax(0,1fr)}.resource-dialog{padding:12px}.controls>label{width:100%;justify-content:space-between}.controls select{max-width:65%}.reference-row{flex-wrap:wrap}.reference-row select{max-width:100%;width:100%}}
</style>
