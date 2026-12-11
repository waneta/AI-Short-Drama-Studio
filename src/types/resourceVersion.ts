import type { CanvasNodeType } from './canvas'
import type { GenerationRecord } from './asset'

export type ResourceNodeType = Exclude<CanvasNodeType, 'script' | 'groupFrame' | 'directorStage' | 'trumanMap'>
export interface ResourceTarget { type: ResourceNodeType; id: string }
export type ResourceOutputs = Partial<Record<'output' | 'first' | 'last', string>>
export interface ResourceReference {
  sourceKey: string
  slot: keyof ResourceOutputs
  assetId: string
  label: string
}
export interface ResourceInputSnapshot {
  /** Only generation settings and content, never connection credentials or chat state. */
  state: string
  references: ResourceReference[]
  capturedAt: number
}
export interface ResourceVersion {
  id: string
  createdAt: number
  outputs: ResourceOutputs
  source: 'generated' | 'assigned' | 'legacy'
  runId?: string
  input?: ResourceInputSnapshot
  generation?: Record<string, GenerationRecord>
  label?: string
  favorite?: boolean
  incomplete?: boolean
  cleanupPendingAssetIds?: string[]
  cleanedAssetIds?: string[]
  previews?: Record<string, string>
}
export interface ResourceAttempt {
  input?: ResourceInputSnapshot
  id: string
  createdAt: number
  finishedAt?: number
  status: 'pending' | 'success' | 'failed' | 'cancelled'
  error?: string
}
export interface ResourceHistory {
  versions: ResourceVersion[]
  attempts: ResourceAttempt[]
  adoptedVersionId?: string
  /** Changes on every adoption, including reselecting an earlier result. */
  revision: number
}
export interface ResourcePin { assetId: string; sourceLabel?: string }
