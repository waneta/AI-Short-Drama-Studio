import {branchPreview,eventBranchUpdate,type EventBranchAction} from './knowledgeBranches'
/// <reference path="../executor/sqlite.d.ts" />
import path from 'node:path'
import { chmod, lstat } from 'node:fs/promises'
import type { DatabaseSync } from 'node:sqlite'
import { setImmediate as yieldLoop } from 'node:timers/promises'
import type { Chapter, SourceInfo, Work } from '../../src/services/knowledge/types'
import { inside, validId } from './files'
import { fingerprint, parseBook, terms } from './knowledgeSource'
import { embedTexts, embeddingKey, modelInfo } from './knowledgeModels'
import { knowledgeImages } from './knowledgeImages'
import { recycleSchema, recycle, listTrash, recoverOrPurge } from './knowledgeRecycle'
import { searchSource } from './knowledgeSearch'
import { recordSchema,searchNotes } from './knowledgeRecords'
import {clearGraph,graphSchema,queryGraph} from './knowledgeGraph'
import {appendHistory,historySchema,queryHistory} from './knowledgeHistory'
import {prepareSave,emptyWork,titleOf,conflict} from './knowledgeDomain'
import {pgConfig,pgRequest} from './knowledgePg'
import {personalLabId} from '../../src/services/knowledge/lab'
import {counterpartId} from '../../src/services/knowledge/grants'
import {persistedStoryReport} from './knowledgeSummaries'
import {queryLedger} from '../../src/services/knowledge/factLedger'
import {shareList,verifyNewCut} from './knowledgeAccess'
import {offlineDraft,offlineDecision} from './knowledgeOffline'

// Immutable source versions reference physical chunks. Updating one chapter
// only tokenizes newly seen text. Metadata revisions are independent of source
// versions so editing story decisions never rewrites an original.
const schema = recycleSchema + recordSchema + graphSchema + historySchema + `
  CREATE TABLE IF NOT EXISTS works(
    id TEXT PRIMARY KEY, title TEXT NOT NULL, revision INTEGER NOT NULL,
    updatedAt INTEGER NOT NULL, projectIds TEXT NOT NULL, data TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS offlineSettingsReceipt(
    work TEXT NOT NULL, draft TEXT NOT NULL, digest TEXT NOT NULL, revision INTEGER NOT NULL,
    PRIMARY KEY(work,draft)
  );
  CREATE TABLE IF NOT EXISTS projects(projectId TEXT PRIMARY KEY, work TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS workProjects ON projects(work);
  CREATE TABLE IF NOT EXISTS books(
    work TEXT, version INTEGER, info TEXT NOT NULL, original TEXT NOT NULL,
    PRIMARY KEY(work, version)
  );
  CREATE TABLE IF NOT EXISTS docs(
    doc INTEGER PRIMARY KEY, work TEXT NOT NULL, hash TEXT NOT NULL, text TEXT NOT NULL,
    UNIQUE(work,hash)
  );
  CREATE VIRTUAL TABLE IF NOT EXISTS words USING fts5(tokens,content='',detail=none);
  CREATE TABLE IF NOT EXISTS refs(
    work TEXT NOT NULL, version INTEGER, seq INTEGER, doc INTEGER, chunkId TEXT,
    chapter INTEGER, paragraph INTEGER, endParagraph INTEGER,
    PRIMARY KEY(work,version,seq)
  );
  CREATE INDEX IF NOT EXISTS refsByChapter ON refs(work,version,chapter,paragraph);
  CREATE INDEX IF NOT EXISTS refsByDoc ON refs(doc,work,version);
  CREATE TABLE IF NOT EXISTS vectors(
    doc INTEGER NOT NULL, model TEXT NOT NULL, vector BLOB NOT NULL,
    PRIMARY KEY(doc,model)
  );
`

function transaction<T>(db: DatabaseSync, action: () => T) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const value = action()
    db.exec('COMMIT')
    return value
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

function newWork(db:DatabaseSync,title:string,personal=false){
  const work=emptyWork(title)
  if(personal)work.id=personalLabId
  db.prepare('INSERT INTO works VALUES (?,?,?,?,?,?)').run(work.id, work.title, 1, work.updatedAt, '[]', JSON.stringify(work))
  return work
}

