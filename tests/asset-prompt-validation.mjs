/** Legacy four-view list reformatting must not fail numeric fidelity validation. */
import assert from 'node:assert/strict'
import {build} from 'esbuild'
const {outputFiles}=await build({stdin:{contents:`export {validateAssetPromptOptimization} from './src/services/ai/assetPromptOptimization';export {stripAssetViewEnumeration} from './src/utils/assetSheetPrompt'`,resolveDir:process.cwd(),loader:'ts'},bundle:true,write:false,format:'esm',platform:'node',plugins:[{name:'no-network-fixture',setup(b){
 b.onResolve({filter:/^\.\/client$/},()=>({path:'client',namespace:'fixture'}))
 b.onResolve({filter:/^\.\/h3Prompt$/},()=>({path:'speech',namespace:'fixture'}))
 b.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:args.path==='client'?"export const callLLM=()=>{throw Error('Unexpected model call')}":"export const extractSpokenFromNotes=()=>[]"}))
}}]})
const {validateAssetPromptOptimization:validate,stripAssetViewEnumeration:strip}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'))
const source='【16:9】「王昭君」四视图，画风「电影感」。\n1. 面部特写  2. 全身正面  3. 全身侧面  4. 全身背面。\n人物25岁，衣带宽2.1厘米，四格同一套衣服；附件 @1 用于锁定外貌；衣扣刻字“霜”。纯白背景（#FFFFFF）。'
const reformatted=strip(source)+'\n外袍与内衬分层，腰带从侧缝固定，领口和袖缘使用银灰色收边。'
assert(!strip(source).includes('2. 全身正面'))
validate(source,reformatted)
for(const [from,to] of [['16:9','9:16'],['25岁','26岁'],['2.1厘米','3.1厘米'],['@1','@2'],['“霜”','“雪”'],['「王昭君」','「莫邪」']])assert.throws(()=>validate(source,reformatted.replace(from,to)),undefined,`must reject changed ${from}`)
const partial='只有两张：1. 面部特写 2. 全身正面。人物25岁，配饰共4件。'
assert.equal(strip(partial),partial,'only a complete four-view template qualifies')
const quantities='16:9，剑长2.1米，1对双剑，4件配饰。'
assert.equal(strip(quantities),quantities)
const props='横向四格：1. 完整道具全貌；2. 侧面，展示厚度；3. 背面或连接结构；4. 关键功能部位近景。'
assert(!strip(props).includes('4. 关键功能'))
validate(props,strip(props))
console.log('PASS 旧角色/道具四视图序号可重新排版，画幅/真实尺寸/年龄/参考编号/刻字原文仍严格保留，无模型调用')
