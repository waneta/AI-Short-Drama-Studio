import { workerStep } from '@/services/executor/workerRuntime'
import { ensureOpaqueWhiteBackground } from './imageBackground'
import { ensureAssetSheetWhiteBackground } from '@/utils/assetSheetBackground'
import { isSeedream5ImageModel, seedream5OutputSize } from './seedream5ImageSize'
import { imageModelCapabilities, imageFixedSize, seedreamRequestSize } from './imageModelCapabilities'
import { gptImageOutputSize } from './gptImageSize'
import { wan27ImageResolution, wan27ImageSizeIssue } from './wan27ImageSize'
import { generationRecord } from './generationRecord'
import type { GenerationRecord } from '@/types'
/**
 * AI 图片生成（OpenAI 兼容 Images API）
 *
 * 统一：
 *   POST /images/generations
 *   - 文生图：不传 image
 *   - 单图/多图编辑：传 image[]（URL 或 data:image/...;base64,...）+ sequential_image_generation:"disabled"
 *
 * 响应优先 b64_json（纯 base64，无 data: 前缀），兼容 url
 */

import { getAIMode } from './client'
import { dashscopeImage, isDashScopeEndpoint } from './dashscopeMedia'
import { getImageConfig } from './runtime'
import { comfyImageWorkflowModel } from './comfyImageWorkflow'
import { nativeH3ImageSize, h3ImageOutputSize, withH3ImageOutputSize } from './comfyH3Image'
import { resolveImageReferenceMentions } from './imageReferenceMentions'
import { comfyImageSeed } from './comfyImageSeed'
import { generateMockImage } from './mock'
import {
  providerHttp,
  httpCustomImageGenerate,
  comfyPromptGenerate,
  resolveImageAdapter
} from './adapters'
import { apimartGenerateImage, isRelayImageEndpoint } from './apimart'
import { autodlRequest } from './video'
import {
  normalizeZealmanBaseUrl,
  zealmanImageWorkflowById,
  ZEALMAN_IMAGE_WORKFLOWS
} from './zealman'
import type { VisualStyle, AspectRatio, H3ImageResolution } from '@/types'
import { abortableDelay, throwIfAborted } from './abort'

export interface ImageGenInput {
  imageProfileId?: string
  prompt: string
  style: VisualStyle
  width: number
  height: number
  /** 比例标签（'16:9' / '9:16' 等），写到 prompt 最前面 */
  aspectRatio?: AspectRatio
  h3Resolution?: H3ImageResolution
  h3CustomWidth?: number
  h3CustomHeight?: number
  quality?: string
  /** Asset-sheet contract; other image generation keeps the provider's original background. */
  outputBackground?: 'white'
  n?: number
  /** 原生Comfy图片默认随机；显式提供可复现同一结果。 */
  seed?: number
  /** 参考图（图生图/多图融合），最多 10 张；本项目通常 1–3 张人设/场景 */
  referenceImages?: Blob[]
  /** 每张参考图的语义（会写进 prompt，告诉模型第几张是什么） */
  referenceLabels?: string[]
  /** 覆盖设置页作图模型，例如视频复刻用 gpt-image-1 */
  model?: string
  signal?: AbortSignal
}

export interface ImageGenOutput {
  generation?: GenerationRecord
  submittedPrompt?: string
  blob: Blob
  mimeType: string
  prompt: string
}

const log = (msg: string) =>
  console.log('%c[image]', 'color:#f59e0b;font-weight:600', msg)

const resolvedImageConfigs = new WeakMap<ImageGenInput, ReturnType<typeof getImageConfig>>()
function imageConfig(input: ImageGenInput) {
  const cfg = resolvedImageConfigs.get(input) || getImageConfig(input.imageProfileId)
  return { ...cfg, model: input.model?.trim() || cfg.model }
}

/** Keep submission and result-download failures distinguishable; never resubmit a paid request here. */
async function imageHttp(url: string, init: Parameters<typeof providerHttp>[1], phase: 'submit' | 'download') {
  try {
    return await providerHttp(url, init)
  } catch (error) {
    if (init?.signal?.aborted) throw error
    const message = error instanceof Error ? error.message : String(error)
    if (!/Failed to fetch|fetch failed|NetworkError|Load failed|ERR_CONNECTION|ECONNRESET|ENOTFOUND|ETIMEDOUT|socket hang up/i.test(message)) throw error
    let host = '当前接入地址'
    try { host = new URL(url).host } catch { /* Do not display credentials or signed URLs. */ }
    throw new Error(phase === 'download'
      ? `图片接口已返回结果，但下载失败（${host}）。请检查结果地址的网络连接或跨域设置。`
      : `图片生成请求连接失败（${host}）。请检查接口地址和网络；Web 版还需要接口允许跨域访问。尚未获得响应，无法确认上游是否已受理。`)
  }
}

