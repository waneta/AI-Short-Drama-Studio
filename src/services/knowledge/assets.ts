import type { Asset, Project, Shot } from '@/types'
import { createCharacterLook } from '@/services/canvas/characterLooks'
import { ensurePlayableBlob, probeMedia } from '@/services/ffmpeg/probe'
import { loadAsset, loadAssetBlob, loadLibraryAssetBlob, saveLibraryAsset } from '@/services/storage'
import { boundSubjectIds } from '@/utils/consistency'
import { knowledgeRPC } from './api'
import { imageVectors } from './imageVectors'
import { nodeCursor } from './context'
import { releaseProblem } from './design'
import { resolveState } from './state'
import type { SeriesAsset, SeriesPart, SeriesPartRole, Work } from './types'

export const roles: Record<SeriesPartRole, string> = {
  costume:'服装细节', accessory:'配饰细节', main: '主素材', portrait: '头像', body: '全身图', expression: '表情图', turnaround: '转身图'
}
export const assetLabel = (item: SeriesAsset) => item.name + ' · V' + item.version
const uid = () => crypto.randomUUID()

// Layout, brightness and colour. Independent of any model or network service.
export async function raster(blob: Blob, embedding = false) {
  const bitmap = await createImageBitmap(blob)
  try {
    const scale = Math.min(1, 448 / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = embedding ? Math.max(1, Math.round(bitmap.width * scale)) : 8
    canvas.height = embedding ? Math.max(1, Math.round(bitmap.height * scale)) : 8
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw Error('图片预览不可用')
    ctx.fillStyle = '#808080'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    const signature: number[] = []
    if (!embedding) {
      for (let i = 0; i < pixels.length; i += 4) signature.push(pixels[i], pixels[i+1], pixels[i+2])
    }
    return { signature, image: embedding ? canvas.toDataURL('image/jpeg', 0.82) : '' }
  } finally { bitmap.close() }
}

export function visualScore(a: number[], b: number[]) {
  if (!a.length || a.length !== b.length) return -1
  const d = a.reduce((sum, v, i) => sum + (v - b[i]) ** 2, 0)
  return 1 - Math.sqrt(d / a.length) / 255
}

export function cosine(a: number[], b: number[]) {
  if (!a.length || a.length !== b.length) throw Error('模型向量维度不一致，无法比较')
  let aa = 0, ab = 0, bb = 0
  for (let i = 0; i < a.length; i++) { aa += a[i] ** 2; ab += a[i]*b[i]; bb += b[i] ** 2 }
  if (!aa || !bb) throw Error('多模态模型返回空向量')
  return ab / Math.sqrt(aa * bb)
}

export type PartInput = { role: SeriesPartRole; file?: File; sourceId?: string }
export type PublishInput = {
  name: string
  entityId: string
  description: string
  projectId?: string
  parentId?: string
  revision: boolean
  sources: PartInput[]
}

export async function partBlob(work: Work, part: SeriesPart) {
  const meta = await loadAsset(part.libraryId)
  if (!meta?.library || meta.seriesArchive !== work.id) throw Error('该定稿不属于当前作品，或已丢失')
  const blob = await loadLibraryAssetBlob(part.libraryId)
  if (!blob?.size) throw Error('找不到定稿原件，请核对工作区备份')
  return blob
}

async function archive(work: Work, part: PartInput, projectId?: string): Promise<SeriesPart> {
  const source = part.sourceId ? await loadAsset(part.sourceId) : undefined
  if (part.sourceId && (!source || !projectId || !work.episodes.some(e => e.projectId === projectId))) {
    throw Error('当前素材不属于选定分集')
  }
  // An edited look group can retain some of its immutable, previously published sheets.
  if (source?.library) {
    const sheet = work.assets.flatMap(a => a.parts).find(p => p.libraryId === source.id)
    if (!sheet || sheet.kind !== 'image') throw Error('只能沿用当前作品中的定稿图片')
    await partBlob(work, sheet)
    return { ...sheet, role: part.role }
  }
  if (source && source.projectId !== projectId) throw Error('当前素材不属于选定分集')
  const blob = part.file || (source && await loadAssetBlob(source.id))
  if (!blob?.size) throw Error('未找到原始素材')
  const kind = source?.kind ?? (blob.type.startsWith('audio/') ? 'audio' : blob.type.startsWith('video/') ? 'video' : 'image')
  if ((kind === 'image' && !/^image\/(png|webp|jpeg|gif)$/i.test(blob.type || source?.mimeType || '')) ||
      (kind !== 'image' && part.role !== 'main')) throw Error('造型图支持 PNG、JPG、WebP、GIF')
  const data = await ensurePlayableBlob(blob, kind, source?.mimeType)
  const info = await probeMedia(data)
  const signature = kind === 'image' ? (await raster(data)).signature : undefined
  const meta = {
    id: kind + '_kb_' + uid(), seriesArchive: work.id, mimeType: data.type,
    filename: part.file?.name || source?.filename || '定稿', size: data.size, createdAt: Date.now(),
    source: source?.source ?? 'uploaded', library: true, prompt: source?.prompt, generation: source?.generation
  } as const
  const stored: Asset = kind === 'image' ? {
    ...meta, kind, width: info.width, height: info.height
  } : kind === 'audio' ? {
    ...meta, kind, duration: info.duration ?? 0
  } : {
    ...meta, kind, duration: info.duration ?? 0, width: info.width, height: info.height,
    fps: source?.kind === 'video' ? source.fps : 30, hasAudio: !!info.hasAudio
  }
  await saveLibraryAsset(stored, data)
  return { libraryId: stored.id, sourceAssetId: source?.id, filename: stored.filename, role: part.role, kind, signature }
}

/** A release is immutable. Deriving keeps unchanged sheets, replacing only the selected roles. */
export async function publishAsset(work: Work, input: PublishInput): Promise<SeriesAsset> {
  const parent = work.assets.find(a => a.id === input.parentId)
  if ((input.parentId || input.revision) && !parent) throw Error('没有找到父版本')
  if (!input.name.trim() || !input.sources.length) throw Error('请填写名称并选择素材')
  if (input.entityId && !work.entities.some(e => e.id === input.entityId)) throw Error('关联档案已失效')
  if (input.revision && parent?.entityId !== input.entityId) throw Error('修订不能更换关联对象，请派生新资产')
  const familyId = input.revision && parent ? parent.familyId : uid()
  const version = Math.max(0, ...work.assets.filter(a => a.familyId === familyId).map(a => a.version)) + 1
  const newRoles = new Set(input.sources.map(s => s.role))
  if (newRoles.size !== input.sources.length) throw Error('同一套造型中不能重复选择图片用途')
  if (newRoles.has('main') && newRoles.size > 1) throw Error('主素材需要单独发布')
  const parts = parent?.parts.filter(p => !newRoles.has('main') && p.role !== 'main' && !newRoles.has(p.role)) ?? []
  for (const p of parts) await partBlob(work, p)
  for (const s of input.sources) parts.push(await archive(work, s, input.projectId))
  const primary = parts.find(p => p.role === 'turnaround') || parts.find(p => p.role === 'body') || parts[0]
  return {
    id: uid(), familyId, version, name: input.name.trim(), entityId: input.entityId,
    description: input.description.trim(), createdAt: Date.now(), parts, libraryId: primary.libraryId,
    parentId: parent?.id, sourceProjectId: input.sources.some(s => s.sourceId) ? input.projectId : undefined
  }
}

export interface Selection {
  mode: 'look' | 'scene' | 'extra' | 'canvas' | 'group' | 'template' | 'voice'
  targetId: string
  shots: string[]
  libraryId: string
}

const consumers = ['shotBoard','shotFrames','shotImage','shotVideo']
export function scenesPin(project: Project, shot: Shot) {
  return consumers.map(c => project.resourcePins?.[c + ':' + shot.id]?.['scene:' + shot.sceneId + '#output'])
    .filter(pin => !!pin)
}

export function eligibleShots(project: Project, mode: Selection['mode'], targetId: string, work: Work, release: SeriesAsset) {
  const episode = work.episodes.find(e => e.projectId === project.id)
  if (!episode) return []
  const bindings = work.bindings[project.id] || {}
  const hidden = new Set<string>()
  if (release.entityId) {
    if(releaseProblem(work,release,episode)) for(const shot of project.shots)hidden.add(shot.id)
    // Every consumer of a shot shares its references. A single flashback or stale
    // override rules the whole shot out of a batch change until it is reviewed.
    for (const n of project.canvas?.nodes || []) {
      const id = n.data.shotId, binding = bindings[n.id]
      if (!id || !binding) continue
      const state = resolveState(work, nodeCursor(episode,binding), binding.viewerId)
      if (releaseProblem(work,release,nodeCursor(episode,binding),binding.viewerId) || (binding.shotId && binding.shotId !== id) || !state.entities.some(e => e.id === release.entityId)) hidden.add(id)
    }
  }
  return project.shots.flatMap(shot => {
    if (mode === 'look' && !boundSubjectIds(shot, project.subjects || []).includes(targetId)) return []
    if (mode === 'scene' && (!targetId || shot.sceneId !== targetId)) return []
    const busy = shot.videoTaskId || project.canvas?.nodes.some(n =>
      n.data.shotId === shot.id && (n.status === 'running' || n.status === 'pending'))
    const pinned = mode === 'look' ? shot.subjectLooks?.[targetId]?.label :
      mode === 'scene' ? scenesPin(project,shot)[0]?.sourceLabel || (scenesPin(project,shot).length ? '已有固定场景' : '') : ''
    const produced = !!(shot.imageAssetId || shot.boardAssetId || shot.videoAssetId || shot.firstFrameAssetId || shot.lastFrameAssetId)
    return [{ shot, busy: !!busy, pinned, produced, hidden: hidden.has(shot.id) }]
  })
}

export function applySeriesAsset(project: Project, work: Work, versionId: string, pick: Selection) {
  const release = work.assets.find(a => a.id === versionId)
  const part = release?.parts.find(p => p.libraryId === pick.libraryId)
  const episode = work.episodes.find(e => e.projectId === project.id)
  if (!release || !part || !episode) throw Error('请选择当前作品已关联的分集与版本')
  if (pick.mode !== 'template' && release.entityId && !resolveState(work,episode).entities.some(e=>e.id===release.entityId)) {
    throw Error('定稿所属档案在本集不可见，请检查剧情位置')
  }
  if(pick.mode!=='template'){
    const conflict=releaseProblem(work,release,episode)
    if(conflict)throw Error(conflict)
  }
  const label = pick.mode === 'template' ? '新造型' : assetLabel(release)
  const id = part.libraryId
  const subject = project.subjects?.find(s => s.id === pick.targetId)
  if (pick.mode === 'voice') {
    if (!subject || part.kind !== 'audio') throw Error('请选择声音定稿和目标角色')
    subject.voiceRefAssetId = id
    subject.clonedVoiceId = undefined
    subject.clonedVoiceModel = undefined
    return
  }
  if (pick.mode === 'canvas') {
    const nodes = project.canvas?.nodes ?? []
    if (!project.canvas || part.kind === 'audio') throw Error('需要已初始化的画布和图片或视频')
    nodes.push({
      id: uid(), type: part.kind === 'video' ? 'videoGen' : 'imageGen',
      position: { x: 24, y: Math.max(0,...nodes.map(n => n.position.y + (n.data.height || 420))) + 60 },
      data: { label, outputAssetId: id }, status: 'success'
    })
    return
  }
  if (part.kind !== 'image') throw Error('该操作需要图片')
  if (pick.mode === 'group' || pick.mode === 'template') {
    if (!subject) throw Error('请选择本集角色')
    const { graph, group } = createCharacterLook(project, subject, label, undefined, release.parts.some(x=>x.role==='costume'||x.role==='accessory'))
    if (pick.mode === 'group') {
      for (const n of graph.nodes.filter(n => n.parentGroupId === group.id)) {
        const sheet = release.parts.find(p => p.role === n.data.lookRole) ||
          (n.data.lookRole === 'body' && part.role === 'main' ? part : undefined)
        if (sheet) {
          n.data.outputAssetId = sheet.libraryId
          n.status = 'success'
        }
      }
    }
    project.canvas = graph
    return
  }
  const matches = eligibleShots(project, pick.mode, pick.targetId, work, release).filter(row => pick.shots.includes(row.shot.id))
  if (matches.some(row => row.hidden)) throw Error('定稿所属档案在部分镜头不可见，请核对剧情位置')
  if (!matches.length || matches.length !== pick.shots.length || matches.some(row => row.busy)) {
    throw Error('所选镜头已变化或正在生成，请重新预览')
  }
  if (pick.mode === 'look' && !subject) throw Error('请指定本集角色')
  if (pick.mode === 'scene' && !project.scenes?.some(s => s.id === pick.targetId)) throw Error('请指定本集场景')
  for (const {shot} of matches) {
    if (pick.mode === 'look') {
      shot.subjectLooks = { ...shot.subjectLooks, [pick.targetId]: { groupId: 'series:' + release.id, label, assetId: id } }
    } else if (pick.mode === 'scene') {
      const pins = project.resourcePins ||= {}
      for (const c of consumers) {
        const scope = pins[c + ':' + shot.id] ||= {}
        scope['scene:' + pick.targetId + '#output'] = { assetId: id, sourceLabel: label }
      }
    } else {
      shot.referenceAssetIds = [...new Set([...(shot.referenceAssetIds || []), id])]
    }
    shot.omittedRefAssetIds = shot.omittedRefAssetIds?.filter(asset => asset !== id)
  }
}

/** Reverse references are calculated from real bindings. Detached or deleted shots disappear. */
export function assetUsage(project: Project, release: SeriesAsset): string[] {
  const ids = new Set(release.parts.map(p => p.libraryId))
  const has = (id: string | undefined) => !!id && ids.has(id)
  const rows: string[] = []
  for (const shot of project.shots) {
    const look = Object.values(shot.subjectLooks || {}).some(x =>
      x.groupId.startsWith('series:') ? x.groupId === 'series:' + release.id : has(x.assetId))
    if (look || shot.referenceAssetIds?.some(has) || scenesPin(project,shot).some(p => has(p?.assetId))) {
      rows.push('第' + (shot.index + 1) + '镜')
    }
  }
  for (const n of project.canvas?.nodes || []) {
    if (has(n.data.outputAssetId) || n.data.referenceAssetIds?.some(has) || n.data.referenceAudioAssetIds?.some(has)) {
      rows.push(n.data.label || n.type)
    }
  }
  for (const sub of project.subjects || []) if (has(sub.voiceRefAssetId)) rows.push(sub.name + '音色')
  for (const [key,history] of Object.entries(project.resourceHistories || {})) {
    if (history.versions.some(v => !v.cleanedAssetIds?.length && v.input?.references.some(r => has(r.assetId)))) {
      rows.push('历史输入 ' + key)
    }
  }
  return [...new Set(rows)]
}

export const imageModel = async () => (await knowledgeRPC<{model:string}>({op:'images', status:true})).model

async function embed(model: string, input: Blob | string) {
  const response = await knowledgeRPC<{model:string; vector:number[]}>({
    op:'images', ...(typeof input === 'string' ? {text:input} : {image:(await raster(input,true)).image})
  })
  if (response.model !== model || !response.vector) throw Error('模型配置已更改，请重新打开作品')
  return response.vector
}

export async function similarImages(
  work: Work, query: Blob | string, model: string,
  progress: (text:string) => void, stopped: () => boolean
) {
  const semantic = !!model
  if (!semantic && typeof query === 'string') throw Error('请选一张图片进行构图检索')
  const vector = semantic ? await embed(model,query) : (await raster(query as Blob)).signature
  const scored: {release:SeriesAsset; part:SeriesPart; score:number}[] = []
  const entries = work.assets.flatMap(a => a.parts.filter(p => p.kind === 'image').map(part => ({release:a,part})))
  const index=semantic ? await imageVectors(work.id,model,vector.length) : undefined
  try {
    for (const [i,entry] of entries.entries()) {
      if (stopped()) throw Error('检索已取消')
      const {part}=entry
      let feature=semantic ? await index?.get(part.libraryId) : part.signature
      if(!feature) {
        progress('分析图片 ' + (i+1) + ' / ' + entries.length)
        const blob=await partBlob(work,part)
        if(stopped())throw Error('检索已取消')
        feature=semantic ? await embed(model,blob) : (await raster(blob)).signature
        if(semantic)await index?.put(part.libraryId,feature)
      }
      scored.push({ ...entry, score: semantic ? cosine(vector,feature) : visualScore(vector,feature) })
    }
  } finally {index?.close()}
  return scored.sort((a,b)=>b.score-a.score)
}
