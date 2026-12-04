/** Shared data contract. This module must remain safe to import in a browser. */
export interface PiIdentity { clientId: string; projectId: string; conversationId: string }
export interface PiHistoryMessage { id?: string; role: 'user' | 'assistant'; content: string; createdAt?: number; decision?: boolean }
export interface PiModelConfig {
  baseUrl: string; apiKey: string; model: string; contextWindow?: number
  reasoningEffort?: 'low' | 'medium' | 'high'
}
export interface PiRunInput extends PiIdentity {
  /** Stable idempotency identity for web reconnects; contains no model credentials. */
  requestId?: string
  serviceInstance?: string
  kind: 'agent' | 'text'
  model: PiModelConfig
  systemPrompt: string
  prompt: string
  images?: string[]
  history?: PiHistoryMessage[]
  /** Reconcile a persisted native session with the active visible transcript. */
  historyMode?: 'conversation-v1'
  currentMessage?: PiHistoryMessage
  toolNames?: string[]
  discussion?: boolean
  canAsk?: boolean
  maxTokens?: number
  timeoutMs?: number
  historyRevision?: number
  jsonMode?: boolean
  temperature?: number
}
export interface PiToolResult { success: boolean; content: string }
export type PiEvent =
  | { type: 'started'; runId: string; token: string }
  | { type: 'progress'; message: string }
  | { type: 'tool'; callId: string; name: string; action: Record<string, unknown> }
  | { type: 'tool_cancel'; callId: string; message: string }
  | { type: 'usage'; input: number; output: number; total: number; model: string }
  | { type: 'done'; text: string; model: string; sessionId?: string }
  | { type: 'error'; message: string; code?: import('./modelFailure').ModelFailureCode }