async function realCustomOrComfy(input: ImageGenInput, onProgress?: (msg: string) => void): Promise<ImageGenOutput> {
  const cfg = imageConfig(input)
  const adapterType = resolveImageAdapter(cfg)
  const prompt = withGptImageQuality(buildPrompt(input, Boolean(input.referenceImages?.length)), cfg.model)
  if (adapterType === 'http-custom') {
    log(`→ 自定义 HTTP 生图 · ${cfg.model}`)
    const imageUrls: string[] = []
    for (const blob of input.referenceImages || []) {
      imageUrls.push(await blobToDataUri(blob))
    }
    const { blob, mimeType } = await httpCustomImageGenerate({
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      model: cfg.model,
      prompt,
      adapter: cfg.adapter,
      extraBody: {
        ...(imageUrls.length ? { image_urls: imageUrls } : {}),
        ...(input.aspectRatio ? { aspect_ratio: input.aspectRatio } : {}),
        n: 1, width: input.width, height: input.height
      },
      signal: input.signal
    })
    return { blob, mimeType, prompt: input.prompt, submittedPrompt: prompt }
  }
  if (adapterType === 'comfyui-prompt' || adapterType === 'comfyui-workflow') {
    log(`→ ComfyUI 生图 · ${adapterType}`)
    const imageDataUrls: string[] = []
    for (const image of input.referenceImages || []) imageDataUrls.push(await blobToDataUri(image))
    const graph = JSON.parse(cfg.adapter?.workflowTemplate || '{}')
    const actual = comfyImageWorkflowModel(graph)
    let adapter = cfg.adapter
    let size = { width: input.width, height: input.height }
    if (actual === 'MiniMax H3 Image') {
      const ratio = input.aspectRatio?.split(':').map(Number)
      const output = input.h3Resolution
        ? h3ImageOutputSize(input.h3Resolution, ratio?.[0] || input.width, ratio?.[1] || input.height,
          input.h3CustomWidth, input.h3CustomHeight)
        : nativeH3ImageSize(input.width, input.height, 2048 * 2048)
      size = nativeH3ImageSize(output.width, output.height)
      if (size.width !== output.width || size.height !== output.height) {
        withH3ImageOutputSize(graph, output.width, output.height)
        adapter = { ...cfg.adapter, workflowTemplate: JSON.stringify(graph) }
      }
    }
    if (actual !== 'MiniMax H3 Image' && input.h3Resolution && input.h3Resolution !== 'auto') {
      size = { width: Math.ceil(input.width / 32) * 32, height: Math.ceil(input.height / 32) * 32 }
      if (size.width !== input.width || size.height !== input.height) {
        withH3ImageOutputSize(graph, input.width, input.height)
        adapter = { ...cfg.adapter, workflowTemplate: JSON.stringify(graph) }
      }
    }
    const { blob, mimeType, generation } = await comfyPromptGenerate({
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      prompt,
      imageDataUrls,
      seed: comfyImageSeed(input.seed),
      width: size.width,
      height: size.height,
      adapter,
      signal: input.signal,
      kind: 'image',
      // Multi-reference H3 loads two language/vision encoders and may exceed the generic six-minute budget.
      generationTimeoutMs: actual === 'MiniMax H3 Image' ? 20 * 60_000 : undefined,
      onProgress
    })
    return { blob, mimeType, prompt: input.prompt, submittedPrompt: prompt, generation: generation as GenerationRecord }
  }
  throw new Error(`[image] 未知适配器 ${adapterType}`)
}

function isSeedreamModel(model: string): boolean {
  return /^seedream-/i.test(model) || isSeedream5ImageModel(model)
}

function isGptImageModel(model: string): boolean {
  return /gpt[-_]?image|dall-e|dalle/i.test(model)
}

const GPT_IMAGE_QUALITY_SUFFIX = '去除燥波燥点，去除涂抹感，色彩平滑，画面严格执行干净质感。'

