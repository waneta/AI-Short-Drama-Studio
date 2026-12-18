import type { WorkSummary } from './types'

// Rendering a shot is synchronous. Refresh ownership after authoritative list/get/save
// responses, including when an episode is detached. Keep old projects unaffected.
const linked = new Map<string, { revision: number; ids: Set<string> }>()
export function rememberWork<T extends WorkSummary>(work:T):T {
  if (work.revision >= (linked.get(work.id)?.revision ?? 0)) {
    linked.set(work.id,{revision:work.revision, ids:new Set(work.projectIds)})
  }
  return work
}
export function rememberWorks(works:WorkSummary[]) {
  const active = new Set(works.map(w => w.id))
  for (const id of linked.keys()) if (!active.has(id)) linked.delete(id)
  works.forEach(rememberWork)
  return works
}
export function isSeriesProject(id:string) {
  for (const work of linked.values()) if (work.ids.has(id)) return true
  return false
}
