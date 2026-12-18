/** Destructive actions are exercised exclusively in a fresh, synthetic SQLite workspace. */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

for (const key of Object.keys(process.env)) if (key.startsWith('MESA_KB_')) delete process.env[key]
const temp = await mkdtemp(path.join(tmpdir(), 'mesa-kb-recycle-'))
const root = path.join(temp, 'workspace')
const entry = path.join(temp, 'kb.mjs')
const title = '双生灯'
const chapter = '第一章 灯台\n琥珀灯点亮。'
const updated = chapter + '\n第二章 风声\n白鹭回家。'
const episode = {id:'ep', projectId:'canvas', title:'灯台', eventIds:['ev'], sourceVersion:1}
const source = {version:1, chapter:1, paragraph:1}

try {
  await build({entryPoints:['scripts/workspaces/knowledge.ts'], bundle:true, platform:'node',
    format:'esm', target:'node22', outfile:entry})
  const {knowledgeRequest} = await import(pathToFileURL(entry))
  const run = (op, args = {}) => knowledgeRequest(root, {op, ...args})
  const a = await run('create', {title})
  const b = await run('create', {title})
  const get = () => run('get', {id:a.id})
  const book = (op, args = {}) => run(op, {workId:a.id, ...args})
  const search = (query, workId=a.id) => book('search', {workId, query, options:{chapter:2, mode:'text'}})
  const recycle = (work, kind, extra = {}) => book('recycle',
    {revision:work.revision, expectedVersion:2, confirmation:title, kind, ...extra})
  const restore = item => run('restore', {trashId:item.id})
  const purge = (item, confirmation=title) => run('purge', {trashId:item.id, confirmation})

  const fixtures = [
    ['canvas/project.json', JSON.stringify({id:'canvas', canvas:{nodes:[{id:'shot'}]}})],
    ['_shared/library/assets/images/lamp.png', 'sample media'],
    ['sample.txt', updated]
  ]
  for (const [name, content] of fixtures) {
    const file = path.join(root, name)
    await mkdir(path.dirname(file), {recursive:true})
    await writeFile(file, content)
  }
  await book('import', {name:'sample.txt', text:chapter})
  await book('import', {name:'sample.txt', text:updated})
  await book('import', {workId:b.id, name:'another.txt', text:'第一章 山谷\n白鹭回家。'})
  const w = await run('save', {work:{...a, style:'水墨', episodes:[episode],
    entities:[{id:'hero', name:'守灯人', kind:'角色', source}, {id:'lamp', name:'灯', kind:'道具'}],
    events:[{id:'ev', title:'点灯', entityIds:['hero'], source}], relations:[{id:'rel', from:'hero', to:'lamp'}],
    assets:[{id:'published', familyId:'f', version:1, entityId:'hero', libraryId:'lamp', parts:[{libraryId:'lamp'}]}],
    analysis:{progress:{1:{status:'done'}}}, bindings:{canvas:{shot:{entityIds:['hero']}}},
    designs:{looks:[{id:'look', entityId:'hero'}], skills:[], casts:[]}, stages:{places:[], sets:[{id:'scene'}]},
    planning:{story:'点灯'}, decisions:[{id:'choice', entityId:'hero'}], delivery:{records:{ep:{summary:'点灯'}}}
  }})
  const db = new DatabaseSync(path.join(root, '_shared', 'knowledge', 'series.sqlite'))
  try {
    // Marker vectors for every physical document, without configuring or invoking a model.
    db.exec("INSERT INTO vectors SELECT doc, 'fixture', zeroblob(8) FROM docs")
    const count = table => db.prepare('SELECT count(*) n FROM '+table).get().n
    const matches = term => db.prepare('SELECT count(*) n FROM words WHERE words MATCH ?').get(term).n
    assert.equal(count('vectors'),3)
    assert.equal(matches('白鹭'),2)
    for (const extra of [{confirmation:''}, {confirmation:'错名'}, {revision:a.revision}, {expectedVersion:1},
      {kind:'unknown'}, {revision:undefined}, {expectedVersion:undefined}]) {
      await assert.rejects(recycle(w,'work',extra))
    }
    assert.deepEqual(await run('trashList'),[])
    assert.deepEqual(await get(),w)
    console.log('PASS 无效操作、错误名称、过期或缺失的版本均不写入')

    const cleared = await recycle(w,'clear')
    const reset = await get()
    assert.deepEqual(reset.entities,[w.entities[0]])
    assert.deepEqual(reset.assets,w.assets)
    assert.deepEqual(reset.projectIds,['canvas'])
    assert.deepEqual(reset.episodes[0].eventIds,[])
    assert.equal(reset.episodes[0].projectId,'canvas')
    assert.equal(reset.style,w.style)
    assert.deepEqual(reset.bindings,{})
    assert.equal(reset.events.length + reset.relations.length,0)
    assert.ok(!reset.analysis?.progress && !reset.designs?.looks?.length && !reset.stages?.sets?.length &&
      !reset.planning?.story && !reset.decisions?.length && !reset.delivery?.records?.ep)
    assert.equal(await book('original'),updated)
    assert.equal(count('vectors'),3)
    assert.equal((await search('琥珀')).length,1)
    const afterClear = await restore(cleared)
    assert.ok(afterClear.revision > reset.revision)
    for (const key of ['entities','assets','episodes','analysis','events','relations','bindings','planning','delivery','designs','decisions','stages']) {
      assert.deepEqual(afterClear[key],w[key])
    }
    await assert.rejects(run('save',{work:reset}))
    await assert.rejects(restore(cleared))
    console.log('PASS 清空与恢复保留原著、检索、画布和定稿依赖，拒绝旧窗口覆盖')

    const removed = await recycle(afterClear,'source')
    const withoutBook = await get()
    assert.equal(await book('info'),null)
    assert.equal(await book('info',{version:1}),null)
    assert.deepEqual(await search('琥珀'),[])
    await assert.rejects(book('original',{version:2}))
    assert.ok(!withoutBook.analysis?.progress)
    for (const key of ['entities','episodes','assets','designs','bindings','projectIds']) {
      assert.deepEqual(withoutBook[key],w[key])
    }
    const restored = await restore(removed)
    assert.equal(await book('original',{version:1}),chapter)
    assert.equal(await book('original'),updated)
    assert.deepEqual(restored.analysis,w.analysis)
    assert.equal((await search('琥珀')).length,1)
    assert.equal(count('vectors'),3)
    console.log('PASS 删除原著隔离所有历史版本，恢复后原文和索引可用')

    const deleted = await recycle(restored,'work')
    assert.equal(deleted.workId,a.id)
    assert.equal(deleted.kind,'work')
    assert.equal(deleted.title,title)
    assert.equal(deleted.projects,1)
    assert.equal(deleted.episodes,1)
    assert.equal(deleted.chapters,2)
    assert.equal(deleted.assets,1)
    assert.deepEqual(await run('trashList'),[deleted])
    assert.deepEqual((await run('list')).map(x=>x.id),[b.id])
    await assert.rejects(get())
    await assert.rejects(book('original'))
    assert.equal((await search('白鹭',b.id)).length,1)
    const attached = await run('save',{work:{...b,episodes:[episode]}})
    await assert.rejects(restore(deleted))
    await assert.rejects(get())
    assert.deepEqual(await run('trashList'),[deleted])
    const detached = await run('save',{work:{...attached,episodes:[]}})
    const alive = await restore(deleted)
    assert.ok(alive.revision > restored.revision)
    assert.deepEqual(alive.projectIds,['canvas'])
    await assert.rejects(run('save',{work:restored}))
    await assert.rejects(run('save',{work:{...detached,episodes:[episode]}}))
    console.log('PASS 同名作品独立，画布占用时恢复完整回滚，解绑后可重试')

    const old = await recycle(alive,'source')
    const replacement = await book('import',{name:'new.txt',text:'第一章 清晨\n木舟出海。',expectedVersion:0})
    assert.ok(replacement.version>2)
    await assert.rejects(restore(old))
    assert.equal(await book('info',{version:1}),null)
    await assert.rejects(purge(old,'错名'))
    assert.deepEqual(await run('trashList'),[old])
    await purge(old)
    assert.equal(matches('琥珀'),0)
    assert.equal(matches('白鹭'),1)
    assert.equal(count('vectors'),1)
    assert.equal((await search('木舟')).length,1)
    const snapshot = await recycle(await get(),'clear',{expectedVersion:replacement.version})
    const changed = await run('save',{work:{...await get(),style:'已修改'}})
    await assert.rejects(restore(snapshot))
    assert.equal((await get()).style,'已修改')
    await purge(snapshot)
    assert.equal((await search('木舟')).length,1)
    console.log('PASS 新书不复用旧版编号，部分恢复不覆盖新修改，永久删除只清理指定记录')

    const final = await recycle(changed,'work',{expectedVersion:replacement.version})
    await purge(final)
    await assert.rejects(restore(final))
    assert.deepEqual(await run('trashList'),[])
    assert.equal(matches('木舟'),0)
    for (const table of ['books','refs','docs','vectors','words','works']) assert.equal(count(table),1,table)
    assert.equal(count('projects'),0)
    assert.equal((await search('白鹭',b.id)).length,1)
    for (const [name, content] of fixtures) assert.equal(await readFile(path.join(root,name),'utf8'),content)
    console.log('PASS 永久删除清理原文、FTS、向量和关联，保留另一部作品、画布文件、素材和原始 TXT')
  } finally { db.close() }
} finally {
  await rm(temp,{recursive:true,force:true})
}