function withGptImageQuality(prompt: string, model: string): string {
  const base = String(prompt || '').trim()
  if (!isGptImageModel(model)) return base
  if (!base) return GPT_IMAGE_QUALITY_SUFFIX
  if (base.includes(GPT_IMAGE_QUALITY_SUFFIX)) return base
  return `${base} ${GPT_IMAGE_QUALITY_SUFFIX}`
}

/** 把图片 API 响应统一转成 Blob（优先 b64_json） */
async function imageResponseToBlob(
  data: any,
  apiKey?: string,
  signal?: AbortSignal,
  baseUrl?: string
): Promise<{ blob: Blob; mimeType: string }> {
  const item = data.data?.[0]
  if (!item) {
    throw new Error('图片 API 响应无 data[0]')
  }

  // 情况 1：b64_json（Seedream / 兼容接口常用）
  if (item.b64_json) {
    const raw = String(item.b64_json).replace(/\s/g, '')
    const bytes = atob(raw)
    const arr = new Uint8Array(bytes.length)
    for (let i = 0; i < bytes.length; i++) arr[i] = bytes.charCodeAt(i)
    // 4.5/4.0 仅 jpeg；5.0 可能 png。按魔数判断更稳
    const mime =
      arr[0] === 0x89 && arr[1] === 0x50
        ? 'image/png'
        : arr[0] === 0xff && arr[1] === 0xd8
          ? 'image/jpeg'
          : 'image/jpeg'
    return { blob: new Blob([arr], { type: mime }), mimeType: mime }
  }

  // 情况 2：url
  if (item.url) {
    const url = new URL(item.url, baseUrl)
    // Signed CDN links need no API key; only the API's own origin may receive it.
    const authenticated = apiKey && baseUrl && url.origin === new URL(baseUrl).origin
    const r = await imageHttp(url.href, {
      headers: authenticated ? { Authorization: `Bearer ${apiKey}` } : undefined,
      signal, timeoutMs: 120_000
    }, 'download')
    if (!r.ok) throw new Error(`下载图片失败：${r.status}`)
    const blob = await r.blob()
    return { blob, mimeType: blob.type || 'image/jpeg' }
  }

  // 情况 3：外层 b64_json
  if (data.b64_json) {
    const bytes = atob(String(data.b64_json).replace(/\s/g, ''))
    const arr = new Uint8Array(bytes.length)
    for (let i = 0; i < bytes.length; i++) arr[i] = bytes.charCodeAt(i)
    return { blob: new Blob([arr], { type: 'image/jpeg' }), mimeType: 'image/jpeg' }
  }

  throw new Error(
    `无法解析图片响应（既无 b64_json 也无 url）\n原始响应：${JSON.stringify(data).slice(0, 200)}`
  )
}

/**
 * Seedream size：预设档位或精确 WxH
 * seedream-4.5 实测精确像素下限约 3686400（≈1920²），低于此会 400。
 * 总像素还需 ≤ 4096×4096，宽高比 ∈ [1/16, 16]
 */
const SEEDREAM_MIN_PIXELS = 3_686_400
const SEEDREAM_MAX_PIXELS = 4096 * 4096

function even(n: number): number {
  const v = Math.max(2, Math.round(n))
  return v % 2 === 0 ? v : v + 1
}

function scaleToPixelBudget(
  w: number,
  h: number,
  minPixels: number,
  maxPixels: number
): { width: number; height: number } {
  let width = even(w)
  let height = even(h)
  let pixels = width * height
  if (pixels < minPixels) {
    const scale = Math.sqrt(minPixels / pixels)
    width = even(width * scale)
    height = even(height * scale)
    pixels = width * height
  }
  if (pixels > maxPixels) {
    const scale = Math.sqrt(maxPixels / pixels)
    width = even(width * scale)
    height = even(height * scale)
  }
  return { width, height }
}

function pickSeedreamSize(ar?: AspectRatio, w?: number, h?: number): string {
  // 有项目宽高：按比例抬到 Seedream 下限像素
  if (w && h && w > 0 && h > 0) {
    const { width, height } = scaleToPixelBudget(
      w,
      h,
      SEEDREAM_MIN_PIXELS,
      SEEDREAM_MAX_PIXELS
    )
    const ratio = width / height
    if (ratio >= 1 / 16 && ratio <= 16) return `${width}x${height}`
  }

  // 按比例给一组已满足下限的常用尺寸
  switch (ar) {
    case '16:9':
      return '2560x1440'
    case '9:16':
      return '1440x2560'
    case '1:1':
      return '2048x2048'
    case '4:3':
      return '2304x1728'
    case '21:9':
      return '3360x1440'
    default:
      return '2560x1440'
  }
}

