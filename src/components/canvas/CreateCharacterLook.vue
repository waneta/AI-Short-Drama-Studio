<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAssetsStore, useProjectStore, useToastStore } from '@/stores'
import type { Subject } from '@/types'
import AssetPicker from '@/components/common/AssetPicker.vue'
import { createCharacterLook, lookChoices } from '@/services/canvas/characterLooks'
import { revealCanvas } from '@/services/canvas/canvasBridge'

const props = defineProps<{ subject: Subject }>()
const project = useProjectStore(), assets = useAssetsStore(), toast = useToastStore(), router = useRouter()
const editing = ref(false), picking = ref(false), saving = ref(false), name = ref(''), portrait = ref('')
const choices = computed(() => project.current ? lookChoices(project.current, props.subject.id) : [])
function open() {
  name.value = '造型 ' + (choices.value.length + 1)
  portrait.value = ''
  editing.value = true
}
async function showGroup(groupId: string) {
  if (router.currentRoute.value.path === '/studio') revealCanvas(groupId)
  else await router.push({ path: '/studio', query: { look: groupId } })
}
async function create() {
  const owner = project.current
  if (!owner || !name.value.trim() || saving.value) return
  saving.value = true
  try {
    const selected = portrait.value && await assets.adopt(portrait.value, 'image', { projectId: owner.id })
    if (project.current?.id !== owner.id) return
    const result = createCharacterLook(owner, props.subject, name.value, selected ? selected.id : undefined)
    project.setCanvas(result.graph)
    editing.value = false
    await project.save()
    await showGroup(result.group.id)
  } catch (err) { toast.error(err instanceof Error ? err.message : '创建造型失败') }
  finally { saving.value = false }
}
</script>

<template>
  <div class="look-form nodrag nopan nowheel" @pointerdown.stop @mousedown.stop @click.stop>
    <button v-if="!editing" type="button" @click="open">创建造型</button>
    <button v-for="look in choices" v-show="!editing" :key="look.groupId" type="button" @click="showGroup(look.groupId)">{{ look.label }}</button>
    <template v-if="editing">
      <input v-model="name" aria-label="造型名称" placeholder="例如：日常装" maxlength="80" @keydown.stop @keyup.enter="event => { if (!event.isComposing) create() }" />
      <button type="button" @click="picking = true">{{ portrait ? '更换已选头像' : '选用已有头像' }}</button>
      <button type="button" :disabled="saving || !name.trim()" @click="create">创建造型组</button>
      <button type="button" :disabled="saving" @click="editing = false">取消</button>
    </template>
    <AssetPicker :open="picking" default-tab="page" kind="image" title="选用造型头像" show-library :selected-ids="portrait ? [portrait] : []" @close="picking = false" @confirm="ids => { portrait = ids[0] || ''; picking = false }" />
  </div>
</template>

<style scoped>
.look-form { display:flex; flex-wrap:wrap; align-items:center; gap:6px; margin:6px 0; }
.look-form button,.look-form input { color:var(--color-text-1); background:var(--color-bg-2); border:1px solid var(--color-border); border-radius:6px; padding:4px 8px; font:inherit; }
.look-form button { cursor:pointer; }
.look-form input { min-width:0; max-width:100%; }
</style>
