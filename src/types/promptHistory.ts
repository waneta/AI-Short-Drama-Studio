import type { GenerationRecord } from './asset'

export interface PromptSkillSnapshot {
  skillId: string
  name: string
  version?: string
  bodyHash?: string
}

export interface PromptVersion {
  id: string
  knowledgeInput?: import('./asset').ImageKnowledgeInput
  text: string
  createdAt: number
  source: 'draft' | 'optimize'
  parentId?: string
  skills?: PromptSkillSnapshot[]
}

export interface PromptHistoryResult {
  assetId: string
  generation?: GenerationRecord
}

export interface PromptHistoryEvent {
  id: string
  kind: 'generate' | 'optimize' | 'restore'
  versionId: string
  createdAt: number
  status: 'pending' | 'success' | 'failed' | 'cancelled'
  /** Failure reason displayed next to the attempt; old records may not have one. */
  error?: string
  finishedAt?: number
  skills?: PromptSkillSnapshot[]
  results?: PromptHistoryResult[]
  submittedTaskId?: string
}

export interface NodePromptHistory {
  selectedSkillId?: string
  activeVersionId?: string
  versions: PromptVersion[]
  events: PromptHistoryEvent[]
}
