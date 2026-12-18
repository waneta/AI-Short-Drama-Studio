<script setup lang="ts">
import { computed, provide, shallowReactive, watch } from 'vue'
import { routeLocationKey, type RouteLocationNormalizedLoaded } from 'vue-router'
import AppLayout from './AppLayout.vue'

const props = defineProps<{ route: RouteLocationNormalizedLoaded }>()

// Keep useRoute() in the workspace in sync with the view rendered beneath settings.
const workspaceRoute = shallowReactive({ ...props.route })
provide(routeLocationKey, workspaceRoute)
watch(() => props.route, (route) => Object.assign(workspaceRoute, route), { flush: 'sync' })

const showLayout = computed(() =>
  !['home', 'knowledge', 'studio', 'smart-speech', 'generation-stats'].includes(String(props.route.name))
)
</script>

<template>
  <AppLayout v-if="showLayout">
    <router-view :route="route" v-slot="{ Component }">
      <transition name="fade" mode="out-in">
        <component :is="Component" />
      </transition>
    </router-view>
  </AppLayout>
  <router-view v-else :route="route" />
</template>
