import { nodeResourceTarget, resourceHistory } from './resourceVersions'
import { nodePromptEditor } from './nodePromptEditing'
import type { CanvasGraph, CanvasNode, Project } from '@/types'
import { videoNodeCapabilities, videoNodeDuration, videoNodeMode, videoNodeReferenceIds } from '@/services/ai/videoNodeCapabilities'
import { useSettingsStore } from '@/stores'
import { getVideoConfig } from '@/services/ai/runtime'
import { arrangeNodes, cloneGraph, deleteNodes, editId, fitCustomGroupBounds, nodeSize, selectionRoots, selectionMembers, customGroup } from './editing'
import { absoluteCanvasPosition, nextFreeformPosition } from './layout'
import { appendCanvasReferenceSource, canvasNodeOutputAssetId, canvasNodeProducesImage, carryTextFromNode, resolvedCanvasReferenceAssetIds } from './references'
import { canvasNodeLabels } from './nodeLabels'
import { supportsImageModel, resolveImageNodeModel, setImageNodeModel, imageNodeSettings } from './assetImageModel'
import { configureVideoNode } from './videoModel'
import { isNodeRunning } from './jobs'
import { rebuildCanvasGraph } from './layout'
import { videoRequiresStoryboard } from '@/utils/storyboardGate'

