/** Whole-film coverage, exact speech, world-state continuity, real asset IDs and safe media reuse. */
import assert from 'node:assert/strict'
import {build} from 'esbuild'
const {outputFiles}=await build({stdin:{contents:`export * from './src/utils/storyboardPlanning';export {generatePlannedStoryboard} from './src/services/ai/plannedStoryboard'`,resolveDir:process.cwd(),loader:'ts'},bundle:true,write:false,format:'esm',platform:'node',plugins:[{name:'synthetic-model',setup(b){b.onResolve({filter:/^\.\/client$/},()=>({path:'fixture',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export const callLLM=(input)=>globalThis.__shotModel(input)'}))}}]})
const m=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'))
const subjects=Array.from({length:10},(_,i)=>({id:'real-character-'+i,name:i===0?'林川':i===9?'阿九':'角色'+i,kind:'person',description:'米白外套，沿用既定设计',sheetPrompt:'保留手工衣扣',voicePrompt:'平缓清亮的青年声线'}))
const scenes=[{id:'real-bridge',name:'断桥',description:'通道宽3米，灰色石柱',mainAnchor:'灰色石柱',lighting:'黄昏西侧光',visualDesign:{layout:'石柱旁是原有通道',scale:'通道宽3米',architecture:'石拱承托桥面',materials:'花岗岩',landmarks:'灰色石柱',lighting:'西侧光',continuity:'固定轴线',stateVariants:'单一状态',sourceFacts:['断桥'],additions:[]}}]
const props=[{id:'real-pair',name:'双剑',description:'两柄银色直剑',sheetPrompt:'两柄同款，不变件数'}]
const assets={subjects,scenes,props}
const script='# 断桥试剑\n**风格：**西方史诗奇幻。\n## 人物\n### 林川\n不应把这行设定变成剧情。\n## 环境与场景\n### 断桥\n通道宽3米。\n## 第1场｜断桥\n林川在石柱前举起双剑。\n**阿九：**「别碰冰棱！」\n双剑撞上冰棱。\n林川收回双剑。'
const beats=m.extractStoryBeats(script,subjects,scenes)
assert.equal(beats.length,4);assert(beats.every(b=>!b.text.includes('设定')));assert.equal(beats[1].dialogues[0].speaker,'阿九');assert.equal(beats[1].dialogues[0].subjectId,'real-character-9');assert.equal(beats[1].dialogues[0].text,'别碰冰棱！')
for(const beat of beats)assert.equal(script.slice(beat.sourceStart,beat.sourceEnd),beat.text)
const inserted=m.extractStoryBeats(script.replace('林川在石柱前举起双剑。','林川轻触石柱。\n林川在石柱前举起双剑。'),subjects,scenes)
assert.deepEqual(inserted.slice(1).map(b=>b.id),beats.map(b=>b.id),'inserting a new action does not shift old source IDs')
const longText='第一句话保留原文与标点。第二句话继续保留原文与标点。第三句话也不能被概括或者随意删除。'
const longBeats=m.extractStoryBeats('## 场景一｜断桥\n**林川：**「'+longText+'」',subjects,scenes)
assert(longBeats.length>1);assert.equal(longBeats.flatMap(b=>b.dialogues).map(d=>d.text).join(''),longText)
const state=()=>({positions:Object.fromEntries(subjects.map(s=>[s.id,'灰色石柱旁的通道原位'])),gaze:Object.fromEntries(subjects.map(s=>[s.id,'看向桥面冰棱'])),propOwners:{'real-pair':'real-character-0'},environment:'黄昏西侧主光，石柱投影朝东'})
const rawPlan=()=>({shots:beats.map((b,i)=>({sourceBeatIds:[b.id],title:['举剑试探','出声阻拦','双剑撞冰','收剑凝望'][i],purpose:'呈现原文事件',cutReason:i?'视觉焦点变化':'建立空间',transition:'continuous',duration:8,sceneId:'real-bridge',subjectIds:subjects.map(s=>s.id),propIds:['real-pair'],shotSize:'中景',cameraMovement:'static',startState:state(),endState:state()}))})
const plan=m.normalizeStoryboardPlan(rawPlan(),beats,assets,32,15)
assert.equal(plan.shots[0].subjectIds.length,10);assert.equal(plan.shots[0].sceneId,'real-bridge');assert(plan.shots.every(s=>s.id.startsWith('plan_')))
for(const mutate of [r=>r.shots.pop(),r=>r.shots[1].sourceBeatIds=[beats[0].id],r=>r.shots.reverse(),r=>r.shots[0].subjectIds.push('unknown'),r=>r.shots[1].subjectIds.pop(),r=>r.shots[0].sceneId='scn_1',r=>r.shots[0].propIds=['unknown'],r=>r.shots[0].duration=9,r=>r.shots[1].startState.propOwners['real-pair']='real-character-9',r=>r.shots[1].startState.positions['real-character-0']='突然出现在断口',r=>r.shots[1].startState.environment='中午东侧光',r=>r.shots[0].endState.propOwners['real-pair']='未登记的角色']) {
 const invalid=rawPlan();mutate(invalid);assert.throws(()=>m.normalizeStoryboardPlan(invalid,beats,assets,32,15))
}
const discrete=m.storyboardDurationPolicy(5,15,[5,10,15],40)
assert.throws(()=>m.normalizeStoryboardPlan(rawPlan(),beats,assets,32,15,discrete),/当前模型限制/)
assert.throws(()=>m.storyboardDurationPolicy(5,15,[5,10,15],32),/无法用当前模型/)
assert.throws(()=>m.storyboardDurationPolicy(6,15,undefined,5),/无法用当前模型/)
const supported=rawPlan();supported.shots.forEach(s=>s.duration=10)
assert.equal(m.normalizeStoryboardPlan(supported,beats,assets,40,15,discrete).shots.reduce((n,s)=>n+s.duration,0),40)
function detailFor(shot,sourceBeats=beats) {
 const dialogue=m.shotDialogues(shot,sourceBeats)
 return {shotId:shot.id,visualPrompt:'断桥灰色石柱旁，林川穿既定米白外套，双剑保持两柄同款银色直剑，阿九在原有通道原位看向冰棱。中景保留人物与石柱的尺度关系，黄昏西侧主光让花岗岩接缝和金属表面清晰可辨。',blocking:'保持石柱旁的原有通道站位',eyeline:'看向桥面冰棱',propFocus:'双剑在林川手中，两柄同款',audioDescription:'桥面脚步与金属轻响',performance:[{start:0,end:4,action:'林川沿原有通道稳住身体并观察前方',camera:'固定中景交代关系',environment:'延续黄昏西侧光',dialogueIds:dialogue.map(d=>d.id)},{start:4,end:8,action:'人物完成该段原文动作后落到既定末态',camera:'固定机位保留空间',environment:'材质与光向保持一致',dialogueIds:[]}]}
}
const detailed=m.normalizeShotDetail(detailFor(plan.shots[1]),plan.shots[1],beats)
assert.equal(detailed.performance.length,2)
for(const mutate of [r=>r.shotId='wrong',r=>r.performance[1].start=5,r=>r.performance[1].end=9,r=>r.performance[0].dialogueIds=[],r=>r.performance[1].dialogueIds=r.performance[0].dialogueIds,r=>r.eyeline='',r=>r.visualPrompt='太短']) {
 const invalid=detailFor(plan.shots[1]);mutate(invalid);assert.throws(()=>m.normalizeShotDetail(invalid,plan.shots[1],beats))
}
const shot=(key,title)=>({id:'new-'+key,index:0,title,sourceKey:key,sourceBeatIds:[key],visualPrompt:title,videoPrompt:title+'动作',compiledVideoPrompt:title+'动作',voiceover:'',duration:8,sceneId:'real-bridge',subjectIds:['real-character-0'],propIds:['real-pair'],audioMode:'none',audioDescription:'现场声',cameraMovement:'static',extractionSignature:'art-v1',status:'draft'})
const a={...shot('a','举剑'),id:'old-a',imageAssetId:'a-image',videoAssetId:'a-video',compiledVideoPrompt:'已有手工视频稿',referenceAssetIds:['a-ref']},b={...shot('b','收剑'),id:'old-b',imageAssetId:'b-image'}
const merged=m.mergePlannedShotAssets([shot('inserted','观察'),{...shot('a','举剑'),index:1},{...shot('b','收剑'),index:2,extractionSignature:'art-v2'}],[a,b])
assert.equal(merged[0].imageAssetId,undefined);assert.equal(merged[1].id,'old-a');assert.equal(merged[1].videoAssetId,'a-video');assert.equal(merged[1].compiledVideoPrompt,'已有手工视频稿');assert.equal(merged[2].id,'old-b');assert.equal(merged[2].imageAssetId,undefined)
// Short unquoted turns must retain every sentence and their speaker, including a final unpunctuated question.
const unquoted='## 场景一｜断桥\n**阿九：** 哎，我说你们俩能不要喂狗粮了吗？到底打不打'
const shortSpeech=m.extractStoryBeats(unquoted,subjects,scenes)
assert.equal(shortSpeech.length,1);assert.equal(shortSpeech[0].dialogues[0].text,'哎，我说你们俩能不要喂狗粮了吗？到底打不打');assert.equal(shortSpeech[0].dialogues[0].subjectId,'real-character-9')
const inherited=rawPlan();inherited.shots.forEach((shot,i)=>{if(i)shot.startState='inherit';shot.endState='unchanged'})
assert.deepEqual(m.normalizeStoryboardPlan(inherited,beats,assets,32,15),plan)
const invalidFirst=rawPlan();invalidFirst.shots[0].startState='inherit';assert.throws(()=>m.normalizeStoryboardPlan(invalidFirst,beats,assets,32,15),/只有同场/)
const newArrival=structuredClone(inherited);newArrival.shots[0].subjectIds.pop();delete newArrival.shots[0].startState.positions['real-character-9'];delete newArrival.shots[0].startState.gaze['real-character-9']
assert.throws(()=>m.normalizeStoryboardPlan(newArrival,beats,assets,32,15),/缺少具体内容/,'inheritance must not invent new arrivals')
console.log('PASS 无引号多句对白不丢尾句；显式起止状态继承保留严格校验，不推测新入场资产')
const oldLegacy={...shot(undefined,'无关旧镜'),id:'legacy',imageAssetId:'must-not-move'}
assert.equal(m.mergePlannedShotAssets([shot('new','新剧情')],[oldLegacy])[0].imageAssetId,undefined)
console.log('PASS 原文条目稳定ID与完整覆盖、长对白逐字保护、超8人真实资产绑定、总时长与起止状态校验、动作时间轴及素材按原文身份匹配')
// Orchestration with synthetic text model only.
let counters,mode,latest,checkpoint,failId,reviewIssueIssued,repairActive,repairPeak,captured
const input={topic:'断桥试剑',content:script,style:'cinematic',shotDuration:8,aspectRatio:'16:9',existingSubjects:subjects,existingScenes:scenes,existingProps:props,existingAssetArtDirection:{world:'西方史诗奇幻',shapeLanguage:'克制直线',palette:'灰蓝与米白',materials:'花岗岩和钢',rendering:'真人实拍'},onShotPlanCheckpoint:cp=>{checkpoint=structuredClone(cp)},onExtractStage:(_stage,result,meta)=>{latest={result,meta}}}
function reset(nextMode='valid'){counters={plan:0,detail:0,review:0};mode=nextMode;latest=undefined;checkpoint=undefined;reviewIssueIssued=false;repairActive=0;repairPeak=0;captured=[];failId=plan.shots[2].id}
globalThis.__shotModel=async request=>{
 const system=request.messages[0].content,payload=JSON.parse(request.messages.find(m=>m.role==='user').content);captured.push(payload)
 let result
 if(system.includes('你是全片分镜导演')){counters.plan++;assert.equal(payload.assets.subjects.length,10);assert(payload.assets.scenes[0].visualDesign.layout);assert.equal(payload.art.direction.world,'西方史诗奇幻');result=payload.repairShotIds?{shots:rawPlan().shots.map((s,i)=>({...s,id:plan.shots[i].id})).filter(s=>payload.requiredShotIds.includes(s.id))}:rawPlan();if(mode==='plan-change'&&payload.repairShotIds)result.shots[0].title='明确接力动作'}
 else if(system.includes('你是单镜分镜导演')){counters.detail++;assert(payload.assets.scene.visualDesign.materials);if(mode==='transport-failure'&&payload.shot.id===failId)throw Error('Fixture detail API rejected');result=detailFor(payload.shot);if(mode==='detail-repair'&&counters.detail===1||mode==='bad-detail'&&payload.shot.id===failId||mode==='audit-failure'&&reviewIssueIssued&&payload.shot.id===plan.shots[1].id)result.eyeline='';if(mode==='multi-audit'&&reviewIssueIssued){repairActive++;repairPeak=Math.max(repairPeak,repairActive);await new Promise(resolve=>setTimeout(resolve,25));repairActive--}}
 else if(system.includes('你是全片分镜验收导演')){counters.review++;result={issues:[]};if(['audit-repair','plan-repair','plan-change','global-plan','multi-audit','audit-failure'].includes(mode)&&!reviewIssueIssued){reviewIssueIssued=true;result.issues=[{shotIds:mode==='multi-audit'?payload.plan.shots.slice(0,3).map(s=>s.id):[payload.plan.shots[1].id],stage:['plan-repair','plan-change','global-plan'].includes(mode)?'plan':'detail',scope:mode==='global-plan'?'global':'local',kind:'continuity',message:'明确手部动作与末态衔接'}]}}
 else throw Error('Unexpected model request')
 return {content:JSON.stringify(result),model:'fixture-model'}
}
reset();const result=await m.generatePlannedStoryboard(input,'fixture-model',32,15)
assert.deepEqual(counters,{plan:1,detail:4,review:1});assert.equal(result.shots.length,4);assert.equal(result.shots[1].voiceover,'阿九：别碰冰棱！');assert.equal(result.shots[1].subjectIds.length,10);assert(result.shots.every(s=>s.storyboardValidation==='verified'&&s.sourceExcerpt&&s.startState));assert.equal(latest.meta.partial,false);assert.equal(checkpoint.reviewed,true)
reset('detail-repair');await m.generatePlannedStoryboard(input,'fixture-model',32,15);assert.equal(counters.detail,5)
reset('audit-repair');await m.generatePlannedStoryboard(input,'fixture-model',32,15);assert.deepEqual(counters,{plan:1,detail:5,review:2})
reset('plan-repair');await m.generatePlannedStoryboard(input,'fixture-model',32,15);assert.deepEqual(counters,{plan:2,detail:5,review:2},'local plan repair retains three unaffected validated details')
reset('transport-failure');await assert.rejects(()=>m.generatePlannedStoryboard(input,'fixture-model',32,15),/Fixture detail API rejected/);assert.equal(checkpoint.reviewed,false);assert.equal(Object.keys(checkpoint.details).length,3)
const saved=structuredClone(checkpoint),beforeCalls={...counters};mode='valid'
await m.generatePlannedStoryboard({...input,resumeShotPlan:saved},'fixture-model',32,15)
assert.equal(counters.plan,beforeCalls.plan);assert.equal(counters.detail,beforeCalls.detail+1);assert.equal(counters.review,beforeCalls.review+1)
const oldKey=checkpoint.inputKey;await m.generatePlannedStoryboard({...input,resumeShotPlan:saved},'changed-model',32,15);assert.notEqual(checkpoint.inputKey,oldKey);assert.equal(counters.plan,beforeCalls.plan+1)
console.log('PASS 全片规划→并发细化→全片校验、结构修复、定向修复/重规划、失败断点恢复仅重试缺失镜头、模型变化使旧断点失效；无真实模型调用')

reset();const cancelled=new AbortController();cancelled.abort()
await assert.rejects(()=>m.generatePlannedStoryboard({...input,signal:cancelled.signal},'fixture-model',32,15),error=>error.name==='AbortError')
assert.deepEqual(counters,{plan:0,detail:0,review:0})
reset();let writes=0
await assert.rejects(()=>m.generatePlannedStoryboard({...input,onShotPlanCheckpoint:()=>{if(++writes>1)throw Error('运行中手工修改，停止写入')}},'fixture-model',32,15),/运行中手工修改/)
assert(counters.detail<=3,'persistence failures must not keep launching or retrying model calls');assert.equal(counters.review,0)
console.log('PASS 已取消时不调用模型；断点保存/编辑保护失败时停止提交后续镜头，不进行模型重试')

reset();await assert.rejects(()=>m.generatePlannedStoryboard({...input,allowedShotDurations:[5,10,15]},'fixture-model',32,15),/无法用当前模型/);assert.deepEqual(counters,{plan:0,detail:0,review:0})
console.log('PASS 离散时长与最短时长校验；无法组合的目标时长在请求模型前明确报错')

reset('plan-change');await m.generatePlannedStoryboard(input,'fixture-model',32,15);assert.deepEqual(counters,{plan:2,detail:7,review:2},'changed shot and its two neighbors are redetailed; the fourth is reused')
reset('global-plan');await m.generatePlannedStoryboard(input,'fixture-model',32,15);assert.deepEqual(counters,{plan:2,detail:5,review:2},'even global replanning retains identical valid shot contexts')
reset('multi-audit');await m.generatePlannedStoryboard(input,'fixture-model',32,15);assert.equal(repairPeak,3,'targeted detail repairs use the same bounded parallelism as initial details')
reset('bad-detail');await assert.rejects(()=>m.generatePlannedStoryboard(input,'fixture-model',32,15),/缺少具体内容/);assert.equal(counters.detail,5,'invalid detail gets one structural repair, not a second full pair of calls');assert.equal(Object.keys(checkpoint.details).length,3)
reset('audit-failure');await assert.rejects(()=>m.generatePlannedStoryboard(input,'fixture-model',32,15),/缺少具体内容/);assert.equal(checkpoint.details[plan.shots[1].id],undefined,'invalidated review detail is removed before repair and is not restored on failure')
const reviewFailure=structuredClone(checkpoint),failedCounters={...counters};mode='valid';await m.generatePlannedStoryboard({...input,resumeShotPlan:reviewFailure},'fixture-model',32,15);assert.equal(counters.detail,failedCounters.detail+1);assert.equal(counters.plan,failedCounters.plan)
console.log('PASS 计划局部修复仅重做受影响镜头及相邻上下文；全局重规划复用未变细化；定向修复最多并发3镜；结构修复失败不叠加重试；验收修复失败断点不复用旧错误细化')

reset();const noisySubjects=subjects.map(s=>({...s,designSheetHistoryIds:['unused-history'],visualDesignCache:{unused:'never-send'},sheetPrompt:'用户手工要求：保留手工衣扣'}))
await m.generatePlannedStoryboard({...input,existingSubjects:noisySubjects},'fixture-model',32,15)
assert(captured[0].assets.subjects.every(s=>!s.designSheetHistoryIds&&!s.visualDesignCache&&s.appearanceNotes.includes('手工衣扣')))
assert(captured[0].sourceBeats.every(b=>!('sourceStart' in b)&&!('sourceEnd' in b)))
console.log('PASS 模型上下文排除素材历史、设计缓存和原文偏移，保留手工外观要求与真实空间设计')

reset('transport-failure');await assert.rejects(()=>m.generatePlannedStoryboard(input,'fixture-model',32,15),/Fixture detail API rejected/)
const mediaCheckpoint=structuredClone(checkpoint),mediaCalls={...counters};mode='valid'
await m.generatePlannedStoryboard({...input,resumeShotPlan:mediaCheckpoint,existingSubjects:subjects.map(s=>({...s,designSheetAssetId:'new-media',designSheetHistoryIds:['old-media'],voiceRefAssetId:'new-audio'}))},'fixture-model',32,15)
assert.equal(counters.plan,mediaCalls.plan,'media generation must not invalidate an unchanged text plan');assert.equal(counters.detail,mediaCalls.detail+1)
console.log('PASS 上传音频或生成资产图不改变分镜文本断点，仅重做缺失镜头')
