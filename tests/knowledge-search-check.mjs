/** Author-only checks. No workspace, network, or model is used. */
import assert from 'node:assert/strict'
import { build } from 'esbuild'
const output=await build({
  stdin:{contents:"export * from './src/services/knowledge/searchCheck';export * from './src/services/knowledge/evidence'",resolveDir:process.cwd()},platform:'node',target:'node22',bundle:true,format:'esm',write:false,
  alias:{'@':process.cwd()+'/src'},plugins:[{name:'offline',setup(b){b.onResolve({filter:/services\/ai\/client$/},args=>({path:args.path,external:true}))}}]
})
const api=await import('data:text/javascript;base64,'+Buffer.from(output.outputFiles[0].contents).toString('base64'))
const {validateRange,searchRecords,compareSearch,verdict,hitId,exact,evidenceLevel,evidenceLabel,evidenceSummary,searchNote}=api
const info={version:2,chapters:Array.from({length:1570},(_,i)=>({number:i+1,hash:'c'+(i+1),title:'第'+(i+1)+'章'}))}
const at=n=>({chapter:n,paragraph:1,version:2})
const actor={id:'a',kind:'角色',name:'阿澜',aliases:['守灯人'],description:'',source:at(1)}
const event={entityIds:['a'],title:'银色火苗',description:'',changes:[{entityId:'a',key:'服装',value:'雨衣'}],source:at(4)}
const w={id:'w',entities:[actor,{...actor,id:'b',aliases:['未确认'],inferred:true},
  {...actor,id:'c',aliases:['旧资料'],source:{...at(4),version:1}},{...actor,id:'d',aliases:['丢弃'],rejected:true}],
  events:[event,{...event,title:'旧角色',entityIds:['c']}],relations:[],
  decisions:[{entityId:'a',text:'补一盏灯',reason:'abc',start:0,branch:'主线'}],
  analysis:{progress:{summaries:{2:'渡口',3:'旧摘要',4:'部分报告'},chapterHash:{2:'c2',3:'old',4:'c4'},complete:{4:false}}}}
