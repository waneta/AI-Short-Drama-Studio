/** Scene evidence, complete roster, art continuity, environmental sheet, numeric/reference fidelity. */
import assert from 'node:assert/strict'
import {build} from 'esbuild'
const {outputFiles}=await build({stdin:{contents:`export * from './src/services/ai/sceneDesign';export * from './src/utils/sceneSheetPrompt';export {validateScenePromptOptimization} from './src/services/ai/scenePromptOptimization'`,resolveDir:process.cwd(),loader:'ts'},bundle:true,write:false,format:'esm',platform:'node',plugins:[{name:'no-network',setup(b){
 b.onResolve({filter:/^\.\/client$/},()=>({path:'client',namespace:'fixture'}))
 b.onResolve({filter:/^\.\/h3Prompt$/},()=>({path:'speech',namespace:'fixture'}))
 b.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:args.path==='client'?"export const callLLM=()=>{throw Error('Unexpected model call')}":"export const extractSpokenFromNotes=()=>[]"}))
}}]})
const m=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'))
const script={style:'cinematic',content:'**风格：**西方史诗奇幻，ARRI ALEXA 35 真人实拍。\n断桥长12米，桥头有断裂石柱，黄昏光从西方照来。深谷有花岗岩陡坡。'}
const direction={world:'西方史诗奇幻',shapeLanguage:'克制直线与岩层形状',palette:'灰蓝石材和土褐地面',materials:'花岗岩与铁件',rendering:'ARRI ALEXA 35 真人实拍'}
const scenes=[{id:'bridge',name:'断桥',description:'断桥长12米，桥头有断裂石柱',mainAnchor:'断裂石柱',lighting:'黄昏光从西方照来'},{id:'valley',name:'深谷',description:'深谷有花岗岩陡坡'}]
const assets=m.designScenes(scenes)
const design={sourceFacts:['断桥长12米'],additions:['石柱前留一片完整桥面'],layout:'沿桥轴线从桥头看向断口，石柱在入口旁，前景通向桥面，中景是断口',scale:'桥长12米，石柱高于栏杆，桥面宽于石柱基座',architecture:'石梁承托桥面，断面保留裂缝',materials:'粗糙花岗岩，栏杆接缝露出铁销',landmarks:'断裂石柱固定在桥头，断口位于桥轴线前方',lighting:'黄昏主光从西侧斜射，石柱投影朝东；没有新增灯具',continuity:'桥轴线、入口与石柱关系固定，四格同一西侧光向',stateVariants:'单一黄昏状态'}
const raw={direction,designs:assets.map((s,i)=>({sceneKey:s.sceneKey,...design,...(i?{sourceFacts:['深谷有花岗岩陡坡'],architecture:'自然地貌保留花岗岩岩层与陡坡，不增添建筑'}:{})}))}
const result=m.normalizeSceneDesign(raw,assets,script.content,direction)
assert.equal(result.designs.size,2);assert.equal(result.direction,direction)
for(const mutate of [r=>r.designs.pop(),r=>r.designs[1].sceneKey='scene:bridge',r=>r.designs[1].sceneKey='scene:invented',r=>r.designs[0].sourceFacts=['桥长88米'],r=>r.designs[0].sourceFacts=[],r=>r.designs[0].additions='没有分离',r=>r.designs[0].layout='',r=>r.designs[0].scale='',r=>r.designs[0].lighting='',r=>r.designs[0].continuity='',r=>r.direction.world='中式宫廷']) {
 const invalid=structuredClone(raw);mutate(invalid);assert.throws(()=>m.normalizeSceneDesign(invalid,assets,script.content,direction))
}
const original=structuredClone(scenes),designed=m.applySceneDesign(scenes[0],result.designs.get('scene:bridge'))
assert.deepEqual(scenes,original);assert(designed.description.includes(scenes[0].description));assert(designed.description.includes('空间布局'));assert(designed.description.includes('状态变化'))
script.assetArtDirection=direction
const prompt=m.compileSceneSheetPrompt(designed,script)
for(const text of ['空间布局','尺度关系','建筑与地形','材质与表面','核心地标','光源位置','西方史诗奇幻','ARRI ALEXA 35 真人实拍','12米','世界方向','同一天气状态','真实环境背景'])assert(prompt.includes(text),text)
assert(!prompt.includes('#FFFFFF'));assert(!prompt.includes('纯白'));assert(!prompt.includes('中性均匀'));assert(!prompt.includes('青橙'))
const source=prompt+'\n使用参考 @1 的空间，保留刻字“桥”。'
const reformatted=m.stripSceneViewEnumeration(source)+'\n细化石块接缝与固定光向。'
assert(!reformatted.includes('2. 主锚近景'));m.validateScenePromptOptimization(source,reformatted)
for(const [from,to] of [['16:9','9:16'],['12米','15米'],['@1','@2'],['“桥”','“谷”'],['「断桥」','「深谷」']])assert.throws(()=>m.validateScenePromptOptimization(source,reformatted.replaceAll(from,to)))
const incomplete='1. 全景空镜；2. 主锚近景。桥长12米。';assert.equal(m.stripSceneViewEnumeration(incomplete),incomplete)
const legacy='16:9，从左到右、从上到下正好四格：\n1. 全景空镜（断桥）\n2. 主锚特写（石柱）\n3. 地面 / 站位区\n4. 光源或次锚（黄昏）'
m.validateScenePromptOptimization(legacy,m.stripSceneViewEnumeration(legacy))
assert(m.sceneDesignSystem.includes('自然环境'));assert(m.sceneDesignSystem.includes('逐字段原样沿用'))
console.log('PASS 场景完整名单/原文证据/结构字段/全片方向校验，空间与真实尺度保留，环境四宫格与光向、视图排版及真实数值/引用保护')
