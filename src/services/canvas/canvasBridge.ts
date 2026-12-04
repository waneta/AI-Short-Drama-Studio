/** 智能体和画布之间的轻量桥：聚焦节点、拉近镜头、同步生成进度。 */

export type CanvasRevealOptions = { preserveZoom?: boolean }
type RevealFn = (nodeId?: string, options?: CanvasRevealOptions) => void
type InspectFn = (nodeId: string) => void
type SelectFn = (nodeId: string) => void

let revealFn: RevealFn | null = null
let inspectFn: InspectFn | null = null
let selectFn: SelectFn | null = null

export function setCanvasReveal(fn: RevealFn | null) {
  revealFn = fn
}

export function revealCanvas(nodeId?: string, options?: CanvasRevealOptions) {
  revealFn?.(nodeId, options)
}

export function setCanvasInspect(fn: InspectFn | null) {
  inspectFn = fn
}

export function inspectCanvasNode(nodeId: string) {
  inspectFn?.(nodeId)
}

export function setCanvasSelect(fn: SelectFn | null) {
  selectFn = fn
}

export function selectCanvasNode(nodeId: string) {
  selectFn?.(nodeId)
}

export type CanvasActivity = {
  kind: 'start' | 'progress' | 'done' | 'error'
  nodeId: string
  label: string
  message?: string
  source?: 'canvas' | 'agent'
}

type ActivityFn = (ev: CanvasActivity) => void
const activityFns = new Set<ActivityFn>()

export function onCanvasActivity(fn: ActivityFn) {
  activityFns.add(fn)
  return () => activityFns.delete(fn)
}

export function emitCanvasActivity(ev: CanvasActivity) {
  for (const fn of activityFns) fn(ev)
}

type CanvasControls = {
  select: (ids: string[]) => Promise<void>
  fit: (ids: string[]) => Promise<void>
  commit: (graph: import('@/types').CanvasGraph, shots?: import('@/types').Shot[], entities?: Pick<import('@/types').Project, 'subjects' | 'props' | 'scenes'>) => void
}
let controls: CanvasControls | undefined
export function setCanvasControls(value?: CanvasControls) { controls = value }
export function activeCanvasControls() {
  if (!controls) throw Error('请先打开项目画布')
  return controls
}
