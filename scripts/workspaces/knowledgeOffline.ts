import {createHash} from 'node:crypto'
import type {Work} from '../../src/services/knowledge/types'
import {settingsDraftAge,type Settings,type SettingsDraft,type SettingsField,type SettingsPreview} from '../../src/services/knowledge/offlineSettings'
import {conflict} from './knowledgeDomain'

type Receipt = {digest:string;revision:number}
const fields = ['title','style'] as const
const hash = (value:unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

function settings(value:any,edited:boolean):Settings {
  if(!value||typeof value.title!=='string'||!value.title.trim()||value.title.length>300||
    typeof value.style!=='string'||(edited&&value.style.length>3000)||value.style.includes('\0')||value.title.includes('\0'))
    throw Error('离线设定内容无效。')
  return {title:edited?value.title.trim():value.title,style:value.style}
}

export function offlineDraft(input:any,work:Work,edition:number){
  const value=input?.draft
  if(!value||typeof value.id!=='string'||!/^[a-f0-9-]{36}$/.test(value.id)||value.workId!==work.id||
    !Number.isSafeInteger(value.revision)||value.revision<1||value.revision>work.revision||
    !Number.isSafeInteger(value.createdAt)||value.createdAt>Date.now()+300_000||Date.now()-value.createdAt>=settingsDraftAge)
    throw Error('离线草稿无效或已超过七天。')
  if(value.sourceVersion!==edition)conflict('原著版本已变化，请复制草稿后手动核对。')
  const draft:SettingsDraft={id:value.id,workId:work.id,revision:value.revision,sourceVersion:edition,createdAt:value.createdAt,
    base:settings(value.base,false),edited:settings(value.edited,true)}
  if(draft.revision===work.revision&&fields.some(field=>draft.base[field]!==work[field]))
    conflict('离线草稿的基础设定不一致，请重新打开作品。')
  return {draft,digest:hash(draft)}
}

export function offlineDecision(work:Work,edition:number,input:any,checked:ReturnType<typeof offlineDraft>,receipt?:Receipt){
  const {draft,digest}=checked
  if(receipt&&receipt.digest!==digest)conflict('该草稿编号已提交，请另存草稿。')
  const update:Settings={title:work.title,style:work.style}
  const conflicts:SettingsPreview['conflicts']=[]
  for(const field of fields){
    if(draft.edited[field]===draft.base[field]||draft.edited[field]===work[field])continue
    if(work[field]===draft.base[field])update[field]=draft.edited[field]
    else conflicts.push({field,base:draft.base[field],current:work[field],edited:draft.edited[field]})
  }
  const preview:SettingsPreview={token:hash([work.id,work.revision,edition,digest]),conflicts}
  if(receipt)preview.appliedRevision=receipt.revision
  if(input.op==='offlineSettingsPreview'||receipt)return {preview}
  if(input.token!==preview.token)conflict('作品已更新，请重新对照离线草稿。')
  const choices=input.choices??{}
  const required=new Set<SettingsField>(conflicts.map(row=>row.field))
  if(Object.keys(choices).length!==required.size||[...required].some(field=>!['current','edited'].includes(choices[field])))
    conflict('请逐项确认采用当前设定或草稿。')
  for(const {field,edited} of conflicts)if(choices[field]==='edited')update[field]=edited
  return {preview,update}
}
