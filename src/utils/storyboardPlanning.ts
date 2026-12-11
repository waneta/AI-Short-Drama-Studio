import type { Subject, Scene, StoryProp, Shot, StoryBeat, StoryDialogue, ShotWorldState, PlannedShot, StoryboardPlan, PlannedShotDetail } from '@/types'

/** Stable non-security identity; the full input checkpoint uses SHA-256 separately. */
export function storyHash(text: string): string {
  let a=0x811c9dc5,b=0x9e3779b9
  for(let i=0;i<text.length;i++){a=Math.imul(a^text.charCodeAt(i),16777619);b=Math.imul(b^text.charCodeAt(i),2246822519)}
  return (a>>>0).toString(36)+(b>>>0).toString(36)
}
const clean = (text:string) => text.replace(/^\s*>\s*/,'').replace(/\*\*/g,'').trim()
const canonical = (text:string) => clean(text).replace(/\s+/g,' ')
const sceneHeading = /^(?:场景\s*[一二三四五六七八九十百\d]|第.{1,12}场|scene\b)/i
const metadataHeading = /^(?:人物|角色|环境(?:与场景)?|场景设定|故事背景|本章承接|拍摄原则|改编原则|本章情绪线|视觉与声音基调|梗概|主题|时长|风格|美术)/
const metadataLine = /^(?:风格|视觉风格|画风|美术方向|类型|时长|建议时长|目标时长|比例|片名|标题)[：:]/
const quoteBody = (text:string) => text.replace(/^[「“"『]/,'').replace(/[」”"』]$/,'').trim()
const escapeRE = (text:string) => text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')

/** Only screenplay speech labels and explicit speaking verbs become protected dialogue. */
function speechParts(line:string,subjects:Subject[]): Array<{speaker:string;subjectId?:string;mode:'dialogue'|'voiceover';text:string}> {
  const text=clean(line).replace(/^[-*]\s+/,'')
  const label=text.match(/^([^：:\n]{1,24})[：:]\s*(.+)$/)
  const speaker=(name:string)=>subjects.find(s=>s.name===name || name.replace(/[（(].*?[）)]/g,'').trim()===s.name)
  if(label) {
    const name=label[1].trim(),subject=speaker(name),off=/旁白|画外音|画外声/.test(name)
    if(subject||off) return [{speaker:subject?.name||name,subjectId:subject?.id,mode:off?'voiceover':'dialogue',text:quoteBody(label[2])}]
  }
  const out:Array<{speaker:string;subjectId?:string;mode:'dialogue'|'voiceover';text:string}>=[]
  for(const subject of subjects) {
    const re=new RegExp(`${escapeRE(subject.name)}(?:[^。！？\\n「“"：:]{0,12})?(?:说|问|喊|答|吼|念|叫|嘀咕|低语)[道着了]?[：:]?\\s*[「“"]([^」”"]+)[」”"]`,'g')
    for(const match of text.matchAll(re))out.push({speaker:subject.name,subjectId:subject.id,mode:'dialogue',text:match[1],...{offset:match.index}})
  }
  return out.sort((a,b)=>Number((a as any).offset)-Number((b as any).offset))
}

/** Split only outside speech quotes so quoted sentences keep their speaker context. */
function splitNarrative(text:string):string[] {
  const out:string[]=[];let begin=0,depth=0,asciiQuote=false
  for(let i=0;i<text.length;i++) {
    if(text[i]==='\"')asciiQuote=!asciiQuote
    if('「“『'.includes(text[i]))depth++
    if('」”』'.includes(text[i]))depth=Math.max(0,depth-1)
    if(!depth&&!asciiQuote&&/[。！？!?；;]/.test(text[i])){if(text.slice(begin,i+1).trim())out.push(text.slice(begin,i+1));begin=i+1}
  }
  if(text.slice(begin).trim())out.push(text.slice(begin))
  return out.length?out:[text]
}