/** 旧 OpenAI / gpt-image size（兜底） */
function pickLegacySize(ar?: AspectRatio, w?: number, h?: number): string {
  if (ar === '16:9') return '1792x1024'
  if (ar === '9:16') return '1024x1792'
  if (ar === '1:1') return '1024x1024'
  if (ar === '4:3') return '1536x1024'
  if (ar === '21:9') return '1792x768'
  if (w && h) {
    if (h > w) return '1024x1792'
    if (Math.abs(w - h) < 100) return '1024x1024'
    return '1792x1024'
  }
  return '1024x1024'
}

/** GPT Image always returns base64 and uses different sizes from the legacy Images API. */
function imageApiParameters(model: string, input: ImageGenInput): { size: string; response_format?: 'b64_json'; quality?: string; background?: 'opaque' } {
  const gptImage = /^(gpt[-_]image(?:[-_]|$)|chatgpt-image-latest$)/i.test(model.trim())
  if (!gptImage) {
    return { size: pickLegacySize(input.aspectRatio, input.width, input.height), response_format: 'b64_json' }
  }

  // generateImage resolves and validates the model's exact dimensions before recording or sending.
  const capability = imageModelCapabilities(imageConfig(input), model)
  return { size: `${input.width}x${input.height}`,
    ...(input.outputBackground === 'white' ? { background: 'opaque' as const } : {}),
    ...(input.quality && capability.qualities.includes(input.quality) ? { quality: input.quality } : {}) }
}

function blobToDataUri(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('参考图转 base64 失败'))
    reader.readAsDataURL(blob)
  })
}

/** 把较大参考图压成 JPEG data URI，减小请求体 */
async function blobToChatImageDataUri(
  blob: Blob,
  maxEdge = 1536,
  quality = 0.88
): Promise<string> {
  try {
    const bitmap = await createImageBitmap(blob)
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height))
    const w = Math.max(1, Math.round(bitmap.width * scale))
    const h = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      bitmap.close()
      return blobToDataUri(blob)
    }
    ctx.drawImage(bitmap, 0, 0, w, h)
    bitmap.close()
    return canvas.toDataURL('image/jpeg', quality)
  } catch {
    return blobToDataUri(blob)
  }
}

function buildPrompt(input: ImageGenInput, _withRefs: boolean): string {
  const cfg = imageConfig(input)
  const model = cfg.model
  let nativeFormat: boolean | 'flux3' | 'h3' = false
  try {
    const actual = resolveImageAdapter(cfg) === 'comfyui-prompt'
      ? comfyImageWorkflowModel(JSON.parse(cfg.adapter?.workflowTemplate || '')) : undefined
    nativeFormat = actual === 'MiniMax H3 Image' ? 'h3' : actual === 'FLUX 3 Image Klein' ? 'flux3' : actual === 'Qwen-Image 2.1'
  } catch { /* Non-Comfy providers use plain image numbers. */ }
  return withGptImageQuality(resolveImageReferenceMentions(input.outputBackground === 'white' ? ensureAssetSheetWhiteBackground(input.prompt) : input.prompt, input.referenceImages?.length || 0, nativeFormat), model)
}

