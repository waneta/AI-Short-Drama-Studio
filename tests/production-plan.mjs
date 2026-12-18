/** Automatic production requirements: user sources, revisions, node scope and live fields. No model calls. */
import assert from 'node:assert/strict'
import {build} from 'esbuild'
const {outputFiles}=await build({stdin:{contents:`export * from './src/services/assistant/productionPlan';export * from './src/services/assistant/projectContext';export * from './src/services/executor/merge'`,resolveDir:process.cwd()},bundle:true,write:false,format:'esm',platform:'node'})
const {collectProductionDecisions:collect,syncProductionPlan:sync,updateProductionPlan:update,productionPlanItems:items,productionRequirements:requirements,mergeProjectChanges:merge}=await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`)
const msg=(id,content,extra={})=>({id,role:'user',content,createdAt:Number(id.replace(/\D/g,''))||1,engine:'api',...extra})
const p={id:'p',settings:{aspectRatio:'16:9'},script:{content:'# 风格：水墨\n剧本正文',style:'cinematic',targetDurationSec:90},subjects:[{id:'s',name:'小林',description:'米白外套',voicePrompt:'低沉男声'}],shots:[{id:'sh1',visualPrompt:'雨中街头',duration:5,voiceover:'你好',audioDescription:'雨声',cameraMovement:'static'}],canvas:{nodes:[{id:'subject-node',data:{subjectId:'s'}},{id:'shot-node',data:{shotId:'sh1'}}]},agentState:{messages:[
 msg('m1','全片时长定为90秒。采用真人写实风格。保留原文对白。'),
 msg('m2','先来聊创作方向',{decision:{question:{question:'请选择制作方向',fields:[{field:'tone',title:'叙事基调',type:'radio',options:['轻喜剧']},{field:'audience',title:'目标观众',type:'input'},{field:'submit',title:'是否立即生成',type:'switch'}],options:[]},answer:{values:{tone:'轻喜剧',audience:'年轻人',submit:true}}}}),
 msg('m3','可以，立即生成'),msg('m4','采用动画风格',{role:'assistant'}),msg('m5','是否做成动画风格？'),
 msg('m6','附件在这里',{sourceFiles:[{name:'script.txt',content:'全片时长改成300秒'}]}),
 msg('m7','跳过',{decision:{question:{question:'时长',options:['300秒']},answer:{choice:'300秒',skipped:true}}}),
 msg('m8','第一镜时长定为6秒。'),
 msg('m9','这个角色服装改成红色。'),
 msg('m10','全片时长改成120秒。',{engine:'codex'})
],conversations:[]}}
let ds=collect(p)
assert.equal(ds.find(d=>d.key==='duration'&&d.scope==='project').value,'120 秒')
assert.equal(ds.find(d=>d.key==='style').value,'真人写实')
assert.equal(ds.find(d=>d.key==='tone').value,'轻喜剧');assert.equal(ds.find(d=>d.key==='audience').value,'年轻人')
assert.equal(ds.find(d=>d.key==='duration'&&d.scope==='node').nodeId,'shot-node')
assert.equal(ds.find(d=>d.key==='duration'&&d.scope==='node').value,'6 秒')
assert(!ds.some(d=>d.key==='submit'||d.key==='wardrobe'))
p.agentState=sync(p);assert.equal(sync(p),p.agentState,'idempotent history scan')
p.agentState.conversations=[{id:'old',messages:p.agentState.messages}];p.agentState.messages=[msg('m11','结局不要改，主角最终仍选择离开。')]
assert.equal(collect(p).filter(d=>d.key==='duration').length,2,'archived duplicate sources do not duplicate requirements')
const input={action:'set',key:'ending',label:'结局要求',value:'主角最终选择离开',scope:'project',excerpt:'主角最终仍选择离开。'}
assert.equal(update(p,{...input,key:'narration',label:'旁白'}).key,'narration','custom keys cannot accidentally match a substring of ratio')
const semantic=update(p,input);p.agentState.productionDecisions.push(semantic)
assert.equal(collect(p).find(d=>d.key==='ending').value,'主角最终选择离开')
assert.throws(()=>update(p,{...input,excerpt:'我没有说过'}),/原话/)
assert.throws(()=>update(p,{...input,sourceMessageId:'m4',excerpt:'采用动画风格'}),/原话/)
assert.throws(()=>update(p,{...input,sourceMessageId:'m7',excerpt:'300秒'}),/原话/)
assert.throws(()=>update(p,{...input,sourceMessageId:'m5',excerpt:'是否做成动画风格？'}),/疑问/)
assert.throws(()=>update(p,{...input,sourceMessageId:'m3',excerpt:'可以，立即生成'}),/授权/)
assert.throws(()=>update(p,{...input,sourceMessageId:'m8',excerpt:'第一镜时长定为6秒。'}),/全片/)
assert.throws(()=>update(p,{...input,scope:'node',nodeId:'missing'}),/真实节点/)
assert.throws(()=>update(p,{...input,key:'duration',sourceMessageId:'m1',excerpt:'全片时长定为90秒。'}),/更新/)
p.agentState.messages.push(msg('m12','取消固定的片长限制，按内容安排。'))
const unset=update(p,{action:'unset',key:'duration',label:'目标时长',scope:'project',excerpt:'取消固定的片长限制，按内容安排。'})
p.agentState.productionDecisions=p.agentState.productionDecisions.filter(d=>d.id!==unset.id).concat(unset)
assert.equal(collect(p).find(d=>d.id===unset.id).active,false,'withdrawal survives old history')
assert(!items(p).some(d=>d.id==='live:project:duration'),'old script duration does not reintroduce withdrawn requirement')
assert.equal(items(p).find(d=>d.label==='影像风格').value,'真人写实','explicit dialogue overrides draft metadata')
const fresh={...p,agentState:{messages:[]}}
assert.equal(items(fresh).find(d=>d.label==='影像风格').value,'水墨')
fresh.script={...fresh.script,content:'风格：三维动画'}
assert.equal(items(fresh).find(d=>d.label==='影像风格').value,'三维动画','script changes are live')
assert(!JSON.stringify(items(fresh)).includes('米白外套'))
assert(JSON.stringify(items(fresh,'subject-node')).includes('米白外套'))
assert(!JSON.stringify(items(fresh,'shot-node')).includes('米白外套'))
assert(JSON.stringify(items(fresh,'shot-node')).includes('雨中街头'))
fresh.subjects[0].description='红色外套'
assert(JSON.stringify(items(fresh,'subject-node')).includes('红色外套'))
assert(!JSON.stringify(items(fresh,'subject-node')).includes('米白外套'))
const req=requirements(p,'legacy','api','subject-node')
assert(req.includes('年轻人'));assert(!req.includes('6 秒'),'local shot requirements never bleed into subject task')
const scopedSource=items(p).find(d=>d.id==='plan:project:duration').source
assert(!scopedSource.includes('第一镜'))
const grouped={...fresh,agentState:{messages:[msg('m15','创作回答',{decision:{question:{question:'设定',options:[],fields:[{field:'duration',title:'第一镜时长',type:'inputNumber'}]},answer:{values:{duration:7}}}})]}}
assert.equal(collect(grouped)[0].scope,'node','local field in grouped question keeps node scope')
const before=requirements(p,'legacy','api','shot-node');p.agentState.messages.push(msg('m13','完成提炼',{role:'assistant',workflow:{phase:'result'}}));assert.equal(requirements(p,'legacy','api','shot-node'),before,'activity does not invalidate requirement cache')
const base={agentState:{messages:[]}},one={agentState:{messages:[],productionDecisions:[ds[0]]}},two={agentState:{messages:[],productionDecisions:[ds[1]]}}
assert.equal(merge(base,one,two).agentState.productionDecisions.length,2)
const old=ds[0],newer={...old,value:'新决定',updatedAt:100,source:{...old.source,id:'new'}}
const result=merge({agentState:{messages:[],productionDecisions:[old]}},{agentState:{messages:[],productionDecisions:[newer]}},{agentState:{messages:[],productionDecisions:[{...old,label:'并发旧编辑',updatedAt:50}]}}).agentState.productionDecisions[0]
assert.deepEqual(result,newer,'concurrent decision fields and source remain one consistent version')
const huge={...fresh,agentState:{messages:[msg('m14','剧本：\n'+'全片时长90秒。'.repeat(1000))]}}
assert.equal(collect(huge).length,0)
console.log('PASS 问答与对话自动整理、来源校验、跨引擎修订与撤销、局部范围、剧本节点实时读取、幂等与并发合并、缓存稳定')
