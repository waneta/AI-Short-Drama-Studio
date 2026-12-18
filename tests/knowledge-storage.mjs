/** Isolated KB01/03 coverage; no live workspace, external API or model needed. */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const temp = await mkdtemp(path.join(tmpdir(), 'mesa-kb-'))
const entry = path.join(temp, 'kb.mjs')
const run = (root, op, rest = {}) => knowledgeRequest(root, {op, ...rest})
await build({stdin:{contents:`
  export {knowledgeRequest} from './scripts/workspaces/knowledge'
  export {workspaceMiddleware} from './scripts/workspaces/web'
  export {WorkspaceStore} from './scripts/workspaces/store'
  export {decodeNovel} from './src/services/knowledge/api'
`, resolveDir:process.cwd(), loader:'ts'},bundle:true, platform:'node', format:'esm',target:'node22',outfile:entry})
const {knowledgeRequest, WorkspaceStore, workspaceMiddleware, decodeNovel} = await import(pathToFileURL(entry))
const root = path.join(temp, 'workspace')
for (const key of Object.keys(process.env)) if (key.startsWith('MESA_KB_')) delete process.env[key]
const servers = []
async function serve(handler) {
  const service = createServer(handler)
  servers.push(service)
  await new Promise(resolve => service.listen(0,'127.0.0.1', resolve))
  return 'http://127.0.0.1:' + service.address().port
}
const pass = title => console.log('PASS', title)
try {
  const namesake = '同名作品'
  const a = await run(root,'create',{title:namesake})
  const b = await run(root,'create',{title:namesake})
  const owned = (op, args = {}) => run(root, op, {workId:a.id, ...args})
  const search = (query, options = {}) => owned('search', {query, options:{chapter:3, ...options}})
  const importA = text => owned('import',{name:'test.txt',text})
  const episode = {id:'e1',projectId:'p1'}
  a.episodes.push(episode)
  assert.deepEqual((await run(root,'save',{work:a})).projectIds,['p1'])
  await assert.rejects(run(root,'save',{work:a}),/其他窗口/)
  await assert.rejects(run(root,'save',{work:{...b,episodes:[episode]}}),/关联其他作品/)
  assert.equal((await run(root,'get',{id:b.id})).episodes.length,0)
  assert.equal((await run(root,'list')).length,2)
  assert.equal(await owned('info'),null)
  pass('同名作品独立、项目唯一归属、旧窗口拒绝覆盖和冲突回滚')

  const released = await run(root, 'save', {work: {...b, assets: [
    {id:'a1',familyId:'f1',version:1,libraryId:'l1',parts:[{libraryId:'l1'}]}
  ]}})
  await assert.rejects(run(root,'save',{work:{...released,assets:[]}}), /定稿不能/)
  await assert.rejects(run(root,'save',{work:{...released,assets:[{...released.assets[0],name:'替换'}]}}), /定稿不能/)
  pass('已发布版本不可静默移除或覆盖')

  const text = '第一卷 渡口\r\n第一章 学艺\r\n阿澜在学艺。\n一盏练习灯亮。\n第二章 雾夜\n第三声清响。\n岸边有三盏灯。\n第四章 灯号\n一盏水灯，师父的秘密。'
  const info = await importA(text)
  assert.equal(info.chapters.length,3)
  assert.match(info.chapters[0].title,/第一卷.*学艺/)
  assert.equal(info.total,3)
  assert.equal(info.version,1)
  assert.ok(info.warnings.some(t => t.includes('不连续')))
  assert.equal((await importA(text)).version,1)
  assert.deepEqual((await importA(text)).changedChapters,[])
  assert.equal((await owned('original')),text)
  assert.equal(await decodeNovel(new File([Buffer.from([0xd6,0xd0,0xce,0xc4])],'GBK.txt')),'中文')
  assert.equal(await decodeNovel(new File([Buffer.from('\uFEFF灯房','utf16le')],'UTF16.txt')),'灯房')
  await assert.rejects(importA('第一章\n\0xx'))
  pass('整书分卷分章、缺章、重复导入、源文回溯和中文编码')

  await run(root, 'import', {workId:b.id,name:'b.txt',text:'第一章 改编\n师父和阿澜在钟楼。'})
  assert.equal((await search('钟楼')).length,0)
  assert.equal((await search('阿澜'))[0].chapter,1)
  assert.equal((await search('秘密',{chapter:2})).length,0)
  assert.equal((await search('清响',{chapter:2,paragraph:1}))[0].text,'第三声清响。')
  assert.equal((await search('岸边',{chapter:2,paragraph:1})).length,0)
  assert.equal((await search('阿澜',{fromChapter:2})).length,0)
  assert.equal((await search('灯',{chapter:0})).length,0)
  assert.equal((await search('灯',{chapter:1,paragraph:0})).length,0)
  assert.equal((await search('灯')).length,3)
  await assert.rejects(owned('search',{query:'灯',options:{}}))
  pass('中文 FTS5、单字精确查询、作品隔离、章段可见窗口和缺省拒查')

  const calls = []
  const url = await serve(async (req,res) => {
    const chunks = []
    for await (const item of req) chunks.push(item)
    const input = JSON.parse(Buffer.concat(chunks))
    calls.push(input)
    res.setHeader('content-type','application/json')
    if (req.url === '/embeddings') {
      // Synthetic geometry only. This asserts query/response protocol,
      // visibility, ranking and incremental reuse, not actual model quality.
      const data = input.input.map((text,index) => ({index,embedding:/学艺|拜门/.test(text)?[0,1]:[1,0]})).reverse()
      res.end(JSON.stringify({data}))
    } else if (req.url === '/rerank') {
      res.end(JSON.stringify({results:input.documents.map((text,index)=>({index,relevance_score:text.includes('清响')?.99:.1}))}))
    } else {
      res.writeHead(503);res.end()
    }
  })
  process.env.MESA_KB_EMBED_URL = url + '/embeddings'
  process.env.MESA_KB_RERANK_URL = url + '/rerank'
  assert.deepEqual(await owned('index',{version:1}),{total:3,indexed:3})
  assert.equal((await search('拜门'))[0].chapter,1)
  assert.equal((await search('拜门',{mode:'text'})).length,0)
  assert.equal((await search('拜门',{chapter:1,paragraph:1})).length,0)
  assert.equal((await search('灯',{mode:'rerank',chapter:2}))[0].chapter,2)
  assert.ok(!calls.at(-1).documents.some(t=>t.includes('秘密')))
  const beforeNarrow=calls.length
  const narrow={chapter:2,fromChapter:2,fromParagraph:2,mode:'rerank'}
  assert.equal((await search('清响',narrow)).length,0)
  const second=await search('岸边',narrow)
  assert.equal(second[0].text,'岸边有三盏灯。')
  assert.equal(second[0].paragraph,2)
  assert.equal(calls.length,beforeNarrow,'局部片段不能使用完整向量，单条结果无需重排')
  await search('灯',{...narrow,chapter:3})
  assert.ok(calls.at(-1).documents.some(t=>t.includes('岸边')))
  assert.ok(!calls.at(-1).documents.some(t=>t.includes('清响')))
  pass('同章拆集，首段以前的文字不会进入重排和命中结果')
  const changed = await importA(text.replace('在学艺','在读书'))
  assert.deepEqual(changed.changedChapters,[1])
  assert.equal(changed.version,2)
  assert.equal(changed.chapters[0].unchangedSince,2)
  assert.equal(changed.chapters[1].unchangedSince,1)
  const latestWork=await run(root,'get',{id:a.id})
  await assert.rejects(run(root,'save',{work:latestWork,expectedVersion:1}),/原著已变更/)
  await assert.rejects(owned('import',{expectedVersion:1,name:'stale.txt',text}),/原著已变更/)
  assert.equal((await owned('info')).version,2)
  pass('源版本独立加锁，旧窗口不能覆盖新版正文或重新确认旧资料')
  assert.equal(changed.newChunks,1)
  assert.equal(changed.indexed,2)
  await owned('index',{version:2})
  assert.equal(calls.at(-1).input.length,1)
  assert.match((await owned('chapter',{version:1,chapter:1}))[0].text,/学艺/)
  assert.match((await owned('chapter',{chapter:1}))[0].text,/读书/)
  assert.equal((await search('学艺',{mode:'text'})).length,0)
  assert.equal((await search('学艺',{mode:'text',version:1})).length,1)
  pass('本机向量与重排协议、不可见段落过滤、修订仅更新一条片段、旧版检索')

  process.env.MESA_KB_EMBED_REVISION='2'
  assert.equal((await owned('info')).indexed,0)
  process.env.MESA_KB_EMBED_URL='https://example.invalid/embeddings'
  await assert.rejects(owned('index',{version:2}),/仅允许本机服务/)
  assert.match((await search('阿澜'))[0].reason,/全文/)
  delete process.env.MESA_KB_EMBED_REVISION
  process.env.MESA_KB_EMBED_URL = url + '/embeddings'
  process.env.MESA_KB_RERANK_URL = url + '/offline'
  assert.match((await search('灯',{mode:'rerank'}))[0].reason,/重排不可用/)
  pass('模型版本隔离、拒绝非本机地址、向量与重排失败降级')

  const src2=await owned('info')
  const approved=await run(root,'save',{work:{...latestWork,style:'旧街灯',
    entities:[{name:'师父',id:'teacher',kind:'角色',aliases:[],description:'渡口老人',reveal:1,source:{version:2,chapter:1,paragraph:1}},
      {name:'未确认档案',kind:'角色',id:'pending',inferred:true}],
    decisions:[{text:'学艺时用蓝色',entityId:'teacher',branch:'主线',start:1,reason:'服装统一'}],
    analysis:{progress:{summaries:{1:'渡口开场',2:'旧摘要'},complete:{1:true,2:true},chapterHash:{1:src2.chapters[0].hash,2:'stale'}}}
  }})
  const notes=(extra={})=>owned('searchNotes',{query:'拜门',expectedVersion:2,revision:approved.revision,...extra})
  const firstNotes=await notes()
  assert.equal(firstNotes.hits[0].kind,'制作决定')
  assert.equal(firstNotes.total,4)
  assert.doesNotMatch(JSON.stringify(firstNotes),/未确认档案|旧摘要/)
  const initialCalls=calls.length
  const narrowNotes=await notes({from:1,to:1})
  assert.equal(calls.length,initialCalls+1,'已存的资料向量只需计算新的查询向量')
  assert.deepEqual(narrowNotes.hits.map(r=>r.kind).sort(),['档案','AI 章摘要'].sort())
  assert.equal((await notes({from:2,to:3})).total,0)
  await assert.rejects(notes({revision:1}),/作品已变更/)
  await assert.rejects(notes({expectedVersion:1}),/原著版本/)
  const more=await run(root,'save',{work:{...approved,entities:[...approved.entities,
    ...Array.from({length:26},(_,i)=>({id:'person'+i,kind:'角色',name:'路人'+i,aliases:[],description:'行人',reveal:1}))]}})
  const part=await notes({revision:more.revision})
  assert(part.next>0&&part.next<part.total)
  assert.equal((await notes({revision:more.revision,start:part.next})).hits.length,8)
  pass('本机作品资料向量、摘要与决定、排除旧版和待核、限定范围、分批续做、缓存及版本保护')

  const store = new WorkspaceStore(root)
  const handler = workspaceMiddleware(store)
  const web = await serve((req,res)=>handler(req,res,()=>res.end()))
  const invoke = (body,headers={})=>fetch(web+'/__juliu-workspace/knowledge',{method:'POST',headers,body:JSON.stringify(body)})
  assert.equal((await invoke({op:'list'})).status,403)
  const headers = {'x-juliu-workspace':'1'}
  assert.equal((await invoke({op:'list'},{...headers,origin:'https://example.invalid'})).status,403)
  assert.equal((await (await invoke({op:'list'},headers)).json()).length,2)
  assert.equal((await invoke({op:'save',work:a},headers)).status,409)
  const long = '晨灯映水🌊'.repeat(800)
  const imported = await (await invoke({op:'import',workId:b.id,name:'长章.txt',text:long},headers)).json()
  assert.ok(imported.total>1)
  const rows = await run(root,'chapter',{workId:b.id,chapter:1})
  assert.equal(rows.map(r=>r.text).join(''),long)
  assert.ok(rows.every(r => r.text.length <= 1200))
  pass('HTTP 来源验证、版本错误码、超长段落可还原')

  if (process.env.MESA_TEST_LARGE_BOOK === '1') {
    // Deterministic synthetic paragraphs, no published novel or model.
    let seed = 1
    const large = Array.from({length:2000}, (_, i) => {
      const line = Array.from({length:12}, () => Array.from({length:210}, () =>
        String.fromCharCode(19968 + ((seed = Math.imul(seed,16807) >>> 0) % 2500))).join('')).join('\n')
      return '第'+(i+1)+'章 示例\n'+(i===1805?'昨夜阿澜回来。':'今晚风大。')+line
    }).join('\n')
    const c = await run(root,'create',{title:'大型样例'})
    console.time('长文导入')
    const imported = await run(root,'import',{workId:c.id,name:'test.txt',text:large})
    console.timeEnd('长文导入')
    assert.equal(imported.chapters.length,2000)
    for (const query of ['阿澜回来','今晚风大']) {
      console.time('全文检索 '+query)
      const rows = await run(root,'search',{workId:c.id,query,options:{chapter:2000,mode:'text',limit:5}})
      console.timeEnd('全文检索 '+query)
      assert.equal(rows[0].chapter, query==='阿澜回来'?1806:1)
    }
    pass('合成 '+large.length+' 字符、'+imported.total+' 片段，稀有词与高频词检索')
  }
} finally {
  await Promise.all(servers.map(s=>new Promise(resolve=>s.close(resolve))))
  await rm(temp,{recursive:true,force:true})
}