/** Seedream：统一走 /images/generations，优先返回 b64_json */
async function realSeedream(input: ImageGenInput): Promise<ImageGenOutput> {
  const { baseUrl, apiKey, model } = imageConfig(input)
  if (!baseUrl || !apiKey) {
    throw new Error('[image] 未配置 VITE_IMAGE_BASE_URL / VITE_IMAGE_API_KEY')
  }

  const modern = isSeedream5ImageModel(model)
  if (modern && (input.referenceImages?.length || 0) > 10) throw new Error('[image] Seedream 5.0 最多支持10张参考图，本次未提交。')
  const refs = modern ? (input.referenceImages ?? []) : (input.referenceImages ?? []).slice(0, 10)
  const withRefs = refs.length > 0
  const fullPrompt = buildPrompt(input, withRefs)
  const size = modern ? `${input.width}x${input.height}` : pickSeedreamSize(input.aspectRatio, input.width, input.height)

  const body: Record<string, unknown> = {
    model,
    prompt: fullPrompt,
    size,
    response_format: 'b64_json',
    watermark: false
  }

  if (withRefs) {
    const images: string[] = []
    for (const blob of refs) {
      images.push(await blobToChatImageDataUri(blob))
    }
    body.image = images
    if (!modern) body.sequential_image_generation = 'disabled'
    log(`→ Seedream 多图融合 ${images.length} 张参考 · ${model} · ${size}`)
  } else {
    log(`→ Seedream 文生图 · ${model} · ${size}`)
  }

  const resp = await providerHttp(`${baseUrl.trim().replace(/\/+$/, '')}/images/generations`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify(body),
    signal: input.signal,
    timeoutMs: 180_000
  })

  if (!resp.ok) {
    throw new Error(`[image] 出图失败 ${resp.status} ${await resp.text()}`)
  }

  const data = await resp.json()
  const { blob, mimeType } = await imageResponseToBlob(data, apiKey, input.signal, baseUrl)
  log(`✓ ${(blob.size / 1024).toFixed(1)} KB (${mimeType})`)
  return { blob, mimeType, prompt: input.prompt, submittedPrompt: fullPrompt }
}

/** OpenAI-compatible Images API: GPT Image and legacy model parameters differ. */
async function realLegacyGenerate(input: ImageGenInput): Promise<ImageGenOutput> {
  const { baseUrl, apiKey, model } = imageConfig(input)
  if (!baseUrl || !apiKey) {
    throw new Error('[image] 未配置 VITE_IMAGE_BASE_URL / VITE_IMAGE_API_KEY')
  }

  const fullPrompt = buildPrompt(input, false)
  const resp = await imageHttp(`${baseUrl}/images/generations`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      prompt: fullPrompt,
      n: input.n ?? 1,
      ...imageApiParameters(model, input)
    }),
    signal: input.signal, timeoutMs: 180_000
  }, 'submit')

  if (!resp.ok) {
    throw new Error(`[image] 文生图失败 ${resp.status} ${await resp.text()}`)
  }

  const data = await resp.json()
  const { blob, mimeType } = await imageResponseToBlob(data, apiKey, input.signal, baseUrl)
  return { blob, mimeType, prompt: input.prompt, submittedPrompt: fullPrompt }
}

/** OpenAI-compatible reference image editing via /images/edits multipart. */
async function realLegacyEdit(input: ImageGenInput): Promise<ImageGenOutput> {
  const { baseUrl, apiKey, model } = imageConfig(input)
  if (!baseUrl || !apiKey) {
    throw new Error('[image] 未配置 VITE_IMAGE_BASE_URL / VITE_IMAGE_API_KEY')
  }
  if (!input.referenceImages?.length) {
    throw new Error('图编辑模式必须传 referenceImages')
  }

  const fullPrompt = buildPrompt(input, true)
  const form = new FormData()
  form.append('model', model)
  form.append('prompt', fullPrompt)
  const parameters = imageApiParameters(model, input)
  form.append('size', parameters.size)
  if (parameters.quality) form.append('quality', parameters.quality)
  if (parameters.background) form.append('background', parameters.background)
  if (parameters.response_format) form.append('response_format', parameters.response_format)

  const refs = input.referenceImages
  for (let i = 0; i < refs.length; i++) {
    const blob = refs[i]
    const ext = blob.type.includes('png')
      ? 'png'
      : blob.type.includes('webp')
        ? 'webp'
        : 'jpg'
    form.append('image[]', blob, `ref_${i}.${ext}`)
  }

  const resp = await imageHttp(`${baseUrl}/images/edits`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal: input.signal, timeoutMs: 180_000
  }, 'submit')

  if (!resp.ok) {
    throw new Error(`[image] 图编辑失败 ${resp.status} ${await resp.text()}`)
  }

  const data = await resp.json()
  const { blob, mimeType } = await imageResponseToBlob(data, apiKey, input.signal, baseUrl)
  return { blob, mimeType, prompt: input.prompt, submittedPrompt: fullPrompt }
}