const all=validateRange(info)
assert.deepEqual(all,{from:1,to:1570})
for(const bounds of [[-1,2],[1,1571],[4,3],[2.5,10]])assert.throws(()=>validateRange(info,...bounds),/范围/)
const lookup=(q,range=all)=>searchRecords(w,info,q,range).matches
for(const q of ['未确认','旧资料','丢弃','旧角色','旧摘要','部分报告','   '])assert.equal(lookup(q).length,0)
assert.equal(lookup('守灯人')[0].kind,'档案')
assert.equal(lookup('雨衣')[0].kind,'事件')
assert.equal(lookup('渡口')[0].source.chapter,2)
assert.equal(lookup('ＡｂＣ')[0].kind,'制作决定')
assert.equal(lookup('阿澜',{from:2,to:6}).length,1)
assert.equal(lookup('阿澜',{from:5,to:6}).length,0)
assert.equal(searchRecords(w,null,'补一盏灯',validateRange(null)).count,0)
assert.equal(searchRecords({...w,entities:[{...actor,source:undefined}]},null,'补一盏灯',validateRange(null)).count,1)
assert(exact('一盏ＡＢＣ灯','abc'))
const h={...at(2),endParagraph:1,chunkId:'x',reason:'全文匹配',text:'四盏明灯'}
const semantic={...h,text:'渡口的雨',reason:'语义相似 + 模型重排',score:1}
const literal={...h,reason:'原文精确命中 + 语义相似 + 模型重排'}
assert.equal(evidenceLevel(literal),'exact')
assert.equal(evidenceLevel(literal,'明灯'),'exact')
assert.equal(evidenceLevel(literal,'四盏明灯在哪里'),'partial')
assert.equal(evidenceLevel({...h,text:'一盏ＡＢＣ灯'},'ABC'),'exact')
assert.equal(evidenceLevel({...h,reason:'全文匹配 + 语义相似'},'明灯何在'),'partial')
assert.equal(evidenceLevel(semantic,'火星探测车'),'semantic')
assert.equal(evidenceLevel({...semantic,reason:'模型重排'}),'unknown')
assert.equal(evidenceLabel('semantic'),'仅语义相近')
assert.match(evidenceSummary([],'明灯'),/没有找到候选/)
assert.match(evidenceSummary([semantic],'火星探测车'),/尚无明确依据/)
assert.match(evidenceSummary([h,semantic],'明灯何在'),/部分词语.*尚无明确依据/)
assert.match(evidenceSummary([h,semantic],'明灯'),/1 条片段含完整关键词.*核对/)
assert.match(searchNote([{...h,reason:'全文匹配 · 向量不可用，已用全文'}],'hybrid'),/改用全文/)
assert.match(searchNote([h,{...h,reason:'全文匹配 · 重排不可用，保留原序'}],'rerank'),/重排不可用/)
assert.match(searchNote([h,h],'rerank'),/未执行重排/)
assert.match(searchNote([h],'rerank'),/无需重排/)
assert.equal(searchNote([semantic],'rerank'),'')
const modes=[],results=[]
const compare=step=>compareSearch('w',info,' 明灯 ',{from:2,to:4},async(id,q,o)=>{
  assert.equal(id,'w')
  assert.equal(q,'明灯')
  assert.deepEqual([o.fromChapter,o.chapter,o.limit,o.version],[2,4,5,2])
  modes.push(o.mode)
  if(o.mode==='hybrid')throw Error('服务暂不可用')
  return o.mode==='text'?[h]:[{...h,chunkId:'y',reason:'语义相似 + 模型重排'},h]
},r=>results.push(r),new AbortController().signal,step)
await compare()
assert.deepEqual(modes,['text','hybrid'])
await compare('rerank')
assert.deepEqual(modes,['text','hybrid','rerank'])
assert.equal(results[1].error,'服务暂不可用')
assert.equal(verdict(results[0],{}),'待核实')
assert.equal(verdict(results[0],{[hitId(h)]:'no'}),'候选中无依据')
assert.equal(verdict(results[2],{[hitId(h)]:'yes'}),'已核为依据 · 第 2 条')
assert.equal(verdict(results[1],{}),'未完成')
assert.equal(results[2].note,'')
for(const invalid of [{version:1},{chapter:1},{chapter:5},{chapter:null},{chapter:3.5},{chapter:undefined}]){
  const rows=[]
  await compareSearch('w',info,'明灯',{from:2,to:4},async()=>[{...h,...invalid}],r=>rows.push(r),new AbortController().signal)
  await compareSearch('w',info,'明灯',{from:2,to:4},async()=>[{...h,...invalid}],r=>rows.push(r),new AbortController().signal,'rerank')
  assert.equal(rows.length,3)
  assert.ok(rows.every(row=>row.error?.includes('范围')&&!row.hits.length))
}
const ctl=new AbortController()
let called=0
await compareSearch('w',info,'明灯',all,async()=>{called++;ctl.abort();return [h]},()=>assert.fail('已停止'),ctl.signal)
assert.equal(called,1)
const stopped=new AbortController()
await compareSearch('w',info,'明灯',all,async()=>{stopped.abort();return [h]},()=>assert.fail('已取消重排'),stopped.signal,'rerank')
const failure=[]
await compareSearch('w',info,'明灯',all,async()=>{throw Error('模型暂时不可用')},r=>failure.push(r),new AbortController().signal,'rerank')
assert.equal(failure.length,1)
assert.equal(failure[0].error,'模型暂时不可用')
assert.equal(results[0].hits[0],h)
console.log('PASS 检索证据等级、无明确依据提示、快速对比、按需重排、失败回退')
console.log('PASS 作者检索对比、出处与版本、关系状态、制作决定、范围、人工核实、异常隔离和停止')
