import type {Project,Shot,ShotWorldState} from '@/types'
import type {Episode,Work} from './types'
import type {Evidence} from './context'

/** Only trust an unambiguous predecessor in storyboard order. A cut, a
 * flashback or an independently scoped node may have different knowledge. */
export function priorShot(p:Project,shot?:Shot) {
  if(!shot||!shot.sceneId||!Number.isInteger(shot.index)||shot.index<1)return
  const prior=p.shots.filter(s=>s.index===shot.index-1)
  if(prior.length!==1||prior[0].sceneId!==shot.sceneId||!prior[0].endState)return
  return prior[0]
}
export function previousEdge(p:Project,shot:Shot,work:Work,ep:Episode) {
  const prev=priorShot(p,shot)
  if(!prev?.endState)return
  const bindings=work.bindings[p.id]||{}
  for(const n of p.canvas?.nodes||[]){
    if(n.data.shotId!==prev.id)continue
    const b=bindings[n.id]
    if(!b)continue
    if(b.viewerId||b.excluded?.includes('action')||b.exceptions?.length||
      (b.shotId&&b.shotId!==prev.id)||
      (['branch','time','reveal','chapter','paragraph'] as const).some(k=>b[k]!=null&&b[k]!==ep[k]))return
  }
  const end=prev.endState, start=shot.startState
  const person=(id:string)=>p.subjects?.find(s=>s.id===id)?.name||id
  const rows:string[]=[], differences:string[]=[]
  if(end.environment){
    rows.push('环境 '+end.environment)
    if(start?.environment&&end.environment!==start.environment)differences.push('环境')
  }
  const render=(key:keyof Omit<ShotWorldState,'environment'>,label:string)=>{
    for(const [id,value] of Object.entries(end[key]||{})){
      if(!value)continue
      const owner=key==='propOwners'?p.props?.find(x=>x.id===id)?.name||id:person(id)
      rows.push(owner+' '+label+' '+(key==='positions'?value:person(value)))
      if(start?.[key]?.[id]&&start[key][id]!==value)differences.push(label)
    }
  }
  render('positions','站位')
  render('gaze','视线')
  render('propOwners','持有者')
  if(rows.length)return {text:rows.join(' · '),index:prev.index,differences:[...new Set(differences)]}
}

const aspects:[string,RegExp][]=[
  ['表情',/表情|神态|神情|眉头|愤怒|生气|微笑|紧张|害怕|平静/],
  ['面容',/人脸|五官|面容|长相|脸型/],['发型',/发型|发色|头发|长发|短发/],
  ['服装',/衣|服装|披风|青衫|外套|裙|袍|穿着|造型/],['道具',/道具|持有|手持|手中/],
  ['场景',/场景|布景|天气|环境|背景/],['光线',/光线|灯光|逆光|照明|阳光/],
  ['构图与机位',/构图|镜头|机位|景别|推镜|特写|远景/],['动作',/动作|姿态|站位|视线/],
  ['对白',/对白|台词|说话|旁白/]
]
const labels=(s:string)=>aspects.filter(([,re])=>re.test(s)).map(([label])=>label)

/** Plain text checks only. Never present this as visual validation of the
 * render, or claim that a regex can certify narrative correctness. */
export function continuityReport(rows:Evidence[],instruction:string,before:string,after:string) {
  const targets=labels(instruction.split(/[，。；,;\n]/).filter(s=>!/保持|保留|不变|不动|别改|不要改/.test(s)).join(' '))
  const changed=labels(before+' '+after)
  const protectedItems=aspects.map(([label])=>label).filter(x=>!targets.includes(x))
  const check=targets.length?changed.filter(x=>protectedItems.includes(x)):[]
  const locked=rows.filter(r=>r.id.startsWith('decision:'))
  const risks=locked.filter(r=>{
    const value=r.text.split('＝').at(-1)
    return value&&before.includes(value)&&!after.includes(value)
  }).map(r=>r.title)
  const has=(prefix:string)=>rows.some(r=>r.id.startsWith(prefix))
  const available=[
    has('look:')&&'阶段造型',has('asset:')&&'定稿',has('state:')&&'当前状态',
    (has('stage:')||has('scene-light'))&&'场景',has('previous-edge')&&'上一镜末态',
    (has('levels:')||has('cast:'))&&'招式',has('decision:')&&'制作决定',
    rows.some(r=>/^(state|decision):/.test(r.id)&&/动机|目的|心理|意图|心境/.test(r.text))&&'人物动机'
  ].filter(Boolean)
  return {targets,check,risks,available,protectedItems}
}