/** Zealman 镜像文生图：POST {base}/api/workflow/generate，轮询 /api/workflow/result。地址完全以用户配置为准。 */
async function realZealmanImage(
  input: ImageGenInput,
  onProgress?: (msg: string) => void
): Promise<ImageGenOutput> {
  const cfg = imageConfig(input)
  const root = normalizeZealmanBaseUrl(String(cfg.baseUrl || '').trim())
  if (!root) throw new Error('[image] Zealman 生图需要先填写镜像 Base URL（设置 → Zealman 镜像）')
  const workflow = zealmanImageWorkflowById(cfg.model) || ZEALMAN_IMAGE_WORKFLOWS[0]
  const prompt = buildPrompt(input, Boolean(input.referenceImages?.length)).slice(0, 10000)
  const width = Math.max(256, Math.round(input.width) || workflow.defaultWidth)
  const height = Math.max(256, Math.round(input.height) || workflow.defaultHeight)
  const inputValues: Record<string, string | number> = {
    [workflow.promptKey]: prompt,
    [workflow.negativeKey]: workflow.defaultNegative,
    [workflow.seedKey]: Math.floor(Math.random() * 2_147_483_647),
    [workflow.widthKey]: width,
    [workflow.heightKey]: height
  }
  onProgress?.(`提交 Zealman 生图任务（${workflow.name}）…`)
  const submitUrl = `${root}/api/workflow/generate`
  const submitBody = JSON.stringify({ workflow_id: workflow.id, input_values: inputValues })
  const postSubmit = (url: string) =>
    autodlRequest(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: submitBody,
        signal: input.signal
      },
      180_000
    )
  let response = await postSubmit(submitUrl)
  let text = await response.text()
  // 部分 Zealman/Nginx 部署对结尾斜杠采用严格路由；405 时换一种形式重试一次。
  if (response.status === 405) {
    response = await postSubmit(`${submitUrl}/`)
    text = await response.text()
  }
  if (!response.ok) {
    throw new Error(`[image] Zealman 提交失败 HTTP ${response.status}\n${text.slice(0, 800)}`)
  }
  let data: any
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('[image] Zealman 提交成功但响应不是 JSON')
  }
  if (data?.success === false) throw new Error(`[image] Zealman 提交失败：${data?.error || text.slice(0, 800)}`)
  const promptId = String(data?.prompt_id || '').trim()
  if (!promptId) throw new Error('[image] Zealman 响应中没有 prompt_id')

  const deadline = Date.now() + 15 * 60 * 1000
  while (Date.now() < deadline) {
    throwIfAborted(input.signal)
    onProgress?.('Zealman 正在生图…')
    const poll = await autodlRequest(
      `${root}/api/workflow/result?prompt_id=${encodeURIComponent(promptId)}`,
      { method: 'GET', signal: input.signal },
      60_000
    )
    const pollText = await poll.text()
    let pollData: any
    try {
      pollData = JSON.parse(pollText)
    } catch {
      pollData = null
    }
    if (!poll.ok || pollData?.success === false) {
      throw new Error(`[image] Zealman 查询失败：${pollData?.error || pollText.slice(0, 800)}`)
    }
    if (pollData?.pending === false) {
      const result = Array.isArray(pollData.results)
        ? pollData.results.find((item: any) => item?.type === 'image' && item?.url)
        : null
      if (!result?.url) throw new Error('[image] Zealman 任务已结束，但没有返回图片')
      const imageUrl = new URL(String(result.url), `${root}/`).toString()
      onProgress?.('下载 Zealman 生成的图片…')
      const dl = await fetch(imageUrl, { signal: input.signal })
      if (!dl.ok) throw new Error(`[image] Zealman 图片下载失败 HTTP ${dl.status}`)
      const blob = await dl.blob()
      return { blob, mimeType: blob.type || 'image/png', prompt }
    }
    await abortableDelay(1500, input.signal)
  }
  throw new Error('[image] Zealman 生图超过 15 分钟，已停止轮询')
}

