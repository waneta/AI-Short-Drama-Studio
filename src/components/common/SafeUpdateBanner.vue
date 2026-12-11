<script setup lang="ts">
import { computed } from 'vue'
import { activeOperations } from '@/services/taskActivity'
import { safeUpdateState as state, safeUpdateError as error, applySafeUpdate, postponeSafeUpdate } from '@/services/safeUpdates'
const labels = computed(() => [...new Set(activeOperations.value)].join('、'))
</script>

<template>
  <div v-if="state?.pending" class="safe-update" :class="{draining:state.draining}" role="status" aria-live="polite">
    <strong>{{ state.applying ? '正在应用更新…' : state.draining ? '正在准备更新…' : '检测到代码更新' }}</strong>
    <span v-if="labels">正在执行：{{ labels }}。更新会等待这些操作完成。</span>
    <span v-else-if="state.busyPages">有 {{ state.busyPages }} 个页面正在执行操作，完成并保存后即可更新。</span>
    <span v-else-if="state.backendBusy">本机服务正在处理生成或写入请求（{{ state.backendBusy }}），完成后即可更新。</span>
    <span v-else-if="state.draining && !state.applying">正在等待打开的页面确认保存。</span>
    <span v-else-if="!state.applying">当前页面继续使用已加载的版本，可在方便时应用更新。</span>
    <span v-if="state.disconnected">有执行过任务的页面失联，请回到原页面确认任务状态；系统不会按超时强制更新。</span>
    <span v-if="error || state.error" class="error">{{ error || state.error }}</span>
    <div class="actions">
      <button v-if="!state.draining" type="button" @click="applySafeUpdate">{{ error || state.error ? '重试更新' : '保存并更新' }}</button>
      <button v-if="state.draining && !state.applying" type="button" @click="postponeSafeUpdate">稍后更新，继续工作</button>
    </div>
  </div>
</template>

<style scoped>
.safe-update { padding:10px 18px; background:#293a55; color:#f3f6fc; display:flex; flex-wrap:wrap; align-items:center; gap:8px 16px; font-size:13px; z-index:10000; }
.safe-update.draining { position:fixed; inset:0; justify-content:center; align-content:center; flex-direction:column; background:rgba(15,23,42,.95); text-align:center; }
.safe-update .actions { display:flex; gap:10px; }
.safe-update button { padding:7px 12px; border:1px solid #8ba7d1; background:#344f78; border-radius:5px; color:white; cursor:pointer; }
.safe-update .error { color:#ffb3a7; }
</style>
