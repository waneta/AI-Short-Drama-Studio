/** Native tool-stream fixture -> real canvas deletion, persistence, undo and approval recovery. */
import assert from 'node:assert/strict'
import {createServer} from 'vite'
import {createRequire} from 'node:module'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
const require=createRequire(import.meta.url),{chromium}=require(process.env.JULIU_PLAYWRIGHT_PATH||'playwright')
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'juliu-canvas-deletion-'))
process.env.JULIU_WORKSPACE_DIR=path.join(temp,'workspaces');process.env.JULIU_AGENT_DATA_DIR=path.join(temp,'agent')
let vite,browser
try {
 vite=await createServer({mode:'web',envDir:path.resolve('scripts/pack-env'),cacheDir:path.join(temp,'vite-cache'),server:{port:5211,strictPort:true}});await vite.listen()
 browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
 const page=await browser.newPage({viewport:{width:1600,height:1100}}),errors=[]
 page.on('pageerror',e=>errors.push(e.message))
 await page.goto('http://127.0.0.1:5211');await page.waitForFunction(()=>!!document.querySelector('#app')?.__vue_app__)
 const id=await page.evaluate(async()=>{
  const {useProjectStore,useSettingsStore}=await import('/src/stores/index.ts'),{rebuildCanvasGraph}=await import('/src/services/canvas/layout.ts')
  localStorage.setItem('aicut:guide:canvas','done')
  const p=useProjectStore();await p.createNamed('删除流程节点回归')
  useSettingsStore().update({assistantEngine:'api',llm:{baseUrl:'http://127.0.0.1:9/v1',apiKey:'fixture',model:'fixture'}})
  p.current.script={...p.current.script,content:'# 剧本原文',playReady:true}
  p.current.subjects=['王昭君','干将','莫邪','战熊','马','双剑'].map((name,i)=>({id:'s'+i,name,kind:i<3?'person':i<5?'animal':'other',description:name}))
  p.current.props=[{id:'p1',name:'法杖',description:'银色法杖'}]
  p.addCanvasNode({id:'script',type:'script',position:{x:0,y:0},data:{label:'完整剧本'},status:'idle'})
  p.setCanvas(rebuildCanvasGraph(p.current,true))
  p.addCanvasNode({id:'keep',type:'imageGen',position:{x:900,y:0},data:{label:'保留的自由节点',referenceSourceNodeIds:['subject:s0'],referenceImageOrder:['node:subject:s0']},status:'idle'})
  await p.save();await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push('/studio');return p.current.id
 })
 await page.locator('.vue-flow').waitFor()
 const scope=await page.evaluate(async()=>{
  const {deletionAuthorized}=await import('/src/services/assistant/deletionAuthorization.ts'),{useProjectStore}=await import('/src/stores/index.ts')
  const p=useProjectStore().current,ids=p.canvas.edges.filter(e=>e.source==='script').map(e=>e.target)
  return [deletionAuthorized('删除剧本节点的子节点，我准备重新来一遍流程，重新点击提炼角色',p,ids),deletionAuthorized('删除剧本节点的子节点',p,[...ids,'keep']),deletionAuthorized('不要删除剧本节点的子节点',p,ids),deletionAuthorized('删除王昭君节点',p,['subject:s0']),deletionAuthorized('删除 subject:s01',p,['subject:s0'])]
 })
 assert.deepEqual(scope,[true,false,false,true,false])
 async function turn(text,steps,approval='allow') {
  return page.evaluate(async({text,steps,approval})=>{
   const original=window.fetch,results=[];let stream,index=0,approvals=0
   const encoder=new TextEncoder(),send=e=>stream.enqueue(encoder.encode(JSON.stringify(e)+'\n'))
   const next=()=>setTimeout(()=>{
    if(index===steps.length){send({type:'done',text:'验收完成',model:'fixture'});stream.close();return}
    const step=steps[index],callId='step-'+index
    send({type:'tool',callId,name:step.tool,action:step})
    if(approval==='timeout'&&index===0)setTimeout(()=>send({type:'tool_cancel',callId,message:'工具执行超时，请先查询实际状态再决定是否继续'}),30)
   },10)
   window.fetch=async(input,init)=>{
    if(String(input)==='/__juliu-agent/run')return new Response(new ReadableStream({start(c){stream=c;send({type:'started',runId:'fixture',token:'fixture'});next()}}),{headers:{'Content-Type':'application/x-ndjson'}})
    if(String(input)==='/__juliu-agent/tool-result'){
     const body=JSON.parse(init.body);results.push(body.result);index++;next();return new Response('{}',{headers:{'Content-Type':'application/json'}})
    }
    return original(input,init)
   }
   try {
    const {runAssistantTurn}=await import('/src/services/assistant/codexEngine.ts')
    await runAssistantTurn([],text,()=>{},{canvasChat:true,autonomy:'gated',approve:async(description,signal)=>{
     approvals++
     if(approval==='timeout')return new Promise(resolve=>signal.addEventListener('abort',()=>resolve(false),{once:true}))
     return approval!=='deny'
    }})
    const {useProjectStore}=await import('/src/stores/index.ts');const p=useProjectStore();await p.save()
    return {results,approvals,subjects:p.current.subjects,props:p.current.props,nodes:p.current.canvas.nodes,edges:p.current.canvas.edges,script:p.current.script.content}
   } finally {window.fetch=original}
  },{text,steps,approval})
 }
 const children=['subject:s0','subject:s1','subject:s2','subject:s3','subject:s4','subject:s5','prop:p1']
 const read={tool:'canvas_query',operation:'getCanvasEdges',args:{nodeIds:['script']}}
 const removed=await turn('删除剧本节点的子节点，我准备重新来一遍流程，重新点击提炼角色',[read,{tool:'canvas_edit',operation:'deleteNodes',args:{nodeIds:children}},read])
 assert.equal(removed.approvals,0);assert(removed.results.every(r=>r.success));assert.equal(removed.subjects.length,0);assert.equal(removed.props.length,0)
 assert(removed.nodes.some(n=>n.id==='script'));assert(removed.nodes.some(n=>n.id==='keep'));assert(removed.nodes.some(n=>n.id==='export'))
 assert(!removed.nodes.some(n=>children.includes(n.id)));assert.equal(removed.script,'# 剧本原文')
 assert.deepEqual(removed.nodes.find(n=>n.id==='keep').data.referenceSourceNodeIds,[])
 assert.deepEqual(removed.nodes.find(n=>n.id==='keep').data.referenceImageOrder,[])
 let saved
 for(let i=0;i<100;i++){saved=JSON.parse(await fs.readFile(path.join(temp,'workspaces',id,'project.json'),'utf8'));if(!saved.subjects.length&&!saved.props.length)break;await new Promise(r=>setTimeout(r,50))}
 assert.equal(saved.subjects.length,0);assert.equal(saved.props.length,0)
 console.log('PASS 明确删除剧本子节点不重复确认；7个节点与对应数据、连线和引用一起移除，剧本/自由节点/素材保留且落盘')
 // Exercise the real canvas history rather than constructing a replacement project.
 await page.evaluate(()=>document.activeElement?.blur());await page.keyboard.press('Control+z')
 await page.waitForFunction(async()=>{const {useProjectStore}=await import('/src/stores/index.ts');const p=useProjectStore().current;return p.subjects.length===6&&p.props.length===1})
 console.log('PASS 撤销恢复被删角色、道具、节点和连接')
 const rename={tool:'canvas_edit',operation:'renameNodes',args:{renames:[{nodeId:'keep',label:'允许后续编辑'}]}}
 const denied=await turn('查看画布，暂不决定修改范围',[{tool:'canvas_edit',operation:'deleteNodes',args:{nodeIds:['keep']}},read,rename,read],'deny')
 assert.equal(denied.approvals,1);assert.deepEqual(denied.results.map(r=>r.success),[false,true,false,true]);assert(denied.nodes.some(n=>n.id==='keep'))
 console.log('PASS 主动拒绝后停止修改，状态查询仍可执行')
 const timeout=await turn('查看并整理自由节点',[{tool:'canvas_edit',operation:'deleteNodes',args:{nodeIds:['keep']}},read,rename],'timeout')
 assert.equal(timeout.approvals,1);assert.deepEqual(timeout.results.map(r=>r.success),[false,true,true]);assert(timeout.results[0].content.includes('超时'));assert(!timeout.results[0].content.includes('拒绝'))
 assert.equal(timeout.nodes.find(n=>n.id==='keep').data.label,'允许后续编辑')
 console.log('PASS 确认超时不会被记成用户拒绝；可继续回查和执行已授权编辑')
 const guards=await page.evaluate(async()=>{
  const {editCanvas}=await import('/src/services/canvas/canvasOperations.ts'),{useProjectStore}=await import('/src/stores/index.ts'),{rebuildCanvasGraph}=await import('/src/services/canvas/layout.ts')
  const p=useProjectStore().current,notes=[]
  for(const id of ['script','group-subjects','export'])try{editCanvas(p,'deleteNodes',{nodeIds:[id]},[])}catch(e){notes.push(e.message)}
  p.canvas.nodes.find(n=>n.id==='subject:s0').status='running'
  try{editCanvas(p,'deleteNodes',{nodeIds:['subject:s0']},[])}catch(e){notes.push(e.message)}
  p.canvas.nodes.find(n=>n.id==='subject:s0').status='idle'
  const plan=editCanvas(p,'deleteNodes',{nodeIds:['subject:s0']},[])
  const rebuilt=rebuildCanvasGraph({...p,...plan.entities,shots:plan.shots,canvas:plan.graph},true)
  return {notes,resurrected:rebuilt.nodes.some(n=>n.id==='subject:s0'),original:p.subjects.length}
 })
 assert.equal(guards.notes.length,4);assert(!guards.resurrected);assert.equal(guards.original,6)
 assert.deepEqual(errors,[])
 console.log('PASS 剧本/固定分组/导出/运行中节点受保护，规划无副作用，重建不会复活已删实体')
 console.log('Evidence:',temp,'(isolated workspace and synthetic tool stream)')
} finally {await browser?.close();await vite?.close()}
