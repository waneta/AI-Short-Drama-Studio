import type { AgentWorkflowRun } from '@/types'

const scopes = new WeakMap<AbortSignal, AgentWorkflowRun>()
export function workflowScope(signal?: AbortSignal) { return signal && scopes.get(signal) }
export function bindWorkflowScope(signal: AbortSignal, run: AgentWorkflowRun) { scopes.set(signal, run) }
export function inheritWorkflowScope(parent: AbortSignal | undefined, child: AbortSignal) {
  const run = workflowScope(parent)
  if (run) scopes.set(child, run)
}
