import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { SourceInfo, TrashEntry, Work } from '../../src/services/knowledge/types'
import { digest, validId } from './files'
import { appendHistory, baseline } from './knowledgeHistory'
import { terms } from './knowledgeSource'

export const recycleSchema = `
  CREATE TABLE IF NOT EXISTS workTrash(
    id TEXT PRIMARY KEY, summary TEXT NOT NULL, data TEXT NOT NULL, guard TEXT
  );
  CREATE TABLE IF NOT EXISTS removedSources(work TEXT PRIMARY KEY, version INTEGER NOT NULL);
`

function conflict(message: string): never {
  throw Object.assign(Error(message), {status: 409})
}

function confirmName(value: unknown, title: string) {
  if (value !== title) throw Error('请完整输入作品名称，注意空格和标点。')
}

// A trash key is outside validId's alphabet. All original versions, even
// unpublished chunks, travel together. Row IDs and their FTS/vectors stay stable.
function moveSource(db: DatabaseSync, from: string, to: string) {
  for (const table of ['books', 'docs', 'refs']) {
    db.prepare('UPDATE ' + table + ' SET work=? WHERE work=?').run(to, from)
  }
}

function purgeSource(db: DatabaseSync, key: string) {
  // Contentless FTS5 needs the exact tokenizer input originally inserted.
  const remove = db.prepare("INSERT INTO words(words,rowid,tokens) VALUES('delete',?,?)")
  const select = db.prepare('SELECT doc,text FROM docs WHERE work=? AND doc>? ORDER BY doc LIMIT 256')
  let after = 0
  for (;;) {
    const rows = select.all(key, after)
    if (!rows.length) break
    for (const row of rows) {
      remove.run(row.doc, terms(row.text).join(' '))
      after = row.doc
    }
  }
  db.prepare('DELETE FROM vectors WHERE doc IN (SELECT doc FROM docs WHERE work=?)').run(key)
  for (const table of ['refs', 'docs', 'books']) db.prepare('DELETE FROM ' + table + ' WHERE work=?').run(key)
}

export function withoutKnowledge(work: Work, protectedIds: Set<string>): Work {
  return {
    id: work.id, title: work.title, style: work.style, revision: work.revision, updatedAt: work.updatedAt,
    projectIds: work.projectIds, assets: work.assets,
    entities: work.entities.filter(e => protectedIds.has(e.id)),
    episodes: work.episodes.map(e => ({...e, eventIds: []})),
    events: [], relations: [], bindings: {}
  }
}

// Compare content, allowing several successive removals to be undone in reverse
// order. A new save/import must never be overwritten by an older snapshot.
function guard(work: Work) {
  return digest({...work, revision: 0, updatedAt: 0})
}

function writeWork(db: DatabaseSync, work: Work, previousRevision: number) {
  const next = {...work, revision: previousRevision + 1, updatedAt: Date.now()}
  db.prepare(`INSERT INTO works(id,title,revision,updatedAt,projectIds,data) VALUES(?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,updatedAt=excluded.updatedAt,data=excluded.data`)
    .run(next.id, next.title, next.revision, next.updatedAt, JSON.stringify(next.projectIds), JSON.stringify(next))
  return next
}

export function listTrash(db: DatabaseSync): TrashEntry[] {
  return db.prepare('SELECT summary FROM workTrash ORDER BY rowid DESC').all().map(r => JSON.parse(r.summary))
}

