/// <reference path="../executor/sqlite.d.ts" />
import type { DatabaseSync } from 'node:sqlite'
import type { Chunk, Hit } from '../../src/services/knowledge/types'
import { embedTexts, embeddingKey, modelInfo, rerankDocuments, similarity, VectorRanking } from './knowledgeModels'
import { terms } from './knowledgeSource'

interface Options {
  chapter: number
  paragraph?: number
  fromChapter?: number
  fromParagraph?: number
  limit?: number
  mode?: 'text' | 'hybrid' | 'rerank'
}
type Result = Omit<Hit, 'reason'> & {reasons: string[]}
type ModelStatus = 'skipped' | 'success' | 'timeout' | 'failure' | 'unavailable'
export interface SearchTrace {
  ftsMs?:number
  recallMs?:number
  rerankMs?:number
  resultMs?:number
  embedding?:ModelStatus
  rerank?:ModelStatus
  candidateOrder?:string[]
  rerankInputCount?:number
  vectorComparisons?:number
}
const elapsed = (start:number) => performance.now() - start
export const failureStatus = (error:unknown):ModelStatus =>
  error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError') ? 'timeout' : 'failure'

const referenceFields = 'r.chapter,r.paragraph,r.endParagraph,r.chunkId,r.version,d.text'
const exactScope = 'r.work=? AND r.version=? AND r.chapter BETWEEN ? AND ? AND (r.chapter<? OR r.paragraph<=?) AND (r.chapter>? OR r.endParagraph>=?)'
const vectorScope = 'r.work=? AND r.version=? AND r.chapter BETWEEN ? AND ? AND (r.chapter<? OR r.endParagraph<=?) AND (r.chapter>? OR r.paragraph>=?)'
const maxPosition = 2147483647
function position(value: unknown) {
  if (!Number.isSafeInteger(value) || Number(value) < 0) throw Error('请明确可检索的原著范围')
  return Math.min(Number(value), maxPosition)
}

/** Intersect the visibility window BEFORE model calls. A passage straddling
 * the paragraph boundary is clipped before scoring and never compared via
 * the vector for the full passage. */
