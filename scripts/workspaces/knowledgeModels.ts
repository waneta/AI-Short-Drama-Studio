import { fingerprint } from './knowledgeSource'

/** Endpoints come only from the local service's environment, never from a
 * canvas, imported text or HTTP request. Do not follow off-host redirects. */
function config(kind: 'EMBED' | 'RERANK') {
  const endpoint = process.env['MESA_KB_' + kind + '_URL']?.trim()
  if (!endpoint) return
  const url = new URL(endpoint)
  if (!['http:', 'https:'].includes(url.protocol) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.username || url.password || url.search || url.hash) {
    throw Error('知识检索模型仅允许本机服务地址')
  }
  const model = process.env['MESA_KB_' + kind + '_MODEL'] ||
    (kind === 'EMBED' ? 'Qwen3-Embedding-0.6B' : 'Qwen3-Reranker-0.6B')
  const id = fingerprint([url.href, model, process.env['MESA_KB_' + kind + '_REVISION'] || '', 'passages-v1'].join('\n'))
  return {url, model, id}
}

export function modelInfo() {
  return {embedding: config('EMBED')?.model || '', reranker: config('RERANK')?.model || ''}
}

export const embeddingKey = () => config('EMBED')?.id

async function invoke(kind: 'EMBED' | 'RERANK', input: object, timeoutMs: number) {
  const service = config(kind)
  if (!service) throw Error('尚未配置本地模型，请设置 MESA_KB_' + kind + '_URL')
  const response = await fetch(service.url, {
    method: 'POST', redirect: 'error', headers: {'content-type': 'application/json'},
    body: JSON.stringify({model: service.model, ...input}),
    signal: AbortSignal.timeout(timeoutMs)
  })
  if (!response.ok) throw Error('本机知识检索模型异常，HTTP ' + response.status)
  return await response.json() as any
}

function normalized(values: number[]) {
  if (!Array.isArray(values) || !values.length || values.length > 16384 ||
      !values.every(Number.isFinite)) throw Error('请检查模型返回的向量格式')
  const norm = Math.sqrt(values.reduce((n, v) => n + v * v, 0))
  if (!norm || !Number.isFinite(norm)) throw Error('向量范数无效')
  return Float32Array.from(values, v => v / norm)
}

export async function embedTexts(texts: string[], search = false): Promise<Float32Array[]> {
  const input = search && /Qwen3-Embedding/i.test(modelInfo().embedding)
    ? texts.map(text => 'Instruct: Given a question about a Chinese novel, retrieve passages that contain relevant supporting details.\nQuery: ' + text)
    : texts
  const body = await invoke('EMBED', {input}, search ? 30000 : 240000)
  if (!Array.isArray(body?.data) || body.data.length !== texts.length) {
    throw Error('本机模型没有返回完整的 embeddings 数据')
  }
  const entries = body.data.map((v: any, i: number) => ({i: v.index ?? i, vector: normalized(v.embedding)}))
  entries.sort((a: any, b: any) => a.i - b.i)
  if (entries.some((v:any, i:number) => v.i !== i || v.vector.length !== entries[0].vector.length)) {
    throw Error('向量序号或维度不一致')
  }
  return entries.map((e:any) => e.vector)
}

export async function rerankDocuments(query: string, documents: string[], trace?: {rerankInputCount?:number}) {
  const model = config('RERANK')?.model
  // Qwen3 scores query/document pairs independently. Keep the input order and
  // scoring contract for other configurable providers.
  const pairwise = /^(?:Qwen\/)?Qwen3-Reranker-[\w.-]+$/i.test(model || '')
  const unique = pairwise ? [...new Set(documents)] : documents
  if (trace) trace.rerankInputCount = unique.length
  const body = await invoke('RERANK', {query, documents:unique, top_n:unique.length}, 240000)
  const results = body.results || body.data || body
  if (!Array.isArray(results) || results.length !== unique.length) throw Error('重排结果不完整')
  const scores = new Array<number>(unique.length)
  for (const row of results) {
    const index = row.index, score = row.relevance_score ?? row.score
    if (!Number.isInteger(index) || index < 0 || index >= scores.length ||
        !Number.isFinite(score) || scores[index] !== undefined) throw Error('重排结果无效')
    scores[index] = score
  }
  if (!pairwise || unique.length===documents.length) return scores
  const byText = new Map(unique.map((document,i) => [document,scores[i]]))
  return documents.map(document => byText.get(document)!)
}

interface VectorScore {seq:number;cosine:number}
const compareScore = (a:VectorScore,b:VectorScore) => b.cosine-a.cosine||a.seq-b.seq

/** Keep only the best scores while scanning candidates. Ties follow source
 * order, including when a physical passage occurs in several chapters. */
export class VectorRanking<T extends VectorScore> {
  private rows:T[]=[]
  constructor(private readonly limit:number){}
  add(row:T){
    this.rows.push(row)
    if(this.rows.length===this.limit*2)this.best()
  }
  best(){
    this.rows.sort(compareScore)
    this.rows.length=Math.min(this.rows.length,this.limit)
    return this.rows
  }
}

/** Normalized vectors are saved as Float32 blobs. */
export function similarity(query: Float32Array, blob: Uint8Array) {
  if (blob.length !== query.byteLength) throw Error('当前模型与索引维度不符，请更新向量模型版本并重建索引')
  const vector = blob.byteOffset % 4 === 0
    ? new Float32Array(blob.buffer, blob.byteOffset, query.length)
    : new Float32Array(Uint8Array.from(blob).buffer)
  let product = 0
  for (let i = 0; i < query.length; i++) product += query[i] * vector[i]
  return product
}
