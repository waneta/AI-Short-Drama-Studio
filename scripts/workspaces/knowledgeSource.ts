import { createHash } from 'node:crypto'
import type { Chapter, Chunk } from '../../src/services/knowledge/types'

const letters = /[\p{L}\p{N}]+/gu
const chinese = /\p{Script=Han}/u
const heading = /^(?:正文\s*)?(?:(?:第\s*([0-9零〇一二两三四五六七八九十百千万]+)\s*(章|回|节|集|话|卷|部|篇))|(?:chapter|part|卷)\s*(\d+)|(?:楔子|序章|序言|前言|引子|终章|后记|尾声|番外)(?:[\s\d：:·].*)?$|\d{1,6}[.、]\s*\S)/i
const numberChars = '零一二三四五六七八九'
const units: Record<string, number> = {十: 10, 百: 100, 千: 1000, 万: 10000}

// FTS5's default tokenizer treats a Chinese sentence as a single term. Split
// Han spans into overlapping pairs, keeping Latin words/numbers as-is.
export function terms(text: string): string[] {
  const words = text.normalize('NFKC').toLowerCase().match(letters) || []
  const result = new Set<string>()
  for (const word of words) {
    if (!chinese.test(word)) { result.add(word.slice(0, 80)); continue }
    let prev = ''
    for (const char of word) {
      if (prev) result.add(prev + char)
      prev = char
    }
  }
  return [...result]
}

function parseNumber(value?: string) {
  if (!value) return
  if (/^\d+$/.test(value)) return Number(value)
  let total = 0, n = 0
  for (const char of value.replace(/两/g, '二').replace(/〇/g, '零')) {
    if (char in units) {
      if (char === '万') total = (total + n || 1) * 10000
      else total += (n || 1) * units[char]
      n = 0
    } else {
      const digit = numberChars.indexOf(char)
      if (digit < 0) return
      n = n * 10 + digit
    }
  }
  return total + n
}

export function fingerprint(text: string) {
  return createHash('sha256').update(text).digest('hex')
}

/** Split exceptionally long paragraphs, preferring complete sentences.
 * Subsequent pieces retain the same paragraph number and distinct chunk IDs. */
function splitLong(line: string) {
  const pieces: string[] = []
  let start = 0
  while (line.length - start > 1200) {
    const end = start + 1200
    let cut = end
    while (cut > start + 660 && !/[。！？；，…!?.,”]/.test(line[cut - 1])) cut--
    if (cut === start + 660) cut = end
    if (/[\uD800-\uDBFF]/.test(line[cut - 1])) cut--
    pieces.push(line.slice(start, cut))
    start = cut
  }
  pieces.push(line.slice(start))
  return pieces
}

export function parseBook(source: string, version: number) {
  const chapters: Chapter[] = [], warnings: string[] = []
  const chunks: (Chunk & {hash: string})[] = []
  let title = '', volume = '', prevNumber: number | undefined, headingCount = 0
  let paragraphs: string[] = []
  const seen = new Set<string>()
  const warn = (message: string) => {
    if (warnings.length < 100) warnings.push(message)
    else if (warnings.length === 100) warnings.push('其余导入提示已省略，请复核原文')
  }

  function flushChapter() {
    if (!title && !paragraphs.length) return
    const chapter = chapters.length + 1
    const label = title || (headingCount ? '卷首资料' : '正文')
    const lines = paragraphs.join('\n')
    if (!lines) warn('章节无正文 · ' + label)
    const hash = fingerprint(label + '\n' + lines)
    const bodyHash = fingerprint(lines)
    if (lines && seen.has(bodyHash)) warn('疑似重复正文 · ' + label)
    seen.add(bodyHash)
    chapters.push({number: chapter, title: label, paragraphs: paragraphs.length, chars: lines.length, hash})
    let text = '', first = 1, last = 1, serial = 0
    function push() {
      if (!text) return
      const hash = fingerprint(text)
      const chunkId = chapter + '.' + first + '.' + (++serial) + '.' + hash.slice(0, 16)
      chunks.push({chunkId, chapter, paragraph: first, endParagraph: last, text, hash, version})
      text = ''
    }
    paragraphs.forEach((line, i) => {
      const pieces = line.length > 1200 ? splitLong(line) : [line]
      for (const piece of pieces) {
        if (text && (text.length + piece.length + 1 > 1200 || text.length >= 760 || pieces.length > 1)) push()
        if (!text) first = i + 1
        text += (text ? '\n' : '') + piece
        last = i + 1
        if (pieces.length > 1) push()
      }
    })
    push()
    paragraphs = []
    title = ''
    if (chapter > 100_000 || chunks.length > 500_000) throw Error('章节或片段过多，请按卷导入')
  }

  for (const match of source.matchAll(/[^\r\n]+/g)) {
    const line = match[0].trim()
    if (!line) continue
    const label = line.length < 180 ? line.replace(/^#{1,6}\s*/, '') : ''
    const m = label && heading.exec(label.normalize('NFKC'))
    if (!m) { paragraphs.push(line); continue }
    const isVolume = ['卷', '部', '篇'].includes(m[2]) || /^(?:part|卷)/i.test(m[0])
    if (isVolume) {
      flushChapter()
      volume = label
      prevNumber = undefined
      continue
    }
    headingCount++
    flushChapter()
    const n = parseNumber(m[1] || m[3])
    if (prevNumber !== undefined && n !== undefined && n !== prevNumber + 1) {
      warn((n === prevNumber ? '重复章号' : '章节号不连续') + ' · ' + prevNumber + ' → ' + label)
    }
    prevNumber = n
    title = volume ? volume + ' · ' + label : label
  }
  flushChapter()
  if (!headingCount) warn('未识别章节标题，已按正文保存，请核对章节')
  if (!chunks.length) throw Error('没有可导入的小说正文')
  return {chapters, chunks, warnings}
}
