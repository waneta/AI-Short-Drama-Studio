import type {Hit, SourceInfo} from '../../src/services/knowledge/types'
import {fingerprint, parseBook, terms} from './knowledgeSource'
import {embedTexts,embeddingKey,modelInfo,rerankDocuments,similarity,VectorRanking} from './knowledgeModels'
import {failureStatus,type SearchTrace} from './knowledgeSearch'

interface Client {
  query(sql:string,values?:unknown[]):Promise<{rows:any[]}>
}

const vectorSchema=`
  CREATE TABLE IF NOT EXISTS mesa_passage_vector(
    space text NOT NULL, work text NOT NULL, hash text NOT NULL, model text NOT NULL,
    vector bytea NOT NULL CHECK(octet_length(vector) BETWEEN 4 AND 65536 AND octet_length(vector)%4=0),
    PRIMARY KEY(space,work,hash,model)
  );
  CREATE INDEX IF NOT EXISTS mesa_passage_vector_model ON mesa_passage_vector(space,work,model);
`

export async function hasPassageVectors(client:Client){
  const {rows}=await client.query("SELECT to_regclass('mesa_passage_vector') AS name")
  return !!rows[0]?.name
}

// All editions of an original move together on recycle/restore. A passage
// occurrence always keeps its coordinates. Only the first occurrence of a
// content hash within this workspace and work owns the text and GIN index.
export const pgSourceSchema=`
  CREATE TABLE IF NOT EXISTS mesa_source(
    space text NOT NULL, work text NOT NULL, edition integer NOT NULL CHECK (edition>0),
    info jsonb NOT NULL, original text NOT NULL,
    PRIMARY KEY(space,work,edition)
  );
  CREATE TABLE IF NOT EXISTS mesa_passage(
    space text NOT NULL, work text NOT NULL, edition integer NOT NULL,
    seq integer NOT NULL, chunk_id text NOT NULL, chapter integer NOT NULL,
    paragraph integer NOT NULL, end_paragraph integer NOT NULL,
    hash text NOT NULL, body text, tokens text[],
    PRIMARY KEY(space,work,edition,seq),
    CHECK ((body IS NULL)=(tokens IS NULL)),
    CHECK (chapter>0 AND paragraph>0 AND end_paragraph>=paragraph)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS mesa_passage_owner
    ON mesa_passage(space,work,hash) WHERE body IS NOT NULL;
  CREATE INDEX IF NOT EXISTS mesa_passage_scope
    ON mesa_passage(space,work,edition,chapter,paragraph);
  CREATE INDEX IF NOT EXISTS mesa_passage_hash
    ON mesa_passage(space,work,edition,hash);
  CREATE INDEX IF NOT EXISTS mesa_passage_lexical
    ON mesa_passage USING gin(tokens) WHERE body IS NOT NULL;
`+vectorSchema

const maximum=2147483647
export async function pgSourceInfo(client:Client,space:string,work:string,edition?:number):Promise<SourceInfo|null>{
  if(edition!==undefined&&(!Number.isSafeInteger(edition)||edition<1||edition>maximum))
    throw Error('原著版本无效')
  const {rows}=await client.query(`SELECT info FROM mesa_source WHERE space=$1 AND work=$2
    AND ($3::integer IS NULL OR edition=$3) ORDER BY edition DESC LIMIT 1`,[space,work,edition??null])
  return rows[0]?.info??null
}

// Keep the SQLite adapter's lexical units. Index additional character pairs
// for exact substrings (including mixed scripts and punctuation) and single
// characters for one-character queries. No extension or model is required.
export function sourceTokens(body:string){
  const indexed=new Set(terms(body))
  let previous=''
  for(const ch of body.normalize('NFKC').toLowerCase()){
    indexed.add(ch)
    if(previous)indexed.add(previous+ch)
    previous=ch
  }
  return [...indexed]
}