function saveWork(db: DatabaseSync, input: Work, expectedVersion?:number, branch?:EventBranchAction) {
  validId(input?.id)
  return transaction(db, () => {
    const previous=db.prepare('SELECT data FROM works WHERE id=?').get(input.id)
    if(!previous)conflict('作品不存在或已被其他窗口修改。')
    const existing:Work=JSON.parse(previous.data)
    const info=source(db,input.id)
    if(branch){
      if(existing.revision!==input.revision||(info?.version||0)!==expectedVersion)
        conflict('作品或原著已变更，请重新打开剧情分支。')
      input=eventBranchUpdate(existing,info,branch)
    }
    const other=counterpartId(existing,input)
    const target=other&&db.prepare('SELECT data FROM works WHERE id=?').get(other)
    const update=prepareSave(existing,input,info,expectedVersion,target?JSON.parse(target.data):undefined,!!branch)
    const evidence=update.knowledgeLedger?.at(-1)
    if(evidence?.kind==='evidence'&&!evidence.withdrawn&&evidence.recordedRevision===update.revision){
      const {source:ref}=evidence
      const chunk=db.prepare(`SELECT d.text FROM refs r JOIN docs d ON d.doc=r.doc AND d.work=r.work
        WHERE r.work=? AND r.version=? AND r.chapter=? AND r.chunkId=?
        AND r.paragraph<=? AND r.endParagraph>=?`)
        .get(input.id,ref.version,ref.chapter,ref.chunkId!,ref.paragraph,ref.paragraph)
      if(!chunk||fingerprint(chunk.text)!==evidence.digest)throw Error('出处片段与摘要不一致。')
    }
    const {projectIds}=update
    const data=JSON.stringify(update)
    db.prepare('DELETE FROM projects WHERE work=?').run(input.id)
    const bind = db.prepare('INSERT OR IGNORE INTO projects VALUES (?,?)')
    for (const id of projectIds) {
      if (!bind.run(id, input.id).changes) conflict('项目已经关联其他作品，请先在原作品解除关联')
    }
    db.prepare('UPDATE works SET title=?,revision=?,updatedAt=?,projectIds=?,data=? WHERE id=?')
      .run(update.title, update.revision, update.updatedAt, JSON.stringify(projectIds), data, update.id)
    appendHistory(db,existing,update,info?.version||0)
    clearGraph(db,update.id)
    return update
  })
}

function source(db: DatabaseSync, id: string, version?: number): SourceInfo | null {
  if (version !== undefined && (!Number.isSafeInteger(version) || version < 1)) throw Error('原著版本无效')
  const result = version === undefined
    ? db.prepare('SELECT info FROM books WHERE work=? ORDER BY version DESC LIMIT 1').get(id)
    : db.prepare('SELECT info FROM books WHERE work=? AND version=?').get(id, version)
  return result ? JSON.parse(result.info) : null
}

function indexed(db: DatabaseSync, id: string, version: number) {
  let model: string | undefined
  try { model = embeddingKey() } catch { return 0 }
  if (!model) return 0
  return Number(db.prepare(`SELECT COUNT(*) AS n FROM refs r JOIN vectors v ON r.doc=v.doc
    WHERE r.work=? AND r.version=? AND v.model=?`).get(id, version, model)?.n)
}

function assertCurrent(db: DatabaseSync, id: string, revision: number) {
  if (db.prepare('SELECT revision FROM works WHERE id=?').get(id)?.revision !== revision) {
    conflict('作品已变更，请刷新后再继续。')
  }
}

async function indexBatch(db: DatabaseSync, work: string, book: SourceInfo, revision: number) {
  const model = embeddingKey()
  if (!model) throw Error('请先配置本机向量服务 MESA_KB_EMBED_URL')
  const pending = db.prepare(`SELECT DISTINCT d.doc, d.text FROM refs r JOIN docs d ON r.doc=d.doc
    LEFT JOIN vectors v ON v.doc=d.doc AND v.model=?
    WHERE r.work=? AND r.version=? AND v.doc IS NULL LIMIT 32`).all(model, work, book.version)
  if (pending.length) {
    const vectors = await embedTexts(pending.map(row => row.text))
    transaction(db, () => {
      assertCurrent(db, work, revision)
      const last = db.prepare(`SELECT length(v.vector) AS bytes FROM vectors v JOIN docs d ON d.doc=v.doc
        WHERE d.work=? AND v.model=? LIMIT 1`).get(work, model)
      if (last && last.bytes !== vectors[0].byteLength) throw Error('向量维度已变化，请设置新的 MESA_KB_EMBED_REVISION 后重建索引')
      const save = db.prepare('INSERT OR IGNORE INTO vectors VALUES (?,?,?)')
      pending.forEach((row, i) => save.run(row.doc, model, Buffer.from(vectors[i].buffer)))
    })
  }
  return {indexed: indexed(db, work, book.version), total: book.total}
}

