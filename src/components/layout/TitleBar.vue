<script setup lang="ts">
import { BRAND } from '@/config/brand'
import { onMounted, onUnmounted, ref } from 'vue'
import { desktop, isDesktop } from '@/services/desktop'

/** 无边框窗口里必须画出顶栏；不依赖 preload 是否已经挂上 */
const show = /electron/i.test(navigator.userAgent) || isDesktop()
const maximized = ref(false)
const teamDialog=ref<HTMLDialogElement>(),teamAddress=ref('http://127.0.0.1:5877/')
const teamBusy=ref(false),teamError=ref('')
const canOpenTeam=isDesktop()&&typeof window.desktop?.openTeamWorkspace==='function'
let off: (() => void) | undefined

onMounted(async () => {
  if (!isDesktop()) return
  try {
    maximized.value = await desktop().isMaximized()
    off = desktop().onMaximized((v) => {
      maximized.value = v
    })
  } catch {
    /* ignore */
  }
})

onUnmounted(() => off?.())

async function openTeam(){
  if(teamBusy.value)return
  teamBusy.value=true
  teamError.value=''
  try{
    await desktop().openTeamWorkspace(teamAddress.value.trim())
    teamDialog.value?.close()
  }catch(error){
    teamError.value=(error as Error).message
  }finally{teamBusy.value=false}
}

function run(fn: () => void) {
  try {
    fn()
  } catch (e) {
    console.error('[titlebar]', e)
  }
}
</script>

<template>
  <header v-if="show" class="titlebar win-titlebar">
    <div class="brand">
      <img class="mark" :src="BRAND.mark" alt="" />
      <span class="name">{{ BRAND.name }}</span>
    </div>
    <div class="controls">
      <button v-if="canOpenTeam" type="button" class="ctrl team-launch" @click="teamDialog?.showModal()">团队工作台</button>
      <button type="button" class="ctrl" title="最小化" @click="run(() => desktop().minimize())">
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2 6h8" />
        </svg>
      </button>
      <button
        type="button"
        class="ctrl"
        :title="maximized ? '还原' : '最大化'"
        @click="run(() => desktop().toggleMaximize())"
      >
        <svg v-if="!maximized" viewBox="0 0 12 12" aria-hidden="true">
          <rect x="2" y="2" width="8" height="8" />
        </svg>
        <svg v-else viewBox="0 0 12 12" aria-hidden="true">
          <path d="M3.5 4.5h5v5h-5zM4 3h5.5v5.5" />
        </svg>
      </button>
      <button type="button" class="ctrl close" title="关闭" @click="run(() => desktop().closeWindow())">
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path d="M3 3l6 6M9 3L3 9" />
        </svg>
      </button>
    </div>
    <dialog v-if="canOpenTeam" ref="teamDialog" class="team-dialog" aria-label="打开团队工作台">
      <form @submit.prevent="openTeam">
        <label>团队工作台地址
          <input v-model.trim="teamAddress" type="url" required autocomplete="off">
        </label>
        <p v-if="teamError" role="alert">{{teamError}}</p>
        <div class="team-actions">
          <button type="button" :disabled="teamBusy" @click="teamDialog?.close()">取消</button>
          <button :disabled="teamBusy">打开</button>
        </div>
      </form>
    </dialog>
  </header>
</template>

<style scoped>
.titlebar {
  height: 40px;
  flex-shrink: 0;
  display: flex;
  align-items: stretch;
  justify-content: space-between;
  background: var(--color-bg-1);
  border-bottom: 1px solid var(--color-border);
  user-select: none;
  position: relative;
  z-index: 1000;
  -webkit-app-region: drag;
  app-region: drag;
}
.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 14px;
  pointer-events: none;
}
.mark {
  width: 18px;
  height: 18px;
  border-radius: 5px;
  object-fit: contain;
  display: block;
}
.name {
  font-size: 12px;
  font-weight: 650;
  letter-spacing: 0.3px;
  color: var(--color-text-1);
}
.controls {
  display: flex;
  -webkit-app-region: no-drag;
  app-region: no-drag;
}
.ctrl {
  width: 52px;
  height: 40px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--color-text-2);
  background: transparent;
  border-radius: 0;
  -webkit-app-region: no-drag;
  app-region: no-drag;
}
.team-launch{width:auto;padding:0 12px}
.team-dialog{width:min(420px,90vw);padding:20px;background:var(--color-bg-1);color:var(--color-text-1);
  border:1px solid var(--color-border);border-radius:10px;-webkit-app-region:no-drag;app-region:no-drag}
.team-dialog::backdrop{background:rgba(0,0,0,.45)}
.team-dialog label,.team-dialog form{display:grid;gap:9px}
.team-dialog input{padding:8px;border-radius:6px;border:1px solid var(--color-border);font:inherit}
.team-actions{display:flex;gap:8px;justify-content:flex-end}
.team-actions button{padding:6px 12px}
.ctrl svg {
  width: 12px;
  height: 12px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.ctrl:hover {
  background: var(--color-fill-hover);
  color: var(--color-text-1);
}
.ctrl.close:hover {
  background: #e81123;
  color: #fff;
}
</style>

<style>
/* 不走 scoped：Electron 对带 data-v 的 -webkit-app-region 经常不生效 */
.win-titlebar {
  -webkit-app-region: drag !important;
  app-region: drag !important;
}
.win-titlebar .ctrl,
.win-titlebar .controls {
  -webkit-app-region: no-drag !important;
  app-region: no-drag !important;
}
</style>