// The caller owns the transaction and the per-work lock. Passages and the
// publication record must commit atomically with the work and its outbox.
async function publish(client:Client,space:string,work:string,input:any,previous:SourceInfo|null):Promise<SourceInfo>{
  const {text,name,lastEdition=0}=input
  if(typeof text!=='string'||!text.trim()||text.includes('\0'))throw Error('请选择非空 TXT 小说')
  if(Buffer.byteLength(text)>128*1024*1024)throw Error('原文超过 128 MiB')
  if(typeof name!=='string'||!name.trim()||name.length>300||name.includes('\0'))throw Error('请输入有效原著名')
  if(!Number.isSafeInteger(lastEdition)||lastEdition<0||lastEdition>=maximum)throw Error('原著版本无效')
  const hash=fingerprint(text)
  if(previous?.hash===hash)return {...previous,newChunks:0,changedChapters:[]}
  const version=Math.max(lastEdition,previous?.version??0)+1
  if(version>maximum)throw Error('原著版本已达上限')
  const {chapters,chunks,warnings}=parseBook(text,version)
  const changedChapters:number[]=[]
  for(let i=0;i<Math.max(previous?.chapters.length??0,chapters.length);i++){
    const old=previous?.chapters[i],next=chapters[i]
    if(!old||!next||old.hash!==next.hash)changedChapters.push(i+1)
    if(next)next.unchangedSince=old?.hash===next.hash?(old.unchangedSince??previous!.version):version
  }
  let newChunks=0
  for(let offset=0;offset<chunks.length;offset+=256){
    const batch=chunks.slice(offset,offset+256)
    const found=await client.query(`SELECT hash FROM mesa_passage
      WHERE space=$1 AND work=$2 AND body IS NOT NULL
        AND hash IN (SELECT jsonb_array_elements_text($3::jsonb))`,
      [space,work,JSON.stringify(batch.map(c=>c.hash))])
    const known=new Set(found.rows.map(row=>row.hash))
    const rows=batch.map((c,i)=>{
      const coordinates={seq:offset+i,chunk_id:c.chunkId,chapter:c.chapter,paragraph:c.paragraph,
        end_paragraph:c.endParagraph,hash:c.hash}
      if(known.has(c.hash))return coordinates
      known.add(c.hash)
      newChunks++
      return {...coordinates,body:c.text,tokens:sourceTokens(c.text)}
    })
    await client.query(`INSERT INTO mesa_passage
        (space,work,edition,seq,chunk_id,chapter,paragraph,end_paragraph,hash,body,tokens)
      SELECT $1,$2,$3,p.seq,p.chunk_id,p.chapter,p.paragraph,p.end_paragraph,p.hash,p.body,p.tokens
      FROM jsonb_to_recordset($4::jsonb) AS p(seq integer,chunk_id text,chapter integer,
        paragraph integer,end_paragraph integer,hash text,body text,tokens text[])`,
      [space,work,version,JSON.stringify(rows)])
  }
  const info:SourceInfo={version,firstVersion:previous?(previous.firstVersion??1):version,
    hash,name:name.trim(),chapters,warnings,changedChapters,newChunks,indexed:0,total:chunks.length}
  await client.query(`INSERT INTO mesa_source(space,work,edition,info,original)
    VALUES($1,$2,$3,$4::jsonb,$5)`,[space,work,version,JSON.stringify(info),text])
  return info
}

function position(value:number){
  if(!Number.isSafeInteger(value)||value<0)throw Error('请明确可检索的原著范围')
  return Math.min(maximum,value)
}

async function indexProgress(client:Client,space:string,work:string,version:number,key?:string){
  if(!key||!await hasPassageVectors(client))return 0
  // Count edition references by physical body, then fold in the indexed
  // hashes in one scan. Large imports may still have empty planner statistics.
  const {rows}=await client.query(`SELECT coalesce(sum(occurrences),0)::int AS n FROM (
      SELECT hash,sum(occurrences) AS occurrences FROM (
        SELECT hash,count(*) AS occurrences,false AS indexed FROM mesa_passage
        WHERE space=$1 AND work=$2 AND edition=$3 GROUP BY hash
        UNION ALL
        SELECT hash,0::bigint AS occurrences,true AS indexed FROM mesa_passage_vector
        WHERE space=$1 AND work=$2 AND model=$4
      ) counts GROUP BY hash HAVING bool_or(indexed)
    ) matched`,[space,work,version,key])
  return rows[0].n as number
}

