import type { AppSettings } from '@/stores/settings'
import type { Project, ProjectAiConfiguration } from '@/types/project'

/** Only selections travel with a project. Endpoints and credentials remain in local settings. */
export function aiSelection(settings: AppSettings): ProjectAiConfiguration {
  return {
    assistantEngine: settings.assistantEngine,
    llmProfileId: settings.activeLlmId,
    llmModel: settings.llm.model,
    codexModel: settings.codexModel,
    codexEffort: settings.codexEffort
  }
}

/** Older projects have no binding. Prefer their last recorded engine/model; otherwise keep API. */
export async function inferProjectAi(project: Project, defaults: AppSettings): Promise<ProjectAiConfiguration> {
  const state = project.agentState
  const messages = [...(state?.messages || []), ...(state?.conversations || []).flatMap(c => c.messages || [])]
  const records = [
    ...messages.filter(m => !m.workflow).map(m => ({ ...m, engine: m.engine || 'api' as const })),
    ...(state?.tasks || []),
    ...(state?.workflows || [])
  ].filter(r => r.engine === 'api' || r.engine === 'codex')
    .sort((a, b) => ('startedAt' in b ? b.startedAt : b.createdAt) - ('startedAt' in a ? a.startedAt : a.createdAt))
  const latest = records[0]
  const selection = aiSelection(defaults)
  selection.assistantEngine = latest?.engine === 'codex' ? 'codex' : 'api'
  if (latest?.model) {
    if (selection.assistantEngine === 'codex') selection.codexModel = latest.model
    else {
      const matches = defaults.llms.filter(p => p.model === latest.model || p.models.includes(latest.model!))
      const endpoint = messages.filter(m => m.engine !== 'codex' && m.model === latest.model && m.chatEndpoint)
        .sort((a, b) => b.createdAt - a.createdAt)[0]?.chatEndpoint
      let original = ''
      if (endpoint && globalThis.crypto?.subtle) {
        for (const candidate of matches) {
          const input = JSON.stringify([candidate.provider || '', candidate.baseUrl.replace(/\/+$/, ''), latest.model])
          const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input))
          const id = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
          if (id === endpoint) { original = candidate.id; break }
        }
      }
      const profile = matches.find(p => p.id === original) || matches.find(p => p.id === defaults.activeLlmId) || (matches.length === 1 ? matches[0] : undefined)
      if (profile) selection.llmProfileId = profile.id
      selection.llmModel = latest.model
    }
  }
  return selection
}
