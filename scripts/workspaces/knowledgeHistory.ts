import type {DatabaseSync} from 'node:sqlite'
import {isDeepStrictEqual} from 'node:util'
import type {Work,Entity,StoryEvent,Relation} from '../../src/services/knowledge/types'

// Revision identifies a saved state, independent of the story clock in payload.
// Only recycling may move a row, only a trash namespace can be purged.
export const historySchema=`
  CREATE TABLE IF NOT EXISTS factHistory(
    work TEXT NOT NULL, kind TEXT NOT NULL, fact TEXT NOT NULL,
    revision INTEGER NOT NULL, observedAt INTEGER NOT NULL, edition INTEGER NOT NULL,
    action TEXT NOT NULL, payload TEXT,
    PRIMARY KEY(work,kind,fact,revision)
  ) WITHOUT ROWID;
  CREATE TRIGGER IF NOT EXISTS preventFactReplace BEFORE INSERT ON factHistory
    WHEN EXISTS(SELECT 1 FROM factHistory WHERE work=NEW.work AND kind=NEW.kind AND fact=NEW.fact AND revision=NEW.revision)
    BEGIN SELECT RAISE(ABORT,'历史记录不能替换'); END;
  CREATE TRIGGER IF NOT EXISTS immutableFacts BEFORE UPDATE OF
    kind,fact,revision,observedAt,edition,action,payload ON factHistory
    BEGIN SELECT RAISE(ABORT,'历史记录只允许追加'); END;
  CREATE TRIGGER IF NOT EXISTS protectFacts BEFORE DELETE ON factHistory
    WHEN OLD.work NOT LIKE 'trash:%'
    BEGIN SELECT RAISE(ABORT,'只能清理已回收的历史记录'); END;
  CREATE TRIGGER IF NOT EXISTS moveFacts BEFORE UPDATE OF work ON factHistory
    WHEN (OLD.work LIKE 'trash:%')=(NEW.work LIKE 'trash:%')
    BEGIN SELECT RAISE(ABORT,'历史仅可随作品回收或恢复'); END;
`
const sets=[['entity','entities'],['relation','relations'],['event','events']] as const
const hasHistory=(db:DatabaseSync,id:string)=>!!db.prepare('SELECT 1 FROM factHistory WHERE work=? LIMIT 1').get(id)
const writer=(db:DatabaseSync)=>db.prepare('INSERT INTO factHistory VALUES(?,?,?,?,?,?,?,?)')

// First observation is not a creation date. Called inside the save, recycle or
// read transaction, so even the first deletion leaves the old state recoverable.
export function baseline(db:DatabaseSync,work:Work,edition:number){
  if(hasHistory(db,work.id))return
  const put=writer(db),now=Date.now()
  for(const [kind,list] of sets)for(const row of work[list]){
    put.run(work.id,kind,row.id,work.revision,now,edition,'baseline',JSON.stringify(row))
  }
}

export function appendHistory(db:DatabaseSync,before:Work,after:Work,edition:number,restoring=false){
  baseline(db,before,edition)
  const put=writer(db)
  for(const [kind,list] of sets){
    const previous=new Map<string,Entity|StoryEvent|Relation>()
    for(const row of before[list])previous.set(row.id,row)
    for(const row of after[list]){
      const old=previous.get(row.id)
      previous.delete(row.id)
      if(!isDeepStrictEqual(row,old))put.run(after.id,kind,row.id,after.revision,after.updatedAt,edition,
        old?'update':restoring?'restore':'create',JSON.stringify(row))
    }
    for(const id of previous.keys())put.run(after.id,kind,id,after.revision,after.updatedAt,edition,'delete',null)
  }
}

export function queryHistory(db:DatabaseSync,input:any){
  const {workId,revision,expectedVersion,kind,factId,asOf=revision,before}=input
  if(input.scope!=='author'||input.episodeId!==undefined||input.viewerId!==undefined)
    throw Error('仅作者视角可核对修订历史')
  if(!sets.some(([k])=>k===kind)||typeof factId!=='string'||!factId||
    !Number.isSafeInteger(asOf)||asOf<1||asOf>revision||
    (before!==undefined&&(!Number.isSafeInteger(before)||before<1||before>asOf)))
    throw Error('记录或修订号无效')
  if(!hasHistory(db,workId)){
    const work=JSON.parse(db.prepare('SELECT data FROM works WHERE id=?').get(workId)!.data)
    baseline(db,work,expectedVersion)
  }
  // Fixed-size keyset pagination. The first record on page one is the state
  // as of the selected revision, including an explicit tombstone if removed.
  const rows=db.prepare(`SELECT revision,observedAt,edition,action,payload FROM factHistory
    WHERE work=? AND kind=? AND fact=? AND revision<=? ORDER BY revision DESC LIMIT 7`)
    .all(workId,kind,factId,before===undefined?asOf:before-1)
  const page=rows.slice(0,6).map(r=>({...r,payload:r.payload===null?null:JSON.parse(r.payload)}))
  return {asOf,rows:page,next:rows.length>6?rows[5].revision:undefined}
}