type Args = Record<string, unknown>
const freeTypes = ['imageGen', 'videoGen', 'audioGen'] as const
const addTypes = [...freeTypes, 'script'] as const
export const readOps = ['getCanvas', 'findCanvasNodes', 'getCanvasNodes', 'getCanvasEdges', 'getNodeTools']
export const editOps = ['addNode', 'moveNodes', 'renameNodes', 'deleteNodes', 'connectNodes', 'deleteEdges', 'selectNodes', 'fitCanvas', 'arrangeCanvas', 'prepareVideos', 'setSubjectImageModel', 'setImageModel', 'setVideoModel']
export const canvasHint = `画布优先：tool=canvas_query 或 canvas_edit，operation 为下列方法，args 是对象。getCanvas{} 读取当前画布，findCanvasNodes{query?,type?,selectedOnly?,offset?}，getCanvasNodes/getNodeTools{nodeIds}，getCanvasEdges{nodeIds?,offset?}。getNodeTools 返回真实节点可执行的已注册 action（含固定目标参数），传 tool=nodeTools、nodeId、operation=返回的 tool、args=除 tool/nodeId 外的参数执行；享有与手工节点相同的生成与验收逻辑。
canvas_edit 方法：addNode{type,position?,label?}，moveNodes{moves:[{nodeId,x,y}]}（绝对画布坐标），renameNodes{renames:[{nodeId,label}]}，connectNodes{connections:[{source,sourceHandle,target,targetHandle}]}，deleteEdges{edgeIds}，deleteNodes{nodeIds} 删除空闲节点及对应角色/道具/场景/分镜数据（保留素材文件；不删剧本、固定分组、导出；删除某分镜视图会同时删除该镜其它视图），selectNodes/fitCanvas{nodeIds}，arrangeCanvas{nodeIds} 局部排版、{all:true} 全图排版。prepareVideos{nodeIds?,duration,arrange?} 按每张图创建或复用一个下游视频并绑定参考，只设置，不生成。查找相应类型节点并读 getNodeTools、getCanvasNodes。角色 subject、道具 prop、场景底图 scene、自由图片 imageGen、分镜图片 shotImage、看板 shotBoard、首尾帧 shotFrames 用 setImageModel{nodeIds,imageProfileName?,imageModel?}。自由视频 videoGen、分镜视频 shotVideo 用 setVideoModel{nodeIds,videoProfileName 或 videoModel,duration?}，videoModel 可选 h3、h3-v5、wan-prime。按回执核对。未传 nodeIds 使用发送时的选区。查看或操作明确节点优先用这些工具。先别生成时严禁 run_node 或媒体生成。每批读取实际结果，保留其 nodeId。`
export function forbidsMedia(text: string) {
  return /(?:(?:别|先不|不要|暂不|禁止|不需要|不用)[^，。！？、；,.!?;\n]{0,6}|不)(?:生成|出图|出片|渲染|运行|提交)/.test(text)
}
export function mediaAction(tool: string) {
  return tool === 'run_node' || /^generate_(?:sheet|prop_sheet|all_|scene|shot_|video|audio)/.test(tool)
}
function entries(value: unknown, name: string): unknown[] {
  if (!Array.isArray(value) || !value.length || value.length > 100) throw Error(name + ' 需包含 1–100 项')
  return value
}
function object(value: unknown): Args {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('需要参数对象')
  return value as Args
}
function string(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw Error('节点、端口或名称为空')
  return value.trim()
}
function point(raw: unknown) {
  const { x, y } = object(raw)
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) throw Error('坐标必须是有限数值')
  return { x, y }
}
function node(graph: CanvasGraph, id: unknown) {
  const n = graph.nodes.find(n => n.id === id)
  if (!n) throw Error('找不到节点 ' + String(id))
  return n
}
function ids(value: unknown) { return [...new Set(entries(value, 'nodeIds').map(string))] }
function label(n: CanvasNode) { return n.data.label || canvasNodeLabels[n.type] }
function summary(n: CanvasNode) { return { nodeId: n.id, label: label(n), type: n.type } }
function ports(n: CanvasNode, project: Project) {
  if (n.type === 'groupFrame') return { inputs: [], outputs: [] }
  const inputs = n.type === 'script' ? [] : ['in']
  if (['shotImage', 'shotBoard', 'shotFrames'].includes(n.type)) inputs.push('char1', 'char2', 'scene')
  if (n.type === 'shotImage' && videoRequiresStoryboard(project)) inputs.push('board')
  if (n.type === 'shotVideo') inputs.push('image', 'frames')
  return { inputs, outputs: ['out'] }
}
export function nodeActions(n: CanvasNode) {
  const common: Args[] = [{ tool:'getConfig', nodeId:n.id }, { tool:'focus_node', nodeId:n.id }]
  if (n.type === 'script') return [...common,
    { tool: 'generate_play', nodeId: n.id, text: '<可选创作要求>' }, { tool: 'continue_play', nodeId: n.id, text: '<可选续写方向>' },
    ...['subjects', 'scenes', 'shots'].map(extractStage => ({ tool: 'extract_cast', nodeId: n.id, extractStage })),
    { tool: 'approve_play', nodeId: n.id }]
  if (!['export','final'].includes(n.type) && !(n.type === 'groupFrame' && !customGroup(n)) && !isNodeRunning(n.id) && !['running','pending'].includes(n.status || '')) common.push({tool:'delete_node',nodeId:n.id})
  if (n.type === 'groupFrame') return common
  const actions = [...common, { tool: 'run_node', nodeId: n.id }]
  if (n.type === 'shotFrames') actions.push({ tool:'set_node_prompt', nodeId:n.id, frame:'start 或 end', text:'新的完整提示词' })
  else if (!['export','final'].includes(n.type)) actions.push({ tool:'set_node_prompt', nodeId:n.id, text:'新的完整提示词或口播文案' })
  if (freeTypes.some(t => t === n.type) && n.type !== 'audioGen') actions.push({ tool: 'update_node', nodeId: n.id, text: '<提示词>' })
  if (supportsImageModel(n)) actions.push({ tool: 'update_node', nodeId: n.id, imageProfileName: '图片接入名称', imageModel: '图片模型名' })
  if (n.type === 'videoGen' || n.type === 'shotVideo') actions.push({ tool: 'update_node', nodeId: n.id, duration: 5, videoProfileName: '视频接入名称（与 videoModel 二选一）', videoModel: 'h3、h3-v5 或 wan-prime' })
  if (['imageGen', 'videoGen', 'shotVideo', 'subject', 'prop', 'scene'].includes(n.type)) actions.push({ tool: 'optimize_node_prompt', nodeId: n.id, text: '<方向>' })
  return actions
}
function videoSettings(n:CanvasNode) {
  if (n.type !== 'videoGen' && n.type !== 'shotVideo') return undefined
  const settings = useSettingsStore().config
  const profile = settings.videos.find(p => p.id === (n.data.videoProfileId || settings.activeVideoId))
  const caps = videoNodeCapabilities(n.data,profile)
  return {
    profileName: n.data.videoModel === 'wan-prime' ? undefined : profile?.name,
    workflowId: n.data.videoModel === 'wan-prime' ? undefined : profile?.workflowId,
    videoModel:n.data.videoModel, durationRange:[caps.min,caps.max], durations:caps.durations,
    durationControl:caps.durationControl, resolution:n.data.videoResolution, audioEnabled:n.data.videoAudioEnabled,
    referenceAudioIds:n.data.referenceAudioAssetIds, referenceAudioId:n.data.referenceAudioAssetId
  }
}
export function queryCanvas(p: Project, operation: string, args: Args, selection: string[]) {
  const g = p.canvas!
  if (operation === 'getCanvas') return { projectId: p.id, nodeCount: g.nodes.length, edgeCount: g.edges.length, selection, nodeTypes: addTypes, presentTypes: [...new Set(g.nodes.map(n => n.type))].map(type => ({type, label:canvasNodeLabels[type]})), viewport: g.viewport }
  if (operation === 'getCanvasNodes' || operation === 'getNodeTools') return ids(args.nodeIds ?? selection).map(id => {
    const n = node(g, id)
    const target = nodeResourceTarget(p, n), history = target && resourceHistory(p, target)
    const versions = history && { adoptedVersionId: history.adoptedVersionId, items: history.versions.map(v => ({ id: v.id, outputs: v.outputs, favorite: v.favorite, label: v.label, cleaned: !!v.cleanedAssetIds?.length, incomplete: v.incomplete })), attempts: history.attempts.map(a => ({ id: a.id, status: a.status })) }
    return operation === 'getNodeTools' ? { ...summary(n), actions: nodeActions(n) } : { ...summary(n), position: absoluteCanvasPosition(g.nodes, n), ports: ports(n, p), prompt: nodePromptEditor(p, n)?.text ?? carryTextFromNode(p, n), framePrompts: n.type === 'shotFrames' ? {
      start:nodePromptEditor(p,n,'start')?.text, end:nodePromptEditor(p,n,'end')?.text
    } : undefined, error:n.error, versions, output: canvasNodeOutputAssetId(p, n), references: resolvedCanvasReferenceAssetIds(p, n), duration: n.type === 'shotVideo' ? p.shots.find(s => s.id === n.data.shotId)?.duration : n.data.duration, video:videoSettings(n), image: supportsImageModel(n) ? imageNodeSettings(n) : undefined, status: n.status }
  })
  const offset = Number(args.offset ?? 0)
  if (!Number.isInteger(offset) || offset < 0) throw Error('分页起点无效')
  const filter = args.nodeIds ? ids(args.nodeIds) : []
  let values: unknown[]
  if (operation === 'getCanvasEdges') values = g.edges.filter(e => !filter.length || filter.includes(e.source) || filter.includes(e.target))
  else if (operation === 'findCanvasNodes') values = g.nodes.filter(n => (!args.selectedOnly || selection.includes(n.id)) && (!args.type || n.type === args.type || canvasNodeLabels[n.type] === args.type) && (!args.query || (label(n) + ' ' + n.id).includes(string(args.query)))).map(summary)
  else throw Error('未知画布查询')
  return { items: values.slice(offset, offset + 50), nextOffset: offset + 50 < values.length ? offset + 50 : null }
}
export function connectCanvasPorts(p: Project, source: CanvasNode, target: CanvasNode, sourceHandle: string, targetHandle: string) {
  const g = p.canvas!
  if (source.id === target.id || !ports(source, p).outputs.includes(sourceHandle) || !ports(target, p).inputs.includes(targetHandle)) throw Error('节点或连接端口不兼容')
  if (canvasNodeProducesImage(source) && ['imageGen', 'videoGen'].includes(target.type) && !appendCanvasReferenceSource(p, target.id, source.id)) throw Error(label(target) + ' 参考图槽位已满')
  if (source.type === 'script' && freeTypes.some(t => t === target.type) && !target.data.prompt?.trim()) target.data.prompt = carryTextFromNode(p, source)
  if (!g.edges.some(e => e.source === source.id && e.target === target.id && (e.sourceHandle || 'out') === sourceHandle && (e.targetHandle || 'in') === targetHandle)) {
    g.edges.push({ id: `e-${source.id}-${target.id}-${targetHandle}`, source: source.id, target: target.id, sourceHandle, targetHandle })
  }
}
function makeNode(p: Project, type: typeof addTypes[number], position: { x: number; y: number }, name?: string): CanvasNode {
  const g = p.canvas!
  if (type === 'script' && g.nodes.some(n => n.type === 'script')) throw Error('画布已有剧本节点')
  const n: CanvasNode = { id: type === 'script' ? 'script' : editId(type), type, position, status: 'idle', data: { label: name || canvasNodeLabels[type] + ' ' + (g.nodes.filter(n => n.type === type).length + 1) } }
  if (type === 'script') Object.assign(n.data, { kind: 'scriptDoc', width: 460, height: 720, label: name || p.script?.topic || '剧本' })
  else Object.assign(n.data, { prompt: '', aspectRatio: p.settings.aspectRatio, duration: 8 })
  g.nodes.push(n)
  return n
}
export interface CanvasReceipt { nodeId: string; label: string; detail: string }
export function editCanvas(p: Project, operation: string, args: Args, selection: string[]) {
  let g = cloneGraph(p.canvas!)
  const draft = { ...p, canvas: g }
  const receipts: CanvasReceipt[] = []
  const report = (n: CanvasNode, detail: string) => receipts.push({ nodeId: n.id, label: label(n), detail })
  let view: 'fit' | 'select' | undefined
  let viewIds: string[] = []
  const targets = () => ids(args.nodeIds ?? selection).map(id => node(g, id))
  let shots: Project['shots'] | undefined
  let entities: Pick<Project, 'subjects' | 'props' | 'scenes'> | undefined
  if (operation === 'setImageModel' || operation === 'setSubjectImageModel') {
    if (Object.keys(args).some(key => !['nodeIds', 'imageProfileName', 'imageModel'].includes(key))) throw Error('图片模型操作包含不支持的参数')
    const { profile, imageModel } = resolveImageNodeModel(
      args.imageProfileName === undefined ? undefined : string(args.imageProfileName),
      args.imageModel === undefined ? undefined : string(args.imageModel)
    )
    for (const target of targets()) {
      if (!supportsImageModel(target) || (operation === 'setSubjectImageModel' && target.type !== 'subject'))
        throw Error('节点不支持本次图片模型设置：' + target.id)
      setImageNodeModel(p, target, profile, imageModel)
      report(target, profile.name + ' · ' + imageModel + ' · 已设置图片模型')
    }
  } else if (operation === 'setVideoModel') {
    if (Object.keys(args).some(key => !['nodeIds', 'videoProfileName', 'videoModel', 'duration'].includes(key))) throw Error('视频模型操作包含不支持的参数')
    const name = args.videoProfileName === undefined ? undefined : string(args.videoProfileName)
    const model = args.videoModel
    const duration = args.duration
    if (name && model !== undefined) throw Error('请在视频接入名称与内置模型中选择一个')
    if (model !== undefined && model !== 'h3' && model !== 'h3-v5' && model !== 'wan-prime') throw Error('未知的内置视频模型')
    if (!name && !model && duration === undefined) throw Error('请指定视频接入、模型或时长')
    if (duration !== undefined && (typeof duration !== 'number' || !Number.isInteger(duration))) throw Error('请指定整数秒时长')
    const { videos, video } = useSettingsStore().config
    const matches = name ? videos.filter(v => v.name === name) : []
    if (name && matches.length !== 1) throw Error('请指定唯一的已配置视频接入名称')
    const nodes = targets()
    if (nodes.some(n => n.type === 'shotVideo')) {
      shots = p.shots.map(s => ({ ...s }))
      draft.shots = shots
    }
    let rebuild = false
    for (const n of nodes) {
      if (n.type !== 'videoGen' && n.type !== 'shotVideo') throw Error('目标不是视频节点：' + n.id)
      const shot = n.type === 'shotVideo' ? draft.shots.find(s => s.id === n.data.shotId) : undefined
      if (n.type === 'shotVideo' && !shot) throw Error('找不到节点对应的分镜：' + n.id)
      if (isNodeRunning(n.id) || n.status === 'running' || n.status === 'pending' || n.data.videoTaskId || shot?.videoTaskId)
        throw Error(label(n) + ' 有进行中或待续传的视频任务')
      if (name || model) rebuild = configureVideoNode(draft, n, model || 'h3', matches[0]?.id) || rebuild
      if (duration !== undefined) {
        const profile = n.data.videoProfileId ? videos.find(v => v.id === n.data.videoProfileId) : video
        const caps = videoNodeCapabilities(n.data, profile)
        if (!profile || !caps.durationControl || videoNodeDuration(duration, caps) !== duration) throw Error(label(n) + ' 不支持该时长')
        if (shot) shot.duration = duration
        else n.data.duration = duration
      }
      const settings = videoSettings(n)
      report(n, [settings?.profileName, n.data.videoModel, (shot?.duration ?? n.data.duration) + ' 秒'].filter(Boolean).join(' · '))
    }
    if (rebuild) g = rebuildCanvasGraph(draft, true)
  } else if (operation === 'prepareVideos') {
    const seconds = args.duration
    if (typeof seconds !== 'number' || !Number.isInteger(seconds)) throw Error('请指定整数秒时长')
    const sources = targets().sort((a, b) => absoluteCanvasPosition(g.nodes, a).x - absoluteCanvasPosition(g.nodes, b).x)
    const assigned = new Set<string>()
    let x = absoluteCanvasPosition(g.nodes, sources[0]).x
    const y = Math.max(...sources.map(n => absoluteCanvasPosition(g.nodes, n).y + nodeSize(n).height)) + 65
    for (const s of sources) {
      if (!canvasNodeProducesImage(s)) throw Error(label(s) + ' 无图片输出')
      const downstream = g.nodes.filter(n => n.type === 'videoGen' && (g.edges.some(e => e.source === s.id && e.target === n.id) || n.data.referenceSourceNodeIds?.includes(s.id)))
      if (downstream.length > 1) throw Error(label(s) + ' 已有多个下游视频，请指定目标')
      const location = args.arrange === false ? nextFreeformPosition(g.nodes, { source: s }) : { x, y }
      const target = downstream[0] || makeNode(draft, 'videoGen', location, label(s) + ' · 视频')
      if (assigned.has(target.id)) throw Error('选中的图片共用一个下游视频，请指定目标')
      assigned.add(target.id)
      if (target.status === 'running' || target.status === 'pending' || target.data.videoTaskId) throw Error(label(target) + ' 正在生成')
      const caps = videoNodeCapabilities(target.data, getVideoConfig(target.data.videoProfileId))
      if (!caps.durationControl || videoNodeDuration(seconds, caps) !== seconds) throw Error(label(target) + ' 无法使用指定时长')
      const mode = videoNodeMode(target.data, caps)
      if (mode === 'text') {
        const preferred = caps.modes.find(m => m === 'reference' || m === 'image' || m === 'omni')
        if (!preferred) throw Error(label(target) + ' 的视频模型不支持图片输入')
        target.data.videoGenerationMode = preferred
      }
      if (args.arrange !== false) {
        const parent = g.nodes.find(n => n.id === target.parentGroupId)
        const origin = parent ? absoluteCanvasPosition(g.nodes, parent) : { x: 0, y: 0 }
        target.position = { x: x - origin.x, y: y - origin.y }
        x += nodeSize(target).width + 80
      }
      target.data.duration = seconds
      connectCanvasPorts(draft, s, target, 'out', 'in')
      const asset = canvasNodeOutputAssetId(draft, s)
      const referenceIds = resolvedCanvasReferenceAssetIds(draft, target)
      const activeMode = videoNodeMode(target.data, caps)
      if (caps.modes.length && !caps.modes.includes(activeMode)) throw Error(label(target) + ' 不支持当前参考模式')
      if (referenceIds.length > caps.maxImages) throw Error(label(target) + ' 的模型参考槽位已满')
      if (asset && ['image', 'first-last', 'audio-sync'].includes(activeMode)) {
        if (target.data.firstFrameAssetId && target.data.firstFrameAssetId !== asset) throw Error(label(target) + ' 已绑定其他首帧')
        target.data.firstFrameAssetId = asset
      }
      if (asset && !videoNodeReferenceIds(target.data, caps, referenceIds, []).images.includes(asset)) throw Error('图片未进入视频输入槽位')
      report(target, label(s) + ' → ' + label(target) + ' · ' + seconds + ' 秒 · ' + (asset ? '已绑定图片' : '已连接，等待上游图片') + ' · 本次未提交生成')
    }
    fitCustomGroupBounds(g, [...assigned])
    view = 'fit'; viewIds = [...sources.map(n => n.id), ...assigned]
  } else if (operation === 'addNode') {
    const type = addTypes.find(t => t === args.type)
    if (!type) throw Error('不支持该新建节点类型')
    report(makeNode(draft, type, args.position ? point(args.position) : nextFreeformPosition(g.nodes, {}), args.label ? string(args.label) : undefined), '已创建')
  } else if (operation === 'connectNodes') {
    for (const item of entries(args.connections, 'connections').map(object)) {
      const s = node(g, item.source), t = node(g, item.target)
      connectCanvasPorts(draft, s, t, string(item.sourceHandle), string(item.targetHandle))
      report(t, label(s) + ' → ' + label(t))
    }
  } else if (operation === 'moveNodes' || operation === 'renameNodes') {
    const move = operation === 'moveNodes'
    for (const item of entries(move ? args.moves : args.renames, '节点列表').map(object)) {
      const n = node(g, item.nodeId)
      if (move) {
        const pos = point(item), parent = g.nodes.find(parent => parent.id === n.parentGroupId)
        const base = parent ? absoluteCanvasPosition(g.nodes, parent) : { x: 0, y: 0 }
        n.position = { x: pos.x - base.x, y: pos.y - base.y }
      } else n.data.label = string(item.label)
      report(n, move ? '已移动' : '已改名')
    }
    if (move) fitCustomGroupBounds(g, receipts.map(r => r.nodeId))
  } else if (operation === 'deleteEdges') {
    for (const id of ids(args.edgeIds)) {
      const e = g.edges.find(e => e.id === id)
      if (!e) throw Error('连线已不存在：' + id)
      const t = node(g, e.target)
      g.edges = g.edges.filter(edge => edge.id !== id)
      if (!g.edges.some(other => other.source === e.source && other.target === e.target)) {
        t.data.referenceSourceNodeIds = t.data.referenceSourceNodeIds?.filter(source => source !== e.source)
        t.data.referenceImageOrder = t.data.referenceImageOrder?.filter(key => key !== 'node:' + e.source)
        t.data.videoReferenceOrder = t.data.videoReferenceOrder?.filter(key => key !== 'node:' + e.source)
      }
      report(t, '已断开 ' + e.source)
    }
  } else if (operation === 'deleteNodes') {
    const selected = targets()
    const nodes = selectionMembers(g, selected.map(n => n.id))
    const subjectIds = new Set(nodes.filter(n => n.type === 'subject' || n.type === 'subjectProps').map(n => n.data.subjectId))
    const propIds = new Set(nodes.filter(n => n.type === 'prop').map(n => n.data.propId))
    const sceneIds = new Set(nodes.filter(n => n.type === 'scene' || n.type === 'sceneProps').map(n => n.data.sceneId))
    const shotIds = new Set(nodes.filter(n => ['shotImage', 'shotBoard', 'shotFrames', 'shotVideo', 'audio'].includes(n.type)).map(n => n.data.shotId))
    const affected = g.nodes.filter(n => nodes.some(target => target.id === n.id) ||
      (n.data.subjectId && subjectIds.has(n.data.subjectId)) || (n.data.propId && propIds.has(n.data.propId)) ||
      (n.data.sceneId && sceneIds.has(n.data.sceneId)) || (n.data.shotId && shotIds.has(n.data.shotId)))
    for (const n of affected) {
      if (['script', 'export', 'final'].includes(n.type) || (n.type === 'groupFrame' && !customGroup(n)))
        throw Error('剧本、固定流程分组和导出节点不能通过此操作删除：' + n.id)
      if (isNodeRunning(n.id) || n.status === 'running' || n.status === 'pending') throw Error('请等待节点生成完成后再删除：' + n.id)
    }
    for (const n of selected) report(n, '已移除节点及对应流程数据')
    if (subjectIds.size || propIds.size || sceneIds.size || shotIds.size) {
      entities = {
        subjects: (p.subjects || []).filter(s => !subjectIds.has(s.id)),
        props: (p.props || []).filter(prop => !propIds.has(prop.id)),
        scenes: (p.scenes || []).filter(scene => !sceneIds.has(scene.id))
      }
      shots = p.shots.filter(shot => !shotIds.has(shot.id)).map((shot, index) => ({
        ...shot, index,
        subjectIds: (shot.subjectIds || []).filter(id => !subjectIds.has(id)),
        sceneId: sceneIds.has(shot.sceneId) ? undefined : shot.sceneId
      }))
    }
    // Remove the related views and reference bindings together. Rebuilding later cannot resurrect deleted entities.
    g = deleteNodes(g, affected.map(n => n.id))
    const removed = new Set(affected.map(n => n.id))
    for (const n of g.nodes) {
      n.data.referenceImageOrder = n.data.referenceImageOrder?.filter(key => !key.startsWith('node:') || !removed.has(key.slice(5)))
      n.data.videoReferenceOrder = n.data.videoReferenceOrder?.filter(key => !key.startsWith('node:') || !removed.has(key.slice(5)))
    }
  } else if (operation === 'arrangeCanvas') {
    const selected = args.all === true ? [] : targets().map(n => n.id)
    if (!selected.length || selectionRoots(g, selected).length > 1) g = arrangeNodes(g, selected, {})
    else if (selected.length === 1 && node(g, selected[0]).data.kind === 'custom') g = arrangeNodes(g, selected, {})
    for (const id of selected) report(node(g, id), '已整理')
    view = 'fit'; viewIds = selected
  } else if (operation === 'selectNodes' || operation === 'fitCanvas') {
    view = operation === 'selectNodes' ? 'select' : 'fit'
    const nodes = Array.isArray(args.nodeIds) && !args.nodeIds.length ? [] : targets()
    viewIds = nodes.map(n => n.id)
    for (const n of nodes) report(n, view === 'select' ? '已选中' : '已定位')
  } else throw Error('未知画布操作')
  return { graph: g, shots, entities, receipts, view, viewIds }
}