async function indexOriginal(client:Client,space:string,work:string,info:SourceInfo){
  const key=embeddingKey()
  if(!key)throw Error('请先配置本机向量服务 MESA_KB_EMBED_URL')
  if(!await hasPassageVectors(client)){
    await client.query("SELECT pg_advisory_xact_lock(hashtext('mesa-passage-vector-1'))")
    await client.query(vectorSchema)
  }
  const {rows}=await client.query(`SELECT DISTINCT p.hash,owner.body FROM mesa_passage p
    JOIN mesa_passage owner ON owner.space=p.space AND owner.work=p.work AND owner.hash=p.hash AND owner.body IS NOT NULL
    LEFT JOIN mesa_passage_vector v ON v.space=p.space AND v.work=p.work AND v.hash=p.hash AND v.model=$4
    WHERE p.space=$1 AND p.work=$2 AND p.edition=$3 AND v.hash IS NULL ORDER BY p.hash LIMIT 32`,
  [space,work,info.version,key])
  if(rows.length){
    const vectors=await embedTexts(rows.map(row=>row.body))
    const previous=(await client.query(`SELECT octet_length(vector) AS size FROM mesa_passage_vector
      WHERE space=$1 AND work=$2 AND model=$3 LIMIT 1`,[space,work,key])).rows[0]
    if(previous&&previous.size!==vectors[0].byteLength)
      throw Error('向量维度已变化，请设置新的 MESA_KB_EMBED_REVISION 重建索引')
    const payload=rows.map((row,i)=>({hash:row.hash,body:Buffer.from(vectors[i].buffer).toString('base64')}))
    await client.query(`INSERT INTO mesa_passage_vector(space,work,hash,model,vector)
      SELECT $1,$2,row.hash,$3,decode(row.body,'base64')
      FROM json_to_recordset($4::json) AS row(hash text,body text) ON CONFLICT DO NOTHING`,
    [space,work,key,JSON.stringify(payload)])
  }
  return {indexed:await indexProgress(client,space,work,info.version,key),total:info.total}
}

type VectorWindow=[string,string,number,number,number,number,number]
const wholeScope='p.space=$1 AND p.work=$2 AND p.edition=$3 AND p.chapter BETWEEN $4 AND $6 AND (p.chapter>$4 OR p.paragraph>=$5) AND (p.chapter<$6 OR p.end_paragraph<=$7)'
async function vectorHits(client:Client,scope:VectorWindow,query:string,pool:number,key:string,trace?:SearchTrace){
  if(!await hasPassageVectors(client))return []
  const args=[...scope,key]
  const keyedVector=`FROM mesa_passage_vector v
    WHERE v.space=$1 AND v.work=$2 AND v.hash>=scope.hash AND v.hash<=scope.hash
    AND v.model=$8 ORDER BY v.hash LIMIT 1`
  if(!(await client.query(`SELECT 1 FROM (SELECT p.hash FROM mesa_passage p WHERE ${wholeScope}) scope
    WHERE (SELECT 1 ${keyedVector})=1 LIMIT 1`,args)).rows.length)return []
  const [needle]=await embedTexts([query],true)
  let after='',comparisons=0
  const physical=new VectorRanking<{hash:string;seq:number;cosine:number}>(pool)
  for(;;){
    const {rows}=await client.query(`SELECT scope.hash,scope.seq,v.vector FROM (
      SELECT p.hash,min(p.seq) AS seq FROM mesa_passage p
      WHERE ${wholeScope} AND p.hash>$9 GROUP BY p.hash ORDER BY p.hash LIMIT 1024
    ) scope LEFT JOIN LATERAL (
      SELECT v.vector ${keyedVector}
    ) v ON true
    ORDER BY scope.hash`,[...args,after])
    if(!rows.length)break
    for(const row of rows){
      if(!row.vector)continue
      const cosine=similarity(needle,row.vector)
      comparisons++
      if(cosine>0)physical.add({hash:row.hash,seq:row.seq,cosine})
    }
    after=rows[rows.length-1].hash
    if(rows.length<1024)break
  }
  if(trace)trace.vectorComparisons=comparisons
  const candidates=physical.best()
  if(!candidates.length)return []
  const {rows:refs}=await client.query(`SELECT r.seq,s.cosine FROM json_to_recordset($8::json) AS s(hash text,cosine float8)
    CROSS JOIN LATERAL (SELECT p.seq FROM mesa_passage p WHERE ${wholeScope}
      AND p.hash=s.hash ORDER BY p.seq LIMIT $9) r
    ORDER BY s.cosine DESC,r.seq LIMIT $9`,[...scope,JSON.stringify(candidates),pool])
  const top=refs as {seq:number;cosine:number}[]
  if(!top.length)return []
  const {rows}=await client.query(`SELECT p.seq,p.chunk_id AS "chunkId",p.chapter,p.paragraph,
      p.end_paragraph AS "endParagraph",p.edition AS version,owner.body AS text
    FROM mesa_passage p JOIN mesa_passage owner
      ON owner.space=p.space AND owner.work=p.work AND owner.hash=p.hash AND owner.body IS NOT NULL
    WHERE ${wholeScope} AND p.seq=ANY($8::int[])`,[...scope,top.map(row=>row.seq)])
  const bySeq=new Map(rows.map(({seq,...row})=>[seq,row]))
  return top.flatMap(({seq,cosine},i)=>{
    const row=bySeq.get(seq)
    return row?[{...row,score:cosine*.8+.2/(1+i/15),reason:'语义相似'} as Hit]:[]
  })
}

