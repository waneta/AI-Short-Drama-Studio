<script setup lang="ts">
import { computed, ref } from 'vue'
import { useSettingsStore, useToastStore } from '@/stores'
import { ZEALMAN_IMAGE_WORKFLOWS, ZEALMAN_WORKFLOWS, normalizeZealmanBaseUrl } from '@/services/ai/zealman'

const settings = useSettingsStore()
const toast = useToastStore()
const existing = computed(() => settings.config.videos.find((item) => item.provider === 'zealman'))
const baseUrl = ref(settings.config.zealmanBaseUrl || existing.value?.baseUrl || '')

function apply() {
  const normalized = normalizeZealmanBaseUrl(baseUrl.value)
  if (!normalized) {
    toast.error('请填写有效的 Zealman Base URL（http:// 或 https://）')
    return
  }
  const previous = settings.config.activeVideoId
  const previousImageId = settings.config.activeImageId
  settings.setZealmanBaseUrl(normalized)
  for (const workflow of ZEALMAN_WORKFLOWS) {
    const profile = settings.config.videos.find(
      (item) => item.provider === 'zealman' && item.workflowId === workflow.id
    )
    const values = {
      name: workflow.name,
      baseUrl: normalized,
      apiKey: '',
      workflowId: workflow.id,
      provider: 'zealman',
      stillMode: workflow.stillMode,
      promptStyle: 'scene-narrative' as const,
      adapter: { type: 'zealman-workflow' as const }
    }
    if (profile) {
      settings.selectVideo(profile.id)
      settings.patchVideo(values)
    } else settings.addVideo(values)
  }
  if (settings.config.videos.some((item) => item.id === previous)) settings.selectVideo(previous)
  for (const workflow of ZEALMAN_IMAGE_WORKFLOWS) {
    const profile = settings.config.images.find(
      (item) => item.provider === 'zealman' && item.adapter?.type === 'zealman-workflow' && item.model === workflow.id
    )
    const values = {
      name: `Zealman 生图 · ${workflow.name}`,
      baseUrl: normalized,
      apiKey: '',
      model: workflow.id,
      models: [workflow.id],
      provider: 'zealman',
      adapter: { type: 'zealman-workflow' as const }
    }
    if (profile) {
      settings.selectImage(profile.id)
      settings.patchImage(values)
    } else {
      settings.addImage(values)
    }
  }
  if (settings.config.images.some((item) => item.id === previousImageId)) settings.selectImage(previousImageId)
  baseUrl.value = normalized
  toast.success('Zealman 镜像已配置，内置视频工作流和文生图已加入模型列表')
}
</script>

<template>
  <div class="zealman-settings service-settings">
    <section class="connection-panel" aria-label="Zealman 连接配置">
      <header class="connection-heading">
        <h2>连接配置</h2>
        <span class="connection-status" role="status">{{ settings.config.zealmanBaseUrl ? '地址已保存' : '待配置' }}</span>
      </header>
      <div class="connection-field">
        <label for="zealman-base-url">接口地址<small>Base URL</small><span class="editing-indicator" aria-hidden="true">正在编辑</span></label>
        <div class="url-row">
          <input id="zealman-base-url" v-model="baseUrl" inputmode="url" autocomplete="off" spellcheck="false" aria-describedby="zealman-url-hint" placeholder="https://example.seetacloud.com:8443" @keyup.enter="apply" />
          <button type="button" class="apply-button" @click="apply">应用配置</button>
        </div>
        <p id="zealman-url-hint" class="field-hint">无需 API Key，应用后自动添加内置图片和视频工作流。</p>
      </div>
      <details class="inline-help">
        <summary>接入说明</summary>
        <p>填写镜像服务提供的 Base URL。系统通过 /api/workflow/generate 提交任务，通过 /api/workflow/result 查询结果，完成后保存生成的图片或视频。</p>
      </details>
    </section>

    <details class="service-disclosure workflow-library">
      <summary><span class="disclosure-title">内置工作流 <small>{{ ZEALMAN_IMAGE_WORKFLOWS.length + ZEALMAN_WORKFLOWS.length }} 项</small></span><span class="disclosure-note">图片与视频</span><span class="disclosure-cue" aria-hidden="true"></span></summary>
      <div class="workflow-list">
        <h3 class="list-section-title">图片</h3>
        <details v-for="workflow in ZEALMAN_IMAGE_WORKFLOWS" :key="workflow.id" class="workflow-entry">
          <summary><span class="workflow-title">{{ workflow.name }}</span><span class="workflow-mode">文生图</span></summary>
          <div class="workflow-description"><p>默认尺寸 {{ workflow.defaultWidth }}×{{ workflow.defaultHeight }}</p></div>
        </details>
        <h3 class="list-section-title">视频</h3>
        <details v-for="workflow in ZEALMAN_WORKFLOWS" :key="workflow.id" class="workflow-entry">
          <summary><span class="workflow-title">{{ workflow.name }}</span><span class="workflow-mode">{{ workflow.mode === 'fl2va' ? '首尾帧' : '多图参考' }}</span></summary>
          <div class="workflow-description"><p>最长 {{ workflow.maxDuration }} 秒 · 最多 {{ workflow.maxImages }} 张输入图</p></div>
        </details>
      </div>
    </details>
  </div>
</template>

<style scoped src="./ServiceConnection.css"></style>