async function runImageGeneration(
  input: ImageGenInput,
  onProgress?: (msg: string) => void
): Promise<ImageGenOutput> {
  onProgress?.('准备生成图片...')
  const model = imageConfig(input).model

  if (getAIMode() === 'real') {
    const cfg = imageConfig(input)
    const adapterType = resolveImageAdapter(cfg)
    if (isDashScopeEndpoint(cfg) && !cfg.adapter?.type) {
      onProgress?.('百炼千问生图...')
      return await dashscopeImage(cfg, { ...input, prompt: buildPrompt(input, Boolean(input.referenceImages?.length)) }, onProgress)
    }
    if (adapterType === 'zealman-workflow') {
      onProgress?.('Zealman 出图...')
      return await realZealmanImage(input, onProgress)
    }
    if (
      adapterType !== 'comfyui-prompt' &&
      adapterType !== 'comfyui-workflow' &&
      (isRelayImageEndpoint(cfg.baseUrl, cfg.provider) || adapterType === 'http-custom')
    ) {
      const prompt = withGptImageQuality(buildPrompt(input, Boolean(input.referenceImages?.length)), cfg.model)
      onProgress?.(input.referenceImages?.length ? '中转站图生图...' : '中转站文生图...')
      const { blob, mimeType } = await apimartGenerateImage({
        baseUrl: cfg.baseUrl,
        apiKey: cfg.apiKey,
        model: cfg.model,
        prompt,
        aspectRatio: input.aspectRatio,
        resolution: input.h3Resolution === '1mp' ? '1k' : input.h3Resolution === '16mp' ? '4k' : '2k',
        n: input.n,
        referenceImages: input.referenceImages,
        signal: input.signal,
        onProgress
      })
      return { blob, mimeType, prompt }
    }
    if (adapterType === 'comfyui-prompt' || adapterType === 'comfyui-workflow') {
      onProgress?.('ComfyUI 出图...')
      return await realCustomOrComfy(input, onProgress)
    }
    if (isSeedreamModel(model)) {
      onProgress?.(
        input.referenceImages?.length
          ? `多图融合（${input.referenceImages.length} 张参考）...`
          : '文生图...'
      )
      return await realSeedream(input)
    }
    if (input.referenceImages && input.referenceImages.length > 0) {
      onProgress?.(`图生图（${input.referenceImages.length} 张参考）...`)
      return await realLegacyEdit(input)
    }
    onProgress?.('文生图...')
    return await realLegacyGenerate(input)
  }

  if (input.referenceImages && input.referenceImages.length > 0) {
    onProgress?.('(演示) 混合参考图...')
    await abortableDelay(600, input.signal)
    return await generateMockWithReferences(input)
  }

  await abortableDelay(600, input.signal)
  const blob = await generateMockImage(
    input.prompt,
    input.width,
    input.height,
    input.style
  )
  return { blob, mimeType: 'image/png', prompt: input.prompt }
}

/** mock 模式：把参考图拼到一起 + 加滤镜 */
async function generateMockWithReferences(
  input: ImageGenInput
): Promise<ImageGenOutput> {
  const canvas = document.createElement('canvas')
  canvas.width = input.width
  canvas.height = input.height
  const ctx = canvas.getContext('2d')!

  ctx.fillStyle = '#1a1a2e'
  ctx.fillRect(0, 0, input.width, input.height)

  const refs = input.referenceImages!
  const thumbSize =
    Math.min(input.width, input.height) / Math.max(2, Math.sqrt(refs.length))
  for (let i = 0; i < refs.length; i++) {
    try {
      const bitmap = await createImageBitmap(refs[i])
      const col = i % Math.ceil(Math.sqrt(refs.length))
      const row = Math.floor(i / Math.ceil(Math.sqrt(refs.length)))
      const x = col * thumbSize + thumbSize / 2 - thumbSize / 4
      const y = row * thumbSize + thumbSize / 2 - thumbSize / 4
      ctx.globalAlpha = 0.6
      ctx.drawImage(bitmap, x, y, thumbSize / 2, thumbSize / 2)
      ctx.globalAlpha = 1
    } catch {
      /* ignore */
    }
  }

  const { styleToFilter } = await import('./mock')
  ctx.filter = styleToFilter(input.style)
  ctx.drawImage(canvas, 0, 0)
  ctx.filter = 'none'

  ctx.fillStyle = 'rgba(255,255,255,0.8)'
  ctx.font = `bold ${Math.round(input.width * 0.025)}px sans-serif`
  ctx.textAlign = 'center'
  ctx.fillText(
    `[演示] ${refs.length} 张参考 + ${input.prompt.slice(0, 30)}`,
    input.width / 2,
    input.height - 40
  )

  return await new Promise<ImageGenOutput>((resolve) =>
    canvas.toBlob((b) =>
      resolve({ blob: b!, mimeType: 'image/png', prompt: input.prompt })
    )
  )
}

import {verifySharedInputs} from '../knowledge/grantsApi'

