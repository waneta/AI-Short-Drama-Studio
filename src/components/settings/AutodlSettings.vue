<script setup lang="ts">
import { computed, ref } from 'vue'
import { endpointReady, useSettingsStore, useToastStore } from '@/stores'
import { AUTODL_BASE_URL, AUTODL_WORKFLOWS } from '@/services/ai/autodl'

const settings = useSettingsStore()
const toast = useToastStore()
const token = ref(settings.config.autodlToken || '')
const existing = computed(() =>
  settings.config.videos.filter((item) => item.provider === 'autodl' && Boolean(item.apiKey))
)
const configured = computed(() => Boolean(settings.config.autodlToken) && existing.value.length > 0)

function apply() {
  const key = token.value.trim()
  if (!key) {
    toast.error('请填写 AutoDL Token（在 AutoDL Art → 令牌管理创建，分组选择 ComfyUI）')
    return
  }
  settings.setAutodlToken(key)
  const previous = settings.config.activeVideoId
  for (const workflow of AUTODL_WORKFLOWS) {
    const profile = settings.config.videos.find(
      (item) => item.provider === 'autodl' && item.workflowId === workflow.id
    )
    const values = {
      name: workflow.name,
      baseUrl: AUTODL_BASE_URL,
      apiKey: key,
      workflowId: workflow.id,
      provider: 'autodl',
      stillMode: 'identity' as const,
      promptStyle: 'scene-narrative' as const,
      adapter: { type: 'comfyui-workflow' as const }
    }
    if (profile) {
      settings.selectVideo(profile.id)
      settings.patchVideo(values)
    } else settings.addVideo(values)
  }
  // 之前选中的视频接入可用就保持不动；不可用（比如默认接入没填 Key）则切到 H3 默认工作流。
  const previousProfile = settings.config.videos.find((item) => item.id === previous)
  if (previousProfile && endpointReady(previousProfile)) {
    settings.selectVideo(previous)
  } else {
    const fallback = settings.config.videos.find(
      (item) => item.provider === 'autodl' && item.workflowId === AUTODL_WORKFLOWS[0].id
    )
    if (fallback) settings.selectVideo(fallback.id)
  }
  toast.success('AutoDL 接入已保存；请确认令牌分组为 ComfyUI，生成时将验证平台权限')
}
</script>

<template>
  <div class="autodl-settings service-settings">
    <section class="connection-panel" aria-label="AutoDL 连接配置">
      <header class="connection-heading">
        <h2>连接配置</h2>
        <span class="connection-status" role="status">{{ configured ? '已保存 · 生成时验证权限' : '待配置' }}</span>
      </header>
      <div class="connection-field">
        <label for="autodl-token">AutoDL Token<span class="editing-indicator" aria-hidden="true">正在编辑</span></label>
        <div class="url-row">
          <input id="autodl-token" v-model="token" type="password" autocomplete="off" aria-describedby="autodl-token-hint" placeholder="填写 ComfyUI 分组的令牌" @keyup.enter="apply" />
          <button type="button" class="apply-button" @click="apply">应用配置</button>
        </div>
        <p id="autodl-token-hint" class="field-hint">Token 仅保存在本机，需使用 ComfyUI 分组。</p>
      </div>
      <details class="inline-help">
        <summary>如何获取 Token</summary>
        <p>登录 <a href="https://autodl.art/large-model/tokens" target="_blank" rel="noopener">AutoDL Art 令牌管理 ↗</a>，创建令牌时选择 ComfyUI 分组，然后复制到上方。</p>
      </details>
    </section>

    <details class="service-disclosure workflow-library">
      <summary><span class="disclosure-title">内置 H3 工作流 <small>{{ AUTODL_WORKFLOWS.length }} 项</small></span><span class="disclosure-note">应用 Token 后自动添加</span><span class="disclosure-cue" aria-hidden="true"></span></summary>
      <div class="workflow-list">
        <details v-for="workflow in AUTODL_WORKFLOWS" :key="workflow.id" class="workflow-entry">
          <summary><span class="workflow-title">{{ workflow.name }}</span><span class="workflow-mode">{{ workflow.mode === 'fl2va' ? '首尾帧' : workflow.mode === 'audio-sync' ? '口播' : workflow.maxAudios ? '多图多音频' : '图生视频' }}</span></summary>
          <div class="workflow-description">
            <p>{{ workflow.note }}</p>
            <p>{{ workflow.minDuration }}–{{ workflow.maxDuration }} 秒 · {{ workflow.resolutions.join(' / ') }} · {{ workflow.ratios.join(' / ') }}</p>
            <a :href="`https://www.autodl.art/large-model/comfyui/${workflow.id}`" target="_blank" rel="noopener">在 AutoDL 查看 ↗</a>
          </div>
        </details>
      </div>
    </details>

    <details v-if="configured" class="service-disclosure connected-profiles">
      <summary><span class="disclosure-title">已接入 <small>{{ existing.length }} 项</small></span><span class="disclosure-note">查看模型档案</span><span class="disclosure-cue" aria-hidden="true"></span></summary>
      <ul class="ready-list"><li v-for="profile in existing" :key="profile.id"><span>{{ profile.name }}</span><small>{{ profile.workflowId }}</small></li></ul>
    </details>
  </div>
</template>

<style scoped src="./ServiceConnection.css"></style>
