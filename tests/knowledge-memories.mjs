import assert from 'node:assert/strict'
import {build} from 'esbuild'

const {outputFiles}=await build({entryPoints:['src/services/knowledge/workMemories.ts'],
  bundle:true,platform:'node',format:'esm',write:false,target:'node22'})
const {latestMemories,validateMemoryAppend,appendMemory}=await import(
  'data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'))

const work={id:'w',entities:[]}
const item={id:'m1',version:1,kind:'rule',text:'豆包只用表情和动作表达。',evidence:'作者手记',
  status:'draft',branch:'主线',start:1,reveal:1,createdAt:1}
assert.deepEqual(latestMemories(work),[])
validateMemoryAppend(work,{...work,title:'新作品'},null)
const draft=appendMemory(work,null,item)
const confirm={...item,version:2,status:'confirmed',createdAt:2}
const saved=appendMemory(draft,null,confirm)
const other={...item,id:'m2',kind:'preference',text:'暖色',start:0,reveal:0,end:2.5,createdAt:3}
const withOther=appendMemory(saved,null,other)
const edit={...item,version:3,text:'豆包不说人话。',createdAt:4}
const edited=appendMemory(withOther,null,edit)
const stop={...edit,version:4,status:'archived',createdAt:5}
const stopped=appendMemory(edited,null,stop)
const recover={...item,version:5,createdAt:6}
const restored=appendMemory(stopped,null,recover)
assert.deepEqual(latestMemories(withOther),[confirm,other])
assert.deepEqual(latestMemories(edited),[edit,other])
assert.deepEqual(latestMemories(stopped),[stop,other])
assert.deepEqual(latestMemories(restored),[recover,other])
assert.deepEqual(latestMemories({memories:[stop,other,item,confirm]}),[stop,other])
assert.deepEqual(restored.memories,[item,confirm,other,edit,stop,recover])
validateMemoryAppend(restored,structuredClone(restored),null)
for(const change of [{id:'other'},{memories:[confirm,item]},{memories:[item]},{memories:undefined},
  {memories:[item,confirm,edit,stop]},{memories:[item,{...confirm,text:'新内容'}]},{memories:null},
  {memories:[{...item,key:'非法'},confirm]},{memories:[item,{}]},{memories:{}}])
  assert.throws(()=>validateMemoryAppend(saved,{...saved,...change},null))
for(const patch of [{id:''},{id:'m:2'},{id:123},{evidence:' '},{kind:'constructor'},{kind:'bad'},
  {version:-1},{version:2},{version:1.5},{version:'1'},{start:-1},{start:NaN},{reveal:Infinity},
  {end:1},{end:null},{end:'2'},{status:'archived'},{status:'confirmed'},{status:'unknown'},
  {text:' '},{text:'a'.repeat(601)},{text:null},{evidence:'b'.repeat(401)},{createdAt:0},
  {branch:''},{branch:'a'.repeat(81)},{entityId:'missing'},{extra:1}])
  assert.throws(()=>appendMemory(work,null,{...item,...patch}))
for(const patch of [{text:'改写'},{kind:'idea'},{evidence:'其他来源'},{branch:'支线'},
  {start:2},{end:18},{reveal:2},{entityId:'其他'},{version:7}])
  assert.throws(()=>appendMemory(draft,null,{...confirm,...patch}))
assert.throws(()=>appendMemory(saved,null,{...confirm,version:3}))
assert.throws(()=>appendMemory(stopped,null,{...stop,version:5,status:'confirmed'}))
assert.throws(()=>appendMemory(stopped,null,{...stop,version:5}))
console.log('PASS 无原著作品记忆、逐次追加版本、草稿确认与重新采用、保留旧版、校验范围和来源')

const entity={id:'e1',name:'豆包',source:{chapter:1,paragraph:1,version:1,hashAtSource:'h1'}}
const linked={...work,entities:[entity]}
const source={version:1,chapters:[{hash:'h1'}]}
const changed={version:2,chapters:[{hash:'h2',unchangedSince:2}]}
const target={...item,entityId:'e1'}
const linkedDraft=appendMemory(linked,source,target)
const adopt={...confirm,entityId:'e1'}
assert.throws(()=>appendMemory(linkedDraft,changed,adopt))
assert.throws(()=>appendMemory(linkedDraft,null,adopt))
for(const attrs of [{rejected:true},{inferred:true},{name:'改名'}]){
  const otherTarget={...linkedDraft,entities:[{...entity,...attrs}]}
  assert.throws(()=>validateMemoryAppend(linkedDraft,{...otherTarget,memories:[target,adopt]},source))
}
const approved=appendMemory(linkedDraft,{...source,version:2},adopt)
const archive=appendMemory(approved,changed,{...adopt,version:3,status:'archived'})
assert.equal(latestMemories(archive)[0].status,'archived')
console.log('PASS 档案核实、关联实体与换版检查、允许停用失效目标')
