/** Regressions for stable save reconciliation and cached media lookup correctness. */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'
import {reactive,watch,nextTick} from 'vue'
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'juliu-canvas-regression-')),bundle=path.join(temp,'modules.mjs')
await build({stdin:{contents:"export {WorkspaceStore} from './scripts/workspaces/store';export {mergeProjectChanges} from './src/services/executor/merge';export {reconcileSnapshot} from './src/services/storage/reconcile'",resolveDir:process.cwd(),loader:'ts'},bundle:true,packages:'external',platform:'node',format:'esm',target:'node22',outfile:bundle})
const {WorkspaceStore,mergeProjectChanges,reconcileSnapshot}=await import(pathToFileURL(bundle).href)
const clone=value=>JSON.parse(JSON.stringify(value))
const live=reactive({id:'p1',name:'项目',storageRevision:1,canvas:{nodes:[{id:'n1',position:{x:1,y:2},data:{label:'图片',prompt:'初始',outputAssetId:'a1'}},{id:'n2',position:{x:3,y:4},data:{prompt:'其他'}}],edges:[],groups:[]},script:{content:'剧本'},agentState:{messages:[]}})
const graph=live.canvas,node=live.canvas.nodes[0],data=node.data,nodes=live.canvas.nodes,other=nodes[1]
let replacements=0;watch(()=>live.canvas,()=>replacements++)
const submitted=clone(live),saved={...clone(live),storageRevision:2,folderPath:'/fixture/p1'}
reconcileSnapshot(live,mergeProjectChanges(submitted,saved,live));await nextTick()
assert.equal(live.canvas,graph);assert.equal(live.canvas.nodes,nodes);assert.equal(live.canvas.nodes[0],node);assert.equal(live.canvas.nodes[0].data,data);assert.equal(replacements,0);assert.equal(live.storageRevision,2)
const baseline=clone(live);live.canvas.nodes[0].data.prompt='保存请求期间继续输入'
const remote=clone(baseline);remote.canvas.nodes[1].data.outputAssetId='new-image';remote.storageRevision=3
reconcileSnapshot(live,mergeProjectChanges(baseline,remote,live))
assert.equal(live.canvas.nodes[0].data.prompt,'保存请求期间继续输入');assert.equal(live.canvas.nodes[1].data.outputAssetId,'new-image');assert.equal(live.canvas.nodes[1],other)
const changed=clone(live);changed.canvas.nodes.reverse();delete changed.script
reconcileSnapshot(live,changed);assert.equal(live.canvas.nodes[0].id,'n2');assert.equal('script' in live,false)
const protectedTarget={};reconcileSnapshot(protectedTarget,JSON.parse('{"__proto__":{"polluted":true},"ok":1}'));assert.equal({}.polluted,undefined);assert.equal(protectedTarget.ok,1)
console.log('PASS save responses retain graph/node identity; concurrent edits, generated results, reorder and deletion remain correct')
const root=path.join(temp,'workspaces'),store=new WorkspaceStore(root)
const p=id=>({id,name:id,shots:[],subjects:[],scenes:[],timeline:[],settings:{},canvas:{nodes:[],edges:[],groups:[]},createdAt:1,updatedAt:1})
await store.saveProject(p('p1'));await store.saveProject(p('p2'))
const meta={id:'a1',projectId:'p1',kind:'image',filename:'old.png',mimeType:'image/png',size:4,createdAt:1,source:'uploaded'}
const upload=async(target,asset)=>{const plan=await target.beginUpload(asset,4);await target.upload(plan.id,false,(async function*(){yield Buffer.from('data')})());await target.commitUpload(plan.id)}
await upload(store,meta);await store.assets()
let scans=0;const projects=store.projects.bind(store);store.projects=async()=>{scans++;return projects()}
await Promise.all(Array.from({length:30},()=>store.assetFile('a1')));assert.equal(scans,0)
const writer=new WorkspaceStore(root);await writer.updateAsset('a1',{filename:'new.png'});assert.equal((await store.asset('a1')).filename,'new.png')
await writer.deleteAsset('a1');assert.equal(await store.asset('a1'),undefined)
await upload(writer,{...meta,projectId:'p2'});assert.equal((await store.asset('a1')).projectId,'p2')
const cachedList=await store.manifest(path.join(root,'p2'));cachedList.push({...meta,id:'not-published'});assert.equal((await store.manifest(path.join(root,'p2'))).some(a=>a.id==='not-published'),false)
await writer.deleteProject('p2');assert.equal(await store.asset('a1'),undefined);assert.equal(await fs.stat(path.join(root,'p2')).then(()=>true).catch(()=>false),false)
await upload(store,{...meta,id:'linked-asset',projectId:'p1'});await store.asset('linked-asset')
const manifest=path.join(root,'p1','assets','manifest.json'),outside=path.join(temp,'outside.json')
await fs.writeFile(outside,'[]');await fs.unlink(manifest);await fs.symlink(outside,manifest)
await assert.rejects(()=>store.asset('linked-asset'),/符号链接/)
console.log('PASS repeated media hits avoid project scans; external manifest changes, moves, deletes, unpublished writes and symlinks invalidate safely')
