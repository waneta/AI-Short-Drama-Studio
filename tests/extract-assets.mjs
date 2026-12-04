/** Classification regression tests, no external model or user project mutations. */
import assert from 'node:assert/strict'
import {build} from 'esbuild'
const {outputFiles}=await build({entryPoints:['src/utils/extractAssets.ts'],bundle:true,write:false,format:'esm',platform:'node'})
const {partitionExtractedAssets,hasExtractedAssetLists}=await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`)
const play='林川拔出双剑。双剑撞冰。战熊站起，马抬头。王昭君举起法杖又收回法杖。铜人说：“我决定留下。”'
const source={subjects:[{name:'林川',kind:'person'},{name:' 林川 ',kind:'person'},{name:'战熊',kind:'animal'},{name:'马',kind:'animal'},{name:'双剑',kind:'other',description:'两柄银色直剑'},{name:'铜人',kind:'other',entityType:'character',characterEvidence:'铜人说：“我决定留下。”'}],props:[{name:'双剑'},{name:'法杖'}]}
const result=partitionExtractedAssets(source,play)
assert.deepEqual(result.subjects.map(s=>s.name),['林川','战熊','马','铜人'])
assert.deepEqual(result.props.map(p=>p.name),['双剑','法杖'])
assert.equal(result.props[0].description,'两柄银色直剑')
assert.equal(source.subjects.length,6,'do not mutate model input')
assert(hasExtractedAssetLists(source))
for(const invalid of [{subjects:[]},{subjects:null,props:[]},{subjects:[{name:'林川'}],props:[]},{subjects:[],props:[null]}])assert(!hasExtractedAssetLists(invalid))
assert.deepEqual(partitionExtractedAssets({subjects:[{name:'双剑',kind:'person',entityType:'prop'}],props:[]},play).props.map(p=>p.name),['双剑'])
assert.equal(partitionExtractedAssets({subjects:[{name:'铜人',kind:'other',entityType:'character',characterEvidence:'伪造的不存在台词'}],props:[]},play).subjects.length,0)
assert.deepEqual(partitionExtractedAssets({subjects:[],props:[]},play),{subjects:[],props:[],movedToProps:[]})
console.log('PASS 角色/动物/道具分类、旧other纠正、道具去重、显式道具路由、拟人角色证据、JSON双数组校验')