async function importBook(db: DatabaseSync, id: string, name: string, original: string, previous: SourceInfo | null, revision: number) {
  if (typeof original !== 'string' || !original.trim() || original.includes('\x00')) throw Error('请选择非空 TXT 小说')
  if (Buffer.byteLength(original) > 128 * 1024 * 1024) throw Error('原文超过 128 MiB')
  const hash = fingerprint(original)
  if (previous?.hash === hash) {
    return {...previous, indexed: indexed(db, id, previous.version), newChunks: 0, changedChapters: []}
  }
  const version = (previous?.version ?? db.prepare('SELECT version FROM removedSources WHERE work=?').get(id)?.version ?? 0) + 1
  const firstVersion = previous ? previous.firstVersion ?? 1 : version
  const {chapters, chunks, warnings} = parseBook(original, version)
  const changedChapters = chapterChanges(previous?.chapters || [], chapters)
  for (const c of chapters) {
    const old = previous?.chapters[c.number - 1]
    c.unchangedSince = old && old.hash === c.hash ? old.unchangedSince ?? previous!.version : version
  }
  const lookup = db.prepare('SELECT doc FROM docs WHERE work=? AND hash=?')
  const addDoc = db.prepare('INSERT INTO docs(work,hash,text) VALUES(?,?,?)')
  const tokenize = db.prepare('INSERT INTO words(rowid,tokens) VALUES(?,?)')
  const docIds: number[] = []
  let newChunks = 0
  // Stage the expensive FTS tokenization in bounded transactions and yield
  // between batches. Incomplete imports have no published refs and are reused
  // by fingerprint on retry. Readers always see a complete old or new source.
  for (let offset = 0; offset < chunks.length; offset += 256) {
    transaction(db, () => {
      assertCurrent(db, id, revision)
      for (const chunk of chunks.slice(offset, offset + 256)) {
        const found = lookup.get(id, chunk.hash)
        if (found) { docIds.push(found.doc); continue }
        const row = Number(addDoc.run(id, chunk.hash, chunk.text).lastInsertRowid)
        docIds.push(row)
        tokenize.run(row, terms(chunk.text).join(' '))
        newChunks++
      }
    })
    await yieldLoop()
  }
  return transaction(db, () => {
    assertCurrent(db, id, revision)
    const latest = source(db, id)
    if ((latest?.version || 0) !== (previous?.version || 0)) {
      if (latest?.hash === hash) return {...latest, changedChapters: [], newChunks: 0}
      conflict('另一个窗口已经更新原著，请刷新查看最新版本')
    }
    const addRef = db.prepare('INSERT INTO refs VALUES(?,?,?,?,?,?,?,?)')
    chunks.forEach((c, i) => addRef.run(id, version, i, docIds[i], c.chunkId, c.chapter, c.paragraph, c.endParagraph))
    const info: SourceInfo = {version, firstVersion, hash, name: titleOf(name), chapters, warnings, changedChapters, newChunks,
      indexed: indexed(db, id, version), total: chunks.length}
    db.prepare('INSERT INTO books VALUES(?,?,?,?)').run(id, version, JSON.stringify(info), original)
    db.prepare('UPDATE works SET updatedAt=? WHERE id=?').run(Date.now(), id)
    clearGraph(db,id)
    return info
  })
}

function chapterChanges(before: Chapter[], after: Chapter[]) {
  const changed = []
  for (let i = 0; i < Math.max(before.length, after.length); i++) {
    if (before[i]?.hash !== after[i]?.hash) changed.push(i + 1)
  }
  return changed
}

