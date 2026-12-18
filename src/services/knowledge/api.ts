import { rememberWork, rememberWorks } from './membership'
import { desktop, isDesktop } from '@/services/desktop'
import type { Work, WorkSummary, SourceInfo, Chunk, Hit, TrashEntry, RecycleKind } from './types'

export type SearchOptions = {
  chapter: number
  paragraph?: number
  fromChapter?: number
  fromParagraph?: number
  limit?: number
  mode?: 'text' | 'hybrid' | 'rerank'
  version?: number
}

export async function knowledgeRPC<T>(input: Record<string, unknown>): Promise<T> {
  // IPC, unlike HTTP, cannot structured-clone reactive Vue proxy objects.
  if (typeof window !== 'undefined' && isDesktop()) {
    return await desktop().knowledge(JSON.parse(JSON.stringify(input))) as T
  }
  const response = await fetch('/__juliu-workspace/knowledge', {
    method: 'POST',
    headers: { 'X-Juliu-Workspace': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(input)
  })
  const result = await response.json().catch(() => { throw Error('未连接到本机知识库服务，请检查 Mesa 工作区和任务执行器版本') })
  if (!response.ok) throw Error(result.error || '知识库请求失败')
  return result
}

export const listWorks = () => knowledgeRPC<WorkSummary[]>({op: 'list'}).then(rememberWorks)
export const getPersonalLab = () => knowledgeRPC<Work>({op:'personalLab'})
export const createWork = (title: string) => knowledgeRPC<Work>({op: 'create', title})
export const getWork = (id: string) => knowledgeRPC<Work>({op: 'get', id}).then(rememberWork)
export const saveWork = (work: Work, expectedVersion?:number) => knowledgeRPC<Work>({op: 'save', work, expectedVersion}).then(rememberWork)
export const importBook = (workId: string, name: string, text: string, expectedVersion?:number) =>
  knowledgeRPC<SourceInfo>({op: 'import', workId, name, text, expectedVersion})
export const sourceInfo = (workId: string, version?: number) =>
  knowledgeRPC<SourceInfo | null>({op: 'info', workId, version})
export const readChapter = (workId: string, chapter: number, version?: number) =>
  knowledgeRPC<Chunk[]>({op: 'chapter', workId, chapter, version})
export const searchBook = (workId: string, query: string, options: SearchOptions) =>
  knowledgeRPC<Hit[]>({op: 'search', workId, query, options})
export const vectorInfo = () => knowledgeRPC<{embedding: string; reranker: string}>({op: 'models'})
export const indexBatch = (workId: string, version: number) =>
  knowledgeRPC<{indexed: number; total: number}>({op: 'index', workId, version})

export async function decodeNovel(file: File): Promise<string> {
  if (file.size > 128 * 1024 * 1024) throw Error('原文文件超过 128 MiB，请分卷整理')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8'
  try {
    return new TextDecoder(encoding, {fatal: true}).decode(bytes)
  } catch {
    if (encoding === 'utf-8') {
      try { return new TextDecoder('gb18030', {fatal: true}).decode(bytes) } catch { /* below */ }
    }
    throw Error('无法识别小说文件编码，请转为 UTF-8 文本后重试')
  }
}

export const originalText = (workId: string, version?: number) =>
  knowledgeRPC<string>({op: "original", workId, version})

// Older workspace processes may still be serving open tabs while an update waits.
async function recycleRPC<T>(input: Record<string, unknown>): Promise<T> {
  try {
    return await knowledgeRPC<T>(input)
  } catch (e) {
    if (e instanceof Error && /未知知识库操作|项目或素材标识无效|原著版本不存在/.test(e.message)) {
      throw Error('本机知识库服务需要更新。请先保存编辑内容，再点「保存并更新」或重新启动工作台。')
    }
    throw e
  }
}

async function withWorkLock<T>(id: string, run: () => Promise<T>): Promise<T> {
  if (typeof navigator === 'undefined' || !navigator.locks) return run()
  return navigator.locks.request('mesa-kb:' + id, {ifAvailable: true}, lock => {
    if (!lock) throw Error('这部作品正在处理，请先暂停分析或搜索准备。')
    return run()
  })
}

export const listTrash = () => recycleRPC<TrashEntry[]>({op: 'trashList'})
export const recycleWork = (work: Work, expectedVersion: number, kind: RecycleKind, confirmation: string) =>
  withWorkLock(work.id, () => recycleRPC<TrashEntry>({
    op: 'recycle', workId: work.id, revision: work.revision, expectedVersion, kind, confirmation
  }))
export const restoreTrash = (entry: TrashEntry) =>
  withWorkLock(entry.workId, () => recycleRPC<Work>({op: 'restore', trashId: entry.id}).then(rememberWork))
export const purgeTrash = (entry: TrashEntry, confirmation: string) =>
  recycleRPC<boolean>({op: 'purge', trashId: entry.id, confirmation})
