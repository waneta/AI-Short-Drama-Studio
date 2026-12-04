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

watch(() => project.current?.id, id => { if (id) void settings.ensureHydrated().then(() => recoverExtractionTasks()) })

function closeSettings() {
  const workspace = workspaceRoute.value?.fullPath ?? '/'
  if (router.options.history.state.back === workspace) router.back()
  else void router.replace(workspace)
}

onMounted(async () => {
  await settings.ensureHydrated()
  await project.ensureLoaded()
  await assets.refresh()
  project.startAutoSave()
})
</script>

<template>
  <div class="app-root">
    <DeletionConfirmDialog />
    <TitleBar />
    <NoticeBanner />
    <div class="app-body">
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
.app-body {
  flex: 1;
  min-height: 0;
  position: relative;
  overflow: hidden;
}
</style>