/** Single local RPC shared by the Vite workspace, independent executor and desktop IPC. */
export async function knowledgeRequest(root: string, input: any): Promise<unknown> {
  const folder=await inside(root, '_shared', 'knowledge')
  const pg=await pgConfig(folder)
  if(pg?.team)throw Object.assign(Error('请登录多人工作台访问此工作区。'),{status:403})
  if(input?.op==='images')return knowledgeImages(input)
  if(pg)return pgRequest(pg,input,root)
  if (input?.op === 'models') return modelInfo()
  const file = path.join(folder, 'series.sqlite')
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const entry = await lstat(file + suffix).catch(e => e.code === 'ENOENT' ? undefined : Promise.reject(e))
    if (entry && (!entry.isFile() || entry.isSymbolicLink())) throw Error('知识库路径异常')
  }
  const {DatabaseSync} = await import('node:sqlite')
  const db = new DatabaseSync(file)
  try {
    await chmod(file, 0o600)
    db.exec('PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;')
    db.exec(schema)
    const op = input?.op
    if(op==='personalLab')return transaction(db,()=>{
      const saved=db.prepare('SELECT data FROM works WHERE id=?').get(personalLabId)
      return saved?JSON.parse(saved.data):newWork(db,'个人灵感夹',true)
    })
    if(input.workId===personalLabId||input.id===personalLabId)throw Error('请通过个人灵感夹查看资料。')
    if (op === 'trashList') return listTrash(db)
    if (op === 'recycle') return transaction(db, () => {
      const entry=recycle(db,input)
      clearGraph(db,input.workId)
      db.prepare('DELETE FROM recordVectors WHERE work=?').run(input.workId)
      return entry
    })
    if (op === 'restore' || op === 'purge') return transaction(db, () => {
      const restored=recoverOrPurge(db,input)
      if(restored!==true)clearGraph(db,restored.id)
      return restored
    })
    if (op === 'list') {
      const data = db.prepare('SELECT id,title,revision,updatedAt,projectIds FROM works WHERE id<>? ORDER BY updatedAt DESC').all(personalLabId)
      return data.map(row => ({...row, projectIds: JSON.parse(row.projectIds)}))
    }
    if (op === 'create') return newWork(db, input.title)
    if (op === 'save') {
      if(input.work?.screenReleases?.length){
        const prior=db.prepare('SELECT data FROM works WHERE id=?').get(input.work.id)
        if(prior)await verifyNewCut(root,JSON.parse(prior.data),input.work)
      }
      return saveWork(db, input.work,input.expectedVersion)
    }
    if (op === 'get') {
      validId(input.id)
      const work = db.prepare('SELECT data,updatedAt FROM works WHERE id=?').get(input.id)
      if (!work) throw Error('作品不存在')
      return {...JSON.parse(work.data), updatedAt:work.updatedAt}
    }
    const id = input.workId
    validId(id)
    if(op==='offlineSettingsPreview'||op==='offlineSettingsApply')return transaction(db,()=>{
      const saved=db.prepare('SELECT data FROM works WHERE id=?').get(id)
      if(!saved)throw Error('作品不存在。')
      const current:Work=JSON.parse(saved.data)
      const info=source(db,id),edition=info?.version||0
      const checked=offlineDraft(input,current,edition)
      const stored=db.prepare('SELECT digest,revision FROM offlineSettingsReceipt WHERE work=? AND draft=?').get(id,checked.draft.id)
      const {preview,update}=offlineDecision(current,edition,input,checked,stored?
        {digest:String(stored.digest),revision:Number(stored.revision)}:undefined)
      if(op==='offlineSettingsPreview')return preview
      if(!update)return {work:current,appliedRevision:preview.appliedRevision}
      const next=update.title===current.title&&update.style===current.style?current:
        prepareSave(current,{...current,...update},info,edition)
      if(next!==current){
        db.prepare('UPDATE works SET title=?,revision=?,updatedAt=?,data=? WHERE id=?')
          .run(next.title,next.revision,next.updatedAt,JSON.stringify(next),id)
        appendHistory(db,current,next,edition)
        clearGraph(db,id)
      }
      db.prepare('INSERT INTO offlineSettingsReceipt VALUES (?,?,?,?)').run(id,checked.draft.id,checked.digest,next.revision)
      return {work:next,appliedRevision:next.revision}
    })
    if(op==='eventBranch'){
      if(!input.action||typeof input.action!=='object')throw Error('剧情分支操作无效。')
      return saveWork(db,{id,revision:input.revision} as Work,input.expectedVersion,input.action)
    }
    if(op==='eventBranchPreview')return transaction(db,()=>{
      assertCurrent(db,id,input.revision)
      const info=source(db,id)
      if((info?.version||0)!==input.expectedVersion)conflict('原著已变更，请重新打开剧情分支。')
      const work:Work=JSON.parse(db.prepare('SELECT data FROM works WHERE id=?').get(id)!.data)
      return branchPreview(work,info,input.branchId)
    })
    if(op==='invitations'||op==='sharedInputs')return transaction(db,()=>{
      const saved=db.prepare('SELECT data FROM works WHERE id=?').get(id)
      if(!saved)throw Error('作品不存在。')
      const recipient:Work=JSON.parse(saved.data)
      const candidates=db.prepare(`SELECT data FROM works WHERE id<>? AND EXISTS (
        SELECT 1 FROM json_each(works.data,'$.grants') g WHERE json_extract(g.value,'$.targetId')=?)`).all(id,id)
      return shareList(recipient,candidates.map(r=>JSON.parse(r.data)),input)
    })
    if(op==='history')return transaction(db,()=>{
      assertCurrent(db,id,input.revision)
      if((source(db,id)?.version||0)!==input.expectedVersion)conflict('原著已更新，请刷新后查看修订历史。')
      return queryHistory(db,input)
    })
    if(op==='storySummaries'){
      const info=source(db,id)
      assertCurrent(db,id,input.revision)
      if((info?.version||0)!==input.expectedVersion)conflict('原著已更新，请刷新后查看全剧报告。')
      const work:Work=JSON.parse(db.prepare('SELECT data FROM works WHERE id=?').get(id)!.data)
      const result=await persistedStoryReport(root,work,info,input.scope)
      assertCurrent(db,id,input.revision)
      if((source(db,id)?.version||0)!==input.expectedVersion)conflict('原著已更新，请刷新后查看全剧报告。')
      return result
    }
    if(op==='ledger')return transaction(db,()=>{
      assertCurrent(db,id,input.revision)
      const info=source(db,id)
      if((info?.version||0)!==input.expectedVersion)conflict('原著已更新，请刷新后查看断言。')
      const work:Work=JSON.parse(db.prepare('SELECT data FROM works WHERE id=?').get(id)!.data)
      return queryLedger(work,info,input.query)
    })
    if(op==='graph')return transaction(db,()=>{
      assertCurrent(db,id,input.revision)
      const info=source(db,id)
      if((info?.version||0)!==input.expectedVersion)conflict('原著已更新，请刷新后查看图谱。')
      const w:Work=JSON.parse(db.prepare('SELECT data FROM works WHERE id=?').get(id)!.data)
      return queryGraph(db,w,info,input.query??{})
    })
    const revision = db.prepare('SELECT revision FROM works WHERE id=?').get(id)?.revision
    if (!revision) throw Error('作品不存在')
    if(op==='searchNotes'){
      const latest=source(db,id)
      return await searchNotes(db,id,latest,input,()=>{
        assertCurrent(db,id,input.revision)
        if((source(db,id)?.version||0)!==input.expectedVersion)conflict('原著版本已变化，请刷新后重试。')
      })
    }
    const book = source(db, id, op === 'search' ? input.options?.version : input.version)
    if (op === 'import' && input.expectedVersion!==undefined && input.expectedVersion!==(book?.version||0)) conflict('原著已变更，请刷新后重新预览')
    if (op === 'import') return await importBook(db, id, input.name, input.text, book, revision)
    if (!book) {
      if (op === 'info') return null
      if (op === 'search' || op === 'chapter') return []
      throw Error('原著版本不存在')
    }
    if (op === 'info') return {...book, indexed: indexed(db, id, book.version)}
    if (op === 'index') return await indexBatch(db, id, book, revision)
    if (op === 'original') return db.prepare('SELECT original FROM books WHERE work=? AND version=?').get(id, book.version)?.original
    if (op === 'chapter') return db.prepare(`SELECT r.chapter,r.paragraph,r.endParagraph,r.chunkId,r.version,d.text
      FROM refs r JOIN docs d ON r.doc=d.doc WHERE r.work=? AND r.version=? AND r.chapter=? ORDER BY r.seq`)
      .all(id, book.version, input.chapter)
    if (op === 'search') {
      const hits = await searchSource(db, id, book.version, input.query, input.options)
      assertCurrent(db, id, revision)
      return hits
    }
    throw Error('未知知识库操作')
  } finally { db.close() }
}
