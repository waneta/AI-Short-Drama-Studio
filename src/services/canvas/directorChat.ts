import { callLLM, type LLMContentPart, type LLMMessage } from '@/services/ai/client'
import { blobToDataUrl } from '@/services/ai/video'
import { parseJsonRobust } from '@/utils/jsonRepair'
import {
  models,
  newObject,
  type ModelKind,
  type PrevisStage,
  type StageObject,
  type Vector
} from '@/types/previs'
import type { DirectorMessage, ObjectEdit } from '@/types/directorChat'

const instruction = `你是本 3D 导演台的布景助手。结合当前白模、机位、关联场景或分镜回答。参考图片里的布局、画笔和用户说明。坐标 Y 是高度，物件 position 为底部中心，yaw 单位为度。只能调整场景物件；机位、光照等可以给出手动操作建议。回答问题时 changes 留空。需要搭景或修改时给出待用户确认的方案，用易读的中文说明每处改变，不能声称已执行。返回 JSON {"reply":"中文回答","changes":[]}。每个 change 包含 action（add/update/remove）。add 必须有 kind，可选 name, position:[x,y,z], size:[宽,高,深], yaw, color:#RRGGBB；update 用已有物件 id 及需修改的属性；remove 只需 id。同一物件只能出现一次。可用 kind：${JSON.stringify(models)}。`
const invalid = () => new Error('方案中有无法识别的物件或参数，请重新生成。')
function vector(value: unknown, size: boolean): Vector {
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    !value.every((v) => Number.isFinite(v) && Math.abs(v) <= 10000 && (!size || v >= 0.02))
  )
    throw invalid()
  return [value[0], value[1], value[2]]
}
function parseEdits(changes: unknown, objects: StageObject[]): ObjectEdit[] {
  if (!Array.isArray(changes) || changes.length > 80) throw invalid()
  const used = new Set<string>()
  return changes
    .map((change) => {
      if (!change || typeof change !== 'object') throw invalid()
      let before: StageObject | null = null,
        after: StageObject
      if (change.action === 'add') {
        if (typeof change.kind !== 'string' || !Object.hasOwn(models, change.kind)) throw invalid()
        const kind = change.kind as ModelKind
        after = newObject(kind, models[kind])
      } else {
        const old = objects.find((item) => item.id === change.id)
        if (!old || used.has(old.id)) throw invalid()
        used.add(old.id)
        before = old
        if (change.action === 'remove') return { before, after: null }
        if (change.action !== 'update') throw invalid()
        after = { ...old }
      }
      if ('name' in change) {
        if (typeof change.name !== 'string' || !change.name.trim()) throw invalid()
        after.name = change.name.trim().slice(0, 120)
      }
      if ('position' in change) after.position = vector(change.position, false)
      if ('size' in change) after.size = vector(change.size, true)
      if ('yaw' in change) {
        if (!Number.isFinite(change.yaw)) throw invalid()
        after.yaw = change.yaw % 360
      }
      if ('color' in change) {
        if (typeof change.color !== 'string' || !/^#[a-f\d]{6}$/i.test(change.color)) throw invalid()
        after.color = change.color
      }
      return { before, after }
    })
    .filter(({ before, after }) => JSON.stringify(before) !== JSON.stringify(after))
}
export function applyDirectorEdits(stage: PrevisStage, edits: ObjectEdit[]) {
  const next: PrevisStage = JSON.parse(JSON.stringify(stage))
  for (const { before, after } of edits) {
    const index = next.objects.findIndex((o) => o.id === (before || after)!.id)
    if ((before && JSON.stringify(next.objects[index]) !== JSON.stringify(before)) || (!before && index >= 0))
      throw new Error('方案涉及的物件已经修改，请让导演助手按当前布景重新生成。')
    if (after && before) next.objects[index] = JSON.parse(JSON.stringify(after))
    else if (after) next.objects.push(JSON.parse(JSON.stringify(after)))
    else if (before) {
      next.objects.splice(index, 1)
      for (const camera of next.cameras) delete camera.poses[before.id]
    }
  }
  return next
}
export async function directorReply(
  stage: PrevisStage,
  context: object,
  history: DirectorMessage[],
  getBlob: (id: string) => Promise<Blob | undefined>,
  signal: AbortSignal
): Promise<DirectorMessage> {
  const recent = history.slice(-16)
  const lastImageTurn = [...recent].reverse().find((m) => m.images?.length)
  const messages: LLMMessage[] = [
    { role: 'system', content: instruction + '\n当前导演台数据：' + JSON.stringify({ ...context, stage }) }
  ]
  for (const m of recent) {
    const text = m.text + (m.edits?.length ? (m.applied ? '（已应用方案）' : '（待应用方案）') : '')
    const parts: LLMContentPart[] = [{ type: 'text', text }]
    if (m === lastImageTurn)
      for (const image of m.images || []) {
        const blob = await getBlob(image.id)
        if (!blob) throw new Error(`无法读取附件「${image.name}」，请重新上传。`)
        parts.push(
          { type: 'text', text: image.name },
          { type: 'image_url', image_url: { url: await blobToDataUrl(blob) } }
        )
      }
    messages.push({ role: m.role, content: parts.length === 1 ? text : parts })
  }
  const res = await callLLM({ messages, provider: lastImageTurn ? 'vision' : 'llm', jsonMode: true, signal })
  if (res.model === 'mock-llm')
    return {
      id: crypto.randomUUID(),
      role: 'assistant',
      text: '当前为模拟模式。示例方案会在场景中心放置一个平台；切换至真实模型后，可以根据你的文字和参考图布景。',
      edits: parseEdits([{ action: 'add', kind: 'platform', name: '示例平台' }], stage.objects)
    }
  const value = parseJsonRobust(res.content)
  if (!value || typeof value.reply !== 'string' || !value.reply.trim())
    throw new Error('模型没有返回可读的导演回复，请重试。')
  return {
    id: crypto.randomUUID(),
    role: 'assistant',
    text: value.reply,
    edits: parseEdits(value.changes ?? [], stage.objects)
  }
}