// The caller holds BEGIN IMMEDIATE for the complete transition, including all checks.
export function recycle(db: DatabaseSync, input: any) {
  const {workId, kind} = input
  validId(workId)
  if (kind !== 'work' && kind !== 'clear' && kind !== 'source') throw Error('请选择要移除的内容。')
  const row = db.prepare('SELECT data,revision FROM works WHERE id=?').get(workId)
  if (!row || row.revision !== input.revision) conflict('作品已变更，请刷新后再操作。')
  const work: Work = JSON.parse(row.data)
  confirmName(input.confirmation, work.title)
  const latest = db.prepare('SELECT info FROM books WHERE work=? ORDER BY version DESC LIMIT 1').get(workId)
  const info: SourceInfo | undefined = latest && JSON.parse(latest.info)
  if ((info?.version ?? 0) !== input.expectedVersion) conflict('原著已变更，请刷新后再操作。')
  if (kind === 'source' && !info) throw Error('这部作品还没有导入原著。')

  const protectedIds = new Set(work.assets.map(a => a.entityId).filter(Boolean))
  const entry: TrashEntry = {
    id: randomUUID(), workId, title: work.title, kind, deletedAt: Date.now(),
    revision: work.revision, version: info?.version ?? 0, chapters: info?.chapters.length ?? 0,
    chunks: info?.total ?? 0, episodes: work.episodes.length, projects: work.projectIds.length,
    facts: work.events.length + work.relations.length +
      work.entities.filter(e => kind !== 'clear' || !protectedIds.has(e.id)).length,
    assets: work.assets.length
  }
  baseline(db,work,entry.version)
  let check: string | null = null
  if (kind !== 'clear') moveSource(db, workId, 'trash:' + entry.id)
  if (kind === 'work') {
    // projects contains only ownership links. Never touch the workspace project files.
    db.prepare('DELETE FROM projects WHERE work=?').run(workId)
    db.prepare('DELETE FROM works WHERE id=?').run(workId)
  } else {
    if (kind === 'source') {
      // Even after permanent removal, old chapter references must never match a new V1.
      db.prepare('INSERT OR REPLACE INTO removedSources VALUES(?,?)').run(workId, entry.version)
    }
    const next = kind === 'source' ? {...work, analysis: undefined} : withoutKnowledge(work, protectedIds)
    const saved=writeWork(db, next, work.revision)
    if(kind==='clear')appendHistory(db,work,saved,entry.version)
    check = guard(saved)
  }
  if(kind!=='source')db.prepare('UPDATE factHistory SET work=? WHERE work=?').run('trash:'+entry.id,workId)
  db.prepare('INSERT INTO workTrash VALUES(?,?,?,?)').run(entry.id, JSON.stringify(entry), row.data, check)
  return entry
}

export function recoverOrPurge(db: DatabaseSync, input: any) {
  validId(input.trashId)
  const row = db.prepare('SELECT summary,data,guard FROM workTrash WHERE id=?').get(input.trashId)
  if (!row) conflict('这条记录已被处理，请重新打开回收站。')
  const entry: TrashEntry = JSON.parse(row.summary)
  const {workId, kind} = entry
  const key = 'trash:' + entry.id
  let result: Work | true
  if (input.op === 'purge') {
    confirmName(input.confirmation, entry.title)
    if(kind!=='source')db.prepare('DELETE FROM factHistory WHERE work=?').run(key)
    if (kind !== 'clear') purgeSource(db, key)
    if (kind === 'work') db.prepare('DELETE FROM removedSources WHERE work=?').run(workId)
    result = true
  } else {
    const work: Work = JSON.parse(row.data)
    const current = db.prepare('SELECT revision,data FROM works WHERE id=?').get(workId)
    if (kind === 'work') {
      if (current) conflict('作品已存在，无法重复恢复。')
      const bind = db.prepare('INSERT OR IGNORE INTO projects VALUES (?,?)')
      for (const id of work.projectIds) {
        if (!bind.run(id, workId).changes) conflict('原画布已关联其他作品，请先解除关联后再恢复。')
      }
    } else {
      if (!current) conflict('请先恢复对应的作品。')
      const version = db.prepare('SELECT MAX(version) AS v FROM books WHERE work=?').get(workId)?.v ?? 0
      if (version !== (kind === 'clear' ? entry.version : 0) || row.guard !== guard(JSON.parse(current.data))) {
        conflict('作品或原著已有新内容，恢复会覆盖这些修改。请先检查是否有更晚的操作需要恢复。')
      }
    }
    // An interrupted import after source removal may have staged chunks but no refs.
    if (kind === 'source') purgeSource(db, workId)
    if (kind !== 'clear') moveSource(db, key, workId)
    if(kind!=='source')db.prepare('UPDATE factHistory SET work=? WHERE work=?').run(workId,key)
    const tracked=!!db.prepare('SELECT 1 FROM factHistory WHERE work=? LIMIT 1').get(workId)
    result = writeWork(db, work, current?.revision ?? work.revision)
    if(kind==='clear'&&current&&tracked)appendHistory(db,JSON.parse(current.data),result,entry.version,true)
    else baseline(db,result,entry.version)
  }
  db.prepare('DELETE FROM workTrash WHERE id=?').run(entry.id)
  return result
}
