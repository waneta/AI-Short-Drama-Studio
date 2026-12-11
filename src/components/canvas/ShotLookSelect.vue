<script setup lang="ts">
import { computed } from 'vue'
import { useProjectStore } from '@/stores'
import type { Shot } from '@/types'
import { subjectsForShot } from '@/utils/consistency'
import { lookChoices } from '@/services/canvas/characterLooks'

const props = defineProps<{ shot: Shot }>()
const project = useProjectStore()
const cast = computed(() => {
  const p = project.current
  if (!p) return []
  return subjectsForShot(props.shot, p).map(subject => {
    const saved = props.shot.subjectLooks?.[subject.id]
    const options = lookChoices(p, subject.id)
    const key = (item: typeof options[number]) => JSON.stringify([item.groupId, item.assetId])
    if (saved && !options.some(o => key(o) === key(saved))) options.push({ ...saved, label: saved.label + '（已选版本）' })
    return { subject, options: options.map(o => ({ ...o, key: key(o) })), selected: saved ? key(saved) : '' }
  }).filter(row => row.options.length)
})
function select(row: typeof cast.value[number], value: string) {
  const next = { ...props.shot.subjectLooks }
  const option = row.options.find(item => item.key === value)
  if (option?.assetId) next[row.subject.id] = { groupId: option.groupId, label: option.label, assetId: option.assetId }
  else delete next[row.subject.id]
  const assetId = next[row.subject.id]?.assetId || row.subject.designSheetAssetId
  project.updateShot(props.shot.id, {
    subjectLooks: next,
    omittedRefAssetIds: props.shot.omittedRefAssetIds?.filter(id => id !== assetId),
    videoTaskId: undefined
  })
}
</script>

<template>
  <label v-for="row in cast" :key="row.subject.id" class="look-select nodrag nopan" @pointerdown.stop @mousedown.stop @click.stop>
    {{ row.subject.name }} · 本镜造型
    <select :value="row.selected" @change="select(row, ($event.target as HTMLSelectElement).value)">
      <option value="">默认人设</option>
      <option v-for="opt in row.options" :key="opt.key" :value="opt.key" :disabled="!opt.assetId">{{ opt.label }}{{ opt.assetId ? '' : '（待选用全身图或转身图）' }}</option>
    </select>
  </label>
</template>

<style scoped>
.look-select { display:flex; align-items:center; gap:8px; margin:6px 0; flex-wrap:wrap; }
.look-select select { max-width:100%; padding:4px; background:var(--color-bg-2); color:var(--color-text-1); }
</style>
