<script setup lang="ts">
import { computed, onMounted, shallowRef, watch } from 'vue'
import { loadRouteLocation, useRouter, type RouteLocationNormalizedLoaded } from 'vue-router'
import { useProjectStore, useAssetsStore, useSettingsStore } from '@/stores'
import WorkspaceView from '@/components/layout/WorkspaceView.vue'
import TitleBar from '@/components/layout/TitleBar.vue'
import ToastContainer from '@/components/common/ToastContainer.vue'
import ImageLightbox from '@/components/common/ImageLightbox.vue'
import NoticeBanner from '@/components/common/NoticeBanner.vue'
import { recoverExtractionTasks } from '@/services/canvas/runner'
import BackgroundTaskPanel from '@/components/common/BackgroundTaskPanel.vue'
import { installTaskObserver } from '@/services/executor/client'
import SafeUpdateBanner from '@/components/common/SafeUpdateBanner.vue'
import { installSafeUpdates } from '@/services/safeUpdates'
import DeletionConfirmDialog from '@/components/common/DeletionConfirmDialog.vue'

const router = useRouter()
const project = useProjectStore()
const assets = useAssetsStore()
const settings = useSettingsStore()

const workspaceRoute = shallowRef<RouteLocationNormalizedLoaded>()
const settingsOpen = computed(() => router.currentRoute.value.name === 'settings')

watch(router.currentRoute, async (route) => {
  if (!route.matched.length) return
  if (route.name !== 'settings') {
    workspaceRoute.value = route
  } else if (!workspaceRoute.value) {
    const home = await loadRouteLocation(router.resolve('/'))
    // Direct settings links have no previous workspace.
    if (settingsOpen.value && !workspaceRoute.value) workspaceRoute.value = home
  }
}, { immediate: true })

watch(workspaceRoute, route => {
  const globalPages = ['home', 'knowledge', 'scripts', 'drafts', 'generation-stats']
  settings.setProjectAiScope(!!route && !globalPages.includes(String(route.name)))
}, { immediate: true, flush: 'sync' })

watch([() => project.current?.id, () => settings.projectAiActive], ([id, active]) => {
  if (id && active) void settings.ensureHydrated().then(() => recoverExtractionTasks())
})

function closeSettings() {
  const workspace = workspaceRoute.value?.fullPath ?? '/'
  if (router.options.history.state.back === workspace) router.back()
  else void router.replace(workspace)
}

onMounted(async () => {
  await settings.ensureHydrated()
  await project.ensureLoaded()
  await assets.ensureLoaded()
  project.startAutoSave()
  installTaskObserver()
  installSafeUpdates(async () => { await project.flushForUpdate(); await settings.flush() })
})
</script>

<template>
  <div class="app-root">
    <DeletionConfirmDialog />
    <TitleBar />
    <NoticeBanner />
    <SafeUpdateBanner />
    <div class="app-body">
      <BackgroundTaskPanel />
      <ToastContainer v-if="!settingsOpen" />
      <ImageLightbox />
      <WorkspaceView v-if="workspaceRoute" :route="workspaceRoute" />
      <router-view v-if="settingsOpen" v-slot="{ Component }">
        <component :is="Component" @close="closeSettings" />
      </router-view>
    </div>
  </div>
</template>

<style scoped>
.app-root {
  height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
/* Reserve the launcher's corner inside existing headers without adding a row. */
.app-body:has(> .background-tasks) :deep(.topbar) { padding-right:64px; }
.app-body:has(> .background-tasks) :deep(.agent-dock-host .agent > .head) { padding-right:54px; }
.app-body:has(> .background-tasks) :deep(.studio .dock-title) { padding-right:54px; }
.app-body:has(> .background-tasks) :deep(.stats-header) { padding-right:40px; }
.app-body {
  flex: 1;
  min-height: 0;
  position: relative;
  overflow: hidden;
}
</style>