async function search(client:Client,space:string,work:string,edition:number,input:any,trace?:SearchTrace):Promise<Hit[]>{
  if(typeof input.query!=='string'||!input.query.trim())return []
  const opts=input.options
  const end=position(opts?.chapter),last=position(opts.paragraph??maximum)
  const from=Math.max(1,position(opts.fromChapter??1)),first=Math.max(1,position(opts.fromParagraph??1))
  const limit=Math.min(50,position(opts.limit??8))
  if(!limit||end<from||end===from&&last<first)return []
  const rawQuery=input.query.trim().slice(0,1500)
  const query=rawQuery.normalize('NFKC').toLowerCase()
  const blended=opts.mode==='hybrid'||opts.mode==='rerank'
  const pool=Math.max(30,limit)
  if(query.includes('\0'))throw Error('检索词含无效字符')
  const words=terms(query).slice(0,60)
  const anchors=[...new Set([...words,Array.from(query).slice(0,2).join('')])]
  // The index is only a prefilter. A hit in a hidden paragraph must never
  // affect ranking, the result limit, excerpts or evidence classifications.
  // PostgreSQL 13+ with UTF-8 provides normalize(text, NFKC) natively.
  const t=performance.now()
  const {rows}=await client.query(`
    WITH scoped AS (
      SELECT p.seq,p.chunk_id,p.chapter,p.paragraph,p.end_paragraph,d.body,
        CASE WHEN p.chapter=$4 THEN greatest(p.paragraph,$5) ELSE p.paragraph END AS lo,
        CASE WHEN p.chapter=$6 THEN least(p.end_paragraph,$7) ELSE p.end_paragraph END AS hi
      FROM mesa_passage p
      JOIN mesa_passage d ON d.space=p.space AND d.work=p.work AND d.hash=p.hash AND d.body IS NOT NULL
      WHERE p.space=$1 AND p.work=$2 AND p.edition=$3
        AND p.chapter BETWEEN $4::integer AND $6::integer
        AND (p.chapter>$4 OR p.end_paragraph>=$5::integer)
        AND (p.chapter<$6 OR p.paragraph<=$7::integer)
        AND d.tokens && ARRAY(SELECT jsonb_array_elements_text($8::jsonb))
    ), clipped AS (
      SELECT seq,chunk_id,chapter,lo,hi,
        CASE WHEN lo=paragraph AND hi=end_paragraph THEN body ELSE
          array_to_string((string_to_array(body,chr(10)))[lo-paragraph+1:hi-paragraph+1],chr(10))
        END AS excerpt
      FROM scoped WHERE lo<=hi
    ), visible AS MATERIALIZED (
      SELECT *,lower(normalize(excerpt,NFKC)) AS normalized FROM clipped
    ), ranked AS (
      SELECT seq,chunk_id,chapter,lo,hi,excerpt,
        strpos(normalized,$9::text)>0 AS exact,
        (SELECT count(*)::integer FROM jsonb_array_elements_text($10::jsonb) AS word(token)
          WHERE strpos(normalized,token)>0) AS matches
      FROM visible
    )
    SELECT chunk_id AS "chunkId",chapter,lo AS paragraph,hi AS "endParagraph",excerpt AS text,exact,matches
    FROM ranked WHERE exact OR matches>0
    ORDER BY exact DESC,matches DESC,seq LIMIT $11::integer`,
    [space,work,edition,from,first,end,last,JSON.stringify(anchors),query,JSON.stringify(words),blended?pool:limit])
  const lexical:Hit[]=rows.map(({exact,matches,...row},i)=>({...row,version:edition,
    score:exact?1+.2/(1+i):.35*matches/Math.max(1,words.length)+.4/(1+i/15),
    reason:exact?'原文精确命中':'全文匹配'}))
  if(trace){trace.ftsMs=performance.now()-t;trace.embedding='skipped'}
  if(!blended){
    if(trace){trace.recallMs=performance.now()-t;trace.candidateOrder=lexical.map(hit=>hit.chunkId);trace.rerank='skipped'}
    return lexical
  }
  let note=''
  const selected=new Map(lexical.map(hit=>[hit.chunkId,hit]))
  try{
    const key=embeddingKey()
    const semantic=key?await vectorHits(client,[space,work,edition,from,first,end,last],rawQuery,pool,key,trace):[]
    if(trace)trace.embedding=semantic.length?'success':'unavailable'
    if(!semantic.length)note=' · 向量不可用或无语义候选，已保留全文'
    for(const hit of semantic){
      const prior=selected.get(hit.chunkId)
      if(prior){
        prior.score+=hit.score
        prior.reason+=' + '+hit.reason
      }else selected.set(hit.chunkId,hit)
    }
  }catch(error){if(trace)trace.embedding=failureStatus(error);note=' · 向量不可用，已保留全文'}
  const best=[...selected.values()].sort((a,b)=>b.score-a.score).slice(0,pool)
  if(trace){trace.recallMs=performance.now()-t;trace.candidateOrder=best.map(hit=>hit.chunkId);trace.rerank='skipped'}
  const rerankStart=performance.now()
  if(opts.mode==='rerank'&&best.length>1){
    try{
      if(trace)trace.rerank='unavailable'
      if(!modelInfo().reranker)throw Error('未配置重排')
      const ranks=await rerankDocuments(rawQuery,best.map(row=>row.text),trace)
      for(const [i,row] of best.entries()){
        row.score=ranks[i]
        row.reason+=' + 模型重排'
      }
      best.sort((a,b)=>b.score-a.score)
      if(trace)trace.rerank='success'
    }catch(error){if(trace)trace.rerank=failureStatus(error);note+=' · 重排不可用，保留原序'}
  }
  if(trace)trace.rerankMs=performance.now()-rerankStart
  const resultStart=performance.now()
  const result=best.slice(0,limit).map(row=>({...row,reason:row.reason+note}))
  if(trace)trace.resultMs=performance.now()-resultStart
  return result
}

