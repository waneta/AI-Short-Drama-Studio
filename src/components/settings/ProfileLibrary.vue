<script setup lang="ts">
import { nextTick, ref, useId, watch } from 'vue'
import HomeIcon from '@/components/common/HomeIcon.vue'
import type { ProviderPreset } from '@/services/ai/providers'

const props = defineProps<{
  profiles: { id: string; name: string; subtitle: string }[]
  activeId: string
  providers: ProviderPreset[]
}>()

const emit = defineEmits<{
  select: [id: string]
  create: [providerId: string]
  remove: []
  rename: [name: string]
}>()

const id = useId()
const adding = ref(false)
const provider = ref('')
const providerSelect = ref<HTMLSelectElement>()
const cards = ref<HTMLElement>()

async function toggleAdd() {
  adding.value = !adding.value
  if (adding.value) {
    provider.value = ''
    await nextTick()
    providerSelect.value?.focus()
  }
}

function addProvider() {
  if (!provider.value) return
  emit('create', provider.value)
  adding.value = false
}

function rename(event: Event) {
  const input = event.target as HTMLInputElement
  const name = input.value.trim()
  if (name) emit('rename', name)
  input.value = name || props.profiles.find((profile) => profile.id === props.activeId)?.name || ''
}

watch([cards, () => props.activeId], () => {
  const list = cards.value
  const active = list?.querySelector<HTMLElement>('.on')
  if (!list || !active) return
  const bounds = list.getBoundingClientRect()
  const row = active.getBoundingClientRect()
  if (row.top < bounds.top) list.scrollTop += row.top - bounds.top
  else if (row.bottom > bounds.bottom) list.scrollTop += row.bottom - bounds.bottom
}, { flush: 'post' })
</script>

<template>
  <aside class="lib" aria-label="供应商档案">
    <header class="lib-head">
      <h3>供应商档案</h3>
      <button
        type="button"
        class="add"
        :aria-expanded="adding"
        :aria-label="adding ? '取消添加供应商' : '添加供应商'"
        @click="toggleAdd"
      >
        <HomeIcon :name="adding ? 'close' : 'plus'" :size="15" />
        {{ adding ? '取消' : '添加' }}
      </button>
    </header>

    <div v-if="adding" class="add-pick">
      <label :for="id + '-preset'">服务商预设</label>
      <select :id="id + '-preset'" ref="providerSelect" v-model="provider">
        <option disabled value="">选择服务商</option>
        <option v-for="preset in providers" :key="preset.id" :value="preset.id">{{ preset.name }}</option>
      </select>
      <button type="button" :disabled="!provider" @click="addProvider">添加并配置</button>
    </div>

    <select
      class="profile-select"
      aria-label="当前供应商档案"
      :value="activeId"
      @change="emit('select', ($event.target as HTMLSelectElement).value)"
    >
      <option v-for="profile in profiles" :key="profile.id" :value="profile.id">{{ profile.name }}</option>
    </select>

    <div ref="cards" class="cards">
      <button
        v-for="profile in profiles"
        :key="profile.id"
        type="button"
        :class="{ on: profile.id === activeId }"
        :aria-pressed="profile.id === activeId"
        :title="profile.name + ' · ' + profile.subtitle"
        @click="emit('select', profile.id)"
      >
        <strong>{{ profile.name }}</strong>
        <span>{{ profile.subtitle }}</span>
      </button>
    </div>

    <details v-if="profiles.length" class="profile-management">
      <summary>管理当前档案</summary>
      <label :for="id + '-name'">档案名称</label>
      <input
        :id="id + '-name'"
        :key="activeId"
        :value="profiles.find((profile) => profile.id === activeId)?.name"
        @change="rename"
        @keydown.enter="!$event.isComposing && ($event.target as HTMLInputElement).blur()"
      />
      <button v-if="profiles.length > 1" type="button" class="danger" @click="emit('remove')">
        删除当前档案
      </button>
    </details>
  </aside>
</template>

<style scoped>
.lib {
  display: grid;
  align-content: start;
  gap: 9px;
  min-width: 0;
}
.lib-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.lib-head h3 {
  margin: 0;
  font-size: 14px;
  font-weight: 650;
}
.add {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 4px;
  min-height: 30px;
  padding: 4px 8px;
  border: 1px solid var(--color-border-strong);
  border-radius: 7px;
  color: var(--color-text-2);
  font-size: 12px;
}
.add:hover,
.add-pick button:enabled:hover {
  border-color: var(--color-accent);
  color: var(--color-accent);
}
.add-pick {
  display: grid;
  gap: 6px;
  padding: 10px;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-bg-1);
}
.add-pick label,
.profile-management label {
  color: var(--color-text-3);
  font-size: 12px;
}
.add-pick button {
  justify-self: start;
  padding: 6px 8px;
  border: 1px solid var(--color-border-strong);
  border-radius: 6px;
  color: var(--color-text-2);
  font-size: 12px;
}
.add-pick button:disabled { opacity: 0.5; cursor: default; }
select,
input {
  width: 100%;
  min-width: 0;
  padding: 7px 8px;
  border: 1px solid var(--color-border-strong);
  border-radius: 7px;
  background: var(--color-bg-2);
  color: var(--color-text-1);
  font-size: 13px;
}
.profile-select { display: none; }
.cards {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 4px;
  max-height: clamp(160px, 44dvh, 450px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 1px 3px 1px 1px;
}
.cards button {
  display: grid;
  gap: 2px;
  min-width: 0;
  padding: 7px 9px;
  border: 1px solid transparent;
  border-radius: 7px;
  color: var(--color-text-2);
  text-align: left;
}
.cards button:hover { background: var(--color-fill); }
.cards button.on {
  border-color: rgba(126, 180, 255, .35);
  box-shadow: inset 3px 0 var(--color-accent);
  background: var(--grad-primary-soft);
  color: var(--color-text-1);
}
.cards button:focus-visible { outline-offset: -2px; }
.cards strong,
.cards span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cards strong { font-size: 13px; }
.cards span { color: var(--color-text-3); font-size: 11px; }
.profile-management {
  padding-top: 8px;
  border-top: 1px solid var(--color-border);
}
.profile-management summary {
  cursor: pointer;
  color: var(--color-text-3);
  font-size: 12px;
}
.profile-management label {
  display: block;
  margin: 8px 0 4px;
}
.danger {
  margin: 6px 0 0;
  padding: 5px 0;
  color: var(--color-error);
  font-size: 12px;
}
@container (max-width: 649px) {
  .cards { display: none; }
  .profile-select { display: block; }
}
</style>
