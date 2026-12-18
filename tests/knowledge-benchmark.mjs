/** Local retrieval probe for two specific editions. Only a handful of
 * paragraphs from the start of each UTF-8 source are read into an isolated
 * database. The output contains measurements and positions, never passages.
 *
 * node tests/knowledge-benchmark.mjs PATH_TO_YUANLONG_TXT PATH_TO_MUSHENJI_TXT
 * Set MESA_KB_EMBED_URL and MESA_KB_RERANK_URL for loopback model comparisons.
 */
import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { mkdtemp, open, rm, stat } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import os from 'node:os'
import path from 'node:path'

const inputs = process.argv.slice(2)
if (inputs.length !== 2) throw Error('需要两个 UTF-8 小说路径，依次为元龙、牧神记')
const definitions = [
  {
    name:'元龙',
    // 1-based non-empty paragraph numbers within the printed chapters.
    samples: [[2,2,'未婚夫'], [10,10,'花花绿绿'], [34,34,'鲤鱼']],
    tests: [
      ['专名','元魂星级',3],
      ['改写','他出现在别人面前时，衣着的色彩有什么特点？',2],
      ['否定','王胜此时并不知道自己婚约的新身份',1],
      ['无依据','北极科研基地的企鹅品种',0],
      ['未揭示','元魂星级',0,2]
    ]
  },
  {
    name:'牧神记',
    samples: [[4,6,'石像'], [2,7,'巨龟'], [1,1,'灵体']],
    tests: [
      ['专名','巨龟',2],
      ['改写','夜幕降临后村庄靠什么获得照明与庇护？',1],
      ['否定','即便没有觉醒特殊体质也能持续增强身体吗？',3],
      ['无依据','火星探测车的储能电池',0],
      ['未揭示','灵体',0,2]
    ]
  }
]

async function excerpt(file, definition) {
  const input = await open(file, 'r')
  const buf = Buffer.alloc(40 * 1024)
  let count
  try { count = (await input.read(buf,0,buf.length,0)).bytesRead } finally { await input.close() }
  const header = buf.subarray(0,count).toString('utf8').replace(/\r/g,'')
  return definition.samples.map(([from,to,marker],i) => {
    const source = header.split('\n第'+(i+1)+'章 ')[1] || ''
    const lines = source.split('\n').slice(1).map(s=>s.trim()).filter(Boolean)
    const sample = lines.slice(from-1,to).join('\n')
    if (!sample.includes(marker)) throw Error(definition.name+' 第'+(i+1)+'章版次不同，跳过评测前请重新核对段落')
    return '第'+(i+1)+'章\n'+sample
  }).join('\n')
}

const ms = start => +(performance.now()-start).toFixed(2)
const percentile = (items,p) => [...items].sort((a,b)=>a-b)[Math.ceil(items.length*p)-1]
const root = await mkdtemp(path.join(os.tmpdir(),'mesa-kb-benchmark-'))
try {
  const out = path.join(root,'bench.mjs')
  await build({entryPoints:['scripts/workspaces/knowledge.ts'],bundle:true,platform:'node',format:'esm',target:'node22',outfile:out})
  const {knowledgeRequest} = await import(pathToFileURL(out))
  const models = await knowledgeRequest(root,{op:'models'})
  const modes = ['text']
  if (models.embedding) modes.push('hybrid')
  if (models.reranker) modes.push('rerank')
  const probes = []
  for (const [i,d] of definitions.entries()) {
    const text = await excerpt(inputs[i], d)
    const work = await knowledgeRequest(root,{op:'create',title:d.name})
    const request = (op,params={})=>knowledgeRequest(root,{op,workId:work.id,...params})
    const book = await request('import',{text,name:d.name+'.txt'})
    assert.equal(book.total,3)
    const start = performance.now()
    if (models.embedding) {
      const counts = await request('index',{version:book.version})
      assert.equal(counts.indexed,counts.total)
    }
    const indexMs = ms(start)
    const allowed = new Set()
    for(let chapter=1;chapter<=3;chapter++){
      const rows=await request('chapter',{chapter})
      rows.forEach(r=>allowed.add(r.chunkId))
    }
    probes.push({d,request,allowed,indexMs,sourceHash:book.hash})
  }
  const report = {models,source:probes.map(({d,sourceHash,indexMs})=>({work:d.name,chapterParagraphs:d.samples.map(([a,b])=>[a,b]),sourceHash,indexMs})),modes:{}}
  for (const mode of modes) {
    const rows = []
    for (const {d,request,allowed} of probes) for (const [category,query,expected,chapter=3] of d.tests) {
      const start = performance.now()
      const results = await request('search',{query,options:{mode,chapter,limit:3}})
      const elapsed = ms(start)
      assert.ok(results.every(r=>allowed.has(r.chunkId) && r.chapter<=chapter),'越界或跨作品召回')
      for(const r of results) assert.ok(!r.reason.includes('不可用'),'模型调用已降级，此结果不可用于模型对比')
      rows.push({work:d.name,category,expected,chapter,ranking:results.map(r=>r.chapter),latencyMs:elapsed})
    }
    const answerable = rows.filter(row=>row.expected)
    const miss = rows.filter(row=>!row.expected)
    const latency = rows.map(r=>r.latencyMs)
    report.modes[mode] = {
      questions:rows.length, answerable:answerable.length,
      hitAt1:answerable.filter(r=>r.ranking[0]===r.expected).length,
      hitAt3:answerable.filter(r=>r.ranking.includes(r.expected)).length,
      noEvidenceQueries:miss.length, noEvidenceWithCandidates:miss.filter(r=>r.ranking.length).length,
      scopeViolations:0, firstMs:latency[0], medianMs:percentile(latency,.5), p95Ms:percentile(latency,.95), rows
    }
  }
  report.sqliteBytes = (await stat(path.join(root,'_shared/knowledge/series.sqlite'))).size
  report.scope = 'Retrieval only. Candidate presence on unanswerable prompts is not factual support. No text generation or canvas cache measured.'
  console.log(JSON.stringify(report,null,2))
} finally { await rm(root,{recursive:true,force:true}) }