export async function pgSource(client:Client,space:string,work:string,input:any,trace?:SearchTrace):Promise<unknown>{
  const {op}=input
  const edition=op==='import'?undefined:op==='search'?input.options?.version:input.version
  const info=await pgSourceInfo(client,space,work,edition)
  if(op==='import')return publish(client,space,work,input,info)
  if(op==='info'){
    if(!info)return null
    let key:string|undefined
    try{key=embeddingKey()}catch{/* Model configuration is separate from source metadata. */}
    return {...info,indexed:await indexProgress(client,space,work,info.version,key)}
  }
  if(!info){
    if(op==='chapter'||op==='search')return []
    throw Error('原著版本不存在')
  }
  if(op==='index')return indexOriginal(client,space,work,info)
  if(op==='original'){
    const {rows}=await client.query(`SELECT original FROM mesa_source
      WHERE space=$1 AND work=$2 AND edition=$3`,[space,work,info.version])
    return rows[0]?.original
  }
  if(op==='chapter'){
    const {rows}=await client.query(`SELECT p.chapter,p.paragraph,p.end_paragraph AS "endParagraph",
        p.chunk_id AS "chunkId",p.edition AS version,d.body AS text
      FROM mesa_passage p JOIN mesa_passage d
        ON d.space=p.space AND d.work=p.work AND d.hash=p.hash AND d.body IS NOT NULL
      WHERE p.space=$1 AND p.work=$2 AND p.edition=$3 AND p.chapter=$4 ORDER BY p.seq`,
      [space,work,info.version,position(input.chapter)])
    return rows
  }
  if(op==='search')return search(client,space,work,info.version,input,trace)
  throw Error('未知 PostgreSQL 原著操作')
}
