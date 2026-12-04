import type { Project } from '@/types'

/** Only the current human message can authorize deletion, and only within its concrete scope. */
export function deletionAuthorized(text: string, project: Project, nodeIds: string[], selected: string[] = []): boolean {
  const clause = text.match(/(?:删除|删掉|移除|清空)[^。！？\n]*/u)?.[0]
  if (!clause || /(?:别|不要|不准|禁止|暂不|先不|不想|不需要).{0,4}(?:删除|删掉|移除|清空)/u.test(text) || !nodeIds.length) return false
  const graph = project.canvas
  if (!graph || nodeIds.some(id => !graph.nodes.some(node => node.id === id))) return false
  const allowed = new Set<string>()
  if (/剧本(?:节点)?(?:的)?(?:所有)?(?:子节点|下游节点)/u.test(clause)) {
    const scripts = graph.nodes.filter(node => node.type === 'script')
    const queue = scripts.map(node => node.id)
    const recursive = clause.includes('下游节点')
    for (let at = 0; at < queue.length; at++) {
      for (const edge of graph.edges.filter(edge => edge.source === queue[at])) {
        if (allowed.has(edge.target) || scripts.some(node => node.id === edge.target)) continue
        allowed.add(edge.target)
        if (recursive) queue.push(edge.target)
      }
    }
  }
  if (/(?:选中|选择|这些)(?:的)?节点/u.test(clause)) for (const id of selected) allowed.add(id)
  const names = new Set(clause.replace(/^(?:删除|删掉|移除|清空)\s*/u, '').replace(/节点/gu, '').split(/[、，和与及\s「」“”"']+/u).filter(Boolean))
  for (const id of nodeIds) {
    const label = graph.nodes.find(node => node.id === id)?.data.label
    if (names.has(id) || (label && names.has(label))) allowed.add(id)
  }
  return nodeIds.every(id => allowed.has(id))
}
