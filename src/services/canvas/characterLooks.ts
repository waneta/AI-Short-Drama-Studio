import type { AspectRatio, CanvasNode, Project, Subject } from '@/types'
import { rebuildCanvasGraph } from './layout'

type Role = NonNullable<CanvasNode['data']['lookRole']>
const sheets: { role: Role; label: string; ratio: AspectRatio; refs: Role[]; prompt: string }[] = [
  { role: 'portrait', label: '头像', ratio: '1:1', refs: [], prompt: '正面头肩定妆照，自然表情，清楚呈现五官和发型。' },
  { role: 'body', label: '全身图', ratio: '2:3', refs: ['portrait'], prompt: '沿用 @1 的脸和发型，绘制从头到鞋完整入画的正面全身定妆照。' },
  { role: 'expression', label: '表情图', ratio: '1:1', refs: ['portrait', 'body'], prompt: '五官与发型参考 @1，服装参考 @2。生成同一角色的九宫格表情图，保持相同角度，分别表现平静、欣喜、微笑、愤怒、惊讶、疑惑、悲伤、紧张和坚定。' },
  { role: 'turnaround', label: '转身图', ratio: '16:9', refs: ['portrait', 'body'], prompt: '五官与发型参考 @1，服装、鞋子与体态参考 @2。白底角色四视图，同一人物的正面、侧面、背面和四分之三侧面全身等高排列，无文字。' }
]

export function createCharacterLook(project: Project, subject: Subject, name: string, portraitId?: string, detailed=false) {
  const selected= detailed ? sheets.concat([
    {role:'costume', label:'服装细节',ratio:'2:3',refs:['body'],prompt:'依据 @1 的服装，展示衣领、袖口、布料与层次，保持纹样与色彩。'},
    {role:'accessory',label:'配饰细节',ratio:'1:1',refs:['portrait','body'],prompt:'依据 @1 与 @2 的定妆，展示关键配饰的材质、扣合方式与佩戴位置。'}
  ]) : sheets
  const label = [subject.name, name.trim()].join(' · ')
  if (!name.trim()) throw new Error('请输入造型名称')
  const graph = project.canvas ?? rebuildCanvasGraph(project)
  const roots = graph.nodes.filter(node => !node.parentGroupId)
  const origin = roots.find(node => node.id === 'group-subjects')
  const group: CanvasNode = {
    id: crypto.randomUUID(), type: 'groupFrame',
    position: { x: origin?.position.x ?? 24, y: Math.max(0, ...roots.map(n => n.position.y + (n.data.height || 400))) + 72 },
    data: { kind: 'custom', lookSubjectId: subject.id, label, width: detailed ? 1160 : 870, height: 925 }
  }
  const ids = new Map(selected.map(sheet => [sheet.role, crypto.randomUUID()]))
  const source = graph.nodes.find(n => n.type === 'subject' && n.data.subjectId === subject.id)
  const children: CanvasNode[] = selected.map((sheet, i) => ({
    id: ids.get(sheet.role)!, type: 'imageGen', parentGroupId: group.id, status: 'idle',
    position: sheet.role === 'turnaround' ? { x: detailed ? 28 : 147, y: 500 } : i>3 ? {x: i===4 ? 892 : 626, y:i===4 ? 58 : 500} : { x: 28 + i * 288, y: 58 },
    data: {
      label: label + ' · ' + sheet.label, lookRole: sheet.role, aspectRatio: sheet.ratio,
      ...(sheet.role === 'turnaround' ? { width: 576 } : {}),
      imageProfileId: source?.data.imageProfileId, imageModel: source?.data.imageModel,
      prompt: [subject.name, subject.description, '本套造型：' + name.trim(), sheet.prompt].filter(Boolean).join('\n'),
      referenceSourceNodeIds: sheet.refs.map(role => ids.get(role)!),
      ...(sheet.role === 'portrait' ? {
        outputAssetId: portraitId,
        referenceAssetIds: subject.designSheetAssetId ? [subject.designSheetAssetId] : [...(subject.referenceAssetIds || [])]
      } : {})
    }
  }))
  const edges = children.flatMap(n => n.data.referenceSourceNodeIds!.map(source => ({
    id: 'e-' + source + '-' + n.id, source, target: n.id, sourceHandle: 'out', targetHandle: 'in'
  })))
  return { group, graph: {
    ...graph, nodes: [...graph.nodes, group, ...children], edges: [...graph.edges, ...edges],
    groups: [...graph.groups, { id: group.id, label, nodeIds: children.map(n => n.id) }]
  } }
}

export function lookChoices(project: Project, subjectId: string) {
  const nodes = project.canvas?.nodes ?? []
  return nodes.filter(n => n.type === 'groupFrame' && n.data.lookSubjectId === subjectId).map(group => {
    const children = nodes.filter(n => n.parentGroupId === group.id && n.type === 'imageGen')
    const output = (role: Role) => children.find(n => n.data.lookRole === role)?.data.outputAssetId
    return { groupId: group.id, label: group.data.label || '角色造型', assetId: output('turnaround') || output('body') }
  })
}
