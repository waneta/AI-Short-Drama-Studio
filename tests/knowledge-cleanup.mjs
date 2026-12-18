/** Real parser, local metadata and cleanup. No source files or AI services required. */
import assert from 'node:assert/strict'
import {build} from 'esbuild'
const bundle=await build({
  stdin:{resolveDir:process.cwd(),contents:[
    "export * from './src/services/knowledge/cleanup'",
    "export {parseBook} from './scripts/workspaces/knowledgeSource'"
  ].join('\n')},platform:'node',target:'node22',bundle:true,write:false,format:'esm'
})
const {describeSource,scanSource,applyCleanup,parseBook}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
const a='　灯船已经离开河岸，白鹤仍在桥头，直到天色泛白才随它远去。'
const ad='请记住本站网址 https://example.test'
const title='灯船\r\n作者：青河\r\n\r\n内容简介：\n　　水边的故事。\r'
const original=title+'第一章 灯火\r\n'+a+'\r\n'+ad+'\r\n\r\n第二章 摆渡\n\t'+a.trim()+'\n最后一行。'
const summary=describeSource('下载.txt',original)
assert.equal(summary.title,'灯船')
assert.equal(summary.author,'青河')
assert.equal(summary.fromFilename,false)
assert.equal(summary.chars,[...original.replace(/\s/g,'')].length)
assert.equal(describeSource('a.txt','\u3000𠮷，山\r\n').chars,3)
assert.deepEqual(describeSource('目录/《渡灯》 ZuoZhe：Rei.txt','第1章 起'),{
  title:'渡灯',author:'Rei',fromFilename:true,chars:4
})
assert.equal(describeSource('fallback.txt','第1章 秋\n作者：不是作者').author,'')
assert.equal(describeSource('fallback.txt','第1章 秋\n《未来书名》').title,'fallback')
assert.equal(describeSource('first.txt','书名：春雨\n作者: 叶').title,'春雨')
assert.equal(describeSource('first.txt','《春雨》 作者：叶').author,'叶')
const signal=new AbortController().signal
const scan=await scanSource(original,signal)
assert.equal(scan.partial,false)
assert.deepEqual(scan.lines.map(x=>[x.line,x.kind,x.firstLine]),[[8,'疑似广告',undefined],[11,'重复段落',7]])
assert.equal(original.slice(scan.lines[0].start,scan.lines[0].end),ad+'\r\n')
assert.equal(applyCleanup(original,scan.lines,new Set([8])),original.replace(ad+'\r\n',''))
const after=applyCleanup(original,scan.lines,new Set([8,11]))
assert.equal(after,original.replace(ad+'\r\n','').replace('\t'+a.trim()+'\n',''))
assert.ok(after.includes(a))
assert.notEqual(parseBook(original,1).chapters[1].hash,parseBook(after,2).chapters[1].hash)
assert.equal(parseBook(original,1).chapters[0].hash,parseBook(after,2).chapters[0].hash)
assert.equal(original.includes(ad),true)
assert.throws(()=>applyCleanup(original,scan.lines,new Set()),/勾选/)
assert.throws(()=>applyCleanup(original,scan.lines,new Set([999])),/不符/)
const end=await scanSource('甲\n'+ad,signal)
assert.equal(applyCleanup('甲\n'+ad,end.lines,new Set([2])),'甲\n')
assert.throws(()=>applyCleanup(ad,[{start:0,end:ad.length,line:1}],new Set([1])),/没有任何/)
const repeated='第一章 长长长长长长长长长长长长长长长长长长长长长'
const noChange=await scanSource([repeated,'她朗读广告牌上的文字。','好。','好。',repeated].join('\n'),signal)
assert.deepEqual(noChange.lines,[])
const abort=new AbortController()
abort.abort()
await assert.rejects(scanSource(original,abort.signal),{name:'AbortError'})
const large=('第一章 远行\r\n'+'大量文字。'.repeat(100)+'\r\n').repeat(1500)
assert.equal((await scanSource(large,signal)).lines.length,1499)
console.log('PASS 卷首与文件名书名作者、Unicode 字数、广告/重复逐行预览、保留空格换行、版本差异与中断')
