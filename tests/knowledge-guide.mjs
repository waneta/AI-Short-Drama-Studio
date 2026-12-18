/** Beginner workflow, using the real TXT parser and synthetic passages only. */
import assert from 'node:assert/strict'
import {build} from 'esbuild'

const bundle = await build({
  stdin: {resolveDir: process.cwd(), contents: [
    "export * from './src/services/knowledge/guide'",
    "export {parseBook} from './scripts/workspaces/knowledgeSource'"
  ].join('\n')},
  plugins:[{name:'offline', setup(b) {
    b.onResolve({filter:/services\/ai\/client$/},args=>({path:args.path,external:true}))
  }}],
  alias:{'@':process.cwd()+'/src'}, platform: 'node', target: 'node22',
  bundle: true, write: false, format: 'esm'
})
const {parseBook, firstStoryChapter, chapterTitle, matchingChapters, analysisStatus, nextChapter, graphProgress, suggestRange, pendingItems} =
  await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'))

const book = (...titles) => parseBook(titles.map((title,i)=>title+'\n示例段落'+i).join('\n'), 1)
const original = book('元龙\n内容简介', '楔子', '第1章 初来贵地', '第2章 奇怪的能力', '第3章 天大笑话', '第4章 我试试')
const match = (info,q) => matchingChapters(info.chapters,q).map(c=>c.number)
const empty = {entities:[], events:[], relations:[]}
const before = structuredClone(original)
assert.equal(firstStoryChapter(original),3)
assert.equal(chapterTitle(original,3),'第1章 初来贵地')
assert.equal(chapterTitle(original,1),'卷首资料')
assert.equal(chapterTitle(null,4),'目录第 4 项')
assert.equal(firstStoryChapter(null),1)
assert.equal(nextChapter(empty,null),undefined)
assert.deepEqual(graphProgress(empty,null),{latest:undefined,count:0,gaps:0})
assert.deepEqual(suggestRange(empty,null),[1,1])
assert.equal(firstStoryChapter(book('前言','序言','序章：启程','引子','第一章 开始')),5)
assert.equal(firstStoryChapter(book('序章1','第一回 · 人间')),2)
assert.equal(firstStoryChapter(book('无标题小说')),1)
assert.equal(firstStoryChapter(book('作者简介','楔子')),2)
const missing = parseBook('简介\n第一章 空章\n第三章 非空\n正文\n第四章 空章',1)
assert.equal(firstStoryChapter(missing),3)
assert.equal(nextChapter(empty,missing),3)
assert.deepEqual(match(missing,'2'),[])
assert.deepEqual(match(original,'1'),[3])
assert.deepEqual(match(original,' １ '),[3])
assert.deepEqual(match(original,'奇怪的能力'),[4])
assert.deepEqual(match(original,'楔子'),[2])
assert.deepEqual(match(original,'不存在'),[])
assert.deepEqual(match(original,''),[1,2,3,4,5,6])
const numbered=book('作者简介','第一章 · 江边','第十一章 过河','第两百零二章 春雨','第一千〇三章 夜','第二〇二四章 夏')
for (const q of ['1','第1章','第一章']) assert.deepEqual(match(numbered,q),[2])
assert.deepEqual(match(numbered,'11'),[3])
assert.deepEqual(match(numbered,'第十一章'),[3])
assert.deepEqual(match(numbered,'202'),[4])
assert.deepEqual(match(numbered,'1003'),[5])
assert.deepEqual(match(numbered,'2024'),[6])
const volumes=parseBook('第一卷 群山\n楔子\n甲\n第一章 河岸\n乙\n第十章 落日\n丙\n第二卷 云海\n第１章 归来\n丁',1)
assert.equal(firstStoryChapter(volumes),2)
assert.deepEqual(match(volumes,'1'),[2,4])
assert.deepEqual(match(volumes,'第10章'),[3])
assert.deepEqual(match(volumes,'云海'),[4])
assert.deepEqual(match(book('前言','Chapter 001 I','Chapter 010 II'),'1'),[2])
assert.deepEqual(match(book('前言','Chapter 001 Spring'),'spring'),[2])
assert.deepEqual(match(book('前言','1. 起','10、终'),'1'),[2])

const progress={batches:{},summaries:{},chapterHash:{},complete:{}}
const work={...empty,analysis:{progress}}
const current=n=>analysisStatus(work,original.chapters[n-1])
function record(n,status=true) {
  progress.summaries[n]='示例'
  progress.chapterHash[n]=original.chapters[n-1].hash
  progress.complete[n]=status
}
assert.deepEqual(suggestRange(work,original),[3,3])
assert.deepEqual(graphProgress(work,original),{latest:undefined,count:0,gaps:0})
assert.equal(current(3),'none')
record(1)
record(3,false)
record(4)
record(6)
assert.deepEqual(graphProgress(work,original),{latest:6,count:3,gaps:2})
assert.equal(current(3),'partial')
assert.equal(nextChapter(work,original),3)
assert.deepEqual(suggestRange(work,original),[4,4])
record(3)
assert.deepEqual(suggestRange(work,original),[3,3])
assert.equal(nextChapter(work,original),5)
record(5)
assert.equal(nextChapter(work,original),undefined)
assert.deepEqual(graphProgress(work,original),{latest:6,count:5,gaps:0})
assert.deepEqual(suggestRange(work,original),[3,3])
progress.chapterHash[4]='other-revision'
assert.equal(current(4),'none')
assert.equal(nextChapter(work,original),4)
assert.deepEqual(suggestRange(work,original),[3,3])
assert.deepEqual(graphProgress(work,original),{latest:6,count:4,gaps:1})
record(6,false)
progress.chapterHash[5]='stale'
assert.deepEqual(graphProgress(work,original),{latest:3,count:2,gaps:0})
assert.equal(graphProgress(work,null).latest,undefined)
const chapters=book('卷首资料','第1章 青石渡','第2章 洪水','第3章 雾夜','第4章 救人')
const selected={summaries:{},chapterHash:{},complete:{},lastChapter:2}
for(const c of chapters.chapters.slice(1,4)){
  selected.summaries[c.number]='摘要'
  selected.chapterHash[c.number]=c.hash
  selected.complete[c.number]=true
}
const sample={...empty,analysis:{progress:selected}}
assert.deepEqual(graphProgress(sample,chapters),{latest:4,count:3,gaps:0})
assert.deepEqual(suggestRange(sample,chapters),[2,2])
assert.equal(nextChapter(sample,chapters),5)
console.log('PASS 图谱默认最新完整章，按目录忽略过期摘要，区分缺口和部分分析，分集仍从首章开始')
assert.equal(pendingItems(empty),0)
const candidate={inferred:true}, parked={inferred:true,rejected:true}
assert.equal(pendingItems({entities:[candidate,parked,{}],events:[candidate,{inferred:false}],relations:[parked,candidate]}),3)
assert.deepEqual(original,before)
console.log('PASS 卷首跳过、空章及无章节回退、真实章号与标题查询、跨卷同号、部分完成与修订、推荐范围和搁置过滤')
