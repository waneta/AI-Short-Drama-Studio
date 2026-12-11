/** Asset design provenance, roster validation and tailored sheet prompts. No model requests. */
import assert from 'node:assert/strict'
import {build} from 'esbuild'
const {outputFiles}=await build({stdin:{contents:`export * from './src/services/ai/assetDesign';export * from './src/utils/assetSheetPrompt'`,resolveDir:process.cwd(),loader:'ts'},bundle:true,write:false,format:'esm',platform:'node'})
const m=await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`)
const script={style:'cinematic',content:'**风格：**西方史诗奇幻，ARRI ALEXA 35 真人实拍，黄昏逆光。\n林川穿米白外套，骑战熊。双剑是成对银色直剑。\n林川说：“我想画水彩。”'}
const subject={id:'s',name:'林川',kind:'person',description:'穿米白外套'}
const prop={id:'p',name:'双剑',description:'成对银色直剑'}
const assets=m.designAssets([subject],[prop])
const direction={world:'西方史诗奇幻',shapeLanguage:'直线剪影与克制圆弧连接',palette:'米白主体，深褐连接件',materials:'亚麻与锻造钢',rendering:'真人实拍'}
const design={sourceFacts:['林川穿米白外套'],additions:['外套以皮革扣袢固定'],silhouette:'修长直筒轮廓',construction:'亚麻内衬、外套和皮革扣袢分层，腋下留活动褶',palette:'米白衣身，深褐扣袢',materials:'亚麻布纹与哑光皮革',distinctiveFeatures:'斜向门襟和双道扣袢',continuity:'各视图维持门襟方向、扣袢数量与位置'}
const raw={direction,designs:[{assetKey:'subject:s',...design},{assetKey:'prop:p',...design,sourceFacts:['成对银色直剑'],additions:['两柄剑护手各用不同端帽'],silhouette:'成对直剑，刃长相同',construction:'钢刃穿过护手与木握柄，尾端铆接固定',palette:'银刃、黑柄',materials:'锻造钢、黑色皮革缠柄',distinctiveFeatures:'同款双剑以护手端帽区分'}]}
const result=m.normalizeAssetDesign(raw,assets,script.content)
assert.equal(result.designs.size,2)
assert.deepEqual(result.direction,direction)
const original=structuredClone(subject),designed=m.applyAssetDesign(subject,result.designs.get('subject:s'))
assert.deepEqual(subject,original)
assert(designed.description.includes('穿米白外套'),'retain explicit appearance even when design fields omit it')
for(const mutate of [r=>r.designs.pop(),r=>r.designs[1].assetKey='subject:s',r=>r.designs[1].assetKey='prop:invented',r=>r.designs[0].sourceFacts=['林川脸上有疤'],r=>r.designs[0].sourceFacts=[],r=>r.designs[0].construction='',r=>r.designs[0].additions='未区分补全',r=>delete r.direction.materials]) {
 const invalid=structuredClone(raw);mutate(invalid);assert.throws(()=>m.normalizeAssetDesign(invalid,assets,script.content))
}
script.assetArtDirection=direction
const p={script,subjects:[designed],props:[m.applyAssetDesign(prop,result.designs.get('prop:p'))],shots:[]}
const human=m.compileAssetSheetPrompt(designed,'subject',script),pair=m.compileAssetSheetPrompt(p.props[0],'prop',script)
const animal=m.compileAssetSheetPrompt({id:'bear',kind:'animal',name:'战熊',description:'棕熊，配有骑乘鞍具'},'subject',script)
assert(human.includes('全身背面'));assert(human.includes('服装结构'));assert(human.includes('米白外套'))
assert(animal.includes('四足和尾部完整'));assert(!animal.includes('中性站姿'))
assert(pair.includes('成套物件全套同框'));assert(pair.includes('每格保持相同件数'));assert(!pair.includes('面部或身份'))
for(const prompt of [human,pair,animal]) {
 assert(prompt.includes('西方史诗奇幻'));assert(prompt.includes('ARRI ALEXA 35 真人实拍'))
 assert(!prompt.includes('黄昏逆光'));assert(!prompt.includes('水彩'))
 assert.equal(prompt.match(/#FFFFFF/g)?.length,1);assert(prompt.includes('各视图清晰合焦'))
 assert(!prompt.includes('青橙或暖冷对比调色'))
}
assert.equal(m.assetStyleBrief({content:'林川说：“水彩风格”。'}),'')
console.log('PASS 美术原文证据/补全、完整名单与字段校验、保留外貌事实、人物/动物/成套道具模板、明确媒介与中性白底')

const context={style:'真人实拍',direction}
const readySubject=await m.completeAssetDesign(subject,result.designs.get('subject:s'),context)
const readyProp=await m.completeAssetDesign(prop,result.designs.get('prop:p'),context)
let prepared=await m.prepareAssetDesigns([{...subject,id:'new-s'}],[{...prop,id:'new-p'}],[readySubject],[readyProp],context,script.content)
assert.equal(prepared.pending.length,0,'generated ids do not invalidate unchanged design')
assert.equal(prepared.reused.length,2)
prepared=await m.prepareAssetDesigns([subject],[prop],[{...readySubject,description:'用户指定保留长发'}],[readyProp],context,script.content)
assert.equal(prepared.pending.length,1);assert.equal(prepared.pending[0].name,'林川');assert.equal(prepared.pending[0].appearanceOverride,'用户指定保留长发')
const overridden=await m.completeAssetDesign(subject,result.designs.get('subject:s'),context,{...readySubject,description:'用户指定保留长发'})
prepared=await m.prepareAssetDesigns([subject],[prop],[overridden],[readyProp],context,script.content)
assert.equal(prepared.pending.length,0,'retained override must not invalidate on every retry')
for(const changedContext of [{...context,style:'水彩'},{...context,direction:{...direction,palette:'蓝色'}}]){
 prepared=await m.prepareAssetDesigns([subject],[prop],[readySubject],[readyProp],changedContext,script.content)
 assert.equal(prepared.pending.length,2,'shared style/direction changes invalidate all assets')
 assert.equal(prepared.subjects[0].description,readySubject.description,'keep previous completed appearance while pending')
}
for(const patch of [{referenceAssetIds:['new-image']},{description:'手工改外观'}]){
 prepared=await m.prepareAssetDesigns([subject],[prop],[{...readySubject,...patch}],[readyProp],context,script.content)
 assert.equal(prepared.pending.length,1);assert.equal(prepared.reused[0].name,'双剑')
}
prepared=await m.prepareAssetDesigns([{...subject,stateVariants:'披风'}],[prop],[readySubject],[readyProp],context,script.content)
assert.equal(prepared.pending.length,1,'visual states are design inputs')
prepared=await m.prepareAssetDesigns([subject],[prop],[{...readySubject,visualDesign:undefined}],[readyProp],context,script.content)
assert.equal(prepared.pending.length,1,'cache without complete design cannot be reused')
prepared=await m.prepareAssetDesigns([subject],[prop],[readySubject],[readyProp],context,'双剑是成对银色直剑。林川穿黑色长袍。')
assert.equal(prepared.pending.length,1,'removed source evidence invalidates the affected design')
assert.equal(await m.assetInputKey({a:1,b:{c:2,d:3}}),await m.assetInputKey({b:{d:3,c:2},a:1}))
console.log('PASS 逐资产缓存：跨生成ID复用、手改外貌和参考图只重做受影响资产、风格方向变更、原文证据失效与不完整缓存')

prepared=await m.prepareAssetDesigns([subject],[prop],[{...readySubject,description:'用户指定外貌请保留'}],[readyProp],{...context,style:'水彩'},script.content)
assert.equal(prepared.subjects[0].description,'用户指定外貌请保留','failed design must not erase an existing manual override')
console.log('PASS 待完善期间保留既有外貌和用户修改，失败后重试可继续使用')
