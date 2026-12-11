/** Geometry previews must never serialize payloads or mutate persisted graph objects. */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'juliu-drag-geometry-')),bundle=path.join(temp,'geometry.mjs')
await fs.symlink(path.resolve('node_modules'),path.join(temp,'node_modules'),'dir')
await build({stdin:{contents:"export {cloneGraphGeometry,fitCustomGroupBounds,syncGroups} from './src/services/canvas/editing'",resolveDir:process.cwd(),loader:'ts'},plugins:[{name:'unused-layout',setup(b){b.onResolve({filter:/^\.\/layout$/},()=>({path:'layout',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:"export function absoluteCanvasPosition(){throw Error('layout is outside this geometry test')}",loader:'js'}))}}],bundle:true,packages:'external',platform:'node',format:'esm',target:'node22',outfile:bundle})
const {cloneGraphGeometry,fitCustomGroupBounds,syncGroups}=await import(pathToFileURL(bundle).href)
const node=(id,parentGroupId,position,type='imageGen',data={})=>({id,parentGroupId,position,type,status:'idle',data:{label:id,prompt:'long content '.repeat(1000),...data}})
const graph={nodes:[node('outer',undefined,{x:100,y:100},'groupFrame',{kind:'custom',width:700,height:700}),node('inner','outer',{x:28,y:46},'groupFrame',{kind:'custom',width:320,height:250}),node('moving','inner',{x:28,y:46}),node('sibling','inner',{x:300,y:46}),node('uncle','outer',{x:500,y:300}),node('unrelated',undefined,{x:1200,y:100})],edges:[{id:'edge',source:'moving',target:'sibling'}],groups:[]}
const absolute=(nodes,id)=>{let x=0,y=0,node=nodes.find(n=>n.id===id);while(node){x+=node.position.x;y+=node.position.y;node=nodes.find(n=>n.id===node.parentGroupId)}return {x,y}}
const original=JSON.stringify(graph),world=id=>absolute(graph.nodes,id)
const beforeMoving=world('moving'),beforeSibling=world('sibling'),beforeUncle=world('uncle')
let serializations=0;const stringify=JSON.stringify
JSON.stringify=(...args)=>{serializations++;return stringify(...args)}
let preview
try{preview=cloneGraphGeometry(graph)}finally{JSON.stringify=stringify}
assert.equal(serializations,0)
assert.notEqual(preview.nodes,graph.nodes)
for(let i=0;i<graph.nodes.length;i++){
 assert.notEqual(preview.nodes[i],graph.nodes[i]);assert.notEqual(preview.nodes[i].position,graph.nodes[i].position)
 if(graph.nodes[i].type==='groupFrame')assert.notEqual(preview.nodes[i].data,graph.nodes[i].data)
 else assert.equal(preview.nodes[i].data,graph.nodes[i].data)
}
preview.nodes.find(n=>n.id==='moving').position.x-=220
fitCustomGroupBounds(preview,['moving']);syncGroups(preview)
assert.equal(JSON.stringify(graph),original)
const result=id=>absolute(preview.nodes,id)
assert.deepEqual(result('moving'),{x:beforeMoving.x-220,y:beforeMoving.y})
assert.deepEqual(result('sibling'),beforeSibling);assert.deepEqual(result('uncle'),beforeUncle)
assert.deepEqual(preview.edges,graph.edges)
console.log('PASS drag preview makes no payload serialization; original positions/frame dimensions remain intact; nested frame expansion preserves stationary siblings and connections')
