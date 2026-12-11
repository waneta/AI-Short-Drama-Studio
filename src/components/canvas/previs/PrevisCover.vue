<script setup lang="ts">
defineProps<{
  kind: 'stage' | 'whitebox'
  title: string
  actionLabel: string
  thumbnail?: string
}>()
const emit = defineEmits<{ open: [] }>()
const cube = 'M12 2 3.5 7v10l8.5 5 8.5-5V7L12 2ZM3.5 7l8.5 5 8.5-5M12 12v10'
</script>

<template>
  <article class="previs-cover" :class="kind" @dblclick.stop="emit('open')">
    <div class="cover-title" :title="title">
      <svg aria-hidden="true" viewBox="0 0 24 24"><path :d="cube" /></svg>
      <span>{{ title }}</span>
    </div>
    <button type="button" class="cover-entry" :aria-label="actionLabel" :title="actionLabel" @click="emit('open')">
      <img v-if="thumbnail" :src="thumbnail" alt="导演台场景预览" draggable="false" />
      <template v-else>
        <svg aria-hidden="true" viewBox="0 0 24 24"><path :d="cube" /></svg>
        <span>{{ kind === 'whitebox' ? '打开场景编辑器' : actionLabel }}</span>
      </template>
    </button>
    <slot />
  </article>
</template>

<style scoped>
.previs-cover {
  position: relative;
  box-sizing: border-box;
  width: 220px;
  padding: 8px;
  border: 1px solid var(--color-border-strong);
  border-radius: 12px;
  background: var(--color-bg-1);
}
.previs-cover.stage { width: 320px; }
.cover-title {
  position: absolute;
  inset: auto 4px calc(100% + 8px);
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--color-text-1);
  font-size: 14px;
  font-weight: 500;
  line-height: 20px;
  text-align: left;
}
.cover-title span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
svg { flex: none; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-dasharray: 3.2 2.7; stroke-linecap: round; stroke-linejoin: round; }
.cover-title svg { width: 16px; height: 16px; }
.cover-entry {
  display: flex;
  width: 100%;
  height: 180px;
  padding: 0;
  overflow: hidden;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  border: 0;
  border-radius: 8px;
  background: var(--color-bg-2);
  color: var(--color-text-2);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.stage .cover-entry { height: auto; aspect-ratio: 16 / 9; }
.cover-entry svg { width: 40px; height: 40px; }
.cover-entry img { display: block; width: 100%; height: 100%; object-fit: cover; pointer-events: none; }
.cover-entry:focus-visible { outline: 2px solid #579ce7; outline-offset: 2px; }
.vue-flow__node.selected .previs-cover, .previs-cover:hover { border-color: #5289bb; }
</style>