export async function searchSource(db: DatabaseSync, work: string, version: number, input: string, options: Options, trace?: SearchTrace): Promise<Hit[]> {
  if (typeof input !== 'string' || !input.trim()) return []
  const chapter = position(options?.chapter)
  const paragraph = position(options.paragraph ?? maxPosition)
  const from = Math.max(1, position(options.fromChapter ?? 1))
  const limit = Math.min(50, position(options.limit ?? 8))
  if (!limit || chapter < from) return []
  const first=Math.max(1,position(options.fromParagraph??1))
  const searchWindow = [work, version, from, chapter, chapter, paragraph, from, first]
  const query = input.trim().slice(0, 1500)
  const q = query.normalize('NFKC').toLowerCase()
  const tokens = terms(query).slice(0, 60)
  const pool = Math.max(30, limit)
  const selected = new Map<string, Result>()
  const add = (row: Chunk, score: number, reason: string) => {
    const found = selected.get(row.chunkId)
    if (found) { found.score += score; found.reasons.push(reason) }
    else selected.set(row.chunkId, {...row, score, reasons: [reason]})
  }

  // Keep FTS first and join by doc ID. A chapter-range scan for every hit
  // otherwise becomes quadratic on recurring names in long novels.
  const recallStart = performance.now()
  const candidates = tokens.length
    ? db.prepare(`SELECT ${referenceFields} FROM words CROSS JOIN docs d ON d.doc=words.rowid
        CROSS JOIN refs r INDEXED BY refsByDoc ON r.doc=d.doc WHERE ${exactScope} AND words MATCH ?
        ORDER BY rank,r.seq LIMIT ?`)
      .all(...searchWindow, tokens.map(value => '"' + value + '"').join(' OR '), pool * 4)
    : db.prepare(`SELECT ${referenceFields} FROM refs r JOIN docs d ON d.doc=r.doc
        WHERE ${exactScope} AND instr(d.text,?)>0 ORDER BY r.seq LIMIT ?`).all(...searchWindow, query, pool * 4)

  candidates.forEach((result, i) => {
    const row = result as Chunk
    if (row.chapter === chapter && row.endParagraph > paragraph) {
      row.text = row.text.split('\n').slice(0, paragraph - row.paragraph + 1).join('\n')
      row.endParagraph = paragraph
    }
    if(row.chapter===from&&row.paragraph<first) {
      row.text=row.text.split('\n').slice(first-row.paragraph).join('\n')
      row.paragraph=first
    }
    const haystack = row.text.normalize('NFKC').toLowerCase()
    if (haystack.includes(q)) add(row, 1 + .2 / (1 + i), '原文精确命中')
    else {
      const matched = tokens.reduce((n, term) => n + Number(haystack.includes(term)), 0)
      if (matched) add(row, .35 * matched / tokens.length + .4 / (1 + i / 15), '全文匹配')
    }
  })

  if (trace) { trace.ftsMs = elapsed(recallStart); trace.embedding = 'skipped' }
  let note = ''
  if (options.mode !== 'text') {
    try {
      const key = embeddingKey()
      if (trace) trace.embedding = 'unavailable'
      if (key) {
        const has = db.prepare(`SELECT 1 FROM refs r JOIN vectors v ON v.doc=r.doc
          WHERE ${vectorScope} AND v.model=? LIMIT 1`).get(...searchWindow, key)
        if (has) {
          const [needle] = await embedTexts([query], true)
          // Iterate without materializing all vectors in JS. Only load raw
          // passages for top hits in the permitted range.
          const statement = db.prepare(`SELECT scope.doc,scope.seq,v.vector FROM (
              SELECT r.doc,min(r.seq) AS seq FROM refs r WHERE ${vectorScope} GROUP BY r.doc
            ) scope JOIN vectors v ON v.doc=scope.doc AND v.model=?`) as unknown as {
              iterate: (...params: (string|number)[]) => Iterable<{doc:number;seq:number;vector:Uint8Array}>
            }
          const physical=new VectorRanking<{doc:number;seq:number;cosine:number}>(pool)
          let comparisons=0
          for(const row of statement.iterate(...searchWindow,key)){
            const cosine=similarity(needle,row.vector)
            comparisons++
            if(cosine>0)physical.add({doc:row.doc,seq:row.seq,cosine})
          }
          if(trace)trace.vectorComparisons=comparisons
          const occurrences=db.prepare(`SELECT r.seq FROM refs r WHERE ${vectorScope}
            AND r.doc=? ORDER BY r.seq LIMIT ?`)
          const scores=new VectorRanking<{seq:number;cosine:number}>(pool)
          for(const {doc,cosine} of physical.best())
            for(const row of occurrences.all(...searchWindow,doc,pool))scores.add({seq:row.seq,cosine})
          const bySeq = db.prepare(`SELECT ${referenceFields} FROM refs r JOIN docs d ON d.doc=r.doc
            WHERE r.work=? AND r.version=? AND r.seq=?`)
          if (trace) trace.embedding = 'success'
          scores.best().forEach(({seq, cosine}, i) => {
            const doc = bySeq.get(work, version, seq) as Chunk
            add(doc, cosine * .8 + .2 / (1 + i / 15), '语义相似')
          })
        }
      }
    } catch (error) {
      if (trace) trace.embedding = failureStatus(error)
      note += ' · 向量不可用，已用全文'
    }
  }
  const best = [...selected.values()].sort((a,b) => b.score - a.score).slice(0, pool)
  if (trace) {
    trace.recallMs = elapsed(recallStart)
    trace.candidateOrder = best.map(row => row.chunkId)
    trace.rerank = 'skipped'
  }
  const rerankStart = performance.now()
  if (options.mode === 'rerank' && best.length > 1) {
    try {
      if (trace) trace.rerank = 'unavailable'
      if (modelInfo().reranker) {
        const scores = await rerankDocuments(query, best.map(row => row.text),trace)
        best.forEach((row, i) => { row.score = scores[i]; row.reasons.push('模型重排') })
        best.sort((a,b) => b.score - a.score)
        if (trace) trace.rerank = 'success'
      }
    } catch (error) {
      if (trace) trace.rerank = failureStatus(error)
      note += ' · 重排不可用，保留原序'
    }
  }
  if (trace) trace.rerankMs = elapsed(rerankStart)
  const resultStart = performance.now()
  const result = best.slice(0, limit).map(({reasons, ...row}) => ({...row, reason: reasons.join(' + ') + note}))
  if (trace) trace.resultMs = elapsed(resultStart)
  return result
}
