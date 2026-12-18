import type {DatabaseSync} from 'node:sqlite'
import type {SourceInfo,Work} from '../../src/services/knowledge/types'
import {validateRange,visitRecords,type SearchRecord} from '../../src/services/knowledge/records'
import {fingerprint} from './knowledgeSource'
import {embedTexts,embeddingKey,similarity} from './knowledgeModels'

export const recordSchema=`
 CREATE TABLE IF NOT EXISTS recordVectors(
    work TEXT NOT NULL, model TEXT NOT NULL, hash TEXT NOT NULL, vector BLOB NOT NULL,
    PRIMARY KEY(work,model,hash)
 );
`
// The caller can only request notes reconstructed from this saved work. This
// author-only index is never consulted by the restricted canvas pipeline.
export async function searchNotes(db:DatabaseSync,id:string,info:SourceInfo|null,input:any,assertFresh:()=>void){
  const model=embeddingKey()
  if(!model)throw Error('本机语义模型未启用，仍可查找完整关键词。')
  assertFresh()
  const q=typeof input.query==='string'?input.query.trim():''
  if(!q||q.length>300)throw Error('请输入 1 到 300 字的查询。')
  const range=validateRange(info,input.from,input.to)
  const work:Work=JSON.parse(db.prepare('SELECT data FROM works WHERE id=?').get(id)!.data)
  const rows:SearchRecord[]=[]
  visitRecords(work,info,range,r=>rows.push(r))
  const start=input.start??0
  if(!Number.isSafeInteger(start)||start<0||start>rows.length)throw Error('索引位置无效，请重新搜索。')
  const get=db.prepare('SELECT vector FROM recordVectors WHERE work=? AND model=? AND hash=?')
  const save=db.prepare('INSERT OR IGNORE INTO recordVectors VALUES(?,?,?,?)')
  const key=(r:SearchRecord)=>(r.kind+' · '+r.title+' '+r.text).slice(0,3600)
  const pending=new Map<string,string>()
  let next=start
  while(next<rows.length&&pending.size<24){
    const text=key(rows[next++]),hash=fingerprint(text)
    if(!get.get(id,model,hash))pending.set(hash,text)
  }
  if(pending.size){
    const vectors=await embedTexts([...pending.values()])
    db.exec('BEGIN IMMEDIATE')
    try{
      assertFresh()
      let n=0
      for(const hash of pending.keys())save.run(id,model,hash,Buffer.from(vectors[n++].buffer))
      db.exec('COMMIT')
    }catch(e){db.exec('ROLLBACK');throw e}
  }
  const result={next,total:rows.length,hits:[] as SearchRecord[]}
  if(next<rows.length||!rows.length)return result
  const [query]=await embedTexts([q],true)
  assertFresh()
  const top:{row:SearchRecord;score:number}[]=[]
  for(const row of rows){
    const hash=fingerprint(key(row)),cached=get.get(id,model,hash)
    if(!cached)throw Error('索引已变化，请重新查找。')
    const score=similarity(query,cached.vector)
    if(top.length===8&&score<=top[7].score)continue
    top.push({row,score});top.sort((a,b)=>b.score-a.score)
    if(top.length>8)top.pop()
  }
  result.hits=top.map(hit=>hit.row)
  return result
}
