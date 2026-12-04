<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { assistantActiveTasks } from '@/services/assistant/state'
import { listPiTools, configurePiTool, installPiTool, type ToolListing } from '@/services/assistant/piTransport'
const tools = ref<ToolListing[]>([]), busy = ref(false), error = ref('')
async function refresh() {
  busy.value = true; error.value = ''
  try { tools.value = await listPiTools() } catch (e) { error.value = e instanceof Error ? e.message : String(e) }
  finally { busy.value = false }
}
async function change(tool: ToolListing, update: {enabled?:boolean;config?:Record<string,unknown>}) {
  busy.value = true; error.value = ''
  try { await configurePiTool(tool.name,update); await refresh() }
  catch(e) { error.value = e instanceof Error ? e.message : String(e) }
  finally { busy.value = false }
}
async function install(event: Event) {
  const input = event.target as HTMLInputElement, file = input.files?.[0]
  if (!file) return
  busy.value = true; error.value = ''
  try { await installPiTool(file.name,await file.text()); await refresh() }
  catch(e) { error.value = e instanceof Error ? e.message : String(e) }
  finally { busy.value = false; input.value = '' }
}
onMounted(refresh)
</script>
<template>
  <details class="pi-agent-settings">
    <summary>API 助手工具与会话</summary>
    <p>Pi 管理 API 对话、工具结果和上下文压缩。重新打开同一项目对话可继续；已有聊天会在首次使用时接入。</p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <div v-for="tool in tools" :key="tool.name" class="tool">
      <label><input type="checkbox" :checked="tool.enabled" :disabled="busy || assistantActiveTasks > 0" @change="change(tool,{enabled:($event.target as HTMLInputElement).checked})">{{ tool.displayName }} <small>{{ tool.version }}</small></label>
      <label v-for="(value,key) in tool.config" :key="key" class="config"><input v-if="typeof value === 'boolean'" type="checkbox" :checked="value" :disabled="busy || assistantActiveTasks > 0" @change="change(tool,{config:{...tool.config,[key]:($event.target as HTMLInputElement).checked}})">{{ key === 'allowCreate' ? '允许新建项目技能' : key === 'allowUpdate' ? '允许修改项目技能' : key }}</label>
    </div>
    <div class="actions"><button :disabled="busy" @click="refresh">刷新工具</button><label class="install">安装本机工具<input type="file" accept=".js" :disabled="busy || assistantActiveTasks > 0" @change="install"></label></div>
    <p class="hint">工具插件会在本机执行代码，请选择信任来源的 .tool.js 文件。启停和配置在下次发送时生效。</p>
  </details>
</template>
<style scoped>
.pi-agent-settings{margin:12px 0;padding:12px;border:1px solid var(--border-color,#3d3d3d);border-radius:8px;font-size:13px}.pi-agent-settings summary{cursor:pointer}.pi-agent-settings p{line-height:1.6;opacity:.8}.tool{padding:8px 0;border-bottom:1px solid #8883}.tool label{display:flex;align-items:center;gap:8px}.tool small{opacity:.6}.config{margin:8px 0 0 24px}.actions{display:flex;gap:12px;align-items:center;margin-top:12px}.install{cursor:pointer}.install input{max-width:180px;margin-left:8px}.error{color:#ed7b7b}.hint{font-size:12px}
</style>