/** Keep every screenplay line, omit design bibles, and retain original offsets for inspection. */
export function extractStoryBeats(script:string,subjects:Subject[],scenes:Scene[]): StoryBeat[] {
  const lines=[...script.matchAll(/[^\n]+/g)]
  const hasScenes=lines.some(m=>/^#{1,4}\s+/.test(m[0])&&sceneHeading.test(clean(m[0].replace(/^#+\s+/,''))))
  let active=!hasScenes,skipLevel=0,sceneHint:string|undefined
  const beats:StoryBeat[]=[],occurrences=new Map<string,number>()
  for(const match of lines) {
    const raw=match[0],trimmed=raw.trim(),heading=trimmed.match(/^(#{1,4})\s+(.+)$/)
    if(heading) {
      const title=clean(heading[2]),level=heading[1].length
      if(sceneHeading.test(title)){active=true;skipLevel=0;sceneHint=scenes.find(s=>title.includes(s.name))?.id;continue}
      if(metadataHeading.test(title)){skipLevel=level;active=false;continue}
      if(skipLevel && level>skipLevel)continue
      if(skipLevel && level<=skipLevel){skipLevel=0;active=!hasScenes}
      if(level===1)continue
      if(!hasScenes)active=true
      if(!active)continue
      // Story subdivisions are retained as source, not silently discarded.
    }
    if(!active||skipLevel||!trimmed||/^[-*_]{3,}$/.test(trimmed)||metadataLine.test(clean(trimmed)))continue
    if(/^(?:内景|外景|半外景)\s*[｜|]/.test(clean(trimmed)))sceneHint=scenes.find(s=>trimmed.includes(s.name))?.id||sceneHint
    const speech=speechParts(trimmed,subjects)
    // Split long spoken turns without asking a model to rewrite or truncate them.
    const directSpeech=speech.length===1&&/^([^：:\n]{1,24})[：:]/.test(clean(trimmed))
    const spokenPieces=directSpeech && speech[0].text.length>40
      ? speech[0].text.match(/[^。！？!?；;]+[。！？!?；;]?/g) || [speech[0].text] : undefined
    const pieces=spokenPieces || (directSpeech ? [trimmed] : splitNarrative(trimmed))
    let offset=0
    for(const piece of pieces) {
      const found=raw.indexOf(piece,offset);offset=Math.max(offset,found+piece.length)
      const start=(match.index||0)+Math.max(0,found)
      const key=storyHash(`${sceneHint||''}\n${canonical(piece)}`),n=(occurrences.get(key)||0)+1;occurrences.set(key,n)
      const id=`beat_${key}_${n}`
      beats.push({id,text:piece,sceneHint,sourceStart:start,sourceEnd:start+piece.length,
        dialogues:(spokenPieces?[{...speech[0],text:piece}]:speechParts(piece,subjects)).map((d,i)=>({id:`${id}:speech:${i+1}`,...d}))})
    }
  }
  if(!beats.length)throw Error('提炼分镜失败：未找到可拍摄的剧情正文')
  return beats
}
function text(value:unknown,label:string,min=1):string {
  if(typeof value!=='string'||value.trim().length<min||value.length>18000)throw Error(`${label}缺少具体内容`)
  return value.trim()
}
function ids(value:unknown,allowed:Set<string>,label:string):string[] {
  if(!Array.isArray(value)||value.some(id=>typeof id!=='string'||!allowed.has(id))||new Set(value).size!==value.length)throw Error(`${label}包含缺失、重复或未知 ID`)
  return [...value]
}
function state(raw:any,shot:{subjectIds:string[];propIds:string[]},subjects:Set<string>,label:string):ShotWorldState {
  const record=(value:any,keys:string[],owners=false):Record<string,string>=>{
    if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!keys.includes(key)))throw Error(`${label}状态引用了未出场资产`)
    for(const key of keys){text(value[key],`${label}.${key}`);if(owners&&value[key]!=='scene'&&!subjects.has(value[key]))throw Error(`${label}道具持有者无效`)}
    return Object.fromEntries(keys.map(key=>[key,value[key]]))
  }
  return {positions:record(raw?.positions,shot.subjectIds),gaze:record(raw?.gaze,shot.subjectIds),propOwners:record(raw?.propOwners,shot.propIds,true),environment:text(raw?.environment,`${label}环境状态`)}
}
export function shotDialogues(shot:Pick<PlannedShot,'sourceBeatIds'>,beats:StoryBeat[]):StoryDialogue[] {
  const wanted=new Set(shot.sourceBeatIds)
  return beats.filter(beat=>wanted.has(beat.id)).flatMap(beat=>beat.dialogues)
}
export interface StoryboardDurationPolicy { min: number; max: number; durations?: number[] }
/** Reject impossible targets before spending model quota or silently rounding video lengths. */
export function storyboardDurationPolicy(minDuration:number|undefined,maxDuration:number,allowed:number[]|undefined,target:number):StoryboardDurationPolicy {
  const min=Math.max(5,Math.ceil(minDuration||5)),max=Math.floor(maxDuration)
  const durations=allowed ? [...new Set(allowed.filter(n=>Number.isInteger(n)&&n>=min&&n<=max))].sort((a,b)=>a-b) : undefined
  if(max<min||durations&&!durations.length)throw Error('当前视频模型没有符合分镜要求的可用时长，请切换视频模型')
  if(target>0) {
    if(!Number.isInteger(target)||target>500*max)throw Error('目标总时长超出分镜规划可支持范围')
    const choices=durations||Array.from({length:max-min+1},(_,i)=>min+i),counts=new Array(target+1).fill(Infinity)
    counts[0]=0
    for(let t=1;t<=target;t++)for(const n of choices)if(t>=n)counts[t]=Math.min(counts[t],counts[t-n]+1)
    if(counts[target]>500)throw Error(`目标总时长${target}秒无法用当前模型允许的单镜时长（${durations?durations.join('、'):min+'–'+max}秒）组合，请调整总时长或视频模型`)
  }
  return {min,max,durations}
}
export function normalizeStoryboardPlan(raw:any,beats:StoryBeat[],assets:{subjects:Subject[];scenes:Scene[];props:StoryProp[]},target:number,maxDuration:number,policy?:StoryboardDurationPolicy):StoryboardPlan {
  if(!Array.isArray(raw?.shots)||!raw.shots.length||raw.shots.length>500)throw Error('全片规划必须包含完整 shots 数组')
  const subjectIds=new Set(assets.subjects.map(s=>s.id)),sceneIds=new Set(assets.scenes.map(s=>s.id)),propIds=new Set(assets.props.map(p=>p.id)),beatIds=new Set(beats.map(b=>b.id))
  const covered:string[]=[],titles=new Set<string>()
  let previous:PlannedShot|undefined
  const shots:PlannedShot[]=raw.shots.map((row:any,index:number)=>{
    const sourceBeatIds=ids(row.sourceBeatIds,beatIds,'原文条目');if(!sourceBeatIds.length)throw Error('每镜必须对应原文条目')
    covered.push(...sourceBeatIds)
    const subjects=ids(row.subjectIds,subjectIds,'出场角色'),props=ids(row.propIds,propIds,'出场道具')
    if(!sceneIds.has(row.sceneId))throw Error('镜头未引用已有场景 ID')
    for(const beat of beats.filter(b=>sourceBeatIds.includes(b.id)))if(beat.sceneHint&&beat.sceneHint!==row.sceneId)throw Error('镜头场景与原文场记不一致')
    const duration=Number(row.duration)
    if(!Number.isInteger(duration)||duration<(policy?.min||5)||duration>maxDuration||policy?.durations&&!policy.durations.includes(duration))throw Error(`单镜时长须符合当前模型限制：${policy?.durations?policy.durations.join('、'):(policy?.min||5)+'–'+maxDuration}秒`)
    const dialogue=shotDialogues({sourceBeatIds},beats)
    if(new Set(dialogue.map(d=>d.mode)).size>1)throw Error('出镜对白与画外音须分镜安排，不能共用一个语音模式')
    for(const d of dialogue)if(d.mode==='dialogue'&&d.subjectId&&!subjects.includes(d.subjectId))throw Error(`说话角色 ${d.speaker} 未绑定到出场角色`)
    if(Math.ceil(dialogue.reduce((n,d)=>n+d.text.replace(/\s/g,'').length,0)/4)+1>duration)throw Error('对白超出镜头可表达时长，请调整镜头分配或总时长，不得删改台词')
    const title=text(row.title,'分镜标题');if(titles.has(title))throw Error('分镜标题重复');titles.add(title)
    if(!['push','pull','pan','tilt','static','orbit'].includes(row.cameraMovement))throw Error('运镜类型无效')
    if(!['continuous','time-jump','scene-change'].includes(row.transition))throw Error('切镜衔接类型无效')
    const sourceKey=storyHash(JSON.stringify([sourceBeatIds,row.sceneId,[...subjects].sort(),[...props].sort()]))
    // Explicit inheritance is expanded locally; contradictory states still fail validation.
    let startRaw=row.startState
    if(startRaw==='inherit') {
      if(!previous || row.transition!=='continuous' || previous.sceneId!==row.sceneId)throw Error('只有同场连续镜头可以继承前镜末态')
      startRaw={positions:Object.fromEntries(subjects.map(id=>[id,previous!.endState.positions[id]])),gaze:Object.fromEntries(subjects.map(id=>[id,previous!.endState.gaze[id]])),propOwners:Object.fromEntries(props.map(id=>[id,previous!.endState.propOwners[id]])),environment:previous.endState.environment}
    }
    const startState=state(startRaw,{subjectIds:subjects,propIds:props},subjectIds,`第${index+1}镜起始`)
    const endState=state(row.endState==='unchanged'?startState:row.endState,{subjectIds:subjects,propIds:props},subjectIds,`第${index+1}镜结束`)
    previous={id:`plan_${sourceKey}`,sourceKey,sourceBeatIds,title,purpose:text(row.purpose,'戏剧任务'),cutReason:text(row.cutReason,'切镜理由'),transition:row.transition,
      duration,sceneId:row.sceneId,subjectIds:subjects,propIds:props,shotSize:text(row.shotSize,'景别'),cameraMovement:row.cameraMovement,startState,endState}
    return previous
  })
  if(covered.length!==beats.length||new Set(covered).size!==beats.length||beats.some(b=>!covered.includes(b.id)))throw Error('全片规划遗漏或重复拍摄原文条目，禁止截断剧情')
  if(covered.some((id,i)=>id!==beats[i].id))throw Error('全片规划改变了剧本事件顺序')
  if(target>0&&shots.reduce((n,s)=>n+s.duration,0)!==target)throw Error(`分镜总时长必须等于目标${target}秒，请合并或重排镜头，不能截断剧情`)
  for(let i=1;i<shots.length;i++) {
    const prev=shots[i-1],next=shots[i]
    if(prev.sceneId!==next.sceneId&&next.transition!=='scene-change')throw Error('跨地点切镜必须标记 scene-change')
    if(prev.sceneId===next.sceneId&&next.transition==='scene-change')throw Error('同地点不能伪装成换景以绕过连续性')
    if(next.transition==='continuous') {
      for(const field of ['positions','gaze','propOwners'] as const)for(const [id,value] of Object.entries(next.startState[field])) {
        if(id in prev.endState[field]&&prev.endState[field][id]!==value)throw Error(`第${i+1}镜没有承接前镜${field}末态`)
      }
      if(prev.endState.environment!==next.startState.environment)throw Error(`第${i+1}镜光线或环境状态无依据跳变`)
    }
  }
  return {shots}
}
export function normalizeShotDetail(raw:any,shot:PlannedShot,beats:StoryBeat[]):PlannedShotDetail {
  if(raw?.shotId!==shot.id)throw Error('分镜细化返回了错误的镜头 ID')
  const dialogues=shotDialogues(shot,beats),expected=dialogues.map(d=>d.id),actual:string[]=[]
  if(!Array.isArray(raw.performance)||raw.performance.length<2||raw.performance.length>5)throw Error('动作时间轴需要2–5个连续拍点')
  let end=0
  const performance=raw.performance.map((row:any)=>{
    if(typeof row.start!=='number'||typeof row.end!=='number'||row.start!==end||row.end<=row.start||row.end>shot.duration)throw Error('动作时间轴存在空档、重叠或越界')
    end=row.end
    const dialogueIds=ids(row.dialogueIds,new Set(expected),'拍点对白');actual.push(...dialogueIds)
    // Speech must fit its own interval, not merely the overall clip.
    if(dialogueIds.reduce((n,id)=>n+(dialogues.find(d=>d.id===id)?.text.length||0),0)/4>row.end-row.start)throw Error('拍点对白超出该段时长')
    return {start:row.start,end:row.end,action:text(row.action,'拍点动作',8),camera:text(row.camera,'拍点运镜'),environment:text(row.environment,'环境反馈'),dialogueIds}
  })
  if(end!==shot.duration)throw Error('动作时间轴未覆盖到镜头结束')
  if(JSON.stringify(actual)!==JSON.stringify(expected))throw Error('动作时间轴遗漏、重复或打乱了原文对白')
  return {shotId:shot.id,visualPrompt:text(raw.visualPrompt,'关键帧画面',50),blocking:text(raw.blocking,'站位'),eyeline:text(raw.eyeline,'视线'),propFocus:text(raw.propFocus,'道具焦点'),audioDescription:text(raw.audioDescription,'现场声'),performance}
}
export function worldStateText(state:ShotWorldState,subjects:Subject[],props:StoryProp[]):string {
  const name=(id:string)=>subjects.find(s=>s.id===id)?.name||props.find(p=>p.id===id)?.name||id
  return [Object.entries(state.positions).map(([id,v])=>`${name(id)}位置：${v}`).join('；'),Object.entries(state.gaze).map(([id,v])=>`${name(id)}视线：${v}`).join('；'),Object.entries(state.propOwners).map(([id,v])=>`${name(id)}持有者：${v==='scene'?'场景内原位':name(v)}`).join('；'),state.environment].filter(Boolean).join('；')
}

/** Exact source identity replaces ordinal matching. Changed direction/prompt invalidates old media. */
export function mergePlannedShotAssets(next:Shot[],previous:Shot[]):Shot[] {
  const fingerprint=(s:Shot)=>JSON.stringify([s.visualPrompt,s.videoPrompt,s.voiceover,s.duration,s.sceneId,s.subjectIds,s.propIds,s.audioMode,s.extractionSignature])
  const used=new Set<string>()
  return next.map(fresh=>{
    const candidates=previous.filter(old=>!used.has(old.id)&&(fresh.sourceKey&&old.sourceKey===fresh.sourceKey||!old.sourceKey&&fingerprint(old)===fingerprint(fresh)))
    if(candidates.length!==1)return fresh
    const old=candidates[0];used.add(old.id)
    if(fingerprint(old)!==fingerprint(fresh))return {...fresh,id:old.id,notes:old.notes}
    return {...old,...fresh,id:old.id,compiledVideoPrompt:old.compiledVideoPrompt??fresh.compiledVideoPrompt,
      boardPrompt:old.boardPrompt,imagePrompt:old.imagePrompt,status:old.videoAssetId?'video-generated':old.imageAssetId?'image-generated':fresh.status}
  })
}
