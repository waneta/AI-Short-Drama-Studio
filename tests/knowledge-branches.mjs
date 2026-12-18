import assert from 'node:assert/strict'
import {build} from 'esbuild'

const {outputFiles}=await build({stdin:{resolveDir:process.cwd(),contents:
  "export * from './src/services/knowledge/memoryBranches';export * from './src/services/knowledge/workMemories'"},
  bundle:true,platform:'node',format:'esm',write:false,target:'node22'})
const {createMemoryBranch,decideRule,validateBranchAppend,effectiveMemories,memoryExperiments,appendMemory,branchRows}=await import(
  'data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'))
const base={id:'w',revision:8,events:[],entities:[],episodes:[]}
const rule={id:'r',version:1,status:'draft',branch:'主线',kind:'rule',createdAt:1,start:1,end:10,reveal:3,text:'蓝徽章',evidence:'手记'}
function edit(w,m,patch={}){
  const next=appendMemory(w,null,{...m,version:m.version+1,...patch})
  validateBranchAppend(w,next,null)
  return {...next,revision:next.revision+1}
}
function add(w,m){return edit(appendMemory(w,null,m),m,{status:'confirmed'})}
const main=add(add(add(base,rule),{...rule,id:'p',kind:'preference'}),{...rule,id:'x',branch:'番外'})
const blue=main.memories[1]
const text=(w,b='B',p='主线')=>effectiveMemories(w,p,b).map(m=>m.text)
const w=createMemoryBranch(main,null,'主线','B')
const fork=w.memoryBranches[0]
assert.deepEqual(fork.baseline,[{id:'r',version:2}])
assert.equal(fork.baseRevision,main.revision)
assert.deepEqual(memoryExperiments(w,'主线'),[fork])
assert.deepEqual(effectiveMemories(w,'主线'),[blue,main.memories[3]])
assert.deepEqual(effectiveMemories(w,'番外'),[main.memories[5]])
assert.deepEqual(effectiveMemories(w,'主线','B'),[blue])
assert.deepEqual(text(w,'B','番外'),[])
assert.deepEqual(text(w,'未知'),[])
assert.deepEqual(main.memoryBranches,undefined)
for(const [parent,name] of [['主线','主线'],['主线','番外'],['主线','B'],['主线',''],['主线','C'.repeat(81)],['B','C'],['未知','C']])
  assert.throws(()=>createMemoryBranch(w,null,parent,name))
const redDraft=edit(w,blue,{status:'draft',text:'红徽章'})
assert.deepEqual(text(redDraft),[])
const red=edit(redDraft,redDraft.memories.at(-1),{status:'confirmed'})
assert.deepEqual(text(red),['蓝徽章'])
assert.deepEqual(text(add(red,{...rule,id:'new',text:'灰帽子'})),['蓝徽章'])
assert.deepEqual(text(edit(red,red.memories.at(-1),{status:'archived'})),[])
assert.throws(()=>edit(w,blue,{status:'draft',branch:'B'}))
const hidden=decideRule(red,null,'B','r','hide')
assert.deepEqual(text(hidden),[])
assert.deepEqual(text(hidden,undefined,'番外'),[])
assert.deepEqual(text(decideRule(hidden,null,'B','r','restore')),['蓝徽章'])
const draft=decideRule(red,null,'B','r','replace','绿徽章')
const green=draft.memories.at(-1)
assert.equal(green.branch,'B')
assert.equal(green.status,'draft')
assert.equal(branchRows(draft,draft.memoryBranches[0])[0].pending.id,green.id)
assert.deepEqual(text(draft),['蓝徽章'])
const ok=edit(draft,green,{status:'confirmed'})
assert.deepEqual(text(ok),['绿徽章'])
assert.equal(effectiveMemories(ok,'主线')[0].text,'红徽章')
assert.deepEqual(text(createMemoryBranch(ok,null,'主线','C'),'C'),['红徽章'])
assert.throws(()=>edit(ok,ok.memories.at(-1),{status:'draft',reveal:0}))
assert.throws(()=>edit(ok,ok.memories.at(-1),{status:'draft',branch:'主线'}))
const stopped=edit(ok,ok.memories.at(-1),{status:'archived'})
assert.deepEqual(text(stopped),[])
assert.deepEqual(text(decideRule(stopped,null,'B','r','restore')),['蓝徽章'])
assert.deepEqual(text(decideRule(ok,null,'B','r','hide')),[])
assert.deepEqual(text(decideRule(ok,null,'B','r','restore')),['蓝徽章'])
for(const patch of [{baseline:[]},{parent:'番外'},{name:'A'},{baseRevision:0},{baseline:[{id:'x',version:2}]},
  {changes:[{action:'replace',id:'r',replacementId:'x',revision:w.revision}]}]){
  assert.throws(()=>validateBranchAppend(w,{...w,memoryBranches:[{...fork,...patch}]},null))
}
assert.throws(()=>validateBranchAppend(w,{...w,memoryBranches:[]},null))
assert.throws(()=>validateBranchAppend(main,{...w,memoryBranches:[{...fork,baseline:[{id:'r',version:1}]}]},null))
assert.throws(()=>validateBranchAppend(hidden,red,null))
assert.throws(()=>validateBranchAppend(red,{...draft,memories:red.memories},null))
const linked={...base,entities:[{id:'dog',source:{chapter:1,version:1}}],memories:[{...blue,entityId:'dog'}]}
assert.deepEqual(createMemoryBranch(linked,null,'主线','B').memoryBranches[0].baseline,[])
console.log('PASS 试验分支冻结、停用、独立替代、显式恢复、拒绝篡改及跨线引用')
