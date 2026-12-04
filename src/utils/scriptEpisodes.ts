/**
 * 剧本 Markdown ⇄ 集数（章节）的结构化互转。
 *
 * 约定：
 * - `# 标题` 是整份剧本的名字（最多一个）
 * - `## 标题` 可标记一集；人物、道具、分场等剧本内部标题保留在正文
 * - 第一个 `##` 之前的内容算「前言」，保留但不属于任何一集
 */

import type { ScriptEpisode } from '@/types'

export interface ParsedScriptDoc {
  title: string
  preamble: string
  episodes: Array<{ title: string; content: string }>
}

export function normalizeScriptText(md: string): string {
  return (md || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim()
}

export function countWords(text: string): number {
  return (text || '').replace(/\s/g, '').length
}

const numberedEpisode = /^(?:第\s*[0-9０-９一二三四五六七八九十百千两]+\s*[集章回幕话]|(?:episode|chapter|ep\.?)\s*\d+)/i
const playSection = /^(?:(?:故事背景|故事引擎|故事梗概|人物(?:小传|设定)?|角色(?:小传|设定)?|道具(?:清单|设定)?|环境与场景|环境|场景|情绪线|时间线|画风|分场(?:剧本)?|完整剧本)(?:\s*[：:｜|]|$)|(?:场景|场次)\s*[0-9０-９一二三四五六七八九十百千两]+)/

/** 正文 → 结构（标题 / 前言 / 每一集的标题与正文） */
export function parseScriptDoc(md: string): ParsedScriptDoc {
  const lines = normalizeScriptText(md).split('\n')
  const headings = lines.flatMap(line => /^##\s+(.+?)\s*$/.exec(line)?.[1] ?? [])
  const hasNumberedEpisodes = headings.some(heading => numberedEpisode.test(heading))
  const isSinglePlay = !hasNumberedEpisodes && headings.some(heading => /^(?:场景|场次)\s*[0-9０-９一二三四五六七八九十百千两]+/.test(heading))
    && headings.some(heading => /^(?:人物|角色|故事背景)(?:$|小传|设定)/.test(heading))
  let title = ''
  const preambleLines: string[] = []
  const episodes: Array<{ title: string; content: string[] }> = []
  let current: { title: string; content: string[] } | null = null
  let sawTitle = false

  for (const line of lines) {
    const h1 = line.match(/^#\s+(.+?)\s*$/)
    if (h1 && !sawTitle) {
      title = h1[1].trim()
      sawTitle = true
      continue
    }
    const h2 = line.match(/^##\s+(.+?)\s*$/)
    if (h2 && !isSinglePlay && !(hasNumberedEpisodes && playSection.test(h2[1].trim()))) {
      if (current) episodes.push(current)
      current = { title: h2[1].trim(), content: [] }
      continue
    }
    if (current) current.content.push(line)
    else preambleLines.push(line)
  }
  if (current) episodes.push(current)

  const preamble = preambleLines.join('\n').trim()
  const cleaned = episodes.map((ep) => ({
    title: ep.title,
    content: ep.content.join('\n').trim()
  }))

  // 没有独立的集标题时，将整篇剧本作为第一集。
  if (!cleaned.length) {
    return {
      title,
      preamble: '',
      episodes: [{ title: '第 1 集', content: preamble }]
    }
  }
  return { title, preamble, episodes: cleaned }
}

export function serializeScriptDoc(parsed: ParsedScriptDoc): string {
  const chunks: string[] = []
  if (parsed.title.trim()) chunks.push(`# ${parsed.title.trim()}\n`)
  if (parsed.preamble.trim()) chunks.push(`${parsed.preamble.trim()}\n`)
  for (const ep of parsed.episodes) {
    chunks.push(`## ${ep.title.trim() || '未命名'}\n`)
    const body = (ep.content || '').trim()
    if (body) chunks.push(`${body}\n`)
  }
  return chunks.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n'
}

/** 结构 → 带 id/字数的集列表，供界面渲染 */
export function toEpisodes(parsed: ParsedScriptDoc, docId: string): ScriptEpisode[] {
  return parsed.episodes.map((ep, index) => ({
    id: `${docId}#${index}`,
    index,
    title: ep.title,
    content: ep.content,
    wordCount: countWords(ep.content)
  }))
}

/** 生成下一集的默认标题：沿用「第 N 集」格式 */
export function nextEpisodeTitle(parsed: ParsedScriptDoc): string {
  const n = parsed.episodes.length + 1
  return `第 ${n} 集`
}

export const NEW_EPISODE_BODY = `> 一句话概括本集发生的事

**场景**：
**人物**：
**剧情**：
`

/** 追加一集，返回新的 Markdown 与这一集的下标 */
export function appendEpisode(md: string, title?: string): { markdown: string; index: number } {
  const parsed = parseScriptDoc(md)
  parsed.episodes.push({
    title: title?.trim() || nextEpisodeTitle(parsed),
    content: NEW_EPISODE_BODY.trim()
  })
  return { markdown: serializeScriptDoc(parsed), index: parsed.episodes.length - 1 }
}

/** 在指定位置插入一集 */
export function insertEpisode(
  md: string,
  at: number,
  title?: string
): { markdown: string; index: number } {
  const parsed = parseScriptDoc(md)
  const pos = Math.max(0, Math.min(parsed.episodes.length, at))
  parsed.episodes.splice(pos, 0, {
    title: title?.trim() || `第 ${pos + 1} 集`,
    content: NEW_EPISODE_BODY.trim()
  })
  return { markdown: serializeScriptDoc(parsed), index: pos }
}

/** 删除一集；至少保留一集 */
export function removeEpisode(md: string, index: number): { markdown: string; removed: boolean } {
  const parsed = parseScriptDoc(md)
  if (parsed.episodes.length <= 1) return { markdown: md, removed: false }
  if (index < 0 || index >= parsed.episodes.length) return { markdown: md, removed: false }
  parsed.episodes.splice(index, 1)
  return { markdown: serializeScriptDoc(parsed), removed: true }
}

/** 改某一集的标题和/或正文 */
export function updateEpisode(
  md: string,
  index: number,
  patch: { title?: string; content?: string }
): string {
  const parsed = parseScriptDoc(md)
  const ep = parsed.episodes[index]
  if (!ep) return md
  if (patch.title !== undefined) ep.title = patch.title.trim() || ep.title
  if (patch.content !== undefined) ep.content = patch.content
  return serializeScriptDoc(parsed)
}

/** 上下移动某一集 */
export function moveEpisode(md: string, from: number, to: number): string {
  const parsed = parseScriptDoc(md)
  if (from === to) return md
  if (from < 0 || from >= parsed.episodes.length) return md
  const target = Math.max(0, Math.min(parsed.episodes.length - 1, to))
  const [item] = parsed.episodes.splice(from, 1)
  parsed.episodes.splice(target, 0, item)
  return serializeScriptDoc(parsed)
}

/** 按一集一份 Markdown 导出（文件名安全） */
export function episodeMarkdown(title: string, content: string): string {
  const heading = title.trim() || '未命名'
  const body = (content || '').trim()
  return `# ${heading}\n\n${body}\n`
}