async function generateImageLocal(input: ImageGenInput, onProgress?: (msg: string) => void,
  knowledgeInput?: GenerationRecord['knowledgeInput']): Promise<ImageGenOutput> {
  if(knowledgeInput)await verifySharedInputs(knowledgeInput.workId,knowledgeInput.projectId,knowledgeInput.nodeId,knowledgeInput.used)
  const startedAt = performance.now()
  const cfg: ReturnType<typeof getImageConfig> = JSON.parse(JSON.stringify(imageConfig(input)))
  const graph = (() => { try { return JSON.parse(cfg.adapter?.workflowTemplate || '{}') } catch { return {} } })()
  const actual = comfyImageWorkflowModel(graph)
  const wan = isDashScopeEndpoint(cfg) && !cfg.adapter?.type
  let resolution = actual === 'MiniMax H3 Image' && input.h3Resolution === 'auto' ? '4mp' : input.h3Resolution
  const ratio = input.aspectRatio?.split(':').map(Number)
  if (wan) {
    resolution = wan27ImageResolution(cfg.model, resolution, ratio?.[0] || input.width, ratio?.[1] || input.height, input.referenceImages?.length)
    if (resolution === 'custom') {
      const issue = wan27ImageSizeIssue(cfg.model, input.h3CustomWidth!, input.h3CustomHeight!, input.referenceImages?.length)
      if (issue) throw new Error(issue)
    }
  }
  let size = { width: input.width, height: input.height }
  const capability = imageModelCapabilities(cfg, input.model || cfg.model)
  if (capability.seedream5) {
    size = seedream5OutputSize(resolution, input.aspectRatio || `${input.width}:${input.height}`,
      { width: input.h3CustomWidth, height: input.h3CustomHeight })
  } else if (capability.mode === 'gpt') {
    size = gptImageOutputSize(input.model || cfg.model, input.aspectRatio || `${input.width}:${input.height}`,
      resolution === 'custom' ? { width: input.h3CustomWidth, height: input.h3CustomHeight } : undefined)
  } else if (resolution && resolution !== 'auto') {
    const ratio = input.aspectRatio?.split(':').map(Number)
    size = h3ImageOutputSize(resolution, ratio?.[0] || input.width, ratio?.[1] || input.height, input.h3CustomWidth, input.h3CustomHeight)
  }
  if (wan) {
    const issue = wan27ImageSizeIssue(cfg.model, size.width, size.height, input.referenceImages?.length)
    if (issue) throw new Error(issue)
  }
  if (capability.mode === 'seedream' && !capability.seedream5) size = seedreamRequestSize(size.width, size.height)
  const fixedSize = imageFixedSize(cfg, input.model || cfg.model, input.aspectRatio || `${size.width}:${size.height}`)
  if (fixedSize && capability.mode !== 'gpt') size = fixedSize
  const quality = imageModelCapabilities(cfg, input.model || cfg.model).qualities.includes(input.quality || '') ? input.quality : undefined
  const request = { ...input, quality, ...size, h3Resolution: resolution, imageProfileId: cfg.id, model: input.model || cfg.model }
  resolvedImageConfigs.set(request, cfg)
  const record = generationRecord('image', cfg, request)
  // Local-only. A resumed worker step returns its original evidence; never
  // attach the current draft to an earlier, cached result on the caller side.
  if(knowledgeInput){
    record.knowledgeInput=knowledgeInput
    record.promptVersionId=knowledgeInput.promptVersionId
  }
  record.simulated = getAIMode() === 'mock'
  record.model = actual || request.model || cfg.model
  try {
    const result = await runImageGeneration(request, onProgress)
    throwIfAborted(input.signal)
    const blob = request.outputBackground === 'white' ? await ensureOpaqueWhiteBackground(result.blob) : result.blob
    throwIfAborted(input.signal)
    if (blob !== result.blob) onProgress?.('已将透明背景合成为不透明纯白底')
    return { ...result, blob, mimeType: blob.type || result.mimeType, generation: { ...record, ...result.generation,
      ...(request.outputBackground === 'white' ? { outputBackground: 'white' as const, whiteBackgroundComposited: blob !== result.blob } : {}), prompt: result.generation?.prompt || result.submittedPrompt || result.prompt,
      elapsedMs: Math.max(0, Math.round(performance.now() - startedAt)) } }
  } finally { resolvedImageConfigs.delete(request) }
}

export const generateImage = (...args: Parameters<typeof generateImageLocal>): ReturnType<typeof generateImageLocal> => workerStep('image',args[0],(_id,_submitted,signal) => generateImageLocal({...args[0],signal},args[1],args[2]),{paid:true,journal:true,signal:args[0].signal})
