/**
 * 素材（图片 / 视频 / 音频）
 * - id         : 唯一 ID
 * - kind       : 类型
 * - mimeType   : MIME
 * - blob       : 二进制（IndexedDB 存）
 * - url        : 运行时 blob URL（从 blob 派生，不持久化）
 * - meta       : 宽高、时长、大小
 */

import type { ID, TimelineClip, ProjectSettings } from './project'

export type AssetKind = 'image' | 'video' | 'audio'

/** Local provenance of the exact adopted draft supplied to an image or video API.
 * Never include provider configuration, author notes, chat or manuscript text. */
export interface ImageKnowledgeInput {
  workId:string; revision:number; projectId:string; episodeId:string; nodeId:string
  target:string; promptVersionId:string; adoptedAt:number; sourceVersion?:number
  viewerId:string|null; memoryBranch?:string; used:string[]; excluded:string[]
  sources?:Array<{key:string;source:import('@/services/knowledge/types').SourceRef}>
}

export interface GenerationRecord {
  version: 1
  /** Stable request identity, preserved when an output is copied into the shared library. */
  runId?: string
  outputCount?: number
  simulated?: boolean
  kind: 'image' | 'video' | 'audio'
  createdAt: number
  /** Client elapsed time from submission to downloaded result, including uploads and queueing. */
  elapsedMs?: number
  profileId?: string
  profileName?: string
  model: string
  provider?: string
  adapter?: string
  prompt: string
  userPrompt?: string
  requestedWidth?: number
  requestedHeight?: number
  generationWidth?: number
  generationHeight?: number
  aspectRatio?: string
  resolution?: string
  quality?: string
  outputBackground?: 'white'
  /** True when the returned transparent pixels were composited over white locally. */
  whiteBackgroundComposited?: boolean
  style?: string
  seed?: number
  steps?: number
  cfg?: number
  sampler?: string
  scheduler?: string
  denoise?: number
  samplers?: Array<Record<string, string | number | boolean>>
  checkpoints?: string[]
  promptId?: string
  promptVersionId?: string
  knowledgeInput?: ImageKnowledgeInput
  promptRunId?: string
  promptReferences?: Array<{ assetId: string; kind: 'image' | 'audio' | 'video'; number: number }>
  fps?: number
  duration?: number
  mode?: string
  audioEnabled?: boolean
  /** Selected per-shot speech plan for this result, distinct from image/reference generation mode. */
  shotAudioMode?: 'h3-dialogue' | 'h3-voiceover' | 'tts' | 'none'
  voice?: string
  voiceInstruction?: string
  referenceCount?: number
  referenceAudio?: { assetId?: string; filename?: string }
  referenceAudios?: Array<{ assetId?: string; filename?: string }>
  /** A preexisting resumed task may not have recorded its original request. */
  composition?: { format: 'mp4' | 'webm'; timeline: TimelineClip[]; settings: ProjectSettings; captionCues: unknown[]
    clipDurations?:Array<{id:string;seconds:number}>
    shots?:Array<{id:string;index:number;title:string;sourceKey?:string}> }
  parametersUnknown?: boolean
}

export interface AssetBase {
  /** Immutable series master stored beside, but not listed as, public assets. */
  seriesArchive?: string
  /** Immutable submission facts belonging to this result, independent of node draft settings. */
  generation?: GenerationRecord
  id: ID
  kind: AssetKind
  mimeType: string
  /** 文件名（用户原始） */
  filename: string
  /** 文件大小（字节） */
  size: number
  /** 创建时间 */
  createdAt: number
  /** 来源：ai-generated / uploaded / extracted */
  source: 'ai-generated' | 'uploaded' | 'extracted'
  /** 关联的 prompt（如果是 AI 生成的） */
  prompt?: string
  /** 所属项目（资源库筛选用） */
  projectId?: ID
  /** 生成时关联的分镜 */
  shotId?: ID
  /** 桌面端相对项目目录的路径，如 assets/images/xxx.png */
  fileRelPath?: string
  /** 公共资产库（跨项目可选用） */
  library?: boolean
  /** 用户自建分类文件夹；空则在公共资产（未分类） */
  folderId?: string
  /** Explicit labels, independent of folder membership. */
  tags?: string[]
}

/** 公共资产库里的用户自建文件夹 */
export interface LibraryFolder {
  parentId?: ID
  id: ID
  name: string
  createdAt: number
}

export interface ImageAsset extends AssetBase {
  kind: 'image'
  width: number
  height: number
}

export interface VideoAsset extends AssetBase {
  kind: 'video'
  width: number
  height: number
  duration: number
  fps: number
  /** 缩略图（视频的第一帧） */
  thumbnailId?: ID
  /** 是否有音轨 */
  hasAudio: boolean
}

export interface AudioAsset extends AssetBase {
  kind: 'audio'
  duration: number
}

export type Asset = ImageAsset | VideoAsset | AudioAsset

/** 素材 + 运行时 blob URL 的封装 */
export type AssetWithUrl = Asset & {
  url: string
  thumbnailUrl?: string
}
